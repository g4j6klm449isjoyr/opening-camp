// Explore: a free analysis board over your lines. Move either side, pick the replies real
// players choose, look at Stockfish, and leave questions on any position for Claude.
import { Chessground } from "./vendor/chessground.min.js";
import { Chess } from "./vendor/chess.js";
import { getEngine } from "./engine.js";
import { loadBook, benchmark, movesAt, levelChoices, expected, key, secondaryData } from "./book.js";
import { OPENINGS } from "./secondary.js";
import { moveLabel, checkPlan, SYSTEMS, slotFor } from "./plan.js";
import { verifiedExpected } from "./verify.js";
import { log } from "./log.js";
import { setNode } from "./note.js";
import { addEvalBar } from "./evalbar.js";
import { returnPoint } from "./games.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ARTIFACT_URL = "https://claude.ai/artifact/NjidkdgqgmH5zF5hQUGXpA";
const PREF = "oc.explore.v1";
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREF)) || {}; } catch { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREF, JSON.stringify(p)); } catch { /* */ } };
export const pathHash = (ucis) => "x" + (ucis.length ? "-" + ucis.join("-") : "");

// Questions live in the artifact's database (Claude reads them later); elsewhere we link there.
let dbP = null;
const questionsDb = () => (dbP ||= (window.claude?.use ? window.claude.use("db").catch(() => null) : Promise.resolve(null)));

export async function renderExplore(view, ctx, ucisIn = []) {
  await loadBook();
  const { rating, bench } = await benchmark();
  const p = { you: "white", engine: true, level: "bench", sec: null, ...prefs() };
  if (p.sec && !OPENINGS.some((o) => o.id === p.sec)) p.sec = null;
  const secOf = () => OPENINGS.find((o) => o.id === p.sec);
  const secData = (id) => secondaryData().openings.find((o) => o.id === id);
  const LV = levelChoices(rating, bench);
  if (!LV.some((l) => l.id === p.level)) p.level = "bench";
  const S = { line: [], cur: 0, alts: {}, token: 0, planToken: 0 };
  // a trailing "w"/"b" in the link fixes your colour (links from your games and Practice)
  const fixed = ucisIn.find((u) => u === "w" || u === "b");
  ucisIn = ucisIn.filter((u) => u.length >= 4);
  if (fixed) p.you = fixed === "w" ? "white" : "black";
  S.manual = !!fixed;
  // replay the incoming path
  { const g = new Chess(); for (const u of ucisIn) { try { const m = g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); S.line.push({ san: m.san, uci: u }); } catch { break; } } S.cur = S.line.length; }

  // Which side are you? Score both colours against your gameplan; the side whose moves follow
  // its sequence is you. Ties go to whoever's first move is the start of your system.
  function inferColour() {
    const sans = S.line.map((m) => m.san);
    if (!sans.length) return p.you;
    const score = (color) => {
      try {
        const cp = checkPlan(sans, color, ctx.plan);
        return cp.steps.filter((s) => s.kind === "plan" || s.kind === "order").length - cp.steps.filter((s) => s.kind === "off").length;
      } catch { return -99; }
    };
    const w = score("white"), b = score("black");
    if (w !== b) return w > b ? "white" : "black";
    const firstOk = (color) => { const s = SYSTEMS[ctx.plan[slotFor(color, sans)]]; return !!s && s.first.includes(sans[color === "white" ? 0 : 1]?.replace(/[+#]/g, "")); };
    if (firstOk("white") !== firstOk("black")) return firstOk("white") ? "white" : "black";
    return p.you;
  }

  view.innerHTML = `<div class="wrap">
    <section class="tr-head">
      ${(() => { const rp = returnPoint(); return rp?.href ? `<a class="btn ghost back-rv" href="${esc(rp.href)}">← Back to ${esc(rp.label)}</a>` : ""; })()}
      <h1>Explore</h1>
      <p class="lede">Move either side, choose the replies real players at ${bench} make, check Stockfish, and leave a question on any position for Claude.</p>
      <div class="tr-opts">
        <label class="lvl"><span class="small">Openings</span>
          <select id="ex-open"><option value="">My repertoire</option>
            <optgroup label="Secondary openings: White">${OPENINGS.filter((o) => o.color === "white").map((o) => `<option value="${o.id}" ${p.sec === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</optgroup>
            <optgroup label="Secondary openings: Black">${OPENINGS.filter((o) => o.color === "black").map((o) => `<option value="${o.id}" ${p.sec === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</optgroup>
          </select></label>
        <div class="seg" role="group" aria-label="You are">${["white", "black"].map((c) => `<button class="btn ${p.you === c ? "" : "ghost"}" data-you="${c}">I'm ${c === "white" ? "White" : "Black"}</button>`).join("")}</div>
        <span class="small" id="you-auto"></span>
        <label class="chk"><input type="checkbox" id="ex-engine" ${p.engine ? "checked" : ""}> Engine lines</label>
        <button class="btn ghost" id="ex-reset">Start position</button>
      </div>
    </section>
    <section class="rv tr">
      <div class="rv-board"><div class="board" id="ex-board"></div>
        <div class="nav"><button class="btn ghost" data-go="first" aria-label="Start">⏮</button><button class="btn ghost" data-go="prev" aria-label="Back">◀</button>
          <button class="btn ghost" data-go="next" aria-label="Forward">▶</button><button class="btn ghost" data-go="last" aria-label="End">⏭</button></div>
        <div class="moves" id="ex-moves"></div>
      </div>
      <div class="rv-side">
        <div class="pcard" id="ex-node"></div>
        <div class="pcard" id="ex-engine-card"></div>
        <div class="pcard" id="ex-q"></div>
      </div>
    </section></div>`;

  const nodeEl = view.querySelector("#ex-node"), engEl = view.querySelector("#ex-engine-card"), qEl = view.querySelector("#ex-q");
  const g = () => { const c = new Chess(); S.line.slice(0, S.cur).forEach((m) => c.move(m.san)); return c; };
  const sans = () => S.line.slice(0, S.cur).map((m) => m.san);
  const ucis = () => S.line.slice(0, S.cur).map((m) => m.uci);
  const prefix = () => ucis().join("-");

  const bar = addEvalBar(view.querySelector("#ex-board"), p.you);
  const cg = Chessground(view.querySelector("#ex-board"), {
    orientation: p.you, coordinates: true, movable: { free: false, showDests: true, events: { after: (o, d) => play(o + d) } },
    drawable: { enabled: true }, premovable: { enabled: false },
  });

  function play(uci) {
    const c = g();
    let m;
    try { m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || "q" }); } catch { draw(); return; }
    const u = m.from + m.to + (m.promotion || "");
    if (S.line[S.cur]?.uci !== u) {
      if (S.line[S.cur]) (S.alts[prefix()] ||= new Set()).add(JSON.stringify(S.line[S.cur]));
      S.line = S.line.slice(0, S.cur).concat([{ san: m.san, uci: u }]);
    }
    S.cur++;
    draw();
  }

  function draw() {
    if (!S.manual && !p.sec) {
      const was = p.you;
      p.you = inferColour();
      if (p.you !== was) { bar.orient(p.you); view.querySelectorAll("[data-you]").forEach((x) => x.classList.toggle("ghost", x.dataset.you !== p.you)); }
    }
    const autoEl = view.querySelector("#you-auto");
    if (autoEl) autoEl.textContent = S.manual || p.sec ? "" : "picked automatically from your moves";
    const c = g(), turn = c.turn() === "w" ? "white" : "black";
    const dests = new Map();
    for (const m of c.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) || []), m.to]);
    const last = S.line[S.cur - 1];
    S.planShapes = []; S.engShapes = [];
    const shapes = [];
    cg.set({ fen: c.fen(), turnColor: turn, orientation: p.you, lastMove: last ? [last.uci.slice(0, 2), last.uci.slice(2, 4)] : undefined, check: c.inCheck(),
      movable: { color: turn, dests }, drawable: { autoShapes: shapes } });
    try { history.replaceState(null, "", "#" + pathHash(ucis()) + (S.manual ? "-" + p.you[0] : "")); } catch { /* */ }
    setNode({ view: "explore", color: p.you, sans: S.line.slice(0, S.cur).map((m) => m.san), fen: c.fen() });

    // move list
    view.querySelector("#ex-moves").innerHTML = S.line.map((m, i) => `<button data-ply="${i + 1}" class="mv-b" ${i + 1 === S.cur ? "aria-current" : ""}>${i % 2 === 0 ? `<i>${i / 2 + 1}.</i>` : ""}${esc(m.san)}</button>`).join("") || `<span class="small">Make a move, or pick one from the lists.</span>`;

    // node panel: whose move, gameplan or real replies, alternatives
    const here = S.cur ? `After ${moveLabel(S.cur - 1, S.line[S.cur - 1].san)}` : "Start position";
    let html = `<span class="small">${esc(here)} · ${turn === p.you ? "your move" : "opponent to move"}</span>`;
    if (p.sec) html += secCard(c);
    else if (turn === p.you) html += `<div id="ex-plan"><span class="small">Checking your gameplan move with Stockfish…</span></div>`;
    const rs = movesAt(c.fen(), p.level, bench);
    html += `<div class="lvl"><label for="ex-level" class="small">${turn === p.you ? "What others play here" : "Replies"} at</label>
      <select id="ex-level">${LV.map((l) => `<option value="${l.id}" ${String(l.id) === String(p.level) ? "selected" : ""}>${esc(l.label)}</option>`).join("")}</select></div>`;
    html += rs.length
      ? `<div class="rlist">${rs.slice(0, 8).map((r) => `<button class="rrow" data-san="${esc(r.san)}"><b>${esc(r.san)}</b><span class="rbar"><i style="width:${(100 * r.share).toFixed(0)}%"></i></span><span>${(100 * r.share).toFixed(0)}%</span></button>`).join("")}</div>
         <p class="small">${Math.round(rs.reduce((a, r) => a + r.n, 0)).toLocaleString()} games</p>`
      : `<p class="small">No game data for this position at this level (rare, or outside your lines). You can still move any piece.</p>`;
    const alts = [...(S.alts[prefix()] || [])].map((j) => JSON.parse(j)).filter((m) => m.uci !== S.line[S.cur]?.uci);
    if (alts.length) html += `<p class="small" style="margin-top:8px">Also looked at here: ${alts.map((m) => `<button class="mchip" data-san="${esc(m.san)}">${esc(m.san)}</button>`).join(" ")}</p>`;
    nodeEl.innerHTML = html;
    if (turn === p.you && !p.sec) fillPlan(c);
    runEngine(c);
    showQuestions(c);
  }

  // secondary opening card: what it is, how it scores at your levels, and the traps that work
  function secCard(c) {
    const op = secOf(), d = secData(op.id);
    const line = op.line.split(" "), here = sans();
    const onLine = here.length <= line.length ? line.slice(0, here.length).join() === here.join() : here.slice(0, line.length).join() === line.join();
    const nextLine = onLine && here.length < line.length ? line[here.length] : null;
    const lineText = line.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}.${s}` : s)).join(" ");
    let h = `<div class="sec"><h3>${esc(op.name)} <span class="small">(you play ${op.color})</span></h3><p class="small">${esc(op.why)}</p>
      <p class="small">Start line: <button class="mchip" data-secline="1">${esc(lineText)}</button></p>`;
    if (nextLine) h += `<p>Next move of the line: <button class="mchip" data-san="${esc(nextLine)}">${esc(nextLine)}</button></p>`;
    if (!d) return h + `<p class="small">Real-game data and traps for this opening are still being built. Stockfish works now.</p></div>`;
    const sc = d.score.filter((s) => s.games >= 200);
    if (sc.length) h += `<p class="small">Your score with it on Lichess: ${sc.map((s) => `${s.level === "masters" ? "Masters" : s.level + "–" + (s.level + 199)}: <b>${s.score}%</b>`).join(" · ")}</p>`;
    const traps = d.traps.filter((t) => t.sans.join() === here.join() || t.sans.slice(0, here.length).join() === here.join());
    if (d.traps.length) {
      h += `<h3>Traps that work at your level</h3>` + (traps.length ? traps.map((t, i) => {
        const at = moveLabel(t.sans.length, t.san);
        return `<button class="eline" data-trap="${d.traps.indexOf(t)}"><b>${esc(at)}?</b> <span>${Math.round(100 * t.share)}% of players at ${bench} play it · costs them ${Math.round(t.loss)} points · punish: <b>${esc(t.punish || "?")}</b></span></button>`;
      }).join("") : `<p class="small">None further down this line.</p>`);
    }
    return h + `</div>`;
  }
  function loadLine(list) {
    const c = new Chess(); S.line = [];
    for (const s of list) { const m = c.move(s); S.line.push({ san: m.san, uci: m.from + m.to + (m.promotion || "") }); }
    S.cur = S.line.length; draw();
  }

  async function fillPlan(c) {
    const t = ++S.planToken;
    const exp = await verifiedExpected(sans(), p.you, ctx.plan);
    const el = view.querySelector("#ex-plan");
    if (!el || t !== S.planToken || !exp) return;
    const label = { plan: "Your sequence says", fix: "Gameplan (Stockfish-corrected)", decided: "You chose", fork: "Decision point: equal options", engine: "Gameplan here: Stockfish's move" }[exp.kind];
    el.innerHTML = `<h3>${label}</h3><div class="mlist">${exp.moves.map((s) => `<button class="mchip" data-san="${esc(s)}">${esc(s)}</button>`).join("")}</div>${exp.note ? `<p class="small">${esc(exp.note)}</p>` : ""}`;
    S.planShapes = [];
    exp.moves.forEach((san) => { try { const m = new Chess(c.fen()).move(san); S.planShapes.push({ orig: m.from, dest: m.to, brush: "blue", modifiers: { lineWidth: 6 } }); } catch { /* */ } });
    setShapes();
  }
  // engine arrows (green, thicker = better) under the gameplan arrows (thin blue)
  function setShapes() { cg.set({ drawable: { autoShapes: [...(S.engShapes || []), ...(S.planShapes || [])] } }); }

  async function runEngine(c) {
    if (c.isGameOver()) { engEl.innerHTML = `<span class="small">Game over.</span>`; return; }
    const t = ++S.token;
    bar.orient(p.you); bar.set(null);
    engEl.innerHTML = p.engine ? `<span class="small">Stockfish thinking…</span>` : `<span class="small">Engine lines off (the bar stays on).</span>`;
    const show = (ls, final) => {
      if (t !== S.token || !ls?.length) return;
      const sign = c.turn() === "w" ? 1 : -1;
      bar.set(ls[0].mate != null ? null : sign * ls[0].cp, ls[0].mate != null ? sign * ls[0].mate : null);
      if (!p.engine) return;
      // arrow width by how much worse than the best line (in centipawns)
      S.engShapes = ls.map((l, i) => ({ orig: l.pv[0].slice(0, 2), dest: l.pv[0].slice(2, 4), brush: i === 0 ? "green" : "paleGreen",
        modifiers: { lineWidth: Math.max(3, Math.round([16, 11, 8][i] - Math.min(ls[0].cp - l.cp, 150) / 25)) } }));
      setShapes();
      renderLines(ls, sign, final);
    };
    const ls = await getEngine().linesLatest("explore", c.fen(), 16, p.engine ? 3 : 1, (x) => show(x, false));
    show(ls, true);
  }
  function renderLines(ls, sign, final) {
    const c = g();
    const fmt = (l) => (l.mate != null ? `#${sign * l.mate}` : `${(sign * l.cp / 100 >= 0 ? "+" : "")}${(sign * l.cp / 100).toFixed(2)}`);
    engEl.innerHTML = `<span class="small">Stockfish, depth ${ls[0].depth || ""}${final ? "" : "…"} · + is good for White · thicker arrow = better</span>` + ls.map((l) => {
      const cc = new Chess(c.fen());
      const pv = [];
      for (const u of l.pv.slice(0, 8)) { try { pv.push(cc.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch { break; } }
      return `<button class="eline" data-uci="${esc(l.pv[0])}"><b>${fmt(l)}</b> <span>${esc(pv.join(" "))}</span></button>`;
    }).join("");
  }

  // ---------------------------------------------------------------- questions
  let qUnsub = null, allQs = [];
  async function startQuestions() {
    const db = await questionsDb();
    if (!db) return;
    let timer = setTimeout(() => { qEl.querySelector(".qnote")?.replaceChildren(document.createTextNode("Questions can't be reached right now.")); }, 10000);
    qUnsub = db.collection("questions").orderBy("createdAt", "desc").limit(500).onSnapshot((snap) => {
      if (!snap.fromCache) clearTimeout(timer);
      allQs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      showQuestions(g());
    }, () => clearTimeout(timer));
  }
  async function showQuestions(c) {
    const db = await questionsDb();
    const k = key(c.fen());
    if (!db) {
      qEl.innerHTML = `<h3>Question for Claude</h3><p class="small">Questions are saved in the Claude version of this app, where Claude can read them.
        <a href="${ARTIFACT_URL}#${pathHash(ucis())}" target="_blank" rel="noopener">Ask about this position there</a>.</p>`;
      return;
    }
    const mine = allQs.filter((q) => q.key === k);
    const open = allQs.filter((q) => !q.answer).length;
    qEl.innerHTML = `<h3>Question for Claude</h3>
      <form id="qform"><textarea id="qtext" rows="3" placeholder="e.g. Why is Bf5 bad here? What's the plan if they play h4?"></textarea>
      <button class="btn">Save question</button></form>
      <p class="small qnote">${allQs.length ? `${open} open question${open === 1 ? "" : "s"} in total. Ask Claude in chat to answer them.` : "Saved questions stay with this position; ask Claude in chat to go through them."}</p>
      ${mine.map((q) => `<div class="qa"><p><b>Q:</b> ${esc(q.text)}</p>${q.answer ? `<p><b>Claude:</b> ${esc(q.answer)}</p>` : `<p class="small">Waiting for an answer</p>`}</div>`).join("")}
      ${allQs.length ? `<details><summary class="small">All questions</summary>${allQs.map((q) => `<a class="qlink" href="#${esc(q.path)}">${esc(q.moveText || "Start")}: ${esc(q.text)}${q.answer ? " ✓" : ""}</a>`).join("")}</details>` : ""}`;
    qEl.querySelector("#qform").addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = qEl.querySelector("#qtext").value.trim();
      if (!text) return;
      const btn = qEl.querySelector("#qform button");
      btn.disabled = true;
      try {
        await db.collection("questions").add({ key: k, fen: c.fen(), path: pathHash(ucis()), you: p.you,
          moveText: sans().map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}.${s}` : s)).join(" "), text, createdAt: Date.now() });
        qEl.querySelector("#qtext").value = "";
      } catch (err) { qEl.querySelector(".qnote").textContent = `Couldn't save: ${err?.code || "error"}.`; }
      btn.disabled = false;
    });
  }

  view.querySelector(".rv").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.closest("form")) return;
    if (b.dataset.ply) { S.cur = +b.dataset.ply; draw(); }
    else if (b.dataset.go) { S.cur = Math.max(0, Math.min(S.line.length, { first: 0, prev: S.cur - 1, next: S.cur + 1, last: S.line.length }[b.dataset.go])); draw(); }
    else if (b.dataset.san) { const m = new Chess(g().fen()).move(b.dataset.san); play(m.from + m.to + (m.promotion || "")); }
    else if (b.dataset.uci) play(b.dataset.uci);
    else if (b.dataset.secline) loadLine(secOf().line.split(" "));
    else if (b.dataset.trap) { const t = secData(p.sec).traps[+b.dataset.trap]; loadLine([...t.sans, t.san]); }
  });
  view.querySelector(".tr-head").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.you) { p.you = b.dataset.you; S.manual = true; savePrefs(p); view.querySelectorAll("[data-you]").forEach((x) => x.classList.toggle("ghost", x !== b)); draw(); }
    if (b.id === "ex-reset") { S.line = []; S.cur = 0; S.manual = false; draw(); }
  });
  nodeEl.addEventListener("change", (e) => { if (e.target.id === "ex-level") { p.level = e.target.value === "bench" ? "bench" : +e.target.value; savePrefs(p); draw(); } });
  view.querySelector("#ex-open").addEventListener("change", (e) => {
    p.sec = e.target.value || null; savePrefs(p);
    const op = secOf();
    if (op) { p.you = op.color; view.querySelectorAll("[data-you]").forEach((x) => x.classList.toggle("ghost", x.dataset.you !== p.you)); loadLine(op.line.split(" ")); }
    else { S.line = []; S.cur = 0; draw(); }
  });
  view.querySelector("#ex-engine").addEventListener("change", (e) => { p.engine = e.target.checked; savePrefs(p); draw(); });
  ctx.onKey((e) => { if (e.key === "ArrowLeft" && S.cur > 0) { S.cur--; draw(); } if (e.key === "ArrowRight" && S.cur < S.line.length) { S.cur++; draw(); } });
  ctx.onLeave?.(() => qUnsub?.());
  draw();
  startQuestions();
}
