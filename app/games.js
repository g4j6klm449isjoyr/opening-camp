// Games tab: list of reviewed games, and the review screen for one game.
import { Chessground } from "./vendor/chessground.min.js";
import { Chess } from "./vendor/chess.js";
import { checkPlan, moveLabel } from "./plan.js";
import { loadBook, gameplanSteps } from "./book.js";
import { addEvalBar } from "./evalbar.js";
import { setNode } from "./note.js";
import { getEngine } from "./engine.js";

const USER = "hawkmelee";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const RESULT = { win: "Win", loss: "Loss", draw: "Draw" };

async function getJSON(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(r.status);
  return r.json();
}

// Convert a Lichess game export into the review shape (engine data only if Lichess analysed it).
function fromLichess(g) {
  const white = g.players.white.user?.id === USER;
  const moves = (g.moves || "").split(" ").filter(Boolean);
  let evals = null;
  if (g.analysis?.length) {
    evals = [20, ...g.analysis.map((a) => (a.mate != null ? (a.mate > 0 ? 1000 : -1000) : a.eval))];
  }
  return {
    id: g.id, createdAt: g.createdAt, speed: g.speed, clock: g.clock, status: g.status, winner: g.winner,
    userColor: white ? "white" : "black",
    white: { name: g.players.white.user?.name || "?", rating: g.players.white.rating },
    black: { name: g.players.black.user?.name || "?", rating: g.players.black.rating },
    opening: g.opening || {}, moves, evals, best: null, source: "lichess",
  };
}

function resultOf(r) {
  return !r.winner ? "draw" : r.winner === r.userColor ? "win" : "loss";
}

// Per-ply loss in winning chance for the side that moved.
function losses(r) {
  if (!r.evals) return [];
  return r.moves.map((_, i) => {
    const sign = i % 2 === 0 ? 1 : -1;
    const loss = Math.max(0, wp(sign * r.evals[i]) - wp(sign * r.evals[i + 1]));
    return { ply: i, loss, kind: loss >= 15 ? "blunder" : loss >= 10 ? "mistake" : loss >= 5 ? "inaccuracy" : null };
  });
}

/* ------------------------------------------------------------------- list */
export async function renderGames(view, ctx) {
  view.innerHTML = `<div class="wrap"><section><h1>Game reviews</h1><p class="lede">Loading…</p></section></div>`;
  let index = [];
  try { index = await getJSON("data/reviews/index.json", { cache: "no-cache" }); } catch { /* none yet */ }
  let latest = null;
  if (!window.OC_ARTIFACT) try {
    const g = await getJSON(`https://lichess.org/api/user/${USER}/current-game?moves=true&opening=true`, { headers: { Accept: "application/json" } });
    if (g?.id && !index.some((s) => s.id === g.id)) latest = g;
  } catch { /* offline: list still works */ }

  await loadBook();
  const checked = index.map((s) => ({ s, p: { ...checkPlan(s.moves, s.userColor, ctx.plan), ...gameplanSteps(s.moves, s.userColor, ctx.plan) } }));
  const recent = checked.slice(0, 20);
  const onPlan = recent.filter((x) => !x.p.firstOff).length;

  const card = ({ s, p }) => {
    const res = s.result;
    const verdict = p.firstOff
      ? `<span class="pv off">Off plan at ${esc(moveLabel(p.firstOff.ply, p.firstOff.san))}</span>`
      : `<span class="pv on">On plan</span>`;
    return `<a class="gcard" href="#game/${esc(s.id)}">
      <span class="res ${res}">${RESULT[res][0]}</span>
      <span class="gmain"><b>vs ${esc(s.opp)}</b> <span class="small">${esc(s.oppRating ?? "")}</span><br>
        <span class="small">${esc(p.system.name)} · ${esc(s.speed)} · ${day(s.createdAt)}</span></span>
      ${verdict}</a>`;
  };

  const live = latest ? (() => {
    const playing = latest.status === "started" || latest.status === "created";
    const opp = latest.players.white.user?.id === USER ? latest.players.black : latest.players.white;
    return `<div class="pending">
      <div><b>${playing ? "Game in progress" : "Just played"}</b> vs ${esc(opp.user?.name || "?")}<br>
      <span class="small">${playing ? "Finish the game, then come back. Nothing is shown during play." : "The sim PC adds the full engine review within about 5 minutes. The plan check is ready now."}</span></div>
      ${playing ? "" : `<a class="btn" href="#game/${esc(latest.id)}">Review now</a>`}</div>`;
  })() : "";

  view.innerHTML = `<div class="wrap">
    <section>
      <h1>Game reviews</h1>
      <p class="lede">Play on Lichess as usual. The sim PC picks up each finished game and checks it against your gameplan and Stockfish.</p>
      ${index.length ? `<div class="figs">
        <div><div class="fig-n">${onPlan}/${recent.length}</div><div class="fig-l">recent games on plan</div></div>
        <div><div class="fig-n">${index.length}</div><div class="fig-l">games reviewed</div></div></div>` : ""}
      ${live}
      ${window.OC_ARTIFACT ? `<p class="small">This copy can't reach Lichess. For your newest games and pasting game links, use the <a href="https://g4j6klm449isjoyr.github.io/opening-camp/app/#games">full app</a>.</p>` : ""}
      <form class="paste" id="paste" ${window.OC_ARTIFACT ? "hidden" : ""}><label for="paste-in" class="small">Review any Lichess game</label>
        <div><input id="paste-in" inputmode="url" placeholder="Paste a game link or ID" autocomplete="off"><button class="btn">Open</button></div></form>
    </section>
    <section><div class="glist">${checked.map(card).join("") || `<p class="lede">No reviews yet. They appear here after your next game.</p>`}</div></section>
  </div>`;

  view.querySelector("#paste").addEventListener("submit", (e) => {
    e.preventDefault();
    const m = view.querySelector("#paste-in").value.trim().match(/(?:lichess\.org\/)?([A-Za-z0-9]{8})/);
    if (m) location.hash = `game/${m[1]}`;
  });
}

/* ----------------------------------------------------------------- review */
export async function renderReview(view, ctx, id) {
  view.innerHTML = `<div class="wrap"><section><p class="lede">Loading game…</p></section></div>`;
  let r;
  try { r = await getJSON(`data/reviews/${id}.json`, { cache: "no-cache" }); }
  catch {
    try {
      r = fromLichess(await getJSON(`https://lichess.org/game/export/${id}?moves=true&opening=true&evals=true&clocks=false`, { headers: { Accept: "application/json" } }));
    } catch {
      view.innerHTML = `<div class="wrap"><section><h1>Game not found</h1><p class="lede">Check the link or your connection.</p><a href="#games">Back to games</a></section></div>`;
      return;
    }
  }
  if (!r.evals && r.moves.length && r.status !== "started" && r.status !== "created") r = await analyseHere(view, r);
  if (r) renderReviewData(view, ctx, r);
}

// No engine data yet (sim PC not done, Lichess didn't analyse): run Stockfish here, once per game.
async function analyseHere(view, r) {
  const KEY = "oc.analysed.v1";
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* */ }
  if (saved[r.id]) return { ...r, ...saved[r.id] };
  const g = new Chess(), fens = [g.fen()];
  for (const san of r.moves) { g.move(san); fens.push(g.fen()); }
  view.innerHTML = `<div class="wrap"><section><h1>Analysing the game</h1><p class="lede">Stockfish is checking every move on this device: <b id="an-n">0</b> of ${fens.length} positions.</p></section></div>`;
  const evals = [], best = [];
  const eng = getEngine();
  for (let i = 0; i < fens.length; i++) {
    const a = await eng.analyse(fens[i], 10);
    evals.push(i % 2 === 0 ? a.cp : -a.cp);
    let san = null;
    try { if (a.best && a.best !== "(none)") san = new Chess(fens[i]).move({ from: a.best.slice(0, 2), to: a.best.slice(2, 4), promotion: a.best[4] || "q" }).san; } catch { /* */ }
    best.push(san);
    const n = view.querySelector("#an-n");
    if (!n) return null;   // the user left this screen
    n.textContent = i + 1;
  }
  const add = { evals, best: best.slice(0, r.moves.length), depth: 10 };
  saved[r.id] = add;
  const ids = Object.keys(saved);
  if (ids.length > 30) delete saved[ids[0]];
  try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { /* */ }
  return { ...r, ...add };
}

// A practice game in a secondary opening: the "plan" is its start line.
function secPlan(moves, op) {
  const line = op.line.split(" ");
  let n = 0;
  while (n < line.length && moves[n] === line[n]) n++;
  const mineOff = n < line.length && n < moves.length && (n % 2 === 0) === (op.color === "white");
  const steps = line.slice(0, n).map((san, ply) => ({ ply, san, kind: "plan", note: "" }));
  if (mineOff) steps.push({ ply: n, san: moves[n], kind: "off", note: `The ${op.name} line plays ${line[n]} here` });
  return { steps, firstOff: null, reached: line.slice(0, n), missing: line.slice(n), complete: n === line.length, completeAt: n ? n - 1 : null,
    system: { name: `${op.name} (secondary opening)`, targets: line.map((label) => ({ label })) } };
}

export async function renderReviewData(view, ctx, r, opts = {}) {
  await loadBook();
  if (r.status === "started" || r.status === "created") {
    view.innerHTML = `<div class="wrap"><section><h1>This game is still being played</h1><p class="lede">Reviews open once it's over. Using the plan or an engine during a live game breaks Lichess's fair-play rules.</p><a href="#games">Back to games</a></section></div>`;
    return;
  }

  const me = r.userColor, opp = me === "white" ? r.black : r.white;
  const res = resultOf(r);
  const p = opts.sec ? secPlan(r.moves, opts.sec) : { ...checkPlan(r.moves, me, ctx.plan), ...gameplanSteps(r.moves, me, ctx.plan) };
  const L = losses(r);
  // A deviation Stockfish rates as its own top move (or costs < 2 points) is noted, not punished.
  p.steps.forEach((st) => { if (st.kind === "off" && (r.best?.[st.ply] === st.san || (L[st.ply] && L[st.ply].loss < 2))) { st.kind = "ok"; st.note += " — but your move was just as good by Stockfish"; } });
  p.firstOff = p.steps.find((st) => st.kind === "off") ? (({ ply, san, note }) => ({ ply, san, note }))(p.steps.find((st) => st.kind === "off")) : null;
  const mine = (i) => (i % 2 === 0) === (me === "white");
  const myErrors = L.filter((x) => x.kind && mine(x.ply) && x.kind !== "inaccuracy");
  const end12 = Math.min(24, r.moves.length);
  const win12 = r.evals ? wp((me === "white" ? 1 : -1) * r.evals[end12]) : null;
  const offCost = p.firstOff && L[p.firstOff.ply] ? L[p.firstOff.ply].loss : null;
  const firstErr = myErrors[0];

  // positions & UCI moves for the board
  const g = new Chess();
  const fens = [g.fen()], uci = [];
  for (const san of r.moves) { const m = g.move(san); uci.push(m.from + m.to); fens.push(g.fen()); }
  const bestUci = (r.best || []).map((san, i) => {
    if (!san) return null;
    try { const m = new Chess(fens[i]).move(san); return m.from + m.to; } catch { return null; }
  });

  const verdict = p.firstOff
    ? `<div class="verdict off"><b>Left the plan at ${esc(moveLabel(p.firstOff.ply, p.firstOff.san))}</b>
        <span>${esc(p.firstOff.note)}.${offCost != null ? ` Stockfish: ${offCost < 5 ? "playable, but not the plan" : `cost ${offCost.toFixed(0)} points of winning chance`}.` : ""}</span></div>`
    : `<div class="verdict on"><b>${p.complete ? "Setup completed on plan" : "Stayed on plan"}</b>
        <span>${p.complete ? `All ${p.system.targets.length} setup moves in place by ${esc(moveLabel(p.completeAt, r.moves[p.completeAt]))}.` : "No off-plan moves in the first 12."}</span></div>`;

  view.innerHTML = `<div class="wrap">
    <section class="rv-head">
      <a href="${opts.back || "#games"}" class="small">← ${opts.backLabel || "All games"}</a>
      <h1>${r.speed === "practice" ? `Practice game as ${me === "white" ? "White" : "Black"}` : `${RESULT[res]} vs ${esc(opp.name)} <span class="small">${esc(opp.rating ?? "")}</span>`}</h1>
      <p class="lede">${esc(me === "white" ? "White" : "Black")} · ${esc(r.speed || "")} · ${day(r.createdAt)} · ${esc(r.opening?.name || "")} · ${r.id ? `<a href="https://lichess.org/${esc(r.id)}" target="_blank" rel="noopener">Lichess</a>` : "practice game"}</p>
    </section>
    <section class="rv">
      <div class="rv-board">
        <div class="board" id="rv-board"></div>
        <div class="nav">
          <button class="btn ghost" data-go="first" aria-label="Start">⏮</button><button class="btn ghost" data-go="prev" aria-label="Previous move">◀</button>
          <button class="btn ghost" data-go="next" aria-label="Next move">▶</button><button class="btn ghost" data-go="last" aria-label="End">⏭</button>
        </div>
        <button class="btn ghost" id="rv-explore" style="margin-top:8px">Explore this position</button>
        <p class="cap" id="rv-cap"></p>
      </div>
      <div class="rv-side">
        <div class="pcard"><span class="small">Gameplan: ${esc(p.system.name)}${p.system.branch ? ` · ${esc(p.system.branch)}` : ""}</span>${verdict}
          <div class="setup">${p.system.targets.map((t) => `<span class="${p.reached.includes(t.label) ? "got" : "miss"}">${p.reached.includes(t.label) ? "✓" : "✗"} ${esc(t.label)}</span>`).join("")}</div></div>
        ${r.evals ? `<div class="figs">
          <div><div class="fig-n">${win12.toFixed(0)}%</div><div class="fig-l">your winning chance after move ${Math.ceil(end12 / 2)}</div></div>
          <div><div class="fig-n">${myErrors.filter((x) => x.ply < 24).length}</div><div class="fig-l">your mistakes in the opening</div></div>
          <div><div class="fig-n">${firstErr ? esc(moveLabel(firstErr.ply, r.moves[firstErr.ply])) : "None"}</div><div class="fig-l">first mistake</div></div></div>
          <div class="fig evalfig" id="evalfig"></div>`
          : `<p class="small">${r.source === "lichess" ? "Engine review pending: the sim PC adds it within about 5 minutes of the game ending." : ""}</p>`}
        ${myErrors.length ? `<h3>Your mistakes</h3><div class="mlist">${myErrors.map((x) => `<button class="mchip ${x.kind}" data-ply="${x.ply + 1}">${esc(moveLabel(x.ply, r.moves[x.ply]))} <span>−${x.loss.toFixed(0)}${r.best?.[x.ply] ? ` · best ${esc(r.best[x.ply])}` : ""}</span></button>`).join("")}</div>` : ""}
        <h3>Moves</h3><div class="moves" id="moves">${r.moves.map((san, i) => `<button data-ply="${i + 1}" class="mv-b ${L[i]?.kind || ""} ${p.firstOff?.ply === i ? "offplan" : ""}">${i % 2 === 0 ? `<i>${i / 2 + 1}.</i>` : ""}${esc(san)}</button>`).join("")}</div>
      </div>
    </section></div>`;

  const bar = addEvalBar(view.querySelector("#rv-board"), me);
  const cg = Chessground(view.querySelector("#rv-board"), { orientation: me, viewOnly: true, coordinates: true, drawable: { enabled: false } });
  const cap = view.querySelector("#rv-cap");
  let cur = Math.min(p.firstOff ? p.firstOff.ply + 1 : r.moves.length, r.moves.length);

  function show(i) {
    cur = Math.max(0, Math.min(r.moves.length, i));
    const shapes = [];
    const nextMine = cur < r.moves.length && mine(cur);
    if (nextMine && L[cur]?.kind && bestUci[cur]) {
      shapes.push({ orig: uci[cur].slice(0, 2), dest: uci[cur].slice(2), brush: "red" });
      shapes.push({ orig: bestUci[cur].slice(0, 2), dest: bestUci[cur].slice(2), brush: "green" });
    }
    if (r.evals) { const e = r.evals[cur]; Math.abs(e) >= 1000 ? bar.set(null, e > 0 ? 1 : -1) : bar.set(e); }
    setNode({ view: "review", game: r.id, color: r.userColor, sans: r.moves.slice(0, cur), fen: fens[cur] });
    cg.set({ fen: fens[cur].split(" ")[0], lastMove: cur ? [uci[cur - 1].slice(0, 2), uci[cur - 1].slice(2)] : undefined, drawable: { autoShapes: shapes } });
    view.querySelectorAll("#moves button").forEach((b) => b.toggleAttribute("aria-current", +b.dataset.ply === cur));
    const step = p.steps.find((s) => s.ply === cur - 1);
    let text = cur ? `After ${moveLabel(cur - 1, r.moves[cur - 1])}` : "Start position";
    if (step?.kind === "off") text += ` — off plan: ${step.note}`;
    else if (step?.note?.startsWith("decision")) text += ` — ${step.note}`;
    else if (step?.kind === "plan") text += " — plan move";
    if (shapes.length) text += `. Next you played ${r.moves[cur]} (red); Stockfish prefers ${r.best[cur]} (green).`;
    cap.textContent = text;
    drawMarker();
  }

  const fig = view.querySelector("#evalfig");
  let drawMarker = () => {};
  if (fig && r.evals) {
    const draw = () => {
      const W = fig.clientWidth, H = fig.clientHeight, n = r.evals.length - 1 || 1;
      const sign = me === "white" ? 1 : -1;
      const x = (i) => (i / n) * W, y = (v) => H - (wp(sign * v) / 100) * H;
      const pts = r.evals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
      fig.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-label="Your winning chance through the game">
        <polygon points="0,${H} ${pts} ${W},${H}" class="ev-area"/>
        <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" class="ev-mid"/>
        ${r.moves.length > 24 ? `<line x1="${x(24)}" x2="${x(24)}" y1="0" y2="${H}" class="ev-open"/><text x="${x(24) + 4}" y="14" class="ev-t">move 12</text>` : ""}
        ${myErrors.map((e) => `<circle cx="${x(e.ply + 1)}" cy="${y(r.evals[e.ply + 1])}" r="4" class="ev-${e.kind}"/>`).join("")}
        <line id="ev-cur" x1="0" x2="0" y1="0" y2="${H}" class="ev-cur"/></svg>`;
      drawMarker = () => { const l = fig.querySelector("#ev-cur"); if (l) { l.setAttribute("x1", x(cur)); l.setAttribute("x2", x(cur)); } };
      drawMarker();
    };
    const ro = new ResizeObserver(draw); ro.observe(fig);
    fig.addEventListener("click", (e) => { const b = fig.getBoundingClientRect(); show(Math.round(((e.clientX - b.left) / b.width) * (r.evals.length - 1))); });
  }

  view.querySelector(".rv").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.ply) show(+b.dataset.ply);
    else if (b.id === "rv-explore") location.hash = "x" + uci.slice(0, cur).map((u) => "-" + u).join("") + "-" + me[0];
    else if (b.dataset.go) show({ first: 0, prev: cur - 1, next: cur + 1, last: r.moves.length }[b.dataset.go]);
  });
  ctx.onKey((e) => { if (e.key === "ArrowLeft") show(cur - 1); if (e.key === "ArrowRight") show(cur + 1); });
  show(cur);
}
