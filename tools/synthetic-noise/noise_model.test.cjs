"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const model = require("./web/noise-model.js");

const black = () => ({...model.template("empty"), maxHz: 128, bins: 128, floorDb: null});
const flat = (fromHz, toHz, levelDb) => ({fromHz, toHz, levelDb, shape:"flat"});
function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} differs from ${expected}`);
}

test("empty spectrum has no finite level; a constant floor is identical across bins", () => {
  let spectrum = model.spectrum(black());
  assert.equal(spectrum.peakHz, null);
  assert.equal(spectrum.meanDb, null);
  assert.ok(spectrum.rows.every(row => row.expectedDb === null && row.sampleDb === null));
  spectrum = model.spectrum({...black(), floorDb: -80});
  assert.equal(spectrum.widthHz, 1);
  assert.ok(spectrum.rows.every(row => row.expectedDb === -80));
  near(spectrum.meanDb, -80);
});

test("band edges, sub-bin energy, and out-of-band levels", () => {
  const {rows, meanDb} = model.spectrum({...black(), bands:[flat(1.25, 1.75, -20), flat(63, 65, -30)]});
  assert.equal(rows[0].expectedDb, null);
  near(rows[1].expectedDb, -20 + 10*Math.log10(.5));
  assert.equal(rows[2].expectedDb, null);
  assert.equal(rows[62].expectedDb, null);
  near(rows[63].expectedDb, -30);
  near(rows[64].expectedDb, -30);
  assert.equal(rows[65].expectedDb, null);
  near(meanDb, 10 * Math.log10((.005 + .002) / 128));
});

test("overlapping bands and the background add in power", () => {
  const {rows} = model.spectrum({...black(), floorDb: -40, bands:[flat(10,30,-40),flat(20,40,-40)]});
  near(rows[9].expectedDb, -40);
  near(rows[15].expectedDb, -40 + 10*Math.log10(2));
  near(rows[25].expectedDb, -40 + 10*Math.log10(3));
});

test("smoothed bands are symmetric, zero outside their edges, and preserve the modeled area", () => {
  const rounded = {...flat(32,96,-12),shape:"rounded"};
  const {rows, meanDb} = model.spectrum({...black(), bands:[rounded]});
  near(rows[34].expectedDb, rows[93].expectedDb);
  near(rows[62].expectedDb, rows[65].expectedDb);
  assert.ok(rows[61].expectedDb > rows[35].expectedDb);
  assert.equal(rows[96].expectedDb, null);
  near(meanDb, -12 + 10*Math.log10(.25));
});

test("the editable curve interpolates power across breakpoints and keeps narrow areas", () => {
  const curve = {...flat(10.25, 11.25, -10),shape:"curve",points:[[0,-10],[50,0],[100,-10]]};
  const {rows, meanDb} = model.spectrum({...black(), bands:[curve]});
  near(meanDb, 10*Math.log10(.055/128));
  assert.ok(rows[10].expectedDb > rows[11].expectedDb);
  assert.equal(rows[12].expectedDb, null);
});

test("same seed yields identical samples; changing the seed affects only the sample", () => {
  const config = model.template("demo");
  const first = model.spectrum(config);
  assert.deepEqual(model.spectrum(config), first);
  const changed = model.spectrum({...config, seed: 4294967295});
  assert.deepEqual(first.rows.map(row => row.expectedDb), changed.rows.map(row => row.expectedDb));
  assert.notDeepEqual(first.rows.map(row => row.sampleDb), changed.rows.map(row => row.sampleDb));
});

test("averaging reduces the mean-square spread around a constant envelope", () => {
  const config = {...model.template("empty"), bins: 1024, floorDb: -50};
  const variance = k => model.spectrum({...config, averages:k}).rows.reduce((sum,row) => sum + (row.sampleDb+50)**2,0);
  assert.ok(variance(32) < variance(1) / 8);
});

test("bounds and precision near 0 and max, and serialization", () => {
  const config = {...black(), maxHz:48000,bins:1024,seed:0,averages:32,bands:Array.from({length:24}, () => flat(0,48000,0))};
  const positive = model.spectrum(config);
  assert.equal(positive.rows.length,1024);
  near(positive.rows.at(-1).expectedDb,10*Math.log10(24));
  const csv = model.csv(positive).trim().split("\r\n");
  assert.equal(csv.length,1025);
  assert.equal(csv[0],"frequency_hz,expected_relative_db,sample_relative_db");
  assert.equal(csv[1].split(",").length,3);
  assert.equal(model.csv(model.spectrum(black())).split("\r\n")[1], "0.5000000,,");
  assert.deepEqual(model.validate(JSON.parse(JSON.stringify(config))), config);
});

test("reject invalid schema, numbers, excessive counts, and invalid shapes", () => {
  const input = black();
  for (const invalid of [null, 1, [], {...input,format:"legacy"}, {...input,maxHz:48001}, {...input,maxHz:"6000"},
    {...input,bins:8}, {...input, floorDb:NaN}, {...input,seed:-1}, {...input,seed:1.9}, {...input,averages:33},
    {...input,bands:Array.from({length:25}, () => flat(0,120,-100))},
    {...input,bands:[flat(7,7,-10)]}, {...input,bands:[flat(-1,30,-12)]},
    {...input,bands:[flat(0,129,-11)]}, {...input,bands:[flat(0,128,-121)]},
    {...input,bands:[null]}, {...input,bands:[{...flat(0,128,-12),shape:"constructor"}]}]) {
    assert.throws(() => model.spectrum(invalid));
  }
});

test("reject invalid curve points; default templates are independent and validated", () => {
  for (const points of [[], [[0,0],[50,0]], [[0,-3],[50,-8],[50,0],[100,-10]], [[0,-91],[100,0]],
    [[0,-30],[100,1]], [[0,0],["100",0]], Array.from({length:13}, (_,i) => [i / 12 * 100,0])]) {
    assert.throws(() => model.validate({...black(), bands:[{...flat(0,128,-4),shape:"curve",points}]}));
  }
  const initial = model.template("demo");
  initial.bands[0].fromHz = -1;
  for (const name of ["demo","custom","empty"]) assert.doesNotThrow(() => model.spectrum(model.template(name)));
});

test("matrix weighs each band's contribution by sector without changing the background", () => {
  const first = {...flat(12, 24, -20), weights:[100, 25, 0, 100, 100, 100, 100, 100]};
  const second = {...flat(20, 32, -40), weights:[100, 100, 100, 75, 100, 100, 100, 100]};
  const config = {...black(), floorDb: -80, bands:[first, second]};
  const baseline = model.spectrum(config);
  assert.deepEqual(model.spectrum(config, 0), baseline);
  assert.deepEqual(model.spectrum(config, 315), baseline);
  const partial = model.spectrum(config, 45).rows;
  near(partial[15].expectedDb, 10 * Math.log10(.0025 + 1e-8));
  near(partial[22].expectedDb, 10 * Math.log10(.0025 + .0001 + 1e-8));
  const excluded = model.spectrum(config, 90).rows;
  near(excluded[15].expectedDb, -80);
  near(excluded[22].expectedDb, baseline.rows[25].expectedDb);
});

test("matrix survives JSON; older scenarios are uniform and malformed weights are rejected", () => {
  const original = {...black(), bands:[flat(0, 32, -15)]};
  assert.deepEqual(model.spectrum(original, 225), model.spectrum(original));
  const weights = [0, 33.25, 100, 0, 100, 100, 10, 0];
  const config = {...original, bands:[{...original.bands[0], weights}]};
  const saved = model.validate(JSON.parse(JSON.stringify(config)));
  assert.deepEqual(saved, config);
  assert.notStrictEqual(saved.bands[0].weights, weights);
  assert.throws(() => model.spectrum(config, 27));
  assert.throws(() => model.spectrum(config, "90"));
  for (const bad of [null, [], [100, 1], [...weights, 1], {0:0}, [...weights.slice(0, 7), -0.5],
                     [...weights.slice(0,7), 101], [NaN, ...weights.slice(1)], Array(8)]) {
    assert.throws(() => model.validate({...original, bands:[{...original.bands[0], weights:bad}]}));
  }
});
