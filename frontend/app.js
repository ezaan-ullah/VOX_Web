(() => {
  const DSP = window.DSP;
  const $ = (sel) => document.querySelector(sel);
  const params = new URLSearchParams(location.search);
  const speed = Math.min(4, Math.max(0.25, Number(params.get("speed")) || 1));
  const recordMode = params.has("record");           // ?record enables the R key reset used for video takes
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
  const EASE_IN_OUT = "cubic-bezier(0.77, 0, 0.175, 1)";
  const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const CHECK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l4 4 8-9"/></svg>';
  const MAX_BYTES = 10 * 1024 * 1024, WINDOW_SECONDS = 6.08, MIN_WINDOW = 1;

  // How long each step stays on screen (ms, before ?speed=). The times printed beside the steps are measured by the server.
  const STEPS = [
    { id: "check",   name: "Check the file",      shown: 900 },
    { id: "decode",  name: "Decode and resample", shown: 1500 },
    { id: "window",  name: "Keep 6.08-s window",  shown: 1300 },
    { id: "logmel",  name: "Log-mel spectrogram", shown: 1900 },
    { id: "encoder", name: "Frozen M2D encoder",  shown: 2300 },
    { id: "probe",   name: "Linear probe",        shown: 1300 },
  ];

  const api = { tasks: [], models: [], samples: [] };
  const state = { task: null, model: null, clip: null, running: false, runId: 0, response: null, detail: null };
  const el = {
    form: $("#demo-form"), taskGrid: $("#task-grid"), modelList: $("#model-list"), run: $("#run-button"),
    compare: $("#compare"), dropzone: $("#dropzone"), fileInput: $("#file-input"), fileCard: $("#file-card"),
    error: $("#audio-error"), note: $("#audio-note"), player: $("#player"), play: $("#play-button"), seek: $("#seek"),
    playhead: $("#playhead"), wave: $("#wave-canvas"), stage: $("#stage"), steps: $("#steps"), status: $("#run-status"),
    output: $("#output"), announcer: $("#announcer"), banner: $("#server-banner"),
  };

  // ---------- helpers ----------
  const ms = (x) => x / speed;
  const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const fmtClock = (s) => { const c = Math.round(s * 100) / 100; return `${Math.floor(c / 60)}:${(c % 60).toFixed(2).padStart(5, "0")}`; };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fmtSize = (b) => `${(b / 1048576).toFixed(1)} MB`;
  const fmtMs = (v) => (v == null ? "" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);
  const pct = (v) => `${Math.round(v * 100)}%`;
  const noteName = (m) => `${NOTE_NAMES[m % 12]}${Math.floor(m / 12) - 1}`;
  const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);
  const lowerFirst = (s) => s[0].toLowerCase() + s.slice(1);
  const make = (tag, props = {}) => Object.assign(document.createElement(tag), props);

  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.json();
  }

  function sleep(t, id) {
    return new Promise((resolve, reject) => setTimeout(() => (id === state.runId ? resolve() : reject(new Error("cancelled"))), t));
  }

  function animate(node, keyframes, options) {
    if (reducedMotion.matches) {
      const fades = keyframes.map((k) => ("opacity" in k ? { opacity: k.opacity } : {}));
      const frames = fades.some((k) => "opacity" in k) ? fades : [keyframes[keyframes.length - 1]];
      return node.animate(frames, { ...options, duration: Math.min(200, options.duration), delay: 0, fill: "forwards" });
    }
    return node.animate(keyframes, { fill: "forwards", ...options });
  }

  function fitCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h, dpr };
  }

  // range: [from, to] as fractions of the drawn span, painted colourA (the rest colourB); split = [0, split].
  function drawWave(canvas, buffer, { channel = -1, seconds = buffer.duration, offset = 0, keep = seconds, colourA = "#6E1D1D", colourB = colourA, split = 1, range = [0, split], bar = 3, gap = 1 } = {}) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    const step = (bar + gap) * dpr, cols = Math.floor(w / step);
    const pk = DSP.peaks(buffer, cols, channel, seconds, offset, keep);
    let max = 0.001;
    for (let i = 0; i < pk.length; i++) max = Math.max(max, Math.abs(pk[i]));
    for (let i = 0; i < cols; i++) {
      const lo = pk[2 * i] / max, hi = pk[2 * i + 1] / max;
      const top = h / 2 - Math.max(hi, 0.02) * (h / 2 - 2), bottom = h / 2 - Math.min(lo, -0.02) * (h / 2 - 2);
      const f = (i + 0.5) / cols;
      ctx.fillStyle = f >= range[0] && f < range[1] ? colourA : colourB;
      ctx.beginPath();
      ctx.roundRect(i * step, top, bar * dpr, bottom - top, (bar * dpr) / 2);
      ctx.fill();
    }
  }

  const announce = (text) => { el.announcer.textContent = text; };
  const setStatus = (html) => { el.status.innerHTML = html; };
  const showError = (text) => { el.error.textContent = text; };
  const model = (code) => api.models.find((m) => m.code === code);
  const task = (code) => api.tasks.find((t) => t.code === code);

  // ---------- views (Results / Demo / About) ----------
  function showView() {
    const views = ["overview", "results", "demo", "about"];
    const view = views.includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
    for (const v of views) $(`#view-${v}`).hidden = v !== view;
    window.scrollTo({ top: 0 });
    if (view === "demo") requestAnimationFrame(() => { drawFileWave(); if (state.clip) movePlayhead(el.player.currentTime); refreshDetail(true); });
    document.querySelectorAll(".tabs a").forEach((a) => {
      if (a.dataset.view === view) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    if (view === "results") loadResults();
  }

  // ---------- Results tab ----------
  async function loadResults() {
    let data;
    try {
      data = await getJSON(`/api/results?group=${encodeURIComponent($("#group-filter").value)}`);
    } catch {
      $("#results-empty").textContent = "The results could not be loaded from the server.";
      $("#results-empty").hidden = false; $("#results-body").hidden = true;
      return;
    }
    const has = data.models.length > 0;
    state.results = data;
    $("#results-empty").textContent = "No results have been imported yet. They appear here once the evaluation runs are imported with the developer script.";
    $("#results-empty").hidden = has; $("#results-body").hidden = !has;
    if (!has) return;

    const bars = $("#score-bars");
    bars.innerHTML = "";
    const scored = data.models.filter((m) => m.music_score != null);
    if (!scored.length) bars.append(make("p", { className: "section-sub", textContent: "No model has all four music tasks yet." }));
    const top = Math.max(...scored.map((m) => m.music_score), 1);
    for (const m of scored) {
      const row = make("div", { className: `score-row group-${m.group}` });
      row.append(make("span", { className: "score-name", textContent: m.name }));
      const track = make("div", { className: "bar-track" });
      const bar = make("div", { className: "bar" });
      bar.style.width = `${(m.music_score / top) * 100}%`;
      track.append(bar);
      row.append(track, make("span", { className: "bar-value", textContent: m.music_score.toFixed(2) }));
      bars.append(row);
    }

    const table = $("#results-table");
    table.innerHTML = "";
    const head = make("tr");
    head.append(make("th", { scope: "col", textContent: "Model" }));
    for (const t of data.tasks) head.append(make("th", { scope: "col", textContent: `${t.dataset}${t.code === "pitch" ? " pitch" : t.code === "instrument" ? " instr." : ""} (${t.metric})` }));
    const thead = make("thead");
    thead.append(head);
    const body = make("tbody");
    table.append(thead, body);
    for (const m of data.models) {
      const tr = make("tr", { className: `group-${m.group}` });
      tr.append(make("th", { scope: "row", textContent: m.name }));
      for (const t of data.tasks) {
        const r = m.results[t.code];
        const text = r ? `${r.mean.toFixed(2)}${r.ci_low != null && r.ci_high != null ? ` ± ${((r.ci_high - r.ci_low) / 2).toFixed(2)}` : r.std != null ? ` ± ${r.std.toFixed(2)} (sd)` : ""}` : "–";
        const td = make("td");
        if (r && m.detailed?.includes(t.code)) {
          const b = make("button", { type: "button", className: "cell-link", textContent: text, title: "Show the detailed results" });
          b.setAttribute("aria-label", `${text}: show detailed results for ${m.name} on ${t.name}`);
          b.addEventListener("click", () => openDetails(m.code, t.code, true));
          td.append(b);
        } else td.textContent = text;
        tr.append(td);
      }
      body.append(tr);
    }
    const sep = data.tasks.filter((t) => !t.in_music_score).map((t) => `${t.name}: ${t.note}`);
    $("#results-notes").textContent = sep.join(" ");
    renderDetailsControls(data);
  }

  // ---------- Results tab: detailed results ----------
  // One model and task at a time: headline, dataset facts, every metric, the spread of the probe
  // seeds, their training curves and a per-seed table. Hovering a seed anywhere highlights it everywhere.
  const SVG_NS = "http://www.w3.org/2000/svg";
  const svgEl = (tag, attrs = {}) => {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const f2 = (v) => (v == null ? "–" : v.toFixed(2));
  const pm = (s) => (s ? `${f2(s.mean)}${s.std != null ? ` ± ${f2(s.std)}` : ""}` : "–");
  const ci = (s) => (s && s.ci_low != null ? `${f2(s.ci_low)}–${f2(s.ci_high)}` : "–");
  const rd = { model: null, task: null, data: null, cache: new Map(), seed: null };

  function niceTicks(lo, hi, count = 5) {
    const raw = (hi - lo) / count, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(6));
    return { ticks: out, step };
  }
  const tickText = (v, step) => v.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0);

  function renderDetailsControls(data) {
    const sec = $("#details");
    const models = data.models.filter((m) => m.detailed?.length);
    sec.hidden = !models.length;
    if (!models.length) return;
    if (!models.some((m) => m.code === rd.model)) rd.model = models[0].code;
    const model = models.find((m) => m.code === rd.model);
    const tasks = data.tasks.filter((t) => model.detailed.includes(t.code));
    if (!tasks.some((t) => t.code === rd.task)) rd.task = tasks[0].code;

    const sel = $("#details-model");
    sel.innerHTML = "";
    for (const m of models) sel.append(make("option", { value: m.code, textContent: m.name, selected: m.code === rd.model }));
    $("#details-model-wrap").hidden = models.length < 2;

    const seg = $("#details-tasks");
    seg.innerHTML = "";
    for (const t of tasks) {
      const b = make("button", { type: "button", className: "seg-button" });
      b.append(make("span", { textContent: t.name }), make("span", { className: "seg-sub", textContent: t.dataset }));
      b.setAttribute("aria-pressed", String(t.code === rd.task));
      b.addEventListener("click", () => openDetails(rd.model, t.code));
      seg.append(b);
    }
    loadDetails();
  }

  function openDetails(model, task, scroll = false) {
    rd.model = model; rd.task = task;
    if (state.results) renderDetailsControls(state.results);
    if (scroll) $("#details").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }

  async function loadDetails() {
    const key = `${rd.model}/${rd.task}`, body = $("#details-body");
    let d = rd.cache.get(key);
    if (!d) {
      body.classList.add("is-loading");                   // keep the previous render, dimmed, while fetching
      try {
        d = await getJSON(`/api/results/${encodeURIComponent(rd.model)}/${encodeURIComponent(rd.task)}`);
        rd.cache.set(key, d);
      } catch {
        body.classList.remove("is-loading");
        body.replaceChildren(make("p", { className: "empty-state", textContent: "The detailed results could not be loaded from the server." }));
        return;
      }
      if (key !== `${rd.model}/${rd.task}`) return;   // a newer choice was made meanwhile
    }
    body.classList.remove("is-loading");
    rd.data = d; rd.seed = null;
    renderDetails();
  }

  function setSeed(seed) {
    rd.seed = seed;
    const body = $("#details-body");
    body.classList.toggle("has-seed", seed != null);
    body.querySelectorAll("[data-seed]").forEach((n) => n.classList.toggle("is-seed", seed != null && +n.dataset.seed === seed));
    body.querySelectorAll(".curve-line").forEach((n) => { if (+n.dataset.seed === seed) n.parentNode.append(n); });  // draw on top
  }

  function renderDetails() {
    const d = rd.data, body = $("#details-body"), primary = d.metrics[0];
    body.replaceChildren();
    const sm = d.summary || primary.test;

    const head = make("div", { className: "details-head" });
    head.append(make("p", { className: "details-kicker", textContent: `${d.task.name} · ${d.task.dataset} (${d.task.size}) · ${d.model.name}` }));
    const hero = make("p", { className: "details-hero" });
    hero.append(make("strong", { textContent: `${f2(sm.mean)}%` }),
      make("span", { textContent: ` ${primary.label}${sm.std != null ? `, ± ${f2(sm.std)} across seeds` : ""}` }));
    head.append(hero, make("p", { className: "details-sub",
      textContent: `Mean of ${d.runs.length} probe seed${d.runs.length > 1 ? "s" : ""} on the test split${sm.ci_low != null ? `, 95% interval ${ci(sm)}` : ""}.` }));
    if (!d.task.in_music_score && d.task.note) head.append(make("p", { className: "details-note", textContent: d.task.note }));
    body.append(head);

    const grid = make("div", { className: "details-grid" });
    const charts = make("div", { className: "details-charts" });
    const side = make("div", { className: "details-side" });

    // spread of the seeds
    const spread = make("figure", { className: "chart-card" });
    spread.append(make("figcaption", { className: "chart-title", textContent: `Test ${primary.label.toLowerCase()} of each seed` }));
    const spreadPlot = make("div", { className: "chart-plot" });
    spread.append(spreadPlot, make("p", { className: "chart-key", innerHTML: '<span class="key-dot"></span> one seed <span class="key-line"></span> mean <span class="key-band"></span> 95% interval' }));
    // training curves
    const curves = make("figure", { className: "chart-card" });
    curves.append(make("figcaption", { className: "chart-title", textContent: `${d.curves.metric_label} during probe training` }));
    const curvePlot = make("div", { className: "chart-plot" });
    const chips = make("div", { className: "seed-chips", role: "group" });
    chips.setAttribute("aria-label", "Highlight a seed");
    for (const c of d.curves.seeds) {
      const b = make("button", { type: "button", className: "seed-chip", textContent: `Seed ${c.seed}` });
      b.dataset.seed = c.seed;
      b.addEventListener("pointerenter", () => setSeed(c.seed));
      b.addEventListener("focus", () => setSeed(c.seed));
      b.addEventListener("pointerleave", () => setSeed(null));
      b.addEventListener("blur", () => setSeed(null));
      chips.append(b);
    }
    curves.append(curvePlot, make("p", { className: "chart-key", innerHTML: '<span class="key-dot"></span> best epoch (the probe kept from each run)' }), chips);
    charts.append(spread, curves);

    // dataset facts
    const f = d.facts, seeds = d.runs.map((r) => r.seed);
    const factsBox = make("div", { className: "details-card" });
    factsBox.append(make("h3", { className: "card-title", textContent: "Dataset and protocol" }));
    const dl = make("dl", { className: "details-facts" });
    for (const [k, v] of [
      ["Classes", `${num(f.classes)}${d.task.metric === "mAP" ? " tags (multi-label)" : ""}`],
      ["Training set", num(f.train)], ["Validation set", num(f.valid)], ["Test set", num(f.test)],
      ["Protocol", `${f.protocol === "evar" ? "EVAR" : f.protocol} linear probe, frozen encoder`],
      ["Seeds", seeds.length > 1 ? `${seeds[0]}–${seeds[seeds.length - 1]} (${seeds.length})` : String(seeds[0])],
    ]) dl.append(make("dt", { textContent: k }), make("dd", { textContent: v }));
    factsBox.append(dl);

    // all metrics
    const metricsBox = make("div", { className: "details-card" });
    metricsBox.append(make("h3", { className: "card-title", textContent: "All metrics (%)" }));
    const mt = make("table", { className: "details-table" });
    mt.innerHTML = '<thead><tr><th scope="col">Metric</th><th scope="col">Test</th><th scope="col">95% CI</th><th scope="col">Validation</th></tr></thead><tbody></tbody>';
    for (const m of d.metrics) {
      const tr = make("tr", { className: m.primary ? "is-primary" : "" });
      const th = make("th", { scope: "row", textContent: m.label });
      if (m.primary) th.append(make("span", { className: "primary-tag", textContent: "reported" }));
      tr.append(th, make("td", { textContent: pm(m.test) }), make("td", { textContent: ci(m.test) }), make("td", { textContent: pm(m.valid) }));
      mt.tBodies[0].append(tr);
    }
    metricsBox.append(mt, make("p", { className: "card-note", textContent: "Mean ± standard deviation across seeds." }));
    side.append(factsBox, metricsBox);
    grid.append(charts, side);
    body.append(grid);

    // per-seed table
    const runsBox = make("div", { className: "details-card details-runs" });
    runsBox.append(make("h3", { className: "card-title", textContent: "Each seed (%)" }));
    const wrap = make("div", { className: "table-wrap" });
    const rt = make("table", { className: "details-table seed-table" });
    const hr = make("tr");
    hr.append(make("th", { scope: "col", textContent: "Seed" }));
    for (const m of d.metrics) hr.append(make("th", { scope: "col", textContent: m.label }));
    hr.append(make("th", { scope: "col", textContent: "Best epoch" }), make("th", { scope: "col", textContent: "Training time" }));
    const thead = make("thead"); thead.append(hr);
    const tb = make("tbody");
    const pv = d.runs.map((r) => r.test[primary.key]);
    const hi = Math.max(...pv), lo = Math.min(...pv);
    for (const r of d.runs) {
      const tr = make("tr");
      tr.dataset.seed = r.seed;
      const th = make("th", { scope: "row", textContent: String(r.seed) });
      const v = r.test[primary.key];
      if (d.runs.length > 1 && v === hi) th.append(make("span", { className: "seed-tag", textContent: "highest" }));
      else if (d.runs.length > 1 && v === lo) th.append(make("span", { className: "seed-tag", textContent: "lowest" }));
      tr.append(th);
      for (const m of d.metrics) tr.append(make("td", { textContent: f2(r.test[m.key]), className: m.primary ? "is-primary" : "" }));
      tr.append(make("td", { textContent: r.best_epoch != null ? `${r.best_epoch}${r.epochs_run ? ` of ${r.epochs_run}` : ""}` : "–" }),
                make("td", { textContent: r.seconds != null ? `${r.seconds.toFixed(1)} s` : "–" }));
      tr.addEventListener("pointerenter", () => setSeed(r.seed));
      tr.addEventListener("pointerleave", () => setSeed(null));
      tb.append(tr);
    }
    rt.append(thead, tb);
    wrap.append(rt);
    runsBox.append(wrap, make("p", { className: "card-note", textContent: "Test split. Best epoch is the epoch with the highest validation score; training stops early when it no longer improves." }));
    body.append(runsBox);

    const draw = () => { drawSpread(spreadPlot, d, primary); drawCurves(curvePlot, d); setSeed(rd.seed); };
    draw();
    rd.redraw = draw;
  }

  // Dot strip: one dot per seed on the reported metric's axis, mean line and 95% band.
  function drawSpread(host, d, primary) {
    const W = Math.max(280, host.clientWidth), H = 116, pad = { l: 14, r: 14, t: 26, b: 34 };
    const vals = d.runs.map((r) => r.test[primary.key]), sm = primary.test;
    let lo = Math.min(...vals, sm.ci_low ?? Infinity), hi = Math.max(...vals, sm.ci_high ?? -Infinity);
    const span = Math.max(hi - lo, 0.2);
    lo -= span * 0.15; hi += span * 0.15;
    const { ticks, step } = niceTicks(lo, hi, W < 420 ? 4 : 6);
    const x = (v) => pad.l + ((v - lo) / (hi - lo)) * (W - pad.l - pad.r), base = H - pad.b;
    const svg = svgEl("svg", { width: W, height: H, class: "chart-svg", role: "img",
      "aria-label": `Test ${primary.label} for ${vals.length} seeds, from ${f2(Math.min(...vals))} to ${f2(Math.max(...vals))}%, mean ${f2(sm.mean)}%. Values are in the table below.` });
    for (const t of ticks) {
      svg.append(svgEl("line", { x1: x(t), x2: x(t), y1: pad.t - 10, y2: base, class: "grid" }));
      const tx = svgEl("text", { x: x(t), y: H - 12, class: "tick", "text-anchor": "middle" });
      tx.textContent = tickText(t, step);
      svg.append(tx);
    }
    svg.append(svgEl("line", { x1: pad.l, x2: W - pad.r, y1: base, y2: base, class: "axis" }));
    if (sm.ci_low != null) svg.append(svgEl("rect", { x: x(sm.ci_low), y: pad.t - 10, width: Math.max(1, x(sm.ci_high) - x(sm.ci_low)), height: base - pad.t + 10, class: "ci-band" }));
    svg.append(svgEl("line", { x1: x(sm.mean), x2: x(sm.mean), y1: pad.t - 14, y2: base, class: "mean-line" }));
    const ml = svgEl("text", { x: x(sm.mean), y: pad.t - 17, class: "chart-label", "text-anchor": x(sm.mean) > W - 70 ? "end" : x(sm.mean) < 70 ? "start" : "middle" });
    ml.textContent = `mean ${f2(sm.mean)}`;
    svg.append(ml);
    // dodge dots that would overlap (identical or very close values) into a second row
    const placed = [];
    const tip = make("div", { className: "chart-tip", hidden: true });
    d.runs.forEach((r) => {
      const cx = x(r.test[primary.key]);
      let row = 0;
      while (placed.some((p) => p.row === row && Math.abs(p.cx - cx) < 12)) row++;
      placed.push({ cx, row });
      const cy = base - 22 - row * 14;
      const g = svgEl("g", { class: "seed-dot", tabindex: 0, role: "img", "aria-label": `Seed ${r.seed}: ${f2(r.test[primary.key])}%` });
      g.dataset.seed = r.seed;
      g.append(svgEl("circle", { cx, cy, r: 12, class: "hit" }), svgEl("circle", { cx, cy, r: 5, class: "dot" }));
      const show = () => {
        setSeed(r.seed);
        tip.textContent = `Seed ${r.seed} · ${f2(r.test[primary.key])}%`;
        tip.hidden = false;
        tip.style.left = `${clamp(cx, 50, W - 50)}px`; tip.style.top = `${cy - 14}px`;
      };
      const hide = () => { setSeed(null); tip.hidden = true; };
      g.addEventListener("pointerenter", show); g.addEventListener("focus", show);
      g.addEventListener("pointerleave", hide); g.addEventListener("blur", hide);
      svg.append(g);
    });
    host.replaceChildren(svg, tip);
  }

  // Validation score per epoch, one line per seed, dot at each seed's best epoch; crosshair readout.
  function drawCurves(host, d) {
    const seeds = d.curves.seeds.filter((s) => s.points.length);
    const W = Math.max(280, host.clientWidth), H = 230, pad = { l: 40, r: 14, t: 12, b: 34 };
    if (!seeds.length) { host.replaceChildren(make("p", { className: "card-note", textContent: "No training history was saved for this task." })); return; }
    const all = seeds.flatMap((s) => s.points);
    const maxE = Math.max(...all.map((p) => p[0]));
    const ys = all.map((p) => p[1]);
    const yr = niceTicks(Math.min(...ys), Math.max(...ys), 4);
    const y0 = Math.floor(Math.min(...ys) / yr.step) * yr.step, y1 = Math.ceil(Math.max(...ys) / yr.step) * yr.step;
    const x = (e) => pad.l + ((e - 1) / Math.max(1, maxE - 1)) * (W - pad.l - pad.r);
    const y = (v) => H - pad.b - ((v - y0) / (y1 - y0 || 1)) * (H - pad.t - pad.b);
    const svg = svgEl("svg", { width: W, height: H, class: "chart-svg", role: "img",
      "aria-label": `${d.curves.metric_label} against epoch for ${seeds.length} seeds, up to ${maxE} epochs. Best epochs and scores are in the table below.` });
    for (const t of niceTicks(y0, y1, 4).ticks) {
      svg.append(svgEl("line", { x1: pad.l, x2: W - pad.r, y1: y(t), y2: y(t), class: "grid" }));
      const tx = svgEl("text", { x: pad.l - 8, y: y(t) + 4, class: "tick", "text-anchor": "end" });
      tx.textContent = tickText(t, yr.step);
      svg.append(tx);
    }
    const xt = niceTicks(1, maxE, W < 420 ? 4 : 6);
    for (const t of [1, ...xt.ticks.filter((t) => t > 1)]) {
      const tx = svgEl("text", { x: x(t), y: H - 14, class: "tick", "text-anchor": "middle" });
      tx.textContent = String(Math.round(t));
      svg.append(tx);
    }
    svg.append(svgEl("line", { x1: pad.l, x2: W - pad.r, y1: H - pad.b, y2: H - pad.b, class: "axis" }));
    const xl = svgEl("text", { x: W - pad.r, y: H - 1, class: "tick", "text-anchor": "end" });
    xl.textContent = "epoch";
    svg.append(xl);
    const lines = svgEl("g"), marks = svgEl("g");
    for (const s of seeds) {
      const dpath = s.points.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
      const path = svgEl("path", { d: dpath, class: "curve-line" });
      path.dataset.seed = s.seed;
      lines.append(path);
      const best = s.points.find((p) => p[0] === s.best_epoch);
      if (best) {
        const c = svgEl("circle", { cx: x(best[0]), cy: y(best[1]), r: 4.5, class: "best-dot" });
        c.dataset.seed = s.seed;
        marks.append(c);
      }
    }
    const cross = svgEl("line", { y1: pad.t, y2: H - pad.b, class: "crosshair", visibility: "hidden" });
    svg.append(lines, cross, marks);
    const hit = svgEl("rect", { x: pad.l, y: pad.t, width: W - pad.l - pad.r, height: H - pad.t - pad.b, class: "hit-area" });
    svg.append(hit);
    const tip = make("div", { className: "chart-tip", hidden: true });
    hit.addEventListener("pointermove", (e) => {
      const rect = svg.getBoundingClientRect(), px = e.clientX - rect.left, py = e.clientY - rect.top;
      const epoch = clamp(Math.round(1 + ((px - pad.l) / (W - pad.l - pad.r)) * (maxE - 1)), 1, maxE);
      let best = null;
      for (const s of seeds) {
        const p = s.points.find((q) => q[0] === epoch) || s.points[s.points.length - 1];
        const dist = Math.abs(y(p[1]) - py) + (p[0] === epoch ? 0 : 1e6);    // seeds that stopped earlier lose
        if (!best || dist < best.dist) best = { s, p, dist };
      }
      setSeed(best.s.seed);
      cross.setAttribute("x1", x(epoch)); cross.setAttribute("x2", x(epoch)); cross.setAttribute("visibility", "visible");
      tip.textContent = `Seed ${best.s.seed} · epoch ${best.p[0]} · ${best.p[1].toFixed(1)}%${best.p[0] === best.s.best_epoch ? " (best)" : ""}`;
      tip.hidden = false;
      tip.style.left = `${clamp(x(best.p[0]), 90, W - 90)}px`; tip.style.top = `${y(best.p[1]) - 14}px`;
    });
    hit.addEventListener("pointerleave", () => { setSeed(null); cross.setAttribute("visibility", "hidden"); tip.hidden = true; });
    host.replaceChildren(svg, tip);
  }

  let detailsResize = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(detailsResize);
    detailsResize = requestAnimationFrame(() => { if (rd.data && !$("#details").hidden && rd.redraw) rd.redraw(); });
  }).observe($("#details-body"));

  // ---------- choices ----------
  function buildChoices() {
    el.taskGrid.innerHTML = "";
    for (const t of api.tasks) {
      const input = make("input", { type: "radio", name: "task", value: t.code, id: `task-${t.code}`, className: "sr-input", checked: t.code === state.task });
      const label = make("label", { className: "task-card", htmlFor: input.id });
      label.innerHTML = '<span class="task-name"></span><span class="task-detail"></span><span class="task-badge"></span><span class="task-check" aria-hidden="true">' + CHECK_SVG + "</span>";
      label.querySelector(".task-name").textContent = t.name;
      label.querySelector(".task-detail").textContent = `${t.dataset}, ${t.size}`;
      el.taskGrid.append(input, label);
    }
    el.modelList.innerHTML = "";
    for (const m of api.models) {
      const label = make("label", { className: "model-option" });
      label.innerHTML = '<input type="radio" name="model"><span><span class="model-name"></span><span class="model-detail"></span></span>';
      const input = label.querySelector("input");
      Object.assign(input, { value: m.code, id: `model-${m.code}`, checked: m.code === state.model });
      label.htmlFor = input.id;
      label.querySelector(".model-name").textContent = m.name;
      label.querySelector(".model-detail").textContent = m.loaded ? m.detail : `${m.detail} · ${m.reason}`;
      el.modelList.append(label);
    }
    updateBadges();
  }

  function updateBadges() {
    for (const t of api.tasks) {
      const badge = $(`label[for="task-${t.code}"] .task-badge`);
      const ready = t.ready[state.model];
      badge.textContent = ready && !ready.ready && model(state.model)?.loaded ? "No classifier yet" : "";
    }
  }

  function buildSamples() {
    const list = $("#sample-list");
    list.innerHTML = "";
    for (const s of api.samples) {
      const b = make("button", { type: "button", className: "sample-button", textContent: s.title });
      b.addEventListener("click", () => loadSample(s));
      list.append(b);
    }
    $("#samples").hidden = api.samples.length === 0;
  }

  async function loadSample(s) {
    try {
      const blob = await (await fetch(s.url)).blob();
      await acceptFile(new File([blob], s.filename, { type: blob.type || "audio/mpeg" }), s);
    } catch {
      showError("The sample clip could not be loaded.");
    }
  }

  function buildSteps() {
    el.steps.innerHTML = "";
    STEPS.forEach((s, i) => {
      const li = make("li");
      li.dataset.state = "waiting";
      li.innerHTML = `<button type="button" class="step-button" aria-expanded="false" aria-controls="step-detail"><span class="step-dot"><span>${i + 1}</span>${CHECK_SVG}</span><span><span class="step-name"></span><span class="step-time"></span></span></button>`;
      li.querySelector(".step-button").dataset.step = s.id;
      li.querySelector(".step-name").textContent = s.name;
      el.steps.append(li);
    });
  }

  // ---------- file input ----------
  function sniffFormat(bytes) {
    const txt = (o, n) => String.fromCharCode(...bytes.slice(o, o + n));
    if (txt(0, 4) === "RIFF" && txt(8, 4) === "WAVE") {
      for (let o = 12; o + 8 < bytes.length;) {
        const size = bytes[o + 4] | (bytes[o + 5] << 8) | (bytes[o + 6] << 16) | (bytes[o + 7] << 24);
        if (txt(o, 4) === "fmt ") {
          return { kind: "WAV", offset: o, channels: bytes[o + 10] | (bytes[o + 11] << 8),
                   rate: (bytes[o + 12] | (bytes[o + 13] << 8) | (bytes[o + 14] << 16) | (bytes[o + 15] << 24)) >>> 0 };
        }
        o += 8 + size + (size & 1);
      }
      return { kind: "WAV" };
    }
    let o = 0;
    if (txt(0, 3) === "ID3") o = 10 + ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9]);
    for (; o + 4 < bytes.length; o++) {
      if (bytes[o] === 0xff && (bytes[o + 1] & 0xe0) === 0xe0) {
        const version = (bytes[o + 1] >> 3) & 3, rateIdx = (bytes[o + 2] >> 2) & 3;
        const table = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }[version];
        if (!table || rateIdx === 3) continue;
        return { kind: "MP3", offset: o, id3: txt(0, 3) === "ID3", rate: table[rateIdx], channels: ((bytes[o + 3] >> 6) & 3) === 3 ? 1 : 2 };
      }
    }
    return { kind: "MP3" };
  }

  // Checks and previews the file in the browser; the server repeats every check before running the model.
  async function acceptFile(file, sample = null) {
    if (!file || state.running) return;
    el.error.textContent = ""; el.note.textContent = "";
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!["wav", "mp3"].includes(ext)) return showError("Unsupported file format. Please use WAV or MP3.");
    if (file.size > MAX_BYTES) return showError("File too large (maximum 10 MB).");
    let buffer, format, mel, mono, head, frame = null;
    try {
      const bytes = await file.arrayBuffer();
      const view = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1 << 16));
      format = sniffFormat(view);
      head = Array.from(view.slice(0, 12));                      // copied now: decoding detaches the buffer
      if (format.kind === "MP3" && format.offset != null) frame = { offset: format.offset, bytes: Array.from(view.slice(format.offset, format.offset + 4)) };
      buffer = await DSP.decode(bytes);
      mono = await DSP.toMono16k(buffer, WINDOW_SECONDS, 0, Math.min(WINDOW_SECONDS, buffer.duration));
      mel = DSP.logMel(mono);
    } catch {
      return showError("The file could not be read.");
    }
    if (state.clip) URL.revokeObjectURL(state.clip.url);
    state.clip = {
      file, sample, name: file.name, ext: format.kind || ext.toUpperCase(), bytes: file.size, duration: buffer.duration, buffer,
      channels: format.channels || buffer.numberOfChannels, rate: format.rate || buffer.sampleRate,
      mel, melImage: DSP.melImage(mel), url: URL.createObjectURL(file),
      mono, head, frame, fileExt: ext, cache: {},
      sel: { start: 0, length: Math.min(WINDOW_SECONDS, buffer.duration) },   // default: the first 6.08 s
    };
    selToken++; clearTimeout(selTimer); selTimer = 0;
    showFileCard();
    resetRun();
  }

  function showFileCard() {
    const c = state.clip;
    el.dropzone.hidden = true;
    el.fileCard.hidden = false;
    $("#file-name").textContent = c.name;
    $("#file-meta").textContent = `${c.ext}, ${fmtSize(c.bytes)}, ${fmtTime(c.duration)}, ${(c.rate / 1000).toFixed(1)} kHz ${c.channels > 1 ? "stereo" : "mono"}`;
    const credit = c.sample?.attribution;
    $("#credit").hidden = !credit;
    $("#credit").textContent = credit || "";
    el.player.src = c.url;
    $("#time-total").textContent = fmtTime(c.duration);
    $("#time-now").textContent = "0:00";
    el.seek.value = 0;
    el.play.dataset.playing = "false";
    el.play.setAttribute("aria-label", "Play");
    syncSelectionUI();
    requestAnimationFrame(() => { drawFileWave(); movePlayhead(0); });
  }

  function drawFileWave() {
    const c = state.clip;
    if (!c) return;
    drawWave(el.wave, c.buffer, { colourA: "#6E1D1D", colourB: "#CDBFBA", range: [c.sel.start / c.duration, selEnd() / c.duration] });
    $("#sel-box").classList.toggle("is-narrow", (c.sel.length / c.duration) * el.wave.clientWidth < 34);
  }

  // ---------- analysed window: which part of the clip the model gets ----------
  const selEnd = () => state.clip.sel.start + state.clip.sel.length;
  const maxWindow = () => Math.min(WINDOW_SECONDS, state.clip.duration);
  const listenMode = () => el.form.querySelector('input[name="listen"]:checked')?.value || "all";
  let selTimer = 0, selToken = 0;

  // Moves/resizes the window (clamped to the clip, 1–6.08 s). The browser's own spectrogram follows after a
  // short pause; a result already on screen is cleared, because it belongs to the old window.
  function setSelection(start, length) {
    const c = state.clip;
    if (!c || state.running) return;
    const maxL = maxWindow();
    length = clamp(length, Math.min(MIN_WINDOW, maxL), maxL);
    start = clamp(start, 0, Math.max(0, c.duration - length));
    if (Math.abs(start - c.sel.start) < 1e-4 && Math.abs(length - c.sel.length) < 1e-4) return;
    c.sel = { start, length };
    syncSelectionUI();
    drawFileWave();
    keepPlaybackInside();
    if (state.response || !el.output.hidden) resetRun();
    clearTimeout(selTimer);
    selTimer = setTimeout(recomputeSelection, 120);
  }

  async function recomputeSelection() {
    clearTimeout(selTimer); selTimer = 0;
    const c = state.clip, token = ++selToken;
    if (!c) return;
    const { start, length } = c.sel;
    const mono = await DSP.toMono16k(c.buffer, WINDOW_SECONDS, start, length);
    if (token !== selToken || c !== state.clip) return;
    const mel = DSP.logMel(mono);
    Object.assign(c, { mono, mel, melImage: DSP.melImage(mel), cache: {} });
    refreshDetail(true);
  }

  // Run with what is on screen: finish a pending spectrogram update first.
  const flushSelection = () => (selTimer ? recomputeSelection() : Promise.resolve());

  function syncSelectionUI() {
    const c = state.clip;
    if (!c) return;
    const { start, length } = c.sel, box = $("#sel-box"), maxL = maxWindow(), pad = WINDOW_SECONDS - length;
    box.style.left = `${(start / c.duration) * 100}%`;
    box.style.width = `${(length / c.duration) * 100}%`;
    box.setAttribute("aria-valuemax", Math.max(0, c.duration - length).toFixed(2));
    box.setAttribute("aria-valuenow", start.toFixed(2));
    box.setAttribute("aria-valuetext", `Starts at ${fmtClock(start)}, ${length.toFixed(2)} s long`);
    $("#sel-readout").textContent = `Analysing ${fmtClock(start)} – ${fmtClock(start + length)}` +
      (pad > 0.005 ? ` (${length.toFixed(2)} s, padded with ${pad.toFixed(2)} s of silence)` : ` (${length.toFixed(2)} s)`);
    const slider = $("#sel-length");
    slider.min = Math.min(MIN_WINDOW, maxL).toFixed(2);
    slider.max = maxL.toFixed(2);
    slider.value = length.toFixed(2);
    $("#sel-length-value").textContent = `${length.toFixed(2)} s`;
    const reset = $("#sel-reset");
    reset.textContent = c.duration > WINDOW_SECONDS ? "Reset to the first 6.08 s" : "Reset to the whole clip";
    reset.hidden = start < 1e-4 && Math.abs(length - maxL) < 1e-4;
  }

  // In "Selection" mode playback stays inside the window.
  function keepPlaybackInside() {
    const c = state.clip;
    if (!c || listenMode() !== "selection") return;
    const t = el.player.currentTime;
    if (t < c.sel.start || t >= selEnd() - 0.02) { el.player.currentTime = c.sel.start; movePlayhead(c.sel.start); }
  }

  function bindSelection() {
    const box = $("#sel-box");
    let drag = null;
    box.addEventListener("pointerdown", (e) => {
      const c = state.clip;
      if (!c || state.running || e.button > 0) return;
      e.preventDefault(); e.stopPropagation();
      drag = { edge: e.target.dataset.edge || null, x0: e.clientX, start: c.sel.start, length: c.sel.length, perPx: c.duration / el.wave.clientWidth };
      box.setPointerCapture(e.pointerId);
      box.classList.add("is-dragging");
      box.focus({ preventScroll: true });
    });
    box.addEventListener("pointermove", (e) => {
      if (!drag || !state.clip) return;
      const dt = (e.clientX - drag.x0) * drag.perPx, c = state.clip, end = drag.start + drag.length;
      if (!drag.edge) setSelection(drag.start + dt, drag.length);
      else if (drag.edge === "end") setSelection(drag.start, Math.min(drag.length + dt, c.duration - drag.start));
      else {
        const s0 = clamp(drag.start + dt, Math.max(0, end - maxWindow()), end - Math.min(MIN_WINDOW, maxWindow()));
        setSelection(s0, end - s0);
      }
    });
    const stop = () => { drag = null; box.classList.remove("is-dragging"); };
    box.addEventListener("pointerup", stop);
    box.addEventListener("pointercancel", stop);
    box.addEventListener("keydown", (e) => {
      const c = state.clip;
      if (!c || state.running) return;
      const step = e.shiftKey ? 1 : 0.1;
      const to = { ArrowLeft: c.sel.start - step, ArrowDown: c.sel.start - step, ArrowRight: c.sel.start + step, ArrowUp: c.sel.start + step,
                   PageDown: c.sel.start - 5, PageUp: c.sel.start + 5, Home: 0, End: c.duration }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      setSelection(to, c.sel.length);
    });
    $("#sel-length").addEventListener("input", (e) => { if (state.clip) setSelection(state.clip.sel.start, Number(e.target.value)); });
    $("#sel-reset").addEventListener("click", () => { if (state.clip) setSelection(0, maxWindow()); });
    el.form.querySelectorAll('input[name="listen"]').forEach((r) => r.addEventListener("change", keepPlaybackInside));
  }

  function movePlayhead(t) {
    const c = state.clip;
    if (!c) return;
    el.playhead.style.transform = `translateX(${(t / c.duration) * el.wave.clientWidth - 1}px)`;
    el.seek.value = Math.round((t / c.duration) * 1000);
    el.seek.setAttribute("aria-valuetext", `${fmtTime(t)} of ${fmtTime(c.duration)}`);
    $("#time-now").textContent = fmtTime(t);
  }

  function bindPlayer() {
    let raf = 0;
    const tick = () => {
      const c = state.clip;
      if (c && listenMode() === "selection" && el.player.currentTime >= selEnd() - 0.01) {
        el.player.pause();
        el.player.currentTime = c.sel.start;
        movePlayhead(c.sel.start);
        return;
      }
      movePlayhead(el.player.currentTime);
      raf = requestAnimationFrame(tick);
    };
    el.play.addEventListener("click", () => {
      if (!el.player.paused) return el.player.pause();
      keepPlaybackInside();
      el.player.play();
    });
    el.player.addEventListener("play", () => { el.play.dataset.playing = "true"; el.play.setAttribute("aria-label", "Pause"); raf = requestAnimationFrame(tick); });
    el.player.addEventListener("pause", () => {
      el.play.dataset.playing = "false"; el.play.setAttribute("aria-label", "Play"); cancelAnimationFrame(raf);
      movePlayhead(el.player.currentTime);
    });
    el.player.addEventListener("ended", () => movePlayhead(listenMode() === "selection" && state.clip ? state.clip.sel.start : 0));
    el.seek.addEventListener("input", () => {
      if (!state.clip) return;
      el.player.currentTime = (el.seek.value / 1000) * state.clip.duration;
      movePlayhead(el.player.currentTime);
    });
  }

  function bindDrop() {
    for (const type of ["dragover", "drop"]) window.addEventListener(type, (e) => e.preventDefault());
    el.dropzone.addEventListener("dragenter", () => el.dropzone.classList.add("is-over"));
    el.dropzone.addEventListener("dragover", () => el.dropzone.classList.add("is-over"));
    el.dropzone.addEventListener("dragleave", (e) => { if (!el.dropzone.contains(e.relatedTarget)) el.dropzone.classList.remove("is-over"); });
    el.dropzone.addEventListener("drop", (e) => { el.dropzone.classList.remove("is-over"); acceptFile(e.dataTransfer.files[0]); });
    el.fileInput.addEventListener("change", () => { acceptFile(el.fileInput.files[0]); el.fileInput.value = ""; });
    $("#replace-file").addEventListener("click", () => el.fileInput.click());
  }

  // ---------- pipeline scenes ----------
  const primary = () => state.response?.results?.[0];

  const scenes = {
    async check(dur, id) {
      const c = state.clip;
      $("#token-name").textContent = c.name;
      $("#token-meta").textContent = `${c.ext}, ${fmtSize(c.bytes)}`;
      const list = $("#checks");
      list.innerHTML = "";
      for (const text of [`${c.ext} file`, `${fmtSize(c.bytes)}, under 10 MB`, "Decodes without errors"]) {
        const li = make("li");
        li.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11"/><path d="M7 12.5l3.2 3.2L17 9"/></svg><span></span>';
        li.querySelector("span").textContent = text;
        list.append(li);
      }
      el.stage.dataset.scene = "check";
      [...list.children].forEach((li, i) =>
        animate(li, [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 260, delay: ms(180 + i * 200), easing: EASE_OUT }));
      await sleep(dur, id);
    },

    async decode(dur, id) {
      const c = state.clip, stereo = c.buffer.numberOfChannels > 1 && c.channels > 1;
      $("#rate-from").textContent = `${(c.rate / 1000).toFixed(1)} kHz ${stereo ? "stereo" : "mono"}`;
      const left = $(".lane-left"), right = $(".lane-right"), mono = $(".lane-mono");
      left.querySelector(".lane-label").textContent = stereo ? "Left" : "Mono";
      right.hidden = !stereo;
      for (const lane of [left, right, mono]) lane.getAnimations().forEach((a) => a.cancel());
      el.stage.dataset.scene = "decode";
      drawWave($("#lane-left"), c.buffer, { channel: 0, colourA: "#B08A82" });
      if (stereo) drawWave($("#lane-right"), c.buffer, { channel: 1, colourA: "#B08A82" });
      drawWave($("#lane-mono"), c.buffer, { colourA: "#6E1D1D" });
      const t0 = ms(520), move = ms(700);
      animate(left, [{ transform: "none", opacity: 1 }, { transform: "translateY(54px)", opacity: 0 }], { duration: move, delay: t0, easing: EASE_IN_OUT });
      if (stereo) animate(right, [{ transform: "none", opacity: 1 }, { transform: "translateY(-54px)", opacity: 0 }], { duration: move, delay: t0, easing: EASE_IN_OUT });
      animate(mono, [{ opacity: 0 }, { opacity: 1 }], { duration: ms(420), delay: t0 + move * 0.55, easing: EASE_OUT });
      await sleep(dur, id);
    },

    async window(dur, id) {
      const c = state.clip, { start, length } = c.sel, a = start / c.duration, b = Math.min(1, (start + length) / c.duration);
      const full = $("#window-full"), detail = $("#window-detail"), box = $("#window-box");
      for (const n of [full, detail, box]) n.getAnimations().forEach((x) => x.cancel());
      const span = `${fmtClock(start)} – ${fmtClock(start + length)}`;
      $("#window-caption").textContent = length < WINDOW_SECONDS - 0.005
        ? `Pads the ${length.toFixed(2)}-s window (${span}) to 6.08 s`
        : start < 1e-4 ? `Keeps the first 6.08 s of ${fmtTime(c.duration)}` : `Keeps ${span} of ${fmtTime(c.duration)}`;
      el.stage.dataset.scene = "window";
      drawWave(full, c.buffer, { colourA: "#6E1D1D", colourB: "#CDBFBA", range: [a, b], bar: 2, gap: 1 });
      drawWave(detail, c.buffer, { seconds: WINDOW_SECONDS, offset: start, keep: length, colourA: "#6E1D1D", bar: 3, gap: 1 });
      const narrow = `inset(0 ${(1 - b) * 100}% 0 ${a * 100}% round 6px)`;
      animate(box, [{ clipPath: `inset(0 ${(1 - a) * 100}% 0 ${a * 100}% round 6px)` }, { clipPath: narrow }], { duration: ms(380), delay: ms(250), easing: EASE_OUT });
      const t1 = ms(900), grow = ms(760);
      animate(box, [{ clipPath: narrow, opacity: 1 }, { clipPath: "inset(0 0 0 0 round 6px)", opacity: 1 }, { clipPath: "inset(0 0 0 0 round 6px)", opacity: 0 }],
              { duration: grow * 1.35, delay: t1, easing: EASE_IN_OUT, composite: "replace" });
      animate(full, [{ opacity: 1 }, { opacity: 0 }], { duration: grow * 0.6, delay: t1 + grow * 0.2, easing: EASE_OUT });
      animate(detail, [{ opacity: 0 }, { opacity: 1 }], { duration: grow * 0.7, delay: t1 + grow * 0.35, easing: EASE_OUT });
      await sleep(dur, id);
    },

    async logmel(dur, id) {
      const c = state.clip, canvas = $("#mel-canvas"), scan = $("#scan-line"), frame = $("#mel-frame"), grid = $("#patch-grid");
      for (const n of [canvas, scan, frame, grid]) n.getAnimations().forEach((a) => a.cancel());
      $("#mel-caption").textContent = "608 frames of 10 ms";
      el.stage.dataset.scene = "mel";
      const { ctx, w, h } = fitCanvas(canvas);
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(c.melImage, 0, 0, w, h);
      const draw = dur * 0.78;
      animate(canvas, [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: draw, delay: ms(120), easing: "linear" });
      animate(scan, [{ transform: "translateX(0)", opacity: 1 }, { transform: `translateX(${canvas.clientWidth - 2}px)`, opacity: 1 }], { duration: draw, delay: ms(120), easing: "linear" });
      await sleep(draw + ms(140), id);
      animate(scan, [{ opacity: 1 }, { opacity: 0 }], { duration: 200, easing: EASE_OUT });
      await sleep(Math.max(0, dur - draw - ms(140)), id);
    },

    async encoder(dur, id) {
      const grid = $("#patch-grid"), frame = $("#mel-frame");
      if (!grid.children.length) for (let i = 0; i < 190; i++) grid.append(make("span"));
      $("#mel-caption").textContent = "Cut into 190 patches of 16 × 16";
      animate(grid, [{ opacity: 0 }, { opacity: 1 }], { duration: ms(300), easing: EASE_OUT });
      const cells = [...grid.children], sweep = dur * 0.42, perCol = sweep / 38;
      cells.forEach((cell, i) => {
        animate(cell, [{ backgroundColor: "rgb(255 255 255 / 0)" }, { backgroundColor: "rgb(255 255 255 / 0.55)" }, { backgroundColor: "rgb(255 255 255 / 0.12)" }],
                { duration: ms(420), delay: ms(350) + (i % 38) * perCol, easing: "ease" });
      });
      await sleep(ms(350) + sweep + ms(250), id);
      await waitForResponse(id);                          // the embedding below is the model's real output
      if (!primary()?.embedding) return;
      drawEmbedding(primary().embedding);
      $("#embed-caption").textContent = "The model’s clip embedding: 3,840 values";
      $("#probe-row").getAnimations().forEach((a) => a.cancel());
      $("#probe-row").style.opacity = "0";
      animate(frame, [{ transform: "none", opacity: 1 }, { transform: "scaleY(0.2)", opacity: 0 }], { duration: ms(480), easing: EASE_IN_OUT });
      await sleep(ms(300), id);
      el.stage.dataset.scene = "embed";
      animate($("#embed-canvas"), [{ opacity: 0, transform: "scaleY(2.2)" }, { opacity: 1, transform: "none" }], { duration: ms(520), easing: EASE_OUT });
      await sleep(Math.max(0, dur - ms(350) - sweep - ms(550)), id);
    },

    async probe(dur, id) {
      const r = primary(), t = task(state.task);
      if (!r || r.status !== "ok") {
        $("#embed-caption").textContent = r?.status === "no_probe" ? "No trained classifier for this task yet" : "";
        await sleep(ms(600), id);
        return;
      }
      $("#probe-sub").textContent = `${t.name}, ${r.scores.length} ${t.multi_label ? "tag" : "class"} scores`;
      $("#embed-caption").textContent = `Scores for all ${r.scores.length} ${t.multi_label ? "tags" : "classes"}`;
      drawProbeScores(r.scores);
      const row = $("#probe-row"), canvas = $("#probe-canvas");
      row.style.opacity = "";
      animate(row, [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: ms(360), easing: EASE_OUT });
      animate(canvas, [{ clipPath: "inset(100% 0 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: ms(520), delay: ms(260), easing: EASE_OUT });
      await sleep(dur, id);
    },
  };

  async function waitForResponse(id) {
    if (state.response || state.responseError) return;
    setStatus("Waiting for the model<small>The server is running the encoder</small>");
    await state.pending;
    if (id !== state.runId) throw new Error("cancelled");
  }

  const embeddingBytes = (b64) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

  function drawEmbedding(b64, canvas = $("#embed-canvas")) {
    const bytes = embeddingBytes(b64);
    const { ctx, w, h } = fitCanvas(canvas);
    const img = make("canvas", { width: bytes.length, height: 1 });
    const ictx = img.getContext("2d"), data = ictx.createImageData(bytes.length, 1);
    bytes.forEach((v, i) => data.data.set([...DSP.colour(0.08 + 0.84 * (v / 255)), 255], i * 4));
    ictx.putImageData(data, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, w, h);
  }

  function drawProbeScores(values) {
    const { ctx, w, h, dpr } = fitCanvas($("#probe-canvas"));
    const max = Math.max(...values, 1e-6), best = values.indexOf(Math.max(...values));
    const gap = Math.max(1, Math.round(dpr)), bw = (w - gap * (values.length - 1)) / values.length;
    values.forEach((v, i) => {
      const bh = Math.max(2 * dpr, (v / max) * (h - 4 * dpr));
      ctx.fillStyle = i === best ? "#6E1D1D" : "#B08A82";
      ctx.beginPath();
      ctx.roundRect(i * (bw + gap), h - bh, Math.max(1, bw), bh, [Math.min(4 * dpr, bw / 2), Math.min(4 * dpr, bw / 2), 0, 0]);
      ctx.fill();
    });
  }

  // ---------- output ----------
  function barRow(label, value, isTop, extraCells = [], highlight = false) {
    const tr = make("tr");
    const th = make("th", { scope: "row", textContent: label });
    if (highlight) { th.classList.add("only-one"); th.title = "Predicted by only one model"; }
    tr.append(th);
    for (const text of extraCells) tr.append(make("td", { className: "cell-text", textContent: text }));
    const td = make("td");
    td.innerHTML = '<div class="bar-line"><div class="bar-track"><div class="bar"></div></div><span class="bar-value"></span></div>';
    const bar = td.querySelector(".bar");
    bar.style.width = `${Math.max(0.5, value * 100)}%`;
    bar.classList.toggle("is-top", isTop);
    td.querySelector(".bar-value").textContent = pct(value);
    tr.append(td);
    return tr;
  }

  function bars(caption, headers) {
    const t = make("table", { className: "bars" });
    t.innerHTML = '<caption class="visually-hidden"></caption><thead class="visually-hidden"><tr></tr></thead><tbody></tbody>';
    t.querySelector("caption").textContent = caption;
    for (const h of headers) t.querySelector("thead tr").append(make("th", { scope: "col", textContent: h }));
    return t;
  }

  const predicted = (r, t) => (r.status !== "ok" ? [] : t.multi_label ? r.above_threshold : [r.top[0].label]);
  const pitchCells = (label) => (/^\d+$/.test(label) ? [noteName(+label), `MIDI ${label}`, `${midiHz(+label).toFixed(1)} Hz`] : [label]);

  const withThreshold = (row, thr) => {
    const line = make("div", { className: "threshold" });
    line.style.left = `${thr * 100}%`;
    row.querySelector(".bar-track").append(line);
    return row;
  };
  const noun = (t, n) => (t.multi_label ? (n === 1 ? "tag" : "tags") : n === 1 ? "class" : "classes");

  // Every score of one model, ranked, with a search box. Rows are built once and filtered by hiding.
  let searchId = 0;
  function scoreSearch(r, t) {
    const n = r.scores.length, id = `score-search-${++searchId}`;
    const details = make("details", { className: "score-search" });
    details.append(make("summary", { textContent: `Search all ${n} ${noun(t, n)}` }));
    const field = make("div", { className: "score-search-field" });
    field.append(make("label", { htmlFor: id, textContent: t.code === "pitch" ? "Note or MIDI number" : `Find a ${noun(t, 1)}` }));
    const input = make("input", { type: "search", id, autocomplete: "off", spellcheck: false,
                                  placeholder: t.code === "pitch" ? "e.g. C4, A#, 60" : "Type to filter" });
    const count = make("p", { className: "score-search-count" });
    count.setAttribute("aria-live", "polite");
    field.append(input, count);

    const order = r.scores.map((p, i) => [p, i]).sort((a, b) => b[0] - a[0]);
    const tbl = bars(`All ${n} ${noun(t, n)}, highest first`, ["Rank", ...(t.code === "pitch" ? ["Note", "MIDI number", "Frequency"] : [t.name]), "Probability"]);
    const rows = order.map(([p, i], k) => {
      const label = r.labels[i], cells = t.code === "pitch" ? pitchCells(label) : [label];
      const row = barRow(`#${k + 1}`, p, t.multi_label ? p >= r.thresholds[i] : k === 0, cells);
      if (t.multi_label) withThreshold(row, r.thresholds[i]);
      tbl.tBodies[0].append(row);
      return { row, text: cells.join(" ").toLowerCase() };
    });
    const empty = make("p", { className: "score-search-empty", hidden: true });
    const scroll = make("div", { className: "score-search-list" });
    scroll.append(tbl, empty);

    const filter = () => {
      const q = input.value.trim().toLowerCase();
      let shown = 0;
      for (const { row, text } of rows) {
        const hit = !q || text.includes(q);
        row.hidden = !hit;
        shown += hit;
      }
      count.textContent = q ? `Showing ${shown} of ${n}` : `All ${n}, highest first`;
      empty.hidden = shown > 0;
      empty.textContent = `No ${noun(t, 1)} matches “${input.value.trim()}”`;
    };
    input.addEventListener("input", filter);
    details.addEventListener("toggle", () => { if (details.open) input.focus(); });
    filter();
    details.append(field, scroll);
    return details;
  }

  function resultBlock(r, t, others) {
    const box = make("div", { className: "result-block" });
    if (others) box.append(make("h3", { textContent: r.display_name }));
    if (r.status !== "ok") {
      box.append(make("p", { className: "notice", textContent: r.message }));
      return box;
    }
    const otherSet = new Set(others ? predicted(others, t) : []);
    const only = (label) => others && others.status === "ok" && predicted(r, t).includes(label) && !otherSet.has(label);
    const k = r.top.length;
    let tbl;
    if (t.multi_label) {
      box.append(make("p", { className: "output-sub", textContent: "Tags above their threshold" }));
      const chips = make("ul", { className: "chips" });
      for (const tag of r.above_threshold) chips.append(make("li", { textContent: tag, className: only(tag) ? "only-one" : "" }));
      if (!r.above_threshold.length) chips.append(make("li", { className: "chip-empty", textContent: "None above their threshold" }));
      box.append(chips, make("p", { className: "output-sub", textContent: `Top ${k} tag scores; the dashed line marks each tag’s own threshold` }));
      tbl = bars(`Top ${k} tag scores`, ["Tag", "Probability"]);
      r.top.forEach(({ label, index, probability }) =>
        tbl.tBodies[0].append(withThreshold(barRow(label, probability, probability >= r.thresholds[index], [], only(label)), r.thresholds[index])));
    } else if (t.code === "pitch") {
      tbl = bars(`Top ${k} pitches`, ["Note", "MIDI number", "Frequency", "Probability"]);
      r.top.forEach(({ label, probability }, i) => {
        const [first, ...rest] = pitchCells(label);
        tbl.tBodies[0].append(barRow(first, probability, i === 0, rest, only(label)));
      });
    } else {
      tbl = bars(`Top ${k} ${t.name.toLowerCase()} predictions`, [t.name, "Probability"]);
      r.top.forEach(({ label, probability }, i) => tbl.tBodies[0].append(barRow(label, probability, i === 0, [], only(label))));
    }
    tbl.classList.add("top-bars");
    box.append(tbl, scoreSearch(r, t));
    return box;
  }

  function renderOutput() {
    const resp = state.response, t = task(state.task), [a, b] = resp.results;
    const main = $("#output-main");
    main.innerHTML = "";
    const k = Math.max(0, ...resp.results.map((r) => r.top?.length || 0));
    const titles = { genre: `Top ${k} genres`, tagging: "Tagging", instrument: `Top ${k} instrument families`, pitch: `Top ${k} pitches` };
    main.append(make("h3", { className: "output-title", textContent: `${(k && titles[t.code]) || t.name} (${t.dataset} labels)` }));
    if (b) {
      const grid = make("div", { className: "compare-grid" });
      grid.append(resultBlock(a, t, b), resultBlock(b, t, a));
      main.append(grid);
      if (a.status === "ok" && b.status === "ok") main.append(make("p", { className: "output-note", textContent: "Labels predicted by only one model are shown in bold." }));
    } else {
      main.append(resultBlock(a, t, null));
    }
    if (t.note && a.status === "ok") main.append(make("p", { className: "output-note", textContent: t.note }));

    const meta = $("#output-meta");
    meta.innerHTML = "";
    const inp = resp.input;
    const rows = [
      ["Input", inp.name],
      ["Analyzed", `${fmtClock(inp.start_s ?? 0)} – ${fmtClock((inp.start_s ?? 0) + inp.analyzed_s)} of ${fmtTime(inp.duration_s)}${inp.padded ? ", padded to 6.08 s" : ""}`],
      ["Model", resp.results.map((r) => r.display_name).join(" vs ")],
      ["Device", a.device],
      ["Inference time", resp.results.filter((r) => r.inference_ms != null).map((r) => fmtMs(r.inference_ms)).join(" / ") || "–"],
      ["Upload", resp.upload],
    ];
    if (resp.queue_position > 0) rows.splice(4, 0, ["Waited behind", `${resp.queue_position} request${resp.queue_position > 1 ? "s" : ""}`]);
    for (const [k, v] of rows) meta.append(make("dt", { textContent: k }), make("dd", { textContent: v }));

    el.output.hidden = false;
    animate(el.output, [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 300, easing: EASE_OUT });
    main.querySelectorAll(".top-bars .bar").forEach((bar, i) =>
      animate(bar, [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }], { duration: ms(620), delay: ms(120 + i * 60), easing: EASE_OUT }));
    announce(a.status === "ok" ? `Prediction ready. ${a.top[0].label}, ${pct(a.top[0].probability)}.` : a.message);
  }

  // ---------- step inspector ----------
  // Opened by clicking a step. It only reads the clip and the server's response: it never pauses,
  // cancels or reorders the run, and the run never opens it.
  const stepIndex = (id) => STEPS.findIndex((s) => s.id === id);
  const stepState = (id) => el.steps.children[stepIndex(id)]?.dataset.state || "waiting";
  const stepDone = (id) => stepState(id) === "done";
  const num = (n) => Math.round(n).toLocaleString("en-US");
  const kHz = (r) => `${(r / 1000).toFixed(r % 1000 ? 1 : 0)} kHz`;
  const fmtHz = (f) => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)} kHz` : `${Math.round(f)} Hz`);
  const dbfs = (v) => (v > 1e-6 ? `${(20 * Math.log10(v)).toFixed(1)} dBFS` : "silent");
  const PENDING = "After this step runs";
  let detailKey = "";

  // rows: [label, value]; value null/undefined = not available yet, false = leave the row out.
  function facts(rows) {
    const dl = make("dl", { className: "detail-facts" });
    for (const [k, v] of rows) {
      if (v === false) continue;
      const dd = make("dd", { textContent: v ?? PENDING });
      if (v == null) dd.className = "is-pending";
      dl.append(make("dt", { textContent: k }), dd);
    }
    return dl;
  }
  const para = (text, className = "detail-text") => make("p", { className, textContent: text });
  const pendingBox = (text) => make("p", { className: "detail-pending", textContent: text });
  const block = (className, ...kids) => { const d = make("div", { className }); d.append(...kids); return d; };
  const figCaption = (text) => make("p", { className: "detail-caption", textContent: text });
  function legend(items) {
    const p = make("p", { className: "detail-legend" });
    for (const [cls, text] of items) { const s = make("span"); s.append(make("i", { className: cls }), text); p.append(s); }
    return p;
  }
  const serverPart = (id) => (stepDone(id) && state.response ? primary() : null);

  function syncStepButtons() {
    el.steps.querySelectorAll(".step-button").forEach((b) => b.setAttribute("aria-expanded", String(b.dataset.step === state.detail)));
  }

  function openDetail(id) {
    state.detail = id;
    const panel = $("#step-detail");
    panel.hidden = false;
    refreshDetail(true);
    animate($("#detail-body"), [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: EASE_OUT });
    panel.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "auto" : "smooth" });
  }

  function closeDetail(returnFocus = false) {
    const panel = $("#step-detail"), id = state.detail;
    const hadFocus = panel.contains(document.activeElement);
    state.detail = null; detailKey = "";
    panel.hidden = true;
    $("#detail-body").innerHTML = "";
    syncStepButtons();
    if (id && (returnFocus || hadFocus)) el.steps.querySelector(`[data-step="${id}"]`)?.focus();
  }

  function kicker(id, st) {
    if (st === "done") { const t = stepTime(id); return t ? `took ${t} on the server` : "done"; }
    if (st === "active") return "running now";
    return state.running ? "coming up in this run" : "not run yet: run a prediction to see the server’s part";
  }

  // Re-renders the open step when something it shows has changed (or always, with force).
  function refreshDetail(force = false) {
    syncStepButtons();
    const id = state.detail;
    if (!id || !state.clip) return;
    const i = stepIndex(id), st = stepState(id);
    $("#detail-title").textContent = STEPS[i].name;
    $("#detail-kicker").textContent = `Step ${i + 1} of ${STEPS.length} · ${kicker(id, st)}`;
    if ($("#view-demo").hidden) { detailKey = ""; return; }   // canvases need a laid-out page
    const key = `${id}|${st === "done"}|${state.clip.url}|${state.runId}`;
    if (!force && key === detailKey) return;
    detailKey = key;
    const body = $("#detail-body");
    body.innerHTML = "";
    details[id](body);
  }

  // ---- drawing helpers for the inspector ----
  function channelLevels(buffer, seconds, offset = 0) {
    const a = Math.round(offset * buffer.sampleRate), z = Math.min(buffer.length, a + Math.round(seconds * buffer.sampleRate));
    return Array.from({ length: buffer.numberOfChannels }, (_, c) => {
      const d = buffer.getChannelData(c);
      let peak = 0, sum = 0;
      for (let i = a; i < z; i++) { const v = d[i]; sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
      return { peak, rms: Math.sqrt(sum / Math.max(1, z - a)) };
    });
  }

  // 2 ms (32 samples at 16 kHz) around the loudest sample of the analysed window.
  function loudestExcerpt(mono, seconds) {
    const n = Math.min(mono.length, Math.round(seconds * DSP.SR)), len = 32;
    let best = 0;
    for (let i = 0; i < n; i++) if (Math.abs(mono[i]) > Math.abs(mono[best])) best = i;
    return { start: clamp(best - len / 2, 0, Math.max(0, n - len)), len };
  }

  // Times are relative to the window start; the decoded line is read from the clip at `offset` + t.
  function drawResample(canvas, c, ex, offset = 0) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    const b = c.buffer, sr = b.sampleRate, t0 = ex.start / DSP.SR, t1 = (ex.start + ex.len - 1) / DSP.SR;
    const chans = Array.from({ length: b.numberOfChannels }, (_, k) => b.getChannelData(k));
    const line = [];
    for (let s = Math.floor((offset + t0) * sr); s <= Math.ceil((offset + t1) * sr) && s < b.length; s++) {
      let v = 0;
      for (const ch of chans) v += ch[s];
      line.push([s / sr - offset, v / chans.length]);
    }
    const dots = Array.from({ length: ex.len }, (_, k) => [(ex.start + k) / DSP.SR, c.mono[ex.start + k] || 0]);
    let lo = Infinity, hi = -Infinity;
    for (const [, v] of line.concat(dots)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const span = Math.max(hi - lo, 1e-4), pad = 14 * dpr;
    const X = (t) => pad + ((t - t0) / (t1 - t0 || 1)) * (w - 2 * pad), Y = (v) => h - pad - ((v - lo) / span) * (h - 2 * pad);
    const base = clamp(Y(0), pad / 2, h - pad / 2);
    ctx.strokeStyle = "#E4DEDC"; ctx.lineWidth = dpr;
    ctx.beginPath(); ctx.moveTo(0, base); ctx.lineTo(w, base); ctx.stroke();
    for (const [t, v] of dots) {
      ctx.strokeStyle = "rgb(110 29 29 / 0.25)"; ctx.lineWidth = dpr;
      ctx.beginPath(); ctx.moveTo(X(t), base); ctx.lineTo(X(t), Y(v)); ctx.stroke();
    }
    ctx.strokeStyle = "#C9A39B"; ctx.lineWidth = dpr; ctx.beginPath();
    line.forEach(([t, v], i) => (i ? ctx.lineTo(X(t), Y(v)) : ctx.moveTo(X(t), Y(v))));
    ctx.stroke();
    ctx.fillStyle = "#B08A82";
    for (const [t, v] of line) { ctx.beginPath(); ctx.arc(X(t), Y(v), 2 * dpr, 0, 2 * Math.PI); ctx.fill(); }
    for (const [t, v] of dots) {
      ctx.fillStyle = "#6E1D1D"; ctx.beginPath(); ctx.arc(X(t), Y(v), 3.2 * dpr, 0, 2 * Math.PI); ctx.fill();
    }
  }

  function melRange(c) {
    if (!c.cache.melRange) {
      const s = Float32Array.from(c.mel).sort();
      c.cache.melRange = [s[Math.floor((s.length - 1) * 0.03)], s[Math.floor((s.length - 1) * 0.997)]];
    }
    return c.cache.melRange;
  }

  function drawPatches(canvas, image) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, w, h);
    ctx.strokeStyle = "rgb(255 255 255 / 0.85)"; ctx.lineWidth = dpr;
    ctx.beginPath();
    for (let i = 1; i < 38; i++) { const x = Math.round((i * w) / 38) + 0.5; ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let j = 1; j < 5; j++) { const y = Math.round((j * h) / 5) + 0.5; ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
  }

  // The quantised levels (0–255) between which the middle 98% of the embedding values lie.
  function middleRange(bytes) {
    const s = Uint8Array.from(bytes).sort();
    const lo = s[Math.floor((s.length - 1) * 0.01)], hi = s[Math.floor((s.length - 1) * 0.99)];
    return [lo, Math.max(hi, lo + 1)];
  }

  // M2D concatenates the 5 frequency-row features (5 × 768); row 0 (lowest bands) is drawn at the bottom.
  // Colours span the middle 98% of the values, so a few outliers do not wash out the rest.
  function drawEmbeddingRows(canvas, bytes) {
    const [qlo, qhi] = middleRange(bytes);
    const { ctx, w, h } = fitCanvas(canvas);
    const img = make("canvas", { width: 768, height: 5 });
    const ictx = img.getContext("2d"), data = ictx.createImageData(768, 5);
    bytes.forEach((v, i) => {
      const row = 4 - Math.floor(i / 768), col = i % 768;
      data.data.set([...DSP.colour(0.08 + 0.84 * clamp((v - qlo) / (qhi - qlo), 0, 1)), 255], (row * 768 + col) * 4);
    });
    ictx.putImageData(data, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, w, h);
  }

  function drawHistogram(canvas, bytes, [qlo, qhi], bins = 48) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    const counts = new Array(bins).fill(0);
    bytes.forEach((v) => { if (v >= qlo && v <= qhi) counts[Math.min(bins - 1, Math.floor(((v - qlo) / (qhi - qlo + 1)) * bins))]++; });
    const max = Math.max(...counts), gap = dpr, bw = (w - gap * (bins - 1)) / bins;
    ctx.fillStyle = "#B08A82";
    counts.forEach((n, i) => {
      const bh = n ? Math.max(2 * dpr, (n / max) * (h - 2 * dpr)) : 0;
      ctx.beginPath(); ctx.roundRect(i * (bw + gap), h - bh, bw, bh, [2 * dpr, 2 * dpr, 0, 0]); ctx.fill();
    });
  }

  // Bars in the given order; hover index highlighted; optional dashed threshold (values are 0–1):
  // one number draws a line across, an array (same order as values) a tick over each bar.
  function drawScoreChart(canvas, values, { hover = -1, threshold = null, top = 1 } = {}) {
    const { ctx, w, h, dpr } = fitCanvas(canvas);
    const best = values.indexOf(Math.max(...values)), gap = values.length > 60 ? 0 : dpr;
    const bw = (w - gap * (values.length - 1)) / values.length, H = h - 4 * dpr;
    values.forEach((v, i) => {
      const bh = Math.max(1.5 * dpr, (v / top) * H);
      ctx.fillStyle = i === hover ? "#2A1F1D" : i === best ? "#6E1D1D" : "#C9A39B";
      ctx.fillRect(i * (bw + gap), h - bh, Math.max(1, bw), bh);
    });
    if (Array.isArray(threshold)) {
      ctx.strokeStyle = "#5E4B46"; ctx.lineWidth = 1.5 * dpr;
      threshold.forEach((th, i) => {
        const y = h - (th / top) * H;
        ctx.beginPath(); ctx.moveTo(i * (bw + gap), y); ctx.lineTo(i * (bw + gap) + Math.max(1, bw), y); ctx.stroke();
      });
    } else if (threshold != null) {
      const y = h - (threshold / top) * H;
      ctx.strokeStyle = "#5E4B46"; ctx.lineWidth = 1.5 * dpr; ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  // Switches the file card's player to "Selection" and plays the window from its start.
  function playWindow() {
    el.form.querySelector('input[name="listen"][value="selection"]').checked = true;
    el.player.currentTime = state.clip.sel.start;
    movePlayhead(state.clip.sel.start);
    el.player.play();
  }

  // ---- one renderer per step; each builds the panel from the viewer's own clip ----
  const details = {
    check(body) {
      const c = state.clip;
      const keys = c.ext === "WAV" ? [[0, 4, "RIFF"], [8, 12, "WAVE"]] : c.frame?.offset === 0 ? [[0, 2, "frame sync"]] : txtHead(c).startsWith("ID3") ? [[0, 3, "ID3 tag"]] : [];
      const strips = [hexStrip(c.head, 0, keys)];
      let caption = c.ext === "WAV" ? "The first 12 bytes: a WAV file starts with “RIFF”, its size, then “WAVE”."
        : "The first 12 bytes of the file.";
      if (c.ext === "MP3" && c.frame) {
        caption = c.frame.offset === 0 ? "MP3 audio starts right away with an MPEG frame header (sync bits FF Ex)."
          : `The file starts with an ID3 tag (title, artist…); the first MPEG audio frame header follows at byte ${num(c.frame.offset)}.`;
        if (c.frame.offset > 0) strips.push(hexStrip(c.frame.bytes, c.frame.offset, [[c.frame.offset, c.frame.offset + 2, "frame sync"]]));
      }
      const meter = block("detail-meter", make("div", { className: "meter-fill" }));
      meter.firstChild.style.width = `${Math.max(0.6, (c.bytes / MAX_BYTES) * 100)}%`;
      const fig = block("detail-figure", ...strips, figCaption(caption), make("p", { className: "detail-label", textContent: `Size: ${fmtSize(c.bytes)} of the 10 MB limit` }), meter);
      body.append(block("detail-grid", fig, facts([
        ["File", c.name],
        ["Extension", `.${c.fileExt}: allowed (WAV or MP3)`],
        ["Contents", c.ext === "WAV" ? "WAV (RIFF/WAVE header found)" : c.frame ? `MP3 (MPEG audio frame at byte ${num(c.frame.offset)})` : "MP3"],
        ["Size", `${fmtSize(c.bytes)}, ${pct(c.bytes / MAX_BYTES)} of the limit`],
        ["Decodes", `Yes: ${c.duration.toFixed(2)} s of audio`],
        ["Audio", `${kHz(c.rate)}, ${c.channels > 1 ? `${c.channels} channels (stereo)` : "1 channel (mono)"}`],
      ])));
      body.append(para("Before anything is uploaded, the browser checks the extension, the size and that the audio actually decodes. The server repeats every check on its own copy of the file, because a browser check can be bypassed."));
    },

    decode(body) {
      const c = state.clip, seconds = c.sel.length, stereo = c.channels > 1 && c.buffer.numberOfChannels > 1;
      const levels = (c.cache.levels ||= channelLevels(c.buffer, seconds, c.sel.start));
      const ex = (c.cache.excerpt ||= loudestExcerpt(c.mono, seconds));
      const canvas = make("canvas", { className: "detail-canvas resample-canvas" });
      canvas.setAttribute("aria-hidden", "true");
      const at = fmtClock(c.sel.start + ex.start / DSP.SR), perMs = (r) => num((r * 2) / 1000);
      body.append(block("detail-grid",
        block("detail-figure", canvas,
          legend([["key-line", `Decoded audio (${kHz(c.buffer.sampleRate)} samples)`], ["key-dot", "16 kHz samples the model gets"]]),
          figCaption(`2 ms around the window’s loudest moment (${at}): ${perMs(c.rate)} samples at ${kHz(c.rate)} become ${perMs(DSP.SR)} at 16 kHz.`)),
        facts([
          ["From", `${kHz(c.rate)} ${stereo ? "stereo" : "mono"}`],
          ["To", "16 kHz mono"],
          ["Resampling", `16,000 / ${num(c.rate)} = ${(DSP.SR / c.rate).toFixed(3)} of the samples`],
          ["Samples", `${num(c.rate * seconds)} per channel → ${num(DSP.SR * seconds)}${seconds < WINDOW_SECONDS - 0.005 ? " (the rest is silence)" : ""}`],
          ["Channels", stereo ? "Left and right averaged: (L + R) / 2" : "Already mono, kept as is"],
          ...levels.slice(0, 2).map((l, k) => [stereo ? (k ? "Right level" : "Left level") : "Level", `peak ${dbfs(l.peak)}, RMS ${dbfs(l.rms)}`]),
          ["Server decode", serverPart("decode") ? fmtMs(state.response.input.decode_ms) : null],
        ])));
      body.append(para("The file is decoded to raw samples, the channels are averaged to mono, and the audio is resampled to 16 kHz, the rate M2D was trained on. Above 8 kHz is lost, which is fine: the model only looks up to 8 kHz. The plot is the browser’s own decode; the server does the same with soundfile and torchaudio."));
      drawResample(canvas, c, ex, c.sel.start);
    },

    window(body) {
      const c = state.clip, { start, length } = c.sel, end = start + length, pad = WINDOW_SECONDS - length;
      const before = start, after = Math.max(0, c.duration - end), padded = pad > 0.005, dropped = before + after > 0.005;
      const canvas = make("canvas", { className: "detail-canvas window-canvas" });
      canvas.setAttribute("aria-hidden", "true");
      const segs = (parts) => {
        const bar = make("div", { className: "window-bar" });
        for (const [cls, sec] of parts) if (sec > 0.005) { const sp = make("span", { className: cls }); sp.style.flexGrow = String(sec); bar.append(sp); }
        return bar;
      };
      const zoom = make("canvas", { className: "detail-canvas window-zoom" });
      zoom.setAttribute("aria-hidden", "true");
      const play = make("button", { type: "button", className: "button button-secondary detail-play", textContent: "Play the part the model hears" });
      play.addEventListener("click", playWindow);
      const inp = serverPart("window") ? state.response.input : null;
      body.append(block("detail-grid",
        block("detail-figure",
          make("p", { className: "detail-label", textContent: `Your clip (${fmtTime(c.duration)})` }), block("window-wave", canvas),
          segs([["seg-dropped", before], ["seg-kept", length], ["seg-dropped", after]]),
          make("p", { className: "detail-label", textContent: "What the model gets: one 6.08-s window" }), zoom,
          segs([["seg-kept", length], ["seg-padded", pad]]),
          legend([["key-kept", `Window: ${fmtClock(start)} – ${fmtClock(end)}`], ...(dropped ? [["key-dropped", "Not analysed"]] : []), ...(padded ? [["key-padded", "Silence added"]] : [])]),
          play),
        facts([
          ["Clip length", `${c.duration.toFixed(2)} s (${fmtTime(c.duration)})`],
          ["Window", `${fmtClock(start)} – ${fmtClock(end)} (${length.toFixed(2)} s)`],
          ["Not analysed", dropped ? `${(before + after).toFixed(2)} s of the clip (${pct((before + after) / c.duration)})` : false],
          ["Padded", padded ? `${pad.toFixed(2)} s of silence (${num(pad * DSP.SR)} zero samples)` : false],
          ["Model input", "97,280 samples at 16 kHz"],
          ["Frames", "608 frames of 10 ms"],
          ["Server", inp ? `${inp.analyzed_s.toFixed(2)} s from ${fmtClock(inp.start_s ?? 0)}${inp.padded ? ", padded to 6.08 s" : ""}` : null],
        ])));
      body.append(para("M2D reads one fixed window of 6.08 s. You choose where it sits on the waveform above (the first 6.08 s unless you move it) and can make it shorter; anything shorter than 6.08 s is padded with silence, so the model always gets exactly 97,280 samples."));
      drawWave(canvas, c.buffer, { colourA: "#6E1D1D", colourB: "#CDBFBA", range: [start / c.duration, end / c.duration], bar: 2, gap: 1 });
      drawWave(zoom, c.buffer, { seconds: WINDOW_SECONDS, offset: start, keep: length, colourA: "#6E1D1D", bar: 2, gap: 1 });
    },

    logmel(body) {
      const c = state.clip, F = DSP.FRAMES, M = DSP.MELS, centres = (c.cache.centres ||= DSP.melCentres());
      const [lo, hi] = melRange(c);
      const big = make("canvas", { className: "mel-big", tabIndex: 0 });
      big.setAttribute("role", "img");
      big.setAttribute("aria-label", "Spectrogram of the analysed window. Arrow keys move the cursor.");
      const profile = make("canvas", { className: "mel-profile" });
      profile.setAttribute("aria-hidden", "true");
      const yAxis = make("div", { className: "mel-y" });
      const tick = (text, frac) => { const s = make("span", { textContent: text }); s.style.bottom = `${frac * 100}%`; yAxis.append(s); };
      tick("50 Hz", 0); tick("8 kHz", 1);
      for (const f of [250, 1000, 4000]) {
        const m = centres.findIndex((x) => x >= f);
        tick(fmtHz(f), (m + 0.5) / M);
      }
      const t0 = c.sel.start, at = (frame) => (t0 + frame * 0.01).toFixed(2);
      const xAxis = make("div", { className: "mel-x" });
      for (const t of [0, 2, 4, 6.08]) xAxis.append(make("span", { textContent: t0 ? `${(t0 + t).toFixed(2)} s` : `${t} s` }));
      const readout = make("p", { className: "mel-readout" });
      const plot = block("mel-inspect", yAxis, block("mel-plot", big), profile, make("span"), xAxis);

      // start on the loudest column (most mel power, not the sum of logs, which favours broadband clicks)
      let frame = 0, band = 0, best = -Infinity;
      for (let t = 0; t < F; t++) { let s = 0; for (let m = 0; m < M; m++) s += Math.exp(c.mel[m * F + t]); if (s > best) { best = s; frame = t; } }
      for (let m = 0; m < M; m++) if (c.mel[m * F + frame] > c.mel[band * F + frame]) band = m;
      const loudFrame = frame, loudBand = band;

      const r = serverPart("logmel");
      body.append(block("detail-grid detail-grid-wide",
        block("detail-figure", plot, readout,
          figCaption("Hover or tap the spectrogram (or use the arrow keys); the bars on the right are the 80 bands of the selected column.")),
        facts([
          ["Analysis window", "25 ms Hann (400 samples)"],
          ["Hop", "10 ms (160 samples)"],
          ["FFT", "512 points → 257 frequency bins"],
          ["Mel filters", "80 bands, 50 Hz – 8 kHz"],
          ["Output", "80 × 608 = 48,640 values"],
          ["Loudest column", `${at(loudFrame)} s, strongest near ${fmtHz(centres[loudBand])}`],
          ["Server time", r ? fmtMs(r.timings?.logmel_ms) : null],
        ])));
      body.append(para("Each column is a 25-ms slice of your clip, taken every 10 ms; each row is the energy in one mel band. Mel bands are spaced the way we hear pitch: narrow at low frequencies, wide at high ones. This picture is computed in your browser with M2D’s settings; the server computes its own copy, normalised the way M2D expects, and that is what the model sees."));

      const draw = () => {
        const { ctx, w, h, dpr } = fitCanvas(big);
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(c.melImage, 0, 0, w, h);
        const x = ((frame + 0.5) / F) * w, y = h - ((band + 0.5) / M) * h;
        ctx.strokeStyle = "rgb(42 31 29 / 0.7)"; ctx.lineWidth = dpr;
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
        ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * dpr;
        ctx.beginPath(); ctx.arc(x, y, 5 * dpr, 0, 2 * Math.PI); ctx.stroke();
        const p = fitCanvas(profile), bh = p.h / M;
        for (let m = 0; m < M; m++) {
          const v = clamp((c.mel[m * F + frame] - lo) / (hi - lo), 0, 1);
          p.ctx.fillStyle = m === band ? "#2A1F1D" : `rgb(${DSP.colour(0.25 + 0.65 * v).join(" ")})`;
          p.ctx.fillRect(0, p.h - (m + 1) * bh, Math.max(1, v * p.w), Math.max(1, bh - (bh > 3 ? 1 : 0)));
        }
        const v = c.mel[band * F + frame];
        readout.textContent = `${at(frame)} s${frame * 0.01 >= c.sel.length ? " (padding)" : ""} · band ${band + 1} of 80, centred at ${fmtHz(centres[band])} · ${(v * 10 / Math.LN10).toFixed(1)} dB (relative)`;
      };
      const pick = (e) => {
        const rect = big.getBoundingClientRect();
        frame = clamp(Math.floor(((e.clientX - rect.left) / rect.width) * F), 0, F - 1);
        band = clamp(M - 1 - Math.floor(((e.clientY - rect.top) / rect.height) * M), 0, M - 1);
        draw();
      };
      big.addEventListener("pointermove", pick);
      big.addEventListener("pointerdown", pick);
      big.addEventListener("keydown", (e) => {
        const step = e.shiftKey ? 10 : 1;
        const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
        if (!moves) return;
        e.preventDefault();
        frame = clamp(frame + moves[0], 0, F - 1); band = clamp(band + moves[1], 0, M - 1);
        draw();
      });
      draw();
    },

    encoder(body) {
      const c = state.clip, r = serverPart("encoder");
      const patches = make("canvas", { className: "detail-canvas patch-canvas" });
      patches.setAttribute("aria-hidden", "true");
      const fig = block("detail-figure", patches, figCaption("80 × 608 log-mel cut into 5 × 38 = 190 patches of 16 × 16"));
      const embedded = r ? state.response.results.filter((x) => x.embedding) : [];
      const draws = [];
      if (embedded.length) {
        for (const x of embedded) {
          const strip = make("canvas", { className: "detail-canvas embed-rows" });
          strip.setAttribute("aria-hidden", "true");
          fig.append(make("p", { className: "detail-label", textContent: embedded.length > 1 ? `Embedding: ${x.display_name}` : "The clip embedding: 5 frequency rows × 768 features" }), strip);
          draws.push(() => drawEmbeddingRows(strip, embeddingBytes(x.embedding)));
        }
        const hist = make("canvas", { className: "detail-canvas embed-hist" });
        hist.setAttribute("aria-hidden", "true");
        const st = r.embedding_stats, bytes = embeddingBytes(r.embedding), range = middleRange(bytes);
        const value = (q) => (st ? (st.min + (q / 255) * (st.max - st.min)).toFixed(2) : String(q));
        const axis = make("p", { className: "hist-axis" });
        axis.append(make("span", { textContent: value(range[0]) }), make("span", { textContent: "value" }), make("span", { textContent: value(range[1]) }));
        fig.append(make("p", { className: "detail-label", textContent: "How the 3,840 values are spread (middle 98%; colours above use the same range)" }), hist, axis);
        draws.push(() => drawHistogram(hist, bytes, range));
      } else {
        fig.append(pendingBox(r && r.status === "model_unavailable" ? r.message : "The embedding appears here once the server has run the encoder on your clip."));
      }
      const st = r?.embedding_stats;
      body.append(block("detail-grid", fig, facts([
        ["Input", "80 mel bands × 608 frames"],
        ["Patches", "190 of 16 × 16 (5 frequency rows × 38 time steps)"],
        ["Encoder", "Vision Transformer (ViT-Base, 12 layers), weights frozen"],
        ["Output", "38 time steps × 3,840 features (5 rows × 768)"],
        ["Pooling", "Average over the 38 time steps → 3,840 values"],
        ["Device", r ? r.device : null],
        ["Encoder time", r ? fmtMs(r.timings?.encoder_ms) : null],
        ["Embedding", r ? false : null],
        ["Value range", st ? `${st.min.toFixed(2)} to ${st.max.toFixed(2)}` : false],
        ["Mean ± std", st ? `${st.mean.toFixed(3)} ± ${st.std.toFixed(3)}` : false],
        ["Length (L2 norm)", st ? st.norm.toFixed(1) : false],
      ])));
      body.append(para("Each patch becomes a token; the transformer lets every patch look at every other one and outputs a 768-value feature per patch. M2D joins the 5 frequency rows of each time step into 3,840 features and averages over time, giving one fixed-length description of your clip. “Frozen” means the weights were fixed after pre-training; your clip does not change them."));
      drawPatches(patches, c.melImage);
      draws.forEach((f) => f());
    },

    probe(body) {
      const r = serverPart("probe"), t = task(state.task);
      const formula = make("p", { className: "detail-formula" });
      formula.innerHTML = t?.multi_label
        ? "x̂ = (x − μ) / σ &nbsp;→&nbsp; z = W x̂ + b &nbsp;→&nbsp; p<sub>k</sub> = sigmoid(z<sub>k</sub>) for each tag"
        : "x̂ = (x − μ) / σ &nbsp;→&nbsp; z = W x̂ + b &nbsp;→&nbsp; p = softmax(z)";
      const explain = para(`A linear probe is one layer: it standardises the 3,840 embedding values with the mean and spread seen in training, multiplies them by one weight per class and value, and turns the result into ${t?.multi_label ? "an independent probability per tag (several tags can be on at once)" : "probabilities that add up to 100%"}. It was trained on ${t ? `${t.dataset}` : "the task’s dataset"} with the encoder frozen, so it shows how much of the task the embedding already carries.`);
      if (!r || r.status !== "ok") {
        const fig = block("detail-figure", formula,
          pendingBox(!r ? "The scores appear here once the server has run the probe on your clip." : r.message));
        body.append(block("detail-grid", fig, facts([
          ["Task", t ? `${t.name} (${t.dataset})` : "–"],
          ["Classifier", r ? "Not available for this model and task" : null],
          ["Probe time", r ? false : null],
        ])), explain);
        return;
      }
      const n = r.scores.length, label = (l) => (t.code === "pitch" ? pitchCells(l).slice(0, 2).join(", ") : l);
      const fig = block("detail-figure", formula);
      if (n <= 16) {
        const order = r.scores.map((p, i) => [p, i]).sort((a, b) => b[0] - a[0]);
        const tbl = bars(`All ${n} scores`, [t.name, "Probability"]);
        order.forEach(([p, i], k) => {
          const row = barRow(label(r.labels[i]), p, t.multi_label ? p >= r.thresholds[i] : k === 0);
          tbl.tBodies[0].append(t.multi_label ? withThreshold(row, r.thresholds[i]) : row);
        });
        fig.append(make("p", { className: "detail-label", textContent: `All ${n} ${t.multi_label ? "tags" : "classes"}, highest first` }), tbl);
      } else {
        const sorted = t.code !== "pitch", idx = r.scores.map((_, i) => i);
        if (sorted) idx.sort((a, b) => r.scores[b] - r.scores[a]);
        const vals = idx.map((i) => r.scores[i]), top = t.multi_label ? 1 : Math.max(...vals);
        const chart = make("canvas", { className: "detail-canvas score-canvas" });
        chart.setAttribute("aria-hidden", "true");
        const read = make("p", { className: "mel-readout" });
        const show = (k) => {
          drawScoreChart(chart, vals, { hover: k, threshold: t.multi_label ? idx.map((i) => r.thresholds[i]) : null, top });
          const i = idx[k >= 0 ? k : 0];
          read.textContent = `${label(r.labels[i])}: ${pct(r.scores[i])}${k < 0 ? " (highest)" : ""}`;
        };
        chart.addEventListener("pointermove", (e) => {
          const rect = chart.getBoundingClientRect();
          show(clamp(Math.floor(((e.clientX - rect.left) / rect.width) * n), 0, n - 1));
        });
        chart.addEventListener("pointerleave", () => show(-1));
        fig.append(make("p", { className: "detail-label", textContent: `All ${n} ${t.multi_label ? "tags" : "classes"}, ${sorted ? "highest first" : "in MIDI order"}${t.multi_label ? "; ticks = each tag’s threshold" : ""}` }), chart, read);
        body.append(block("detail-grid", fig, probeFacts(r, t, n)), explain);
        show(-1);
        return;
      }
      body.append(block("detail-grid", fig, probeFacts(r, t, n)), explain);
    },
  };

  function probeFacts(r, t, n) {
    return facts([
      ["Task", `${t.name} (${t.dataset})`],
      [t.multi_label ? "Tags" : "Classes", num(n)],
      ["Weights", `${num(n)} × 3,840 + ${num(n)} = ${num(n * 3841)} numbers`],
      ["Output", t.multi_label ? `Sigmoid per tag; each tag has its own threshold (${Math.min(...r.thresholds).toFixed(2)}–${Math.max(...r.thresholds).toFixed(2)})` : "Softmax: scores add up to 100%"],
      ["Top prediction", `${t.code === "pitch" ? pitchCells(r.top[0].label).slice(0, 2).join(", ") : r.top[0].label}, ${pct(r.top[0].probability)}`],
      t.multi_label ? ["Tags on", r.above_threshold.length ? r.above_threshold.join(", ") : "None above their threshold"] : ["Runner-up", r.top[1] ? `${r.top[1].label}, ${pct(r.top[1].probability)}` : false],
      ["Probe time", fmtMs(r.timings?.probe_ms)],
    ]);
  }

  const txtHead = (c) => String.fromCharCode(...c.head);
  function hexStrip(bytes, offset, keys) {
    const strip = make("div", { className: "hex-strip" });
    bytes.forEach((b, k) => {
      const at = offset + k, key = keys.find(([a, z]) => at >= a && at < z);
      const cell = make("span", { className: `hex-cell${key ? " is-key" : ""}` });
      cell.append(make("span", { className: "hex-byte", textContent: b.toString(16).toUpperCase().padStart(2, "0") }),
                  make("span", { className: "hex-char", textContent: b >= 32 && b < 127 ? String.fromCharCode(b) : "·" }));
      if (key && at === key[0]) cell.title = key[2];
      strip.append(cell);
    });
    if (offset) strip.prepend(make("span", { className: "hex-offset", textContent: `byte ${num(offset)}` }));
    return strip;
  }

  // ---------- run / reset ----------
  const setStep = (i, s) => { el.steps.children[i].dataset.state = s; refreshDetail(); };

  function stepTime(id) {
    const r = primary(), inp = state.response?.input;
    if (!r) return "";
    const t = r.timings || {};
    return { decode: fmtMs(inp?.decode_ms), logmel: fmtMs(t.logmel_ms), encoder: fmtMs(t.encoder_ms), probe: fmtMs(t.probe_ms) }[id] || "";
  }

  function lock(on) {
    el.form.querySelectorAll("input").forEach((r) => { if (r.type !== "file" && r.name !== "listen") r.disabled = on || (r.name === "model" && !model(r.value)?.loaded); });
    $("#sel-box").setAttribute("aria-disabled", String(on));
    el.run.setAttribute("aria-busy", String(on));
    el.run.textContent = on ? "Running…" : "Run prediction";
  }

  function resetRun() {
    state.runId++;
    state.running = false;
    state.response = null; state.responseError = null; state.pending = null;
    document.getAnimations().forEach((a) => { if (el.stage.contains(a.effect?.target) || el.output.contains(a.effect?.target)) a.cancel(); });
    el.stage.dataset.scene = "idle";
    [...el.steps.children].forEach((li) => { li.dataset.state = "waiting"; li.querySelector(".step-time").textContent = ""; });
    el.output.hidden = true;
    lock(false);
    el.steps.querySelectorAll(".step-button").forEach((b) => { b.disabled = !state.clip; });
    $("#steps-hint").hidden = !state.clip;
    if (!state.clip) closeDetail(); else refreshDetail(true);
    const m = model(state.model);
    setStatus(!api.models.length ? "Connecting to the server…" : state.clip ? `Ready to run with the <strong>${lowerFirst(m.name)}</strong>` : "Waiting for a clip");
  }

  function request() {
    const fd = new FormData();
    fd.append("task", state.task);
    fd.append("model", state.model);
    fd.append("compare", el.compare.checked ? "true" : "false");
    fd.append("start", state.clip.sel.start.toFixed(3));
    fd.append("length", state.clip.sel.length.toFixed(3));
    if (state.clip.sample) fd.append("sample", state.clip.sample.code);
    else fd.append("file", state.clip.file, state.clip.name);
    return fetch("/api/predict", { method: "POST", body: fd }).then(async (r) => {
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(typeof body.detail === "string" ? body.detail : "The server could not process this clip.");
      return body;
    });
  }

  async function run(e) {
    e.preventDefault();
    if (state.running) return;
    if (!state.clip) { showError("Add a WAV or MP3 clip first."); el.fileInput.focus(); return; }
    if (!model(state.model)?.loaded) { showError("This model is not available on the server yet."); return; }
    el.player.pause();
    await flushSelection();
    resetRun();
    el.error.textContent = "";
    const id = state.runId;
    state.running = true;
    lock(true);
    state.pending = request().then((r) => { if (id === state.runId) state.response = r; },
                                    (err) => { if (id === state.runId) state.responseError = err; });
    try {
      for (let i = 0; i < STEPS.length; i++) {
        const s = STEPS[i];
        setStep(i, "active");
        setStatus(`Step ${i + 1} of ${STEPS.length}: <strong>${s.name}</strong><small>Slowed down so each step can be followed</small>`);
        await scenes[s.id](ms(s.shown), id);
        if (state.responseError) throw state.responseError;
        el.steps.children[i].querySelector(".step-time").textContent = stepTime(s.id);
        setStep(i, "done");                                 // also refreshes an open step inspector
      }
    } catch (err) {
      if (err.message === "cancelled") return;
      resetRun();
      showError(err.message || "The server could not process this clip.");
      return;
    }
    state.running = false;
    lock(false);
    const r = primary();
    setStatus(r.inference_ms != null ? `Done in <strong>${fmtMs(r.inference_ms)}</strong> on the ${r.device.startsWith("GPU") ? "GPU" : "CPU"}` : "Done");
    renderOutput();
  }

  function fullReset() {
    el.player.pause();
    el.player.removeAttribute("src");
    if (state.clip) URL.revokeObjectURL(state.clip.url);
    state.clip = null;
    el.fileCard.hidden = true;
    el.dropzone.hidden = false;
    el.error.textContent = "";
    el.note.textContent = "";
    resetRun();
  }

  // ---------- init ----------
  async function init() {
    buildSteps();
    bindDrop();
    bindPlayer();
    bindSelection();
    el.form.addEventListener("submit", run);
    el.form.addEventListener("change", (e) => {
      if (e.target.name === "task") state.task = e.target.value;
      else if (e.target.name === "model") { state.model = e.target.value; updateBadges(); }
      else if (e.target.id !== "compare") return;
      if (!state.running) resetRun();
    });
    $("#group-filter").addEventListener("change", loadResults);
    $("#details-model").addEventListener("change", (e) => openDetails(e.target.value, rd.task));
    window.addEventListener("hashchange", showView);
    if (recordMode) document.addEventListener("keydown", (e) => { if ((e.key === "r" || e.key === "R") && !e.ctrlKey && !e.metaKey && !e.altKey) fullReset(); });
    window.addEventListener("resize", () => { drawFileWave(); if (state.clip) movePlayhead(el.player.currentTime); refreshDetail(true); });
    el.steps.addEventListener("click", (e) => {
      const b = e.target.closest(".step-button");
      if (b && !b.disabled) (state.detail === b.dataset.step ? closeDetail(true) : openDetail(b.dataset.step));
    });
    $("#detail-close").addEventListener("click", () => closeDetail(true));
    $("#step-detail").addEventListener("keydown", (e) => { if (e.key === "Escape") closeDetail(true); });
    resetRun();
    showView();
    try {
      [api.tasks, api.models, api.samples] = await Promise.all([getJSON("/api/tasks"), getJSON("/api/models"), getJSON("/api/samples")]);
    } catch {
      el.banner.textContent = "The dashboard server is not reachable. Start it with start.bat (Windows) or ./start.sh, then reload this page.";
      el.banner.hidden = false;
      el.run.disabled = true;
      setStatus("Server not reachable");
      return;
    }
    state.task = api.tasks[0]?.code;
    state.model = (api.models.find((m) => m.loaded) || api.models[0])?.code;
    buildChoices();
    buildSamples();
    resetRun();
  }

  init();
})();
