"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const form = $("noise-config"), bands = $("noise-bands"), template = $("noise-template");
  const matrix = $("noise-matrix-body"), direction = $("noise-direction");
  const activeDirection = () => direction.value === "" ? null : Number(direction.value);
  const plot = $("noise-plot"), probe = $("noise-probe");
  const ctx = plot.getContext("2d");
  const number = new Intl.NumberFormat("ru", {maximumFractionDigits: 2});
  let applied, result, axis;

  function element(tag, text = "") {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function field(row, label, name, control) {
    const wrapper = element("label", label);
    control.dataset.field = name;
    wrapper.append(control);
    row.append(wrapper);
    return wrapper;
  }

  function status(text, error = false) {
    $("noise-status").textContent = text;
    $("noise-status").dataset.error = String(error);
  }

  function updateBands() {
    [...bands.children].forEach((band, i) => {
      band.querySelector("legend").textContent = `Полоса ${i + 1}`;
      band.querySelector("button").setAttribute("aria-label", `Удалить полосу ${i + 1}`);
      const row = matrix.rows[i];
      row.cells[0].textContent = `${i + 1}`;
      [...row.querySelectorAll("input")].forEach((input, column) => {
        input.setAttribute("aria-label", `Полоса ${i + 1}, направление ${NoiseModel.DIRECTIONS[column]}°, вес в процентах`);
      });
    });
    $("noise-add").disabled = bands.children.length >= NoiseModel.MAX_BANDS;
    $("noise-band-note").textContent = `${bands.children.length} из ${NoiseModel.MAX_BANDS}. На перекрытиях уровни суммируются по мощности.`;
    $("noise-empty-matrix").hidden = bands.children.length > 0;
    $("noise-reset-weights").disabled = !bands.children.length;
    $("noise-matrix-scroll").hidden = !bands.children.length;
    highlightDirection();
  }

  function pending() {
    $("noise-save").disabled = $("noise-csv").disabled = true;
    template.value = "";
    status("Параметры изменены. Рассчитайте спектр, чтобы обновить график и выгрузку.");
  }

  function highlightDirection() {
    const column = NoiseModel.DIRECTIONS.indexOf(activeDirection()) + 1;
    for (const row of $("noise-matrix").rows) {
      [...row.cells].forEach((cell, index) => cell.classList.toggle("current-sector", column > 0 && index === column));
    }
  }

  function addBand({fromHz, toHz, levelDb, shape, points = NoiseModel.DEFAULT_POINTS, weights}) {
    const group = element("fieldset");
    group.className = "band";
    group.append(element("legend"));
    const line = element("div"), row = element("div");
    line.className = "band-field-row";
    row.className = "band-fields";
    for (const [label, name, value] of [["Начало, Гц", "fromHz", fromHz], ["Конец, Гц", "toHz", toHz],
                                        ["Уровень, дБ", "levelDb", levelDb]]) {
      const input = element("input");
      input.type = "number";
      input.step = "any";
      input.required = true;
      input.value = value;
      field(row, label, name, input);
    }
    const select = element("select");
    for (const [value, label] of Object.entries(NoiseModel.SHAPES)) select.add(new Option(label, value));
    select.value = shape;
    field(row, "Форма", "shape", select);
    const remove = element("button", "Удалить");
    remove.type = "button";
    const matrixRow = matrix.insertRow();
    const heading = element("th");
    heading.scope = "row";
    matrixRow.append(heading);
    NoiseModel.DIRECTIONS.forEach((_, column) => {
      const input = element("input");
      input.type = "number";
      input.min = 0;
      input.max = 100;
      input.step = "any";
      input.required = true;
      input.value = weights?.[column] ?? 100;
      matrixRow.insertCell().append(input);
    });
    remove.onclick = () => { group.remove(); matrixRow.remove(); updateBands(); pending(); $("noise-add").focus(); };
    line.append(row, remove);
    group.append(line);
    const text = element("textarea");
    text.rows = 3;
    text.value = points.map(point => point.join("; ")).join("\n");
    const curve = field(group, "Своя кривая · положение в полосе, %; поправка, дБ", "points", text);
    curve.className = "curve";
    curve.hidden = shape !== "curve";
    select.onchange = () => { curve.hidden = select.value !== "curve"; };
    bands.append(group);
    updateBands();
    return row.querySelector("input");
  }

  function readConfig() {
    const floor = $("noise-floor");
    return {
      format: NoiseModel.VERSION, maxHz: $("noise-max").valueAsNumber, bins: Number($("noise-bins").value),
      floorDb: floor.value === "" && !floor.validity.badInput ? null : floor.valueAsNumber,
      averages: $("noise-averages").valueAsNumber, seed: $("noise-seed").valueAsNumber,
      bands: [...bands.children].map((group, i) => {
        const get = name => group.querySelector(`[data-field="${name}"]`);
        const shape = get("shape").value;
        const band = {fromHz: get("fromHz").valueAsNumber, toHz: get("toHz").valueAsNumber,
                      levelDb: get("levelDb").valueAsNumber, shape};
        const weights = [...matrix.rows[i].querySelectorAll("input")].map(input => input.valueAsNumber);
        if (weights.some(weight => weight !== 100)) band.weights = weights;
        if (shape === "curve") {
          band.points = get("points").value.trim().split(/\r?\n/).map(line => {
            const parts = line.trim().split(/\s*;\s*|\s+/);
            if (parts.length !== 2 || parts.some(part => !/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(part))) {
              throw Error(`Полоса ${i + 1}. В каждой строке задайте «положение; поправка».`);
            }
            return parts.map(part => Number(part.replace(",", ".")));
          });
        }
        return band;
      }),
    };
  }

  function useConfig(config) {
    $("noise-max").value = config.maxHz;
    $("noise-bins").value = config.bins;
    $("noise-floor").value = config.floorDb ?? "";
    $("noise-averages").value = config.averages;
    $("noise-seed").value = config.seed;
    bands.replaceChildren();
    matrix.replaceChildren();
    config.bands.forEach(addBand);
    updateBands();
  }

  const display = (value, units) => value === null ? "—" : `${number.format(value)} ${units}`;
  function draw() {
    if (!result) return;
    const width = Math.max(280, Math.round(plot.clientWidth)), height = plot.clientHeight || 270;
    const dpi = Math.min(window.devicePixelRatio || 1, 2);
    const pixelsWide = Math.round(width * dpi), pixelsHigh = Math.round(height * dpi);
    if (plot.width !== pixelsWide || plot.height !== pixelsHigh) {
      plot.width = pixelsWide;
      plot.height = pixelsHigh;
    }
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
    ctx.fillStyle = "#101c27";
    ctx.fillRect(0, 0, width, height);
    const bounds = {left: 55, right: width - 18, top: 21, bottom: height - 38};
    axis = bounds;
    const values = result.rows.flatMap(row => [row.expectedDb, row.sampleDb]).filter(value => value !== null);
    const upper = values.length ? Math.ceil(Math.max(...values) / 10) * 10 + 5 : 0;
    const lower = values.length ? Math.min(upper - 30, Math.floor(Math.min(...values) / 10) * 10 - 5) : -100;
    const x = hz => bounds.left + hz / applied.maxHz * (bounds.right - bounds.left);
    const y = dB => bounds.bottom - (dB - lower) / (upper - lower) * (bounds.bottom - bounds.top);
    ctx.font = "12px system-ui";
    ctx.lineWidth = 1;
    function rule(x1, y1, x2, y2) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.strokeStyle = "#304958";
    ctx.fillStyle = "#acc4d3";
    const verticalStep = Math.ceil((upper - lower) / 50) * 10;
    ctx.textAlign = "right";
    for (let dB = Math.ceil(lower / verticalStep) * verticalStep; dB <= upper; dB += verticalStep) {
      const mark = y(dB);
      rule(bounds.left, mark, bounds.right, mark);
      ctx.fillText(number.format(dB), bounds.left - 7, mark + 4);
    }
    ctx.textAlign = "center";
    const division = width < 540 ? 4 : 8;
    for (let i = 0; i <= division; i++) {
      const hz = applied.maxHz * i / division, mark = x(hz);
      rule(mark, bounds.top, mark, bounds.bottom);
      ctx.fillText(number.format(hz), Math.min(mark, width - 25), bounds.bottom + 15);
    }
    ctx.textAlign = "left";
    ctx.fillText("дБ", 10, 15);
    ctx.fillText("Частота, Гц", bounds.left, height - 5);
    function trace(key, color, weight) {
      ctx.beginPath();
      let started = false;
      for (const row of result.rows) {
        if (row[key] === null) {
          started = false;
          continue;
        }
        const point = [x(row.hz), y(row[key])];
        if (started) ctx.lineTo(...point);
        else ctx.moveTo(...point);
        // A narrow band may occupy only one chart bin.
        ctx.lineTo(point[0] + 0.1, point[1]);
        started = true;
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = weight;
      ctx.stroke();
    }
    trace("sampleDb", "#e7b66b", 1.15);
    trace("expectedDb", "#79e1d7", 2);
    const row = result.rows[Number(probe.value)];
    const mark = x(row.hz);
    ctx.strokeStyle = "#b9d1df";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    rule(mark, bounds.top, mark, bounds.bottom);
    ctx.setLineDash([]);
    $("noise-readout").textContent = `${display(row.hz, "Гц")} · огибающая ${display(row.expectedDb, "дБ")} · выборка ${display(row.sampleDb, "дБ")}`;
  }

  function updateSpectrum() {
    result = NoiseModel.spectrum(applied, activeDirection());
    probe.max = result.rows.length - 1;
    $("noise-width").textContent = display(result.widthHz, "Гц");
    $("noise-mean").textContent = display(result.meanDb, "дБ");
    $("noise-peak").textContent = result.peakHz === null ? "—" : `${display(result.peakDb, "дБ")} · ${display(result.peakHz, "Гц")}`;
    highlightDirection();
    draw();
  }

  function apply(config, message) {
    applied = config;
    updateSpectrum();
    $("noise-save").disabled = $("noise-csv").disabled = false;
    status(message);
  }

  function download(name, text, mime) {
    const url = URL.createObjectURL(new Blob([text], {type: mime}));
    const link = element("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  template.onchange = () => {
    const config = NoiseModel.template(template.value);
    useConfig(config);
    apply(config, "Шаблон загружен. Спектр рассчитан.");
  };
  $("noise-add").onclick = () => {
    const max = $("noise-max").valueAsNumber || 6000;
    addBand({fromHz: Math.round(max * .22), toHz: Math.round(max * .42), levelDb: -44, shape: "flat"}).focus();
    pending();
  };
  $("noise-reset-weights").onclick = () => {
    for (const input of matrix.querySelectorAll("input")) input.value = 100;
    pending();
  };
  direction.onchange = updateSpectrum;
  form.addEventListener("input", event => {
    if (event.target !== template && event.target !== $("noise-file")) pending();
  });
  form.onsubmit = event => {
    event.preventDefault();
    try { apply(NoiseModel.validate(readConfig()), "Спектр рассчитан."); }
    catch (error) { status(error.message, true); }
  };
  $("noise-save").onclick = () => download("synthetic-noise-scenario.json", JSON.stringify(applied, null, 2), "application/json");
  $("noise-csv").onclick = () => {
    const chosen = activeDirection();
    const name = chosen === null ? "synthetic-spectrum.csv" : `synthetic-spectrum-${chosen}deg.csv`;
    download(name, NoiseModel.csv(result), "text/csv;charset=utf-8");
  };
  $("noise-open").onclick = () => $("noise-file").click();
  $("noise-file").onchange = async event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 64 * 1024) throw Error("Допустимый размер файла — до 64 КиБ.");
      const config = NoiseModel.validate(JSON.parse(await file.text()));
      useConfig(config);
      template.value = "";
      apply(config, "JSON загружен. Спектр рассчитан.");
    } catch (error) {
      status(error instanceof SyntaxError ? "Файл не является корректным JSON." : error.message, true);
    }
  };
  probe.oninput = draw;
  plot.onclick = event => {
    const offset = event.clientX - plot.getBoundingClientRect().left;
    const fraction = (offset - axis.left) / (axis.right - axis.left);
    probe.value = Math.max(0, Math.min(result.rows.length - 1, Math.floor(fraction * result.rows.length)));
    draw();
  };
  for (const angle of NoiseModel.DIRECTIONS) {
    const head = element("th", `${angle}°`);
    head.scope = "col";
    $("noise-matrix-head").append(head);
    direction.add(new Option(`${angle}°`, angle));
  }
  const initial = NoiseModel.template("demo");
  useConfig(initial);
  apply(initial, "Две полосы из примера готовы для редактирования.");
  new ResizeObserver(draw).observe(plot);
})();
