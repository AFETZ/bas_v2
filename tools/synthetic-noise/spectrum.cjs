"use strict";

const fs = require("node:fs");
const {csv, spectrum} = require("./web/noise-model.js");

const args = process.argv.slice(2);
const [scenario, sector = "baseline", output] = args;
const usage = "node spectrum.cjs <сценарий.json> [baseline|угол] [результат.csv]";

if (!scenario || scenario === "--help") {
  console.log(usage);
} else {
  try {
    if (args.length > 3) throw Error(usage);
    if (sector !== "baseline" && !/^\d{1,3}$/.test(sector)) {
      throw Error("Укажите угол из матрицы или baseline для расчёта без неё.");
    }
    if (fs.statSync(scenario).size > 64 * 1024) throw Error("Размер сценария не должен превышать 64 КиБ.");
    const config = JSON.parse(fs.readFileSync(scenario, "utf8").replace(/^\uFEFF/, ""));
    const result = csv(spectrum(config, sector === "baseline" ? null : Number(sector)));
    if (output) fs.writeFileSync(output, result, {encoding: "utf8", flag: "wx"});
    else process.stdout.write(result);
  } catch (error) {
    console.error(error.code === "EEXIST" ? "Файл результата уже существует." : error.message);
    process.exitCode = 1;
  }
}
