"use strict";

const NoiseModel = (() => {
  const VERSION = "pc4-synthetic-spectrum-v1";
  const BINS = [128, 256, 512, 1024];
  const MAX_BANDS = 24;
  const DIRECTIONS = [0, 45, 90, 135, 180, 225, 270, 315];
  const SHAPES = {flat: "Ровная", rounded: "С плавными краями", curve: "Своя кривая"};
  const DEFAULT_POINTS = [[0, -20], [30, 0], [65, -12], [100, -24]];
  const demo = {
    format: VERSION, maxHz: 6000, bins: 512, floorDb: -81, averages: 8, seed: 42,
    bands: [
      {fromHz: 850, toHz: 1650, levelDb: -30, shape: "flat"},
      {fromHz: 2700, toHz: 4550, levelDb: -37, shape: "rounded"},
    ],
  };

  const template = name => {
    const config = JSON.parse(JSON.stringify(demo));
    if (name === "empty") config.bands = [];
    else if (name === "custom") {
      config.bands[0] = {fromHz: 650, toHz: 4200, levelDb: -35, shape: "curve", points: DEFAULT_POINTS};
      config.bands[1] = {fromHz: 2900, toHz: 3500, levelDb: -32, shape: "rounded"};
    }
    return config;
  };
  const inRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const integer = (value, min, max) => Number.isInteger(value) && inRange(value, min, max);
  const power = dB => 10 ** (dB / 10);
  const decibels = value => value ? 10 * Math.log10(value) : null;

  function validate(input) {
    if (!input || input.format !== VERSION) throw Error("Выберите JSON лаборатории спектра.");
    if (!integer(input.maxHz, 100, 48000)) throw Error("Верхняя граница оси должна быть от 100 до 48 000 Гц.");
    if (!BINS.includes(input.bins)) throw Error("Поддерживаются 128, 256, 512 и 1024 точки.");
    if (input.floorDb !== null && !inRange(input.floorDb, -120, 0)) throw Error("Фон должен быть от −120 до 0 дБ.");
    if (!integer(input.averages, 1, 32)) throw Error("Усреднение должно быть от 1 до 32.");
    if (!integer(input.seed, 0, 4294967295)) throw Error("Зерно должно быть целым от 0 до 4 294 967 295.");
    if (!Array.isArray(input.bands) || input.bands.length > MAX_BANDS) throw Error("Допускается до 24 полос.");
    const bands = input.bands.map((band, index) => {
      const {fromHz, toHz, levelDb, shape, points, weights} = band || {};
      const prefix = `Полоса ${index + 1}. `;
      if (!inRange(fromHz, 0, input.maxHz) || !inRange(toHz, 0, input.maxHz) || toHz <= fromHz) {
        throw Error(prefix + "Проверьте границы внутри частотной оси. Начало должно быть ниже конца.");
      }
      if (!inRange(levelDb, -120, 0)) throw Error(prefix + "Уровень должен быть от −120 до 0 дБ.");
      if (!Object.hasOwn(SHAPES, shape)) throw Error(prefix + "Выберите форму полосы.");
      const copy = {fromHz, toHz, levelDb, shape};
      if (weights !== undefined) {
        if (!Array.isArray(weights) || weights.length !== DIRECTIONS.length ||
            !DIRECTIONS.every((_, column) => inRange(weights[column], 0, 100))) {
          throw Error(prefix + "В матрице нужны восемь чисел от 0 до 100%.");
        }
        copy.weights = weights.slice();
      }
      if (shape !== "curve") return copy;
      if (!Array.isArray(points) || points.length < 2 || points.length > 12 ||
          !points.every((point, i) => Array.isArray(point) && point.length === 2 &&
            inRange(point[0], 0, 100) && inRange(point[1], -90, 0) && (!i || point[0] > points[i - 1][0])) ||
          points[0][0] !== 0 || points.at(-1)[0] !== 100) {
        throw Error(prefix + "Нужны 2–12 точек от 0 до 100% по возрастанию. Поправка должна быть от −90 до 0 дБ.");
      }
      return {...copy, points: points.map(point => point.slice())};
    });
    const {maxHz, bins, floorDb, averages, seed} = input;
    return {format: VERSION, maxHz, bins, floorDb, averages, seed, bands};
  }

  // The antiderivative of linear relative power for each envelope.
  function integral(band, start, end) {
    if (band.shape === "flat") return end - start;
    if (band.shape === "rounded") {
      const area = t => t / 2 - Math.sin(2 * Math.PI * t) / (4 * Math.PI);
      return area(end) - area(start);
    }
    let total = 0;
    for (let i = 1; i < band.points.length; i++) {
      const [x0, db0] = band.points[i - 1], [x1, db1] = band.points[i];
      const left = Math.max(start, x0 / 100), right = Math.min(end, x1 / 100);
      if (right <= left) continue;
      const y0 = power(db0), y1 = power(db1);
      const at = x => y0 + (y1 - y0) * (100 * x - x0) / (x1 - x0);
      total += (at(left) + at(right)) * (right - left) / 2;
    }
    return total;
  }

  function spectrum(input, direction = null) {
    const config = validate(input);
    const column = DIRECTIONS.indexOf(direction);
    if (direction !== null && column === -1) throw Error("Выберите условное направление из матрицы.");
    const {maxHz, bins, bands, floorDb, averages, seed} = config;
    let state = seed;
    const uniform = () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return (state + 0.5) / 4294967296;
    };
    const widthHz = maxHz / bins;
    const floor = floorDb === null ? 0 : power(floorDb);
    const levels = bands.map(band => power(band.levelDb) * ((band.weights?.[column] ?? 100) / 100));
    let meanPower = 0, peakPower = 0, peakHz = null;
    const rows = Array.from({length: bins}, (_, index) => {
      const binStart = index * widthHz, binEnd = (index + 1) * widthHz;
      let expected = floor;
      bands.forEach((band, i) => {
        const left = Math.max(binStart, band.fromHz), right = Math.min(binEnd, band.toHz);
        if (right <= left) return;
        const span = band.toHz - band.fromHz;
        expected += levels[i] * span / widthHz *
          integral(band, (left - band.fromHz) / span, (right - band.fromHz) / span);
      });
      let draws = 0;
      for (let trial = 0; trial < averages; trial++) draws -= Math.log(uniform());
      const hz = (binStart + binEnd) / 2;
      if (expected > peakPower) {
        peakPower = expected;
        peakHz = hz;
      }
      meanPower += expected / bins;
      return {hz, expectedDb: decibels(expected), sampleDb: decibels(expected * draws / averages)};
    });
    return {widthHz, peakHz, peakDb: decibels(peakPower), meanDb: decibels(meanPower), rows};
  }

  function csv(result) {
    const lines = result.rows.map(({hz, expectedDb, sampleDb}) =>
      [hz.toFixed(7), expectedDb?.toFixed(7) ?? "", sampleDb?.toFixed(7) ?? ""].join(","));
    return ["frequency_hz,expected_relative_db,sample_relative_db", ...lines, ""].join("\r\n");
  }

  return {VERSION, MAX_BANDS, DIRECTIONS, SHAPES, DEFAULT_POINTS, template, validate, spectrum, csv};
})();

if (typeof module !== "undefined" && module.exports) module.exports = NoiseModel;
