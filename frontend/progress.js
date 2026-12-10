// Project status shown on the Overview tab. Source: progress report "Vox: further pre-training M2D on music",
// FYP26-216, 8 December 2026. Update this file when the report changes; nothing here is computed.
window.VOX_PROGRESS = {
  asOf: "8 December 2026",
  summary:
    "The data are ready: 25,000 FMA tracks and the FSD50K noise corpus are converted into log-mel spectrograms, every FMA track has its CQT target, and all evaluation sets are built. The evaluation pipeline is finished and validated: the unmodified M2D model (arm A0) reproduces all seven published scores it can be checked against. The training code for arms A1–A5 and S1–S3 is written and its data path is tested; the GPU part has not run yet.",

  statuses: {
    done: "Done",
    progress: "In progress",
    untested: "Written, untested",
    ready: "Ready",
    todo: "Not started",
  },
  statusHelp: {
    done: "finished and checked",
    progress: "under way",
    untested: "code exists but has not run on the GPU",
    ready: "can start as soon as the previous step finishes",
    todo: "not begun",
  },

  stats: [
    { value: 25000, label: "FMA tracks converted to log-mel and CQT", format: "int" },
    { value: 7, suffix: " / 7", label: "Published M2D scores reproduced by A0", format: "int" },
    { value: 72.43, label: "A0 music score S<sub>mus</sub> (EVAR linear probe)", format: "2dp" },
    { value: 9, label: "Compute-matched training runs planned", format: "int" },
  ],

  experiments: [
    { id: "E1", name: "Data pipeline", detail: "FMA log-mels, FSD50K noise and all evaluation sets", status: "done",
      points: [
        "All 25,000 FMA-medium clips converted with M2D’s own front-end (16 kHz, 80 mel bins, 10 ms frames).",
        "Audit of every clip: 104 flagged, including FMA’s 21 known faulty tracks and 73 duplicates.",
        "Evaluation sets: GTZAN 442/197/290, MagnaTagATune 18,706/1,825/5,329, FMA-small 6,394/800/800, NSynth 289,205/12,678/4,096.",
        "Every stage is resumable; outputs are verified by size and SHA-256 before they count as finished.",
      ] },
    { id: "E2", name: "CQT targets", detail: "For all 25,000 FMA tracks", status: "done",
      points: [
        "84 bins, 12 per octave from 32.7 Hz, the settings of MERT’s musical teacher.",
        "Frame-aligned with the log-mels (same 16 kHz audio, same 10 ms hop); a 440 Hz tone lands in bin 45 (A4).",
        "verify-cqt confirmed every usable clip has a CQT array of matching length.",
      ] },
    { id: "E3", name: "A0 baseline", detail: "M2D/0.7 on five music tasks, two probes, reproduction check", status: "done",
      points: [
        "MARBLE v1 probe (MLP, 5 seeds) and EVAR linear probe (6 seeds), reimplemented from pinned upstream source.",
        "All seven published M2D/0.7 targets reproduced within 2× seed SD + 0.5 points.",
        "Establishes the baseline for every later comparison and the noise floor (GTZAN ±4 points; NSynth and MTT below one point).",
      ] },
    { id: "E4", name: "Training pilot", detail: "A4 for 300 steps: start-weight check, checkpoint check, timing", status: "ready",
      points: [
        "Must pass the start-weight check and save checkpoint-0.pth, which must reproduce A0 on GTZAN.",
        "Reports seconds per step, projected hours per run and peak GPU memory.",
        "Fixes the time budget: about 13 h per run at 1 s/step, 26 h at 2 s/step.",
      ] },
    { id: "E5", name: "Arms A1–A5", detail: "Train and evaluate in the order A3, A1, A4, A2, A5", status: "untested",
      points: [
        "Most informative runs first, so the key contrasts finish if time runs short.",
        "Each epoch-600 checkpoint evaluated with both probes on all five tasks, compared with A0 by paired bootstrap.",
      ] },
    { id: "E6", name: "Choose A*", detail: "Better of A3 and A4 on validation scores", status: "todo",
      points: ["Validation splits only, so test sets take no part in any choice. Needs a small addition to m2deval.report."] },
    { id: "E7", name: "Data-size runs S1–S3", detail: "1,000, 2,500 and 5,000 tracks", status: "untested",
      points: ["Same 6.0 M views as A*, so only the number of distinct tracks changes. Four points for RQ4."] },
    { id: "E8", name: "Reference models", detail: "MERT-v1-95M, MERT-v0-public, MusicFM (FMA), MATPAC++", status: "todo",
      points: ["Same frozen-feature protocol, never trained. Each needs a small encoder wrapper. Gives the gap-closure ratio of RQ1."] },
    { id: "E9", name: "Optional runs", detail: "Only if time remains", status: "todo",
      points: ["Music-free noise pool, η = 0.1, FMA normalization statistics, 20,000 tracks, second seed, MERT distillation."] },
    { id: "E10", name: "Demonstration dashboard", detail: "This web page: results and four live music tasks", status: "progress",
      points: ["FastAPI and SQLite, as in the SRS. Running now: the A0 encoder runs live on uploaded or sample clips, and the Results tab shows the A0 baseline.", "Still to do: register the trained linear probes, then add A* and compare it with A0 side by side."] },
  ],

  questions: [
    { id: "RQ1", title: "Does further pre-training on a small music set help?", status: "todo",
      text: "Does further pre-training M2D on a small music dataset improve its frozen-feature performance on music tasks, and how much of the gap to music-specific models does it close?",
      answeredBy: "A1 vs A0, and A* vs A0; gap-closure ratio of A* to MERT, MusicFM and MATPAC++.",
      ready: "The A0 side is finished." },
    { id: "RQ2", title: "Which parts of M2D-X are needed on music?", status: "todo",
      text: "Are background noise and the frozen-teacher regularizer of M2D-X needed when the domain data are music?",
      answeredBy: "A2 vs A1 (background noise) and A3 vs A2 (frozen-teacher regularizer)." },
    { id: "RQ3", title: "Does a CQT musical teacher add value?", status: "todo",
      text: "Does a CQT musical teacher, in the style of MERT, add value beyond M2D-X, especially on pitch-related tasks?",
      answeredBy: "A4 vs A3 (with the regularizer) and A5 vs A2 (without it). NSynth pitch is where an effect is most expected.",
      ready: "CQT targets for all 25,000 tracks are computed and checked." },
    { id: "RQ4", title: "How does the benefit depend on the number of tracks?", status: "todo",
      text: "How does the change in music performance depend on the number of FMA tracks, from 1,000 to 10,000?",
      answeredBy: "S1, S2 and S3 (1,000, 2,500, 5,000 tracks) against A* (10,000), same training budget." },
  ],

  arms: [
    { id: "A0", eta: "–", off: "–", cqt: "–", tracks: "–", what: "Unmodified M2D/0.7, the reference point", status: "done" },
    { id: "A1", eta: "0", off: "0", cqt: "0", tracks: "10,000", what: "Naive continuation, M2D loss only", status: "untested" },
    { id: "A2", eta: "0.3", off: "0", cqt: "0", tracks: "10,000", what: "Adds background noise", status: "untested" },
    { id: "A3", eta: "0.3", off: "1", cqt: "0", tracks: "10,000", what: "M2D-X: noise and frozen-teacher regularizer", status: "untested" },
    { id: "A4", eta: "0.3", off: "1", cqt: "1", tracks: "10,000", what: "M2D-X-Music: adds the CQT teacher", status: "untested" },
    { id: "A5", eta: "0.3", off: "0", cqt: "1", tracks: "10,000", what: "CQT teacher without the regularizer", status: "untested" },
    { id: "S1", eta: "0.3", off: "as A*", cqt: "as A*", tracks: "1,000", what: "Data size", status: "untested" },
    { id: "S2", eta: "0.3", off: "as A*", cqt: "as A*", tracks: "2,500", what: "Data size", status: "untested" },
    { id: "S3", eta: "0.3", off: "as A*", cqt: "as A*", tracks: "5,000", what: "Data size", status: "untested" },
  ],

  reproduction: [
    { probe: "MARBLE v1", task: "GTZAN", metric: "accuracy", a0: 79.93, pm: 2.85, published: 81.5 },
    { probe: "MARBLE v1", task: "MTT", metric: "mAP", a0: 40.49, pm: 0.22, published: 40.5 },
    { probe: "MARBLE v1", task: "MTT", metric: "ROC-AUC", a0: 91.45, pm: 0.11, published: 91.4 },
    { probe: "MARBLE v1", task: "NSynth instr.", metric: "accuracy", a0: 78.42, pm: 1.04, published: 78.2 },
    { probe: "MARBLE v1", task: "NSynth pitch", metric: "accuracy", a0: 89.32, pm: 0.33, published: 89.3 },
    { probe: "EVAR", task: "GTZAN", metric: "accuracy", a0: 84.71, pm: 1.40, published: 84.1 },
    { probe: "EVAR", task: "NSynth instr.", metric: "accuracy", a0: 75.86, pm: 0.15, published: 75.7 },
  ],

  summaryScores: [
    { measure: "S<sub>mus</sub> (GTZAN, MTT, NSynth I, NSynth P)", marble: "72.04 ± 0.63", evar: "72.43 ± 0.33" },
    { measure: "FMA-small accuracy (reported separately)", marble: "55.50 ± 2.04", evar: "57.62 ± 0.99" },
    { measure: "MTT mAP", marble: "40.49 ± 0.22", evar: "39.59 ± 0.07" },
    { measure: "NSynth pitch accuracy", marble: "89.32 ± 0.33", evar: "89.54 ± 0.11" },
  ],

  framework: [
    ["Model", "Upstream M2D-X (M2D_X_ViT) unchanged, plus one linear CQT head (3,840 → 84)."],
    ["Recipe", "AdamW, lr 1.5 × 10⁻⁴, effective batch 128, 20 warm-up epochs then cosine, mask ratio 0.7, mixed precision. 600 epochs = 46,800 steps."],
    ["Inputs", "Online and EMA encoders see the noisy mix; frozen teacher and CQT target see the clean window."],
    ["Same data per arm", "Every random choice depends only on the seed and sample index, whatever the number of workers."],
    ["Safety checks", "Start-weight check on every run; crash-safe resume that refuses if any setting differs."],
  ],

  next: {
    title: "F1: Prepare the training data on the PC",
    status: "progress",
    steps: [
      "Restore FMA log-mels, CQT arrays and FSD50K noise from Drive (SHA-256 checked per shard).",
      "Pull the latest code and run the full test suite, including the GPU tests for the first time.",
      "Recompute the A0 summary with the corrected bootstrap intervals.",
      "Make the seeded, artist-capped (5 per artist) nested selection of 1k / 2.5k / 5k / 10k tracks.",
      "Compute per-bin CQT statistics of the 10,000 tracks and the noise mean µb.",
    ],
  },

  risks: [
    ["Training code fails on its first GPU run", "Tests and the 300-step pilot run before any full arm"],
    ["A run takes longer than budgeted", "Pilot measures time first; runs in priority order; crash-safe resume"],
    ["Data loading from a hard disk is slow", "Pilot reports clips per second; move data to an SSD if needed"],
    ["Cap of 5 per artist leaves < 10,000 tracks", "Checked first in the selection, decided before any training"],
    ["Small test sets (GTZAN: 290 clips)", "Report intervals; rely on NSynth and MTT for sub-point differences"],
    ["Reference models differ in data and size", "Same protocol for all; comparisons stated as indicative"],
  ],
};

(() => {
  const P = window.VOX_PROGRESS;
  const root = document.getElementById("overview-root");
  if (!P || !root) return;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const chip = (s) => `<span class="status-chip s-${s}">${P.statuses[s]}</span>`;
  const count = (s) => P.experiments.filter((e) => e.status === s).length;
  const order = ["done", "progress", "ready", "untested", "todo"];

  const segs = order.map((s) => ({ s, n: count(s) })).filter((x) => x.n);
  const total = P.experiments.length;

  root.innerHTML = `
  <section class="hero reveal">
    <canvas class="hero-canvas" id="hero-canvas" aria-hidden="true"></canvas>
    <div class="hero-inner">
      <p class="eyebrow">Final Year Project · FYP26-216</p>
      <h1 class="hero-title">Vox: further pre-training <span>M2D</span> on music</h1>
      <p class="hero-lead">Can a small, open, single-GPU further pre-training step bring a general-purpose audio model closer to music-specific foundation models on music tasks?</p>
      <div class="hero-actions">
        <a class="button button-light" href="#demo">Try the live demo</a>
        <a class="button button-ghost" href="#results">See the A0 baseline</a>
      </div>
      <p class="hero-asof"><span class="pulse" aria-hidden="true"></span>Status as of the progress report, ${esc(P.asOf)}</p>
    </div>
  </section>

  <section class="stat-strip">
    ${P.stats.map((s) => `
      <div class="stat reveal">
        <p class="stat-value"><span class="count" data-to="${s.value}" data-format="${s.format}">0</span>${s.suffix || ""}</p>
        <p class="stat-label">${s.label}</p>
      </div>`).join("")}
  </section>

  <section class="ov-panel reveal">
    <div class="ov-head">
      <div>
        <h2 class="ov-title">Where the project stands</h2>
        <p class="ov-sub">${esc(P.summary)}</p>
      </div>
    </div>
    <div class="progress-meter" role="img" aria-label="${segs.map((x) => `${x.n} ${P.statuses[x.s].toLowerCase()}`).join(", ")} of ${total} experiments">
      ${segs.map((x) => `<span class="seg s-${x.s}" style="--w:${(x.n / total) * 100}%"></span>`).join("")}
    </div>
    <ul class="legend">
      ${order.map((s) => `<li>${chip(s)}<span>${P.statusHelp[s]}${count(s) ? ` · <strong>${count(s)}</strong>` : ""}</span></li>`).join("")}
    </ul>
  </section>

  <section class="ov-panel reveal">
    <h2 class="ov-title">Experiment roadmap</h2>
    <p class="ov-sub">Each step depends on the ones before it. Select a step for details.</p>
    <ol class="roadmap">
      ${P.experiments.map((e, i) => `
        <li class="rm-item s-${e.status}" style="--i:${i}">
          <button class="rm-node" type="button" aria-expanded="false" aria-controls="rm-${e.id}">
            <span class="rm-dot">${e.status === "done" ? '<svg viewBox="0 0 24 24"><path d="M6 12.5l4 4 8-9"/></svg>' : e.id.slice(1)}</span>
            <span class="rm-text"><span class="rm-id">${e.id}</span><span class="rm-name">${esc(e.name)}</span><span class="rm-detail">${esc(e.detail)}</span></span>
            ${chip(e.status)}
            <svg class="rm-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>
          </button>
          <div class="rm-body" id="rm-${e.id}" hidden><ul>${e.points.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>
        </li>`).join("")}
    </ol>
  </section>

  <section class="ov-panel reveal">
    <h2 class="ov-title">Research questions</h2>
    <p class="ov-sub">Each question is answered by a contrast between two compute-matched arms. A difference counts only if the 95% paired-bootstrap interval excludes zero.</p>
    <div class="rq-grid">
      ${P.questions.map((q) => `
        <article class="rq-card reveal">
          <header><span class="rq-id">${q.id}</span>${chip(q.status)}</header>
          <h3>${esc(q.title)}</h3>
          <p>${esc(q.text)}</p>
          <p class="rq-by"><strong>Answered by:</strong> ${esc(q.answeredBy)}</p>
          ${q.ready ? `<p class="rq-ready"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12.5l4 4 8-9"/></svg>${esc(q.ready)}</p>` : ""}
        </article>`).join("")}
    </div>
  </section>

  <section class="ov-panel reveal">
    <h2 class="ov-title">The pre-training arms</h2>
    <p class="ov-sub">Every arm starts from the released M2D/0.7 checkpoint and sees the same 6.0 million sample views (600 epochs × 10,000), the same crops, noise clips and order. They differ only in the noise ratio η and which teachers are on.</p>
    <div class="table-wrap">
      <table class="arms-table">
        <thead><tr><th>Arm</th><th>η</th><th>λ<sub>off</sub></th><th>λ<sub>cqt</sub></th><th>Tracks</th><th class="left">What it tests</th><th class="left">Status</th></tr></thead>
        <tbody>${P.arms.map((a) => `<tr class="s-${a.status}"><th>${a.id}</th><td>${a.eta}</td><td>${a.off}</td><td>${a.cqt}</td><td>${a.tracks}</td><td class="left">${esc(a.what)}</td><td class="left">${chip(a.status)}</td></tr>`).join("")}</tbody>
      </table>
    </div>
    <p class="ov-foot">A* is the better of A3 and A4 on the validation splits. Training order: <strong>A3 → A1 → A4 → A2 → A5</strong>, most informative first.</p>
  </section>

  <section class="ov-panel reveal">
    <div class="ov-head">
      <div>
        <h2 class="ov-title">A0 baseline: the evaluation is trustworthy</h2>
        <p class="ov-sub">Acceptance rule: A0 must reproduce each published M2D/0.7 score within 2× the seed SD + 0.5 points. All seven pass.</p>
      </div>
      <p class="big-badge"><span>7/7</span>reproduced</p>
    </div>
    <div class="repro">
      ${P.reproduction.map((r) => {
        const d = r.a0 - r.published, tol = 2 * r.pm + 0.5, w = Math.min(100, (Math.abs(d) / tol) * 50);
        return `
        <div class="repro-row reveal">
          <div class="repro-label"><strong>${r.task}</strong><span>${r.probe} · ${r.metric}</span></div>
          <div class="repro-nums"><span>A0 <b>${r.a0.toFixed(2)}</b> ± ${r.pm.toFixed(2)}</span><span>Published <b>${r.published.toFixed(1)}</b></span></div>
          <div class="repro-gauge" title="Delta ${d >= 0 ? "+" : ""}${d.toFixed(2)} of a ±${tol.toFixed(2)} tolerance">
            <span class="tol"></span><span class="zero"></span>
            <span class="delta ${d < 0 ? "neg" : "pos"}" style="--w:${w}%"></span>
          </div>
          <span class="repro-delta ${d < 0 ? "neg" : "pos"}">${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}</span>
        </div>`; }).join("")}
      <p class="ov-foot">Each bar shows the difference from the published score; the shaded band is the allowed tolerance.</p>
    </div>
    <div class="table-wrap">
      <table class="arms-table summary-table">
        <thead><tr><th class="left">Measure</th><th>MARBLE v1 probe</th><th>EVAR linear probe</th></tr></thead>
        <tbody>${P.summaryScores.map((r) => `<tr><td class="left">${r.measure}</td><td>${r.marble}</td><td>${r.evar}</td></tr>`).join("")}</tbody>
      </table>
    </div>
  </section>

  <div class="ov-two">
    <section class="ov-panel reveal">
      <header class="ov-head"><h2 class="ov-title">Training framework</h2>${chip("untested")}</header>
      <dl class="fw-list">${P.framework.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <p class="ov-foot">The data path is tested on synthetic data; the model and training-loop tests need the GPU PC (RTX A4000, 16 GB).</p>
    </section>
    <section class="ov-panel reveal">
      <header class="ov-head"><h2 class="ov-title">${P.next.title}</h2>${chip(P.next.status)}</header>
      <ol class="next-steps">${P.next.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
      <p class="ov-foot">Then: the 300-step pilot (E4), the five arms, the three data-size runs, and the reference models.</p>
    </section>
  </div>

  <section class="ov-panel reveal">
    <h2 class="ov-title">Risks and mitigations</h2>
    <div class="risk-grid">${P.risks.map(([r, m]) => `<div class="risk"><p class="risk-r">${esc(r)}</p><p class="risk-m">${esc(m)}</p></div>`).join("")}</div>
  </section>`;

  // Roadmap expand / collapse
  root.querySelectorAll(".rm-node").forEach((b) => b.addEventListener("click", () => {
    const open = b.getAttribute("aria-expanded") === "true";
    b.setAttribute("aria-expanded", String(!open));
    document.getElementById(b.getAttribute("aria-controls")).hidden = open;
  }));

  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Count-up numbers
  const fmt = (v, f) => (f === "2dp" ? v.toFixed(2) : Math.round(v).toLocaleString("en-US"));
  function countUp(node) {
    const to = +node.dataset.to, f = node.dataset.format;
    if (reduced) { node.textContent = fmt(to, f); return; }
    const t0 = performance.now(), dur = 1400;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 4);
      node.textContent = fmt(to * e, f);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // Reveal on scroll
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      en.target.classList.add("is-in");
      en.target.querySelectorAll(".count").forEach(countUp);
      if (en.target.classList.contains("count")) countUp(en.target);
      io.unobserve(en.target);
    }
  }, { threshold: 0.12 });
  root.querySelectorAll(".reveal").forEach((n) => io.observe(n));

  // Hero: an animated spectrum of rounded bars
  const canvas = document.getElementById("hero-canvas");
  const ctx = canvas.getContext("2d");
  let raf = 0;
  function frame(t) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.clearRect(0, 0, w, h);
    const bar = 6 * dpr, gap = 5 * dpr, n = Math.ceil(w / (bar + gap));
    const s = t / 1000;
    for (let i = 0; i < n; i++) {
      const x = i / n;
      const v = 0.5 + 0.22 * Math.sin(x * 9 + s * 1.3) + 0.16 * Math.sin(x * 23 - s * 2.1) + 0.1 * Math.sin(x * 51 + s * 3.7);
      const env = 0.35 + 0.65 * Math.sin(Math.PI * x);
      const bh = Math.max(bar, v * env * h * 0.62);
      ctx.fillStyle = `rgba(255, 214, 200, ${0.08 + 0.14 * env})`;
      ctx.beginPath();
      ctx.roundRect(i * (bar + gap), h - bh - h * 0.06, bar, bh, bar / 2);
      ctx.fill();
    }
    if (!reduced) raf = requestAnimationFrame(frame);
  }
  const heroIO = new IntersectionObserver(([en]) => {
    cancelAnimationFrame(raf);
    if (en.isIntersecting) raf = requestAnimationFrame(frame);
  });
  heroIO.observe(canvas);
})();
