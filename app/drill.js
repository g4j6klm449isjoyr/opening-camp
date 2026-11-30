// Drill: the positions where you went wrong, in your own games and in Practice, replayed until you
// find the right move. Two kinds:
//   plan    you left the gameplan (answer = the plan's move)
//   engine  Stockfish marked your move a mistake or blunder (answer = Stockfish's move, or any move
//           Stockfish rates within 3 points of it)
// Spaced repetition: right -> the position comes back later and later (1, 3, 7, 16, 35 days);
// wrong -> it comes back in this session and again tomorrow.
import { Chessground } from "./vendor/chessground.min.js";
import { Chess } from "./vendor/chess.js";
import { moveLabel } from "./plan.js";
import { loadGames, losses, wp, PLAN_SINCE } from "./stats.js";
import { getEngine } from "./engine.js";
import { setNode } from "./note.js";
import { log } from "./log.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const clean = (san) => String(san || "").replace(/[+#!?]/g, "");
const DAY = 864e5, GAPS = [0, 1, 3, 7, 16, 35].map((d) => d * DAY), MASTERED = 4, ROUND = 10;
const MAX_PLY = 24; // drill the first 12 moves
const SRS = "oc.drill.v1", MISS = "oc.drill.practice.v1", PREF = "oc.drill.prefs.v1";

const ls = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } },
};
const keyOf = (fen, answers) => `${fen.split(" ").slice(0, 4).join(" ")}|${answers.map(clean).sort().join("/")}`;

// Practice calls this whenever you leave the plan or make a mistake there.
export function recordMiss(m) {
  const all = ls.get(MISS, []);
  all.push({ ...m, at: Date.now() });
  ls.set(MISS, all.slice(-300));
}

/* ------------------------------------------------------------ the items */
async function buildItems(plan) {
  const { games, raw } = await loadGames(plan, { max: 100 });
  const items = new Map();
  const add = (it) => {
    if (!it.answers?.length || !it.fen) return;
    if (it.src.ply == null || it.src.ply >= MAX_PLY) return; // the first 12 moves only
    const k = keyOf(it.fen, it.answers), ex = items.get(k);
    if (ex) { ex.count++; ex.cost = Math.max(ex.cost, it.cost); if (it.src.at > ex.src.at) { ex.src = it.src; ex.played = it.played; ex.prev = it.prev; } }
    else items.set(k, { ...it, key: k, count: 1 });
  };

  raw.forEach((r, gi) => {
    const g = games[gi];
    if (!r.moves?.length) return;
    const me = r.userColor, mine = (i) => (i % 2 === 0) === (me === "white");
    const c = new Chess(), fens = [c.fen()], uci = [];
    for (const san of r.moves) { try { const m = c.move(san); uci.push(m.from + m.to); fens.push(c.fen()); } catch { break; } }
    const L = losses(r);
    const since = r.createdAt >= PLAN_SINCE;
    const src = (ply) => ({ game: r.id, ply, opp: g.opp, at: r.createdAt, system: g.system, path: uci.slice(0, ply) });
    const off = g.firstOff;
    if (off && off.expect?.length && fens[off.ply]) {
      add({ type: "plan", fen: fens[off.ply], color: me, answers: off.expect, played: off.san, note: off.note,
        cost: L[off.ply]?.loss ?? 0, prev: uci[off.ply - 1] || null, prevFen: fens[off.ply - 1] || null, src: src(off.ply) });
    }
    if (r.evals && r.best) {
      L.forEach((x) => {
        if (!mine(x.ply) || (x.kind !== "mistake" && x.kind !== "blunder")) return;
        // games before the gameplan: only mistakes made while still on the plan's moves
        if (!since && off && x.ply >= off.ply) return;
        const best = r.best[x.ply];
        if (!best || clean(best) === clean(r.moves[x.ply]) || !fens[x.ply]) return;
        add({ type: "engine", fen: fens[x.ply], color: me, answers: [best], played: r.moves[x.ply], cost: x.loss, kind: x.kind,
          prev: uci[x.ply - 1] || null, prevFen: fens[x.ply - 1] || null, src: src(x.ply) });
      });
    }
  });

  for (const m of ls.get(MISS, [])) {
    add({ type: m.type, fen: m.fen, color: m.color, answers: m.answers, played: m.played, note: m.note, cost: m.cost || 0, kind: m.kind,
      prev: m.prev || null, prevFen: m.prevFen || null, src: { practice: true, at: m.at, ply: m.ply, system: m.system || "Practice", path: m.path || null } });
  }
  return [...items.values()];
}

// This round: due positions first (oldest due first), then new ones (most repeated and costly first).
function pickRound(items, srs, type) {
  const now = Date.now();
  const pool = items.filter((it) => type === "all" || it.type === type);
  const due = pool.filter((it) => srs[it.key] && srs[it.key].due <= now).sort((a, b) => srs[a.key].due - srs[b.key].due);
  // repeated mistakes first, then recent ones (since the gameplan), then the costly ones
  const weight = (it) => it.count * 25 + (it.src.at >= PLAN_SINCE ? 40 : 0) + (it.type === "plan" ? 10 : 0) + Math.min(40, it.cost);
  const fresh = pool.filter((it) => !srs[it.key]).sort((a, b) => weight(b) - weight(a));
  return [...due, ...fresh].slice(0, ROUND);
}

/* --------------------------------------------------------------- screen */
export async function renderDrill(view, ctx) {
  view.innerHTML = `<div class="wrap"><section><h1>Drill your mistakes</h1><p class="lede">Collecting the positions where you went wrong…</p></section></div>`;
  const items = await buildItems(ctx.plan);
  if (!view.isConnected) return;
  const p = { type: "all", ...ls.get(PREF, {}) };
  const srs = ls.get(SRS, {});
  const S = { queue: [], i: 0, item: null, firstTry: 0, done: 0, answered: false, tries: {}, cg: null };

  const counts = () => {
    const now = Date.now(), pool = items.filter((it) => p.type === "all" || it.type === p.type);
    return { total: pool.length, due: pool.filter((it) => !srs[it.key] || srs[it.key].due <= now).length,
      mastered: pool.filter((it) => (srs[it.key]?.box || 0) >= MASTERED).length };
  };

  view.innerHTML = `<div class="wrap">
    <section class="tr-head">
      <a href="#train" class="small">← Practice</a>
      <h1>Drill your mistakes</h1>
      <p class="lede">Positions from your own games and from Practice where you left the gameplan or Stockfish caught a mistake in the first 12 moves. Find the right move. Get it right and it comes back less often; miss it and it comes back soon.</p>
      <div class="tr-opts">
        <div class="seg" role="group" aria-label="Which positions">${[["all", "All"], ["plan", "Gameplan"], ["engine", "Stockfish mistakes"]].map(([k, l]) => `<button class="btn ${p.type === k ? "" : "ghost"}" data-type="${k}">${l}</button>`).join("")}</div>
        <span class="small" id="dr-counts"></span>
      </div>
    </section>
    <section class="rv tr">
      <div class="rv-board"><div class="board" id="dr-board"></div>
        <div class="nav"><button class="btn ghost" id="dr-back" aria-label="Back">◀</button><button class="btn ghost" id="dr-hint">Hint</button><button class="btn ghost" id="dr-show">Show me</button><button class="btn ghost" id="dr-fwd" aria-label="Forward">▶</button><button class="btn" id="dr-next" style="grid-column:1/-1" disabled>Next</button></div>
        <div class="moves dr-line" id="dr-line"></div>
        <p class="cap" id="dr-prog"></p>
      </div>
      <div class="rv-side"><div class="pcard" id="dr-q"></div><div id="dr-fb" class="fb-list"></div></div>
    </section></div>`;
  const $ = (s) => view.querySelector(s);
  S.cg = Chessground($("#dr-board"), { coordinates: true, movable: { free: false, showDests: true, events: { after: (o, d) => onMove(o, d) } },
    premovable: { enabled: false }, drawable: { enabled: true }, animation: { duration: 250 } });

  function showCounts() {
    const c = counts();
    $("#dr-counts").textContent = `${c.total} positions · ${c.due} to do now · ${c.mastered} mastered`;
  }

  function newRound() {
    S.queue = pickRound(items, srs, p.type); S.i = 0; S.firstTry = 0; S.done = 0; S.tries = {};
    showCounts();
    if (!S.queue.length) {
      const c = counts();
      $("#dr-q").innerHTML = c.total
        ? `<b>All caught up.</b><span class="small">Every position is scheduled for later. ${c.mastered} of ${c.total} mastered. Play some games or Practice and new ones will appear here.</span>`
        : `<b>Nothing to drill yet.</b><span class="small">Positions appear here after games with a Stockfish review, and from Practice games where you leave the plan or make a mistake.</span>`;
      $("#dr-fb").innerHTML = ""; $("#dr-prog").textContent = "";
      S.cg.set({ fen: "8/8/8/8/8/8/8/8", movable: { color: undefined }, drawable: { autoShapes: [] } });
      ["#dr-hint", "#dr-show", "#dr-next"].forEach((s) => { $(s).disabled = true; });
      return;
    }
    show();
  }

  function show() {
    const it = S.item = S.queue[S.i];
    S.answered = false; S.hinted = false; S.checking = false;
    $("#dr-hint").disabled = false; $("#dr-show").disabled = false; $("#dr-next").disabled = true; $("#dr-next").textContent = "Next";
    $("#dr-fb").innerHTML = "";
    const ply = it.src.ply;
    const where = it.src.practice ? `From Practice (${esc(it.src.system)}), ${day(it.src.at)}`
      : `From your game vs ${esc(it.src.opp)}, ${day(it.src.at)} · ${esc(it.src.system)}`;
    const mv = ply != null ? `${Math.floor(ply / 2) + 1}${it.color === "white" ? "." : "…"}` : "";
    $("#dr-q").innerHTML = `<span class="small">${where}</span>
      <b class="dr-ask">${it.color === "white" ? "White" : "Black"} to play${mv ? ` · move ${mv}` : ""}</b>
      <span class="small">${it.type === "plan" ? "Find the gameplan move." : "Find the best move. Stockfish judges it."}${it.count > 1 ? ` You went wrong here <b>${it.count}×</b>.` : ""}</span>
      ${srs[it.key] ? `<span class="small">Seen ${srs[it.key].right + srs[it.key].wrong}× before (${srs[it.key].right} right).</span>` : `<span class="tagnew">New</span>`}`;
    $("#dr-prog").textContent = `Position ${S.i + 1} of ${S.queue.length}`;
    setNode({ view: "drill", color: it.color, sans: null, fen: it.fen, game: it.src.game || null });

    buildTree(it);
    S.shapes = [];
    // replay the opponent's last move so the position feels like the game
    const pre = T.nodes[T.drill].parent;
    if (pre != null) {
      go(pre, false);
      setTimeout(() => { if (S.item === it && T.cur === pre) go(T.drill, true); }, 350);
    } else go(T.drill, false);
  }

  /* the move tree: the game up to the drill position, then whatever you play from any position */
  const T = { nodes: [], cur: 0, drill: 0 };
  const same = (a, b) => a.split(" ").slice(0, 4).join(" ") === b.split(" ").slice(0, 4).join(" ");
  function addNode(parent, fen, san, uci) {
    const n = { fen, san, uci, parent, kids: [], sel: 0, ply: parent == null ? +(fen.split(" ")[5] || 1) * 2 - (fen.split(" ")[1] === "w" ? 2 : 1) : T.nodes[parent].ply + 1 };
    T.nodes.push(n);
    const id = T.nodes.length - 1;
    if (parent != null) { T.nodes[parent].kids.push(id); T.nodes[parent].sel = T.nodes[parent].kids.length - 1; }
    return id;
  }
  function buildTree(it) {
    T.nodes = [];
    const path = it.src.path || [];
    const c = new Chess();
    let id = addNode(null, c.fen(), null, null), ok = path.length > 0;
    for (const u of path) {
      let m; try { m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || "q" }); } catch { ok = false; break; }
      id = addNode(id, c.fen(), m.san, m.from + m.to);
    }
    if (ok && same(c.fen(), it.fen)) { T.drill = id; return; }
    // no usable path: start from the move before (or the position itself)
    T.nodes = [];
    if (it.prevFen && it.prev) {
      const root = addNode(null, it.prevFen, null, null);
      let san = null; try { san = new Chess(it.prevFen).move({ from: it.prev.slice(0, 2), to: it.prev.slice(2, 4), promotion: it.prev[4] || "q" }).san; } catch { /* */ }
      T.drill = addNode(root, it.fen, san, it.prev);
    } else T.drill = addNode(null, it.fen, null, null);
  }
  function go(id, animate) {
    const n = T.nodes[id];
    if (!n) return;
    const from = T.nodes[T.cur];
    T.cur = id;
    const c = new Chess(n.fen);
    const canMove = S.item && (S.answered ? !S.checking : id === T.drill);
    const dests = new Map();
    if (canMove) for (const m of c.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) || []), m.to]);
    const showShapes = id === T.drill || n.parent === T.drill && S.answered && T.nodes[T.drill].kids[0] === id;
    const cfg = { orientation: S.item?.color || "white", turnColor: c.turn() === "w" ? "white" : "black", check: c.inCheck(),
      lastMove: n.uci ? [n.uci.slice(0, 2), n.uci.slice(2, 4)] : undefined,
      movable: { color: canMove ? (c.turn() === "w" ? "white" : "black") : undefined, dests },
      drawable: { autoShapes: showShapes ? S.shapes : [] } };
    if (animate && n.parent != null && from === T.nodes[n.parent] && n.uci) { S.cg.move(n.uci.slice(0, 2), n.uci.slice(2, 4)); S.cg.set({ fen: n.fen.split(" ")[0], ...cfg }); }
    else S.cg.set({ fen: n.fen.split(" ")[0], ...cfg });
    if (S.answered) setNode({ view: "drill", color: S.item?.color, sans: null, fen: n.fen, game: S.item?.src.game || null });
    drawLine();
  }
  function step(d) {
    const n = T.nodes[T.cur];
    if (d < 0 && n.parent != null) go(n.parent, false);
    if (d > 0 && n.kids.length) go(n.kids[n.sel], true);
  }
  // the line through the current position: back to the start, forward along the chosen moves
  function drawLine() {
    const ids = [];
    for (let i = T.cur; i != null; i = T.nodes[i].parent) ids.unshift(i);
    for (let n = T.nodes[T.cur]; n.kids.length; n = T.nodes[n.kids[n.sel]]) ids.push(n.kids[n.sel]);
    $("#dr-line").innerHTML = ids.filter((i) => T.nodes[i].san).map((i) => {
      const n = T.nodes[i], w = n.ply % 2 === 1, num = Math.ceil(n.ply / 2);
      const lab = w ? `<i>${num}.</i>` : (i === ids.find((j) => T.nodes[j].san) ? `<i>${num}…</i>` : "");
      return `<button class="mv-b${i > T.drill && !onMain(i) ? " side" : ""}${T.nodes[i].parent === T.drill ? " dr-ans" : ""}" data-n="${i}"${i === T.cur ? ' aria-current="true"' : ""}>${lab}${esc(n.san)}</button>`;
    }).join("");
  }
  const onMain = (i) => { for (; i != null; i = T.nodes[i].parent) if (i === T.drill) return false; return true; };

  function onMove(orig, dest) {
    if (!S.item) return;
    if (!S.answered) return answer(orig, dest);
    const n = T.nodes[T.cur];
    let m; try { m = new Chess(n.fen).move({ from: orig, to: dest, promotion: "q" }); } catch { go(T.cur, false); return; }
    const u = m.from + m.to;
    const k = n.kids.findIndex((j) => T.nodes[j].uci === u);
    if (k >= 0) { n.sel = k; go(n.kids[k], false); }
    else { const c = new Chess(n.fen); c.move({ from: orig, to: dest, promotion: "q" }); go(addNode(T.cur, c.fen(), m.san, u), false); }
  }

  const arrow = (from, to, brush) => ({ orig: from, dest: to, brush, modifiers: { lineWidth: 8 } });
  const answerMoves = (it) => it.answers.map((san) => { try { return new Chess(it.fen).move(san); } catch { return null; } }).filter(Boolean);

  async function answer(orig, dest) {
    const it = S.item;
    if (!it || S.answered) return;
    const c = new Chess(it.fen);
    let m;
    try { m = c.move({ from: orig, to: dest, promotion: "q" }); } catch { go(T.drill, false); return; }
    S.answered = true; S.checking = true;
    S.cg.set({ movable: { color: undefined } });
    S.played = addNode(T.drill, c.fen(), m.san, m.from + m.to);
    T.cur = S.played; drawLine();
    const good = answerMoves(it);
    let ok = it.answers.some((a) => clean(a) === clean(m.san)), alt = false, lossTxt = "";
    if (!ok && it.type === "engine") {
      $("#dr-fb").innerHTML = `<div class="fb"><span class="small">Checking your move with Stockfish…</span></div>`;
      try {
        const eng = getEngine();
        const before = await eng.analyse(it.fen, 11), after = await eng.analyse(c.fen(), 11);
        const loss = Math.max(0, wp(before.cp) - wp(-after.cp));
        if (loss < 3) { ok = true; alt = true; } else lossTxt = ` Stockfish: it costs ${loss.toFixed(0)} points of winning chance.`;
      } catch { /* engine unavailable: judge by the answer only */ }
      if (S.item !== it) return;
    }
    grade(it, ok, m, good, alt, lossTxt);
  }

  function grade(it, ok, m, good, alt, lossTxt) {
    const first = !S.tries[it.key];
    S.tries[it.key] = (S.tries[it.key] || 0) + 1;
    const st = srs[it.key] || { box: 0, due: 0, right: 0, wrong: 0 };
    if (first) {
      if (ok && !S.hinted) { st.box = Math.min(GAPS.length - 1, st.box + 1); st.right++; S.firstTry++; }
      else { st.box = 0; st.wrong++; }
      st.due = Date.now() + (ok && !S.hinted ? GAPS[st.box] : DAY);
      st.last = Date.now();
      srs[it.key] = st; ls.set(SRS, srs);
    }
    // missed it: see it again at the end of this round (once)
    if ((!ok || S.hinted) && S.tries[it.key] < 2) S.queue.push(it);
    log("drill", { key: it.key, type: it.type, played: m?.san || null, ok, alt, hinted: !!S.hinted, box: st.box });

    const shapes = [];
    if (m && !ok) shapes.push(arrow(m.from, m.to, "red"));
    good.forEach((g) => shapes.push(arrow(g.from, g.to, "green")));
    if (m && ok && alt) shapes.push(arrow(m.from, m.to, "blue"));
    S.shapes = shapes; S.checking = false;
    // the board now plays on: both sides move, ◀ ▶ walk the line
    go(T.cur, false);

    const ans = esc(it.answers.join(" or "));
    const why = it.type === "plan" ? esc(it.note || `The gameplan plays ${it.answers.join(" or ")} here`)
      : `Stockfish's move is <b>${ans}</b>.`;
    const game = it.src.practice ? "In Practice" : "In the game";
    const played = it.played ? `${game} you played <b>${esc(it.played)}</b>${it.type === "engine" && it.cost ? `, costing ${it.cost.toFixed(0)} points of winning chance` : ""}.` : "";
    const links = it.src.game ? `<a href="#game/${esc(it.src.game)}/${it.src.ply}">Open the game here</a> · ` : "";
    const explore = it.src.path ? `<a href="#x-${it.src.path.join("-")}-${it.color[0]}">Explore this position</a>` : "";
    const nextGap = srs[it.key] && first ? (ok && !S.hinted ? `Next time: ${GAPS[srs[it.key].box] / DAY} day${GAPS[srs[it.key].box] === DAY ? "" : "s"}.` : "It comes back tomorrow, and again at the end of this round.") : "";
    $("#dr-fb").innerHTML = `<div class="fb ${ok ? "good" : "off"}">
      <b>${!m ? `The answer: ${ans}` : ok ? (alt ? `${esc(m.san)} works too ✓` : `${esc(m.san)} ✓ Right`) : `${esc(m.san)} ✗ Not it`}</b>
      <span>${ok && !alt ? "" : why}${!ok && lossTxt ? esc(lossTxt) : ""}${alt ? ` Stockfish rates your move just as good. The answer was <b>${ans}</b>.` : ""}</span>
      <span class="small">${played} ${nextGap}</span>
      <span class="small">${links}${explore}</span>
      <span class="small">Play on from here with either side. ◀ ▶ or the arrow keys walk through the moves, ▲ jumps back to the drill position.</span></div>`;
    S.done++;
    $("#dr-hint").disabled = true; $("#dr-show").disabled = true;
    const last = S.i >= S.queue.length - 1;
    $("#dr-next").disabled = false;
    $("#dr-next").textContent = last ? "Finish round" : "Next";
    $("#dr-next").focus({ preventScroll: true });
    showCounts();
  }

  function finish() {
    const uniq = new Set(S.queue.map((it) => it.key)).size;
    $("#dr-q").innerHTML = `<b class="dr-ask">${S.firstTry} of ${uniq} right first time</b>
      <span class="small">Missed positions come back tomorrow. The rest come back after 1, 3, 7, 16 and then 35 days each time you get them right.</span>
      <div><button class="btn" id="dr-again">Another round</button></div>`;
    $("#dr-fb").innerHTML = ""; $("#dr-prog").textContent = ""; $("#dr-line").innerHTML = "";
    ["#dr-hint", "#dr-show", "#dr-next"].forEach((s) => { $(s).disabled = true; });
    S.cg.set({ drawable: { autoShapes: [] }, movable: { color: undefined } });
    S.item = null;
    showCounts();
  }

  view.querySelector(".wrap").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.type) {
      p.type = b.dataset.type; ls.set(PREF, p);
      view.querySelectorAll("[data-type]").forEach((x) => x.classList.toggle("ghost", x !== b));
      newRound();
    } else if (b.id === "dr-hint" && S.item && !S.answered) {
      S.hinted = true;
      const g = answerMoves(S.item)[0];
      if (g) { S.shapes = [{ orig: g.from, brush: "yellow" }]; go(T.drill, false); }
      $("#dr-fb").innerHTML = `<div class="fb"><span class="small">Move the circled piece. (A hint counts as a miss, so it comes back sooner.)</span></div>`;
    } else if (b.id === "dr-show" && S.item && !S.answered) {
      S.answered = true; T.cur = T.drill;
      grade(S.item, false, null, answerMoves(S.item), false, "");
    } else if (b.id === "dr-next") {
      if (S.i >= S.queue.length - 1) finish(); else { S.i++; show(); }
    } else if (b.id === "dr-again") newRound();
    else if (b.id === "dr-back") step(-1);
    else if (b.id === "dr-fwd") step(1);
    else if (b.dataset.n != null && S.item) {
      const id = +b.dataset.n;
      // make the clicked move the chosen one at each branch on the way
      for (let i = id; T.nodes[i].parent != null; i = T.nodes[i].parent) { const p = T.nodes[T.nodes[i].parent]; p.sel = p.kids.indexOf(i); }
      go(id, false);
    }
  });
  ctx.onKey((e) => {
    if (e.key === "Enter" && !$("#dr-next").disabled) { e.preventDefault?.(); $("#dr-next").click(); }
    else if (e.key === "ArrowLeft" && S.item) step(-1);
    else if (e.key === "ArrowRight" && S.item) step(1);
    else if (e.key === "ArrowUp" && S.item) go(T.drill, false);
  });
  if (globalThis.__ocTest) globalThis.__ocTest.drill = { onMove, T, S };
  newRound();
}

// For the Practice header: how many positions are waiting (cheap: uses what is stored on this device).
export function drillDueHint() {
  const srs = ls.get(SRS, {}), now = Date.now();
  return Object.values(srs).filter((s) => s.due <= now).length;
}
