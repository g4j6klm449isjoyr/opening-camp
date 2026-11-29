// Practice tab: play your sequences against real replies at your benchmark, then Stockfish.
// Every move gets immediate feedback: off gameplan, decision points, and engine mistakes.
import { Chessground } from "./vendor/chessground.min.js";
import { Chess } from "./vendor/chess.js";
import { getEngine } from "./engine.js";
import { loadBook, benchmark, replies, pickReply, expected, decide, decisions, explored, noteExplored, key } from "./book.js";
import { moveLabel } from "./plan.js";
import { verifiedExpected, verifiedSecondary } from "./verify.js";
import { OPENINGS } from "./secondary.js";
import { secondaryData } from "./book.js";
import { log, logText } from "./log.js";
import { setNode, notesText } from "./note.js";
import { addEvalBar } from "./evalbar.js";
import { renderReviewData } from "./games.js";
import { recordMiss, drillDueHint } from "./drill.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const PREF = "oc.train.v1";
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREF)) || {}; } catch { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREF, JSON.stringify(p)); } catch { /* ignore */ } };
let engine = null;

export async function renderTrain(view, ctx) {
  const book = await loadBook();
  const { rating, bench } = await benchmark();
  const p = { color: "white", common: true, hints: false, op: "", traps: true, ...prefs() };
  const opOpts = (c) => OPENINGS.filter((o) => o.color === c).map((o) => `<option value="${o.id}" ${p.op === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("");
  engine = getEngine();

  view.innerHTML = `<div class="wrap">
    <section class="tr-head">
      <h1>Practice your sequences</h1>
      <a class="btn drill-cta" href="#drill">Drill my mistakes${(() => { const n = drillDueHint(); return n ? ` · ${n} due` : ""; })()} →</a>
      <p class="lede">Your opponent plays what real Lichess players rated around <b>${bench}</b> play here (your blitz ${rating} + 200), then Stockfish at about ${bench}. This updates as your rating moves, in 50-point steps.</p>
      <div class="tr-opts">
        <div class="seg" role="group" aria-label="Your colour">
          ${["white", "black", "random"].map((c) => `<button class="btn ${p.color === c ? "" : "ghost"}" data-color="${c}">${c[0].toUpperCase() + c.slice(1)}</button>`).join("")}
        </div>
        <label class="lvl"><span class="small">Opening</span><select id="opt-op">
          <option value="">My repertoire</option>
          <optgroup label="Secondary openings"><option value="any" ${p.op === "any" ? "selected" : ""}>Any secondary opening (random)</option>
            <option value="any-white" ${p.op === "any-white" ? "selected" : ""}>Any White one</option><option value="any-black" ${p.op === "any-black" ? "selected" : ""}>Any Black one</option></optgroup>
          <optgroup label="White">${opOpts("white")}</optgroup><optgroup label="Black">${opOpts("black")}</optgroup></select></label>
        <label class="chk" id="traps-wrap" ${p.op ? "" : "hidden"}><input type="checkbox" id="opt-traps" ${p.traps ? "checked" : ""}> Opponent falls for traps more often</label>
        <label class="chk"><input type="checkbox" id="opt-common" ${p.common ? "checked" : ""}> Main lines only (85% of games)</label>
        <label class="chk"><input type="checkbox" id="opt-hints" ${p.hints ? "checked" : ""}> Show the next sequence move</label>
        <button class="btn" id="new-game">New game</button>
      </div>
    </section>
    <section class="rv tr">
      <div class="rv-board"><div class="board" id="tr-board"></div>
        <div class="nav"><button class="btn ghost" id="takeback">Take back</button><button class="btn ghost" id="finish">End &amp; review</button><button class="btn ghost" id="to-explore">Explore here</button><button class="btn ghost" id="copy-log">Copy log</button><button class="btn ghost" id="copy-notes">Copy notes</button></div>
      </div>
      <div class="rv-side">
        <div class="pcard" id="status"></div>
        <div id="feedback" class="fb-list"></div>
      </div>
    </section></div>`;

  const S = { color: null, g: null, sans: [], evals: {}, best: {}, fb: [], busy: false, cg: null, over: false };
  const status = view.querySelector("#status"), fbEl = view.querySelector("#feedback");
  const me = () => (S.color === "white" ? "w" : "b");

  function dests() {
    const d = new Map();
    if (S.over || S.g.turn() !== me()) return d;
    for (const m of S.g.moves({ verbose: true })) d.set(m.from, [...(d.get(m.from) || []), m.to]);
    return d;
  }
  function sync() {
    const hist = S.g.history({ verbose: true }), last = hist.at(-1);
    const shapes = [];
    if (p.hints && !S.over && S.g.turn() === me() && S.exp) {
      const e = S.exp;
      e?.moves.forEach((san) => { try { const m = new Chess(S.g.fen()).move(san); shapes.push({ orig: m.from, dest: m.to, brush: "blue" }); } catch { /* */ } });
    }
    setNode({ view: "practice", game: S.id, color: S.color, sans: S.g.history(), fen: S.g.fen() });
    S.cg.set({ fen: S.g.fen(), turnColor: S.g.turn() === "w" ? "white" : "black", lastMove: last ? [last.from, last.to] : undefined,
      check: S.g.inCheck(), movable: { color: S.over ? undefined : S.color, dests: dests() }, drawable: { autoShapes: shapes } });
  }
  function setStatus(html) { status.innerHTML = html; }
  function renderFb() {
    fbEl.innerHTML = S.fb.slice().reverse().map((f) => `<div class="fb ${f.kind}">
      <b>${esc(f.title)}</b><span>${f.html}</span></div>`).join("");
  }

  async function opponentMove() {
    if (S.over) return;
    S.busy = true;
    const fen = S.g.fen();
    let r = null, src;
    if (S.op) {
      const line = S.op.line.split(" "), n = S.sans.length;
      const trap = p.traps && Math.random() < 0.6 && secondaryData().openings.find((o) => o.id === S.op.id)?.traps.find((t) => t.sans.join() === S.sans.join());
      if (n < line.length && line.slice(0, n).join() === S.sans.join()) { S.g.move(line[n]); src = `the ${S.op.name} line`; }
      else if (trap) { S.g.move(trap.san); src = `a trap ${Math.round(100 * trap.share)}% of players at ${bench} fall into`; }
      else r = pickReply(fen, bench, p.common, true);
    } else r = pickReply(fen, bench, p.common);
    if (src) { /* played above */ }
    else if (r) { S.g.move(r.san); src = `real ${bench}-level reply (${Math.round(r.share * 100)}% of games)`; }
    else {
      setStatus(`<span class="small">Stockfish is thinking…</span>`);
      const u = await engine.play(fen, bench);
      S.g.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || "q" });
      src = `Stockfish ~${bench}`;
    }
    S.sans.push(S.g.history().at(-1));
    afterMove();
    if (S.over) return;
    const k = S.sans.length;
    const a = await engine.analyse(S.g.fen());
    S.evals[k] = a.cp; S.best[k] = a.best; showBar(k);
    const exp = await expectNow(S.sans);
    S.exp = exp;
    S.busy = false;
    sync();
    log("opponent-move", { game: S.id, ply: k - 1, san: S.sans[k - 1], src, fen: S.g.fen() });
    let html = `<span class="small">Opponent: ${moveLabel(k - 1, S.sans[k - 1])} · ${esc(src)}</span>`;
    if (exp?.kind === "fork") {
      const ex = explored()[exp.key] || {};
      html += `<div class="decision"><b>Decision point.</b> Stockfish rates ${exp.moves.map((m) => `<b>${esc(m)}</b>`).join(" and ")} as equally good here. Try each a few times, then pick one: after that, the other counts as a mistake.
        <div class="dec-opts">${exp.moves.map((m) => `<span>${esc(m)}: tried ${ex[m] || 0}×</span><button class="btn ghost" data-choose="${esc(m)}" data-key="${esc(exp.key)}">Choose ${esc(m)}</button>`).join("")}</div></div>`;
    } else if (exp?.kind === "fix") {
      html += `<p class="small">Here the plain sequence move is weak, so the gameplan plays <b>${esc(exp.moves[0])}</b> instead.</p>`;
    } else if (exp?.kind === "punish") {
      html += `<p><b>Trap!</b> ${esc(exp.note)}</p>`;
    } else if (exp?.kind === "engine" && p.hints) {
      html += `<p class="small">${esc(exp.note)}</p>`;
    }
    setStatus(html + `<p class="small">Your move.</p>`);
  }

  function afterMove() {
    if (S.g.isGameOver()) {
      S.over = true;
      const res = S.g.isCheckmate() ? (S.g.turn() === me() ? "You were checkmated" : "Checkmate, you win") : "Draw";
      setStatus(`<b>${res}.</b> <button class="btn" id="rv-now">Review</button>`);
    }
    sync();
  }

  async function onUser(from, to) {
    if (S.busy || S.over) return;
    const before = S.sans.slice();
    const ply = before.length;
    const exp = S.exp || await expectNow(before);
    let mv;
    try { mv = S.g.move({ from, to, promotion: "q" }); } catch { sync(); return; }
    S.sans.push(mv.san);
    S.busy = true;
    sync();

    // positions you get wrong go to Drill
    const miss = (m) => {
      const c = new Chess(), path = before.map((s) => { const x = c.move(s); return x.from + x.to + (x.promotion || ""); });
      recordMiss({ ...m, fen: fenAt(before), color: S.color, played: mv.san, ply, path, prev: path.at(-1) || null,
        prevFen: ply ? fenAt(before.slice(0, -1)) : null, system: S.op ? S.op.name : "My repertoire" });
    };
    // gameplan verdict (instant)
    let planFb = null;
    if (exp) {
      if (exp.kind === "fork") noteExplored(exp.key, mv.san);
      if (!exp.moves.includes(mv.san) && !exp.soft) {
        planFb = { kind: "off", title: `Off gameplan: ${moveLabel(ply, mv.san)}`,
          html: exp.kind === "decided" ? `You chose <b>${esc(exp.moves[0])}</b> here.`
            : exp.kind === "fix" ? `Gameplan: <b>${esc(exp.moves[0])}</b> (the sequence, corrected by Stockfish).`
            : exp.kind === "engine" ? `${esc(exp.note)}`
            : exp.kind === "line" ? `The ${esc(S.op.name)} line plays <b>${esc(exp.moves[0])}</b> here.`
            : `The sequence says <b>${esc(exp.moves.join(" or "))}</b>.` };
        S.fb.push(planFb); renderFb();
        miss({ type: "plan", answers: exp.moves, note: planFb.html.replace(/<[^>]+>/g, "").replace(/\.$/, "") });
      }
    }
    // engine verdict
    if (S.evals[ply] === undefined) { const a0 = await engine.analyse(new Chess(fenAt(before)).fen()); S.evals[ply] = a0.cp; S.best[ply] = a0.best; }
    const a1 = await engine.analyse(S.g.fen());
    S.evals[ply + 1] = a1.cp; S.best[ply + 1] = a1.best; showBar(ply + 1);
    const loss = Math.max(0, wp(S.evals[ply]) - wp(-a1.cp));
    // a gambit's own line moves give up material on purpose: never call them mistakes
    const onLine = exp?.kind === "line" && exp.moves.includes(mv.san);
    const kind = onLine ? null : loss >= 15 ? "blunder" : loss >= 10 ? "mistake" : loss >= 5 ? "inaccuracy" : null;
    if (kind) {
      const b = S.best[ply];
      let bestSan = b;
      try { bestSan = new Chess(fenAt(before)).move({ from: b.slice(0, 2), to: b.slice(2, 4), promotion: b[4] || "q" }).san; } catch { /* */ }
      if (kind !== "inaccuracy" && bestSan && bestSan !== b) miss({ type: "engine", answers: [bestSan], cost: loss, kind });
      S.fb.push({ kind, title: `${kind[0].toUpperCase() + kind.slice(1)}: ${moveLabel(ply, mv.san)}`, html: `Costs ${loss.toFixed(0)} points of winning chance. Stockfish plays <b>${esc(bestSan)}</b>.` });
      renderFb();
    } else if (!planFb && exp) {
      S.fb.push({ kind: "good", title: `${moveLabel(ply, mv.san)} ✓`, html: exp.kind === "fork" ? "Decision-point move."
        : onLine ? `On the ${esc(S.op.name)} line${loss >= 5 ? ` (Stockfish says it costs ${loss.toFixed(0)} points: that's the gambit)` : ""}.`
        : exp.kind === "punish" ? (exp.moves.includes(mv.san) ? "Trap punished." : "Fine, but not the punishment.")
        : exp.soft ? "Good move." : "On the sequence." });
      renderFb();
    }
    log("my-move", { game: S.id, ply, san: mv.san, fenBefore: fenAt(before), expected: exp && { kind: exp.kind, moves: exp.moves, overruled: exp.overruled || null },
      evalBefore: S.evals[ply], evalAfter: a1.cp, loss: +loss.toFixed(1), verdict: kind || "ok", offPlan: !!planFb });
    S.exp = null;
    afterMove();
    if (!S.over) await opponentMove();
    S.busy = false;
  }

  // S.evals[i] is side-to-move POV at position i; the bar wants White's view
  function showBar(i) { const cp = S.evals[i]; if (cp == null) return; const white = i % 2 === 0 ? cp : -cp; Math.abs(white) >= 1000 ? S.bar.set(null, white > 0 ? 1 : -1) : S.bar.set(white); }

  const expectNow = (sans) => (S.op ? verifiedSecondary(sans, S.op) : verifiedExpected(sans, S.color, ctx.plan));
  function pickOp() {
    if (!p.op) return null;
    const pool = p.op === "any" ? OPENINGS : p.op === "any-white" ? OPENINGS.filter((o) => o.color === "white") : p.op === "any-black" ? OPENINGS.filter((o) => o.color === "black") : OPENINGS.filter((o) => o.id === p.op);
    return pool[Math.floor(Math.random() * pool.length)] || null;
  }

  function fenAt(sans) { const g = new Chess(); sans.forEach((s) => g.move(s)); return g.fen(); }

  async function newGame() {
    S.op = pickOp();
    S.color = S.op ? S.op.color : p.color === "random" ? (Math.random() < 0.5 ? "white" : "black") : p.color;
    S.id = `g${Date.now().toString(36)}`; S.exp = null;
    S.g = new Chess(); S.sans = []; S.evals = {}; S.best = {}; S.fb = []; S.over = false; S.busy = false;
    renderFb();
    S.cg?.destroy?.();
    S.bar ||= addEvalBar(view.querySelector("#tr-board"), S.color);
    S.bar.orient(S.color); S.bar.set(0);
    S.cg = Chessground(view.querySelector("#tr-board"), {
      orientation: S.color, coordinates: true, movable: { free: false, color: S.color, showDests: true, events: { after: onUser } },
      premovable: { enabled: false }, drawable: { enabled: false },
    });
    sync();
    log("game-start", { game: S.id, color: S.color, bench, common: p.common, secondary: S.op?.id || null });
    const opTxt = S.op ? `Drilling the <b>${esc(S.op.name)}</b>: ${esc(S.op.line.split(" ").map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}.${s}` : s)).join(" "))}. ` : "";
    if (S.color === "black") { setStatus(opTxt); await opponentMove(); }
    else { S.exp = await expectNow([]); sync(); setStatus(`<span class="small">${opTxt}You have White. Your move.</span>`); }
  }

  function review() {
    const r = { id: null, createdAt: Date.now(), speed: "practice", userColor: S.color, status: S.over ? "mate" : "practice",
      winner: null, white: { name: S.color === "white" ? "You" : `Practice ${bench}` }, black: { name: S.color === "black" ? "You" : `Practice ${bench}` },
      opening: {}, moves: S.sans, evals: S.sans.map((_, i) => S.evals[i] ?? 0).concat([S.evals[S.sans.length] ?? 0]).map((cp, i) => (i % 2 === 0 ? cp : -cp)),
      best: S.sans.map((_, i) => { const b = S.best[i]; if (!b) return null; try { return new Chess(fenAt(S.sans.slice(0, i))).move({ from: b.slice(0, 2), to: b.slice(2, 4), promotion: b[4] || "q" }).san; } catch { return null; } }) };
    r.white.rating = r.black.rating = "";
    if (S.op) r.opening = { name: S.op.name };
    renderReviewData(view, ctx, r, { back: "#train", backLabel: "Practice", sec: S.op });
  }

  view.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.color) { p.color = b.dataset.color; savePrefs(p); view.querySelectorAll("[data-color]").forEach((x) => x.classList.toggle("ghost", x !== b)); newGame(); }
    else if (b.id === "new-game") newGame();
    else if (b.id === "takeback" && !S.busy) {
      let n = S.g.turn() === me() ? 2 : 1;
      if (S.sans.length < n) n = S.sans.length;
      for (let i = 0; i < n; i++) { S.g.undo(); S.sans.pop(); }
      S.over = false; S.fb.push({ kind: "info", title: "Took back", html: "Try again." }); renderFb();
      log("takeback", { game: S.id, ply: S.sans.length });
      S.exp = await verifiedExpected(S.sans, S.color, ctx.plan); sync();
      setStatus(`<span class="small">Your move.</span>`);
    } else if (b.id === "finish" || b.id === "rv-now") review();
    else if (b.id === "to-explore") location.hash = "#x-" + [...S.g.history({ verbose: true }).map((m) => m.from + m.to + (m.promotion || "")), S.color[0]].join("-");
    else if (b.id === "copy-log" || b.id === "copy-notes") {
      const txt = b.id === "copy-log" ? logText() : notesText() || "(no notes yet)";
      navigator.clipboard.writeText(txt).then(() => setStatus(`<p>${b.id === "copy-log" ? "Log" : "Notes"} copied. Paste it to Claude.</p>`), () => setStatus(`<p>The browser blocked copying.</p>`));
    }
    else if (b.dataset.choose) { decide(b.dataset.key, b.dataset.choose); setStatus(`<p>Chosen: <b>${esc(b.dataset.choose)}</b>. From now on the other move counts as off gameplan.</p>`); sync(); }
  });
  view.querySelector("#opt-op").addEventListener("change", (e) => { p.op = e.target.value; savePrefs(p); view.querySelector("#traps-wrap").hidden = !p.op; newGame(); });
  view.querySelector("#opt-traps").addEventListener("change", (e) => { p.traps = e.target.checked; savePrefs(p); });
  view.querySelector("#opt-common").addEventListener("change", (e) => { p.common = e.target.checked; savePrefs(p); });
  view.querySelector("#opt-hints").addEventListener("change", (e) => { p.hints = e.target.checked; savePrefs(p); sync(); });
  newGame();
}
