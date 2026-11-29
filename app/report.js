// Report: a live dashboard of your recent games against the gameplan. Everything here is
// computed in the browser from loadGames(), so it moves with every game you finish.
import { moveLabel } from "./plan.js";
import { loadGames, mean, rolling, analyseHere, PLAN_SINCE, PHASES, BY_MOVE } from "./stats.js";
import { chart, hbars } from "./charts.js";
import { connectNote } from "./games.js";
import { signIn } from "./play.js";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const pc = (x) => (x == null ? "–" : `${Math.round(x)}%`);
const RES = { win: "Won", loss: "Lost", draw: "Drew" };
const RECENT = 20, CHART_N = 40, ROLL = 10;

function signed(d, unit = "", goodUp = true) {
  if (d == null || !isFinite(d)) return "";
  const r = Math.round(d);
  if (!r) return `<span class="delta flat">no change</span>`;
  const good = (r > 0) === goodUp;
  return `<span class="delta ${good ? "up" : "down"}">${r > 0 ? "▲ +" : "▼ −"}${Math.abs(r)}${unit}</span>`;
}

// Signature of what the page shows: redraw only when a game or its engine data changed.
const sig = (games) => games.map((g) => `${g.id}:${g.engine || ""}`).join(",");

export async function renderDashboard(view, ctx, archive) {
  view.innerHTML = `<div class="wrap"><section><h1>Report</h1><p class="lede">Loading your games…</p></section></div>`;
  const data = await loadGames(ctx.plan, { max: 100 });
  if (!view.isConnected) return;
  draw(view, ctx, data, archive);
  const page = view.firstElementChild;
  // keep it current: check for new games every 2 minutes while open, and on coming back to the app
  let last = sig(data.games), at = Date.now(), busy = false;
  const refresh = async () => {
    if (busy || document.hidden || view.firstElementChild !== page) return;
    busy = true; at = Date.now();
    try {
      const d = await loadGames(ctx.plan, { max: 100 });
      if (view.firstElementChild === page && sig(d.games) !== last) {
        last = sig(d.games);
        const y = window.scrollY, open = view.querySelector("#archive")?.open;
        draw(view, ctx, d, archive);
        if (open) view.querySelector("#archive").open = true;
        window.scrollTo(0, y);
      }
    } catch { /* offline: keep what is shown */ }
    busy = false;
  };
  const timer = setInterval(refresh, 120000);
  const onVis = () => { if (!document.hidden && Date.now() - at > 30000) refresh(); };
  document.addEventListener("visibilitychange", onVis);
  ctx.onLeave?.(() => { clearInterval(timer); document.removeEventListener("visibilitychange", onVis); });
}

function draw(view, ctx, { games, raw, live, why }, archive) {
  if (!games.length) {
    view.innerHTML = `<div class="wrap"><section><h1>Report</h1><p class="lede">No games yet.</p>${connectNote(live, why)}</section></div>`;
    view.querySelector("#li-connect")?.addEventListener("click", signIn);
    return;
  }
  // "your last N games" counts only games since you started the app (the gameplan); the
  // comparison is the same number of games from before it
  const since = games.filter((g) => g.createdAt >= PLAN_SINCE);
  const last = since.slice(0, RECENT), prev = games.filter((g) => g.createdAt < PLAN_SINCE).slice(0, RECENT);
  const lastTxt = since.length > RECENT ? `your last ${RECENT} games` : `your ${last.length} game${last.length === 1 ? "" : "s"} since ${day(PLAN_SINCE)}`;
  const onPlan = (xs) => xs.filter((g) => g.onPlan).length;
  const score = (xs) => (xs.length ? (100 * xs.reduce((a, g) => a + g.points, 0)) / xs.length : null);
  const eng = last.filter((g) => g.engine);

  // rating in your main speed
  const speeds = {};
  (last.length ? last : games.slice(0, RECENT)).forEach((g) => { speeds[g.speed] = (speeds[g.speed] || 0) + 1; });
  const speed = Object.entries(speeds).sort((a, b) => b[1] - a[1])[0][0];
  const rated = games.filter((g) => g.speed === speed && g.rated !== false && g.myRating);
  const ratingAfter = (g) => g.myRating + (g.ratingDiff || 0);
  const ratingNow = rated.length ? ratingAfter(rated[0]) : null;
  const rated20 = rated.filter((g) => g.createdAt >= PLAN_SINCE).slice(0, RECENT);
  const ratingDelta = rated20.length > 1 ? ratingNow - rated20[rated20.length - 1].myRating : null;

  const accOf = (xs, ph) => mean(xs.map((g) => (ph == null ? g.accGame : g.accPhase[ph])));
  const prevAcc = prev.filter((g) => g.engine).length >= 5 ? accOf(prev, 0) : null;
  const tile = (n, l, extra = "") => `<div class="tile"><div class="fig-n">${n}</div><div class="fig-l">${l}</div>${extra ? `<div class="fig-d">${extra}</div>` : ""}</div>`;
  const prevNote = prev.length >= 5 ? " vs before the app" : "";
  const tiles = [
    tile(`${onPlan(last)}/${last.length}`, "games on plan", prev.length >= 5 ? `${signed((100 * onPlan(last)) / last.length - (100 * onPlan(prev)) / prev.length, " pts")}${prevNote}` : ""),
    tile(pc(score(last)), "score", prev.length >= 5 ? `${signed(score(last) - score(prev), " pts")}${prevNote}` : ""),
    tile(ratingNow ?? "–", `${esc(speed)} rating`, ratingDelta != null ? `${signed(ratingDelta)} since ${day(PLAN_SINCE)}` : ""),
    tile(pc(mean(eng.map((g) => g.win12))), "winning chance after move 12", `${eng.length} of ${last.length} engine-checked`),
    tile(eng.length ? mean(eng.map((g) => g.errors12)).toFixed(1) : "–", "opening mistakes per game", "moves 1–12, mistakes + blunders"),
    tile(pc(accOf(last, 0)), "opening accuracy", prevAcc != null ? `${signed(accOf(last, 0) - prevAcc, " pts")}${prevNote}` : "moves 1–12"),
  ].join("");

  const missing = raw.filter((r) => r.createdAt >= PLAN_SINCE).slice(0, RECENT).filter((r) => !r.evals && r.moves?.length);
  const analyseBox = missing.length && !window.OC_ARTIFACT ? `<div class="pending" id="an-box"><div><b>${missing.length} of ${lastTxt} have no engine data yet</b><br>
    <span class="small" id="an-msg">The sim PC normally adds it. You can also analyse them on this device (about ${Math.max(1, Math.round(missing.length * 0.4))} min).</span></div>
    <button class="btn" id="an-go">Analyse here</button></div>` : "";

  // where you leave the plan (last 20)
  const offs = {};
  last.filter((g) => g.firstOff).forEach((g) => {
    const f = g.firstOff, k = `${g.system}|${moveLabel(f.ply, f.san)}|${f.expect.join("/")}`;
    (offs[k] ||= { g, f, n: 0 }).n++;
  });
  const offRows = Object.values(offs).sort((a, b) => b.n - a.n).slice(0, 6).map(({ g, f, n }) => ({
    label: `<b>${esc(moveLabel(f.ply, f.san))}</b>${f.expect.length ? ` instead of <b>${esc(f.expect.join(" or "))}</b>` : ""}<br><span class="small">${esc(g.system)}</span>`,
    value: n, valueText: `${n}×`, href: `#game/${g.id}` }));

  // by system (last 50)
  const sys = {};
  since.slice(0, 50).forEach((g) => { (sys[g.system] ||= []).push(g); });
  const sysRows = Object.entries(sys).sort((a, b) => b[1].length - a[1].length).map(([name, xs]) => {
    const e = xs.filter((g) => g.engine);
    return `<tr><td><span class="side ${xs[0].userColor}"></span>${esc(name)}</td><td class="n">${xs.length}</td>
      <td class="n">${pc((100 * onPlan(xs)) / xs.length)}</td><td class="n">${pc(score(xs))}</td>
      <td class="n">${pc(mean(e.map((g) => g.win12)))}</td><td class="n">${pc(accOf(e, 0))}</td><td class="n hide-s">${e.length ? mean(e.map((g) => g.errors12)).toFixed(1) : "–"}</td></tr>`;
  }).join("");

  const gameRows = last.map((g) => `<tr><td class="nowrap">${day(g.createdAt)}</td>
      <td><a href="#game/${esc(g.id)}">${esc(g.opp)}</a> <span class="small">${esc(g.oppRating ?? "")}</span></td>
      <td>${RES[g.result]}</td><td class="hide-s">${esc(g.system)}</td>
      <td class="${g.onPlan ? "on" : "off"}">${g.onPlan ? "✓ On plan" : `✗ ${esc(moveLabel(g.firstOff.ply, g.firstOff.san))}`}</td>
      <td class="n">${pc(g.win12)}</td><td class="n hide-s">${g.errors12 ?? "–"}</td></tr>`).join("");

  const sinceTxt = since.length
    ? `Since you adopted the gameplan on ${day(PLAN_SINCE)}: <b>${onPlan(since)} of ${since.length}</b> on plan.`
    : `No games yet since you adopted the gameplan on ${day(PLAN_SINCE)}.`;
  const legend = (dots, ...lines) => `<div class="ch-legend">${dots.map(([c, t]) => `<span><i class="k-dot ${c}"></i>${t}</span>`).join("")}${lines.map((l) => (Array.isArray(l) ? `<span><i class="k-line ${l[0]}"></i>${l[1]}</span>` : `<span><i class="k-line"></i>${l}</span>`)).join("")}</div>`;

  // accuracy by phase: last 20 vs the 20 before
  const engPrev = prev.filter((g) => g.engine);
  const phaseRows = PHASES.map(([name, span], k) => {
    const a = accOf(eng, k), b = engPrev.length >= 5 ? accOf(engPrev, k) : null;
    return `<tr><td><b>${name}</b> <span class="small">${span}</span></td><td class="n">${pc(a)}</td><td class="n">${pc(b)}</td><td class="n">${a != null && b != null ? signed(a - b, " pts") : ""}</td></tr>`;
  }).join("") + (() => { const a = accOf(eng), b = engPrev.length >= 5 ? accOf(engPrev) : null;
    return `<tr class="tot"><td><b>Whole game</b></td><td class="n">${pc(a)}</td><td class="n">${pc(b)}</td><td class="n">${a != null && b != null ? signed(a - b, " pts") : ""}</td></tr>`; })();

  // accuracy by opening system (last 100), for small multiples
  const bySys = {};
  games.filter((g) => g.engine).forEach((g) => { (bySys[g.system] ||= []).push(g); });
  const sysList = Object.entries(bySys).filter(([, xs]) => xs.length >= 3).sort((a, b) => b[1].length - a[1].length).slice(0, 6);

  view.innerHTML = `<div class="wrap">
    <section>
      <h1>${last.length ? `On plan in ${onPlan(last)} of ${lastTxt}` : `No games yet since you started the app on ${day(PLAN_SINCE)}`}</h1>
      <p class="lede">${sinceTxt} Updates after every game${live ? " straight from Lichess" : ""}.</p>
      <div class="tiles">${tiles}</div>
      ${connectNote(live, why)}${analyseBox}
    </section>

    <section class="two">
      <div>
        <h2>Staying on plan</h2>
        <p class="lede">Each dot is a game, oldest on the left: top row on plan, bottom row off. The line is your share on plan over the last ${ROLL} games.</p>
        ${legend([["on", "On plan"], ["off", "Off plan"]], `On-plan share, last ${ROLL}`)}
        <div id="c-plan"></div>
      </div>
      <div>
        <h2>Where you leave it</h2>
        <p class="lede">Your first off-plan move in each of ${lastTxt}. Tap one to open the latest game where it happened, or <a href="#drill">drill them</a>.</p>
        ${offRows.length ? hbars(offRows, Math.max(...offRows.map((r) => r.value))) : (last.length ? `<p class="lede"><b>Never.</b> Every one of ${lastTxt} followed the plan.</p>` : `<p class="lede">No games yet.</p>`)}
      </div>
    </section>

    <section class="two">
      <div>
        <h2>Winning chance after move 12</h2>
        <p class="lede">What Stockfish gives you once the opening is over. 50% is equal. Games without engine data are left out.</p>
        ${legend([["wood", "Each game"]], `Average, last ${ROLL}`)}
        <div id="c-win"></div>
      </div>
      <div>
        <h2>Opening mistakes</h2>
        <p class="lede">Mistakes and blunders you made in moves 1–12 of each game.</p>
        ${legend([["wood", "Each game"]], `Average, last ${ROLL}`)}
        <div id="c-err"></div>
      </div>
    </section>

    <section>
      <h2>Accuracy over time</h2>
      <p class="lede">Lichess-style accuracy (100 = every move as good as Stockfish's). Dots are your opening accuracy (moves 1–12) in each game; the lines average the last ${ROLL} games.</p>
      ${legend([["wood", "Opening, each game"]], ["", `Opening, last ${ROLL}`], ["roll2", `Whole game, last ${ROLL}`])}
      <div id="c-acc"></div>
    </section>

    <section class="two">
      <div>
        <h2>Accuracy by move</h2>
        <p class="lede">Your average accuracy on each of your first ${BY_MOVE} moves. Shows where in the opening you lose the thread.</p>
        ${legend([], ["", `Since the app (${eng.length} games)`], ["wood-line", `${engPrev.length} games before it`])}
        <div id="c-move"></div>
      </div>
      <div>
        <h2>Accuracy by phase</h2>
        <p class="lede">${lastTxt[0].toUpperCase() + lastTxt.slice(1)} against your last ${prev.length} before the app. Games without engine data are left out.</p>
        <div class="scroll"><table>
          <thead><tr><th>Phase</th><th class="n">Since the app</th><th class="n">Before</th><th class="n">Change</th></tr></thead>
          <tbody>${phaseRows}</tbody></table></div>
      </div>
    </section>

    ${sysList.length ? `<section>
      <h2>Accuracy by opening</h2>
      <p class="lede">Opening accuracy (moves 1–12) in each system you played, oldest game on the left. The line averages the last 5 games in that system.</p>
      <div class="sm-grid">${sysList.map(([name, xs], k) => `<div class="sm"><div class="sm-h"><span><span class="side ${xs[0].userColor}"></span>${esc(name)}</span>
        <b>${pc(accOf(xs.slice(0, 5), 0))}</b></div><span class="small">${xs.length} games · last 5 average</span><div id="c-sys${k}"></div></div>`).join("")}</div>
    </section>` : ""}

    <section>
      <h2>${esc(speed[0].toUpperCase() + speed.slice(1))} rating</h2>
      <p class="lede">Your rating before each of your last ${Math.min(rated.length, 100)} ${esc(speed)} games, now ${ratingNow ?? "–"}.</p>
      <div id="c-rating"></div>
    </section>

    <section>
      <h2>By system</h2>
      <p class="lede">Your ${Math.min(50, since.length)} games since ${day(PLAN_SINCE)}, grouped by the gameplan system they called for.</p>
      <div class="scroll"><table>
        <thead><tr><th>System</th><th class="n">Games</th><th class="n">On plan</th><th class="n">Score</th><th class="n">@12</th><th class="n">Accuracy</th><th class="n hide-s">Mistakes/g</th></tr></thead>
        <tbody>${sysRows}</tbody></table></div>
    </section>

    <section>
      <h2>${last.length ? lastTxt[0].toUpperCase() + lastTxt.slice(1) : "Games"}</h2>
      <div class="scroll"><table class="gtable">
        <thead><tr><th>Date</th><th>Opponent</th><th>Result</th><th class="hide-s">System</th><th>Plan</th><th class="n">@12</th><th class="n hide-s">Mistakes</th></tr></thead>
        <tbody>${gameRows}</tbody></table></div>
    </section>

    <section>
      <details id="archive"><summary><h2>Before the gameplan</h2><span class="small">The original opening report on your archive (to 21 Nov)</span></summary><div id="archive-in"></div></details>
    </section>
  </div>`;

  /* charts: oldest -> newest */
  const G = games.slice(0, CHART_N).reverse();
  const planIdx = G.findIndex((g) => g.createdAt >= PLAN_SINCE);
  const mark = planIdx > 0 ? { i: planIdx, label: "gameplan adopted" } : null;
  const href = (xs) => (i) => `#game/${xs[i].id}`;
  const head = (g) => `<b>${day(g.createdAt)} · ${RES[g.result]}</b> vs ${esc(g.opp)}<br>`;
  const pct = { min: 0, max: 100, ticks: [0, 50, 100], fmt: (t) => `${t}%` };

  const planRoll = rolling(G.map((g) => (g.onPlan ? 100 : 0)), ROLL);
  chart(view.querySelector("#c-plan"), {
    n: G.length, y: pct, mark, label: "On-plan games and the rolling share on plan",
    layers: [{ kind: "dots", values: G.map((g) => (g.onPlan ? 100 : 0)), clsOf: (i) => (G[i].onPlan ? "on" : "off") },
      { kind: "line", values: planRoll, cls: "roll" }],
    tip: (i) => `${head(G[i])}${G[i].onPlan ? "✓ On plan" : `✗ Off at ${esc(moveLabel(G[i].firstOff.ply, G[i].firstOff.san))}`}<br>On plan, last ${ROLL}: ${pc(planRoll[i])}`,
    href: href(G),
  });

  const win = G.map((g) => g.win12), winRoll = rolling(win, ROLL);
  chart(view.querySelector("#c-win"), {
    n: G.length, y: pct, mark, refs: [{ y: 50 }], label: "Winning chance after move 12 per game",
    layers: [{ kind: "dots", values: win, cls: "wood" }, { kind: "line", values: winRoll, cls: "roll" }],
    tip: (i) => `${head(G[i])}${win[i] == null ? "No engine data yet" : `After move 12: ${pc(win[i])}`}<br>Average, last ${ROLL}: ${pc(winRoll[i])}`,
    href: href(G),
  });

  const err = G.map((g) => g.errors12), errRoll = rolling(err, ROLL);
  const errMax = Math.max(3, ...err.filter((x) => x != null));
  chart(view.querySelector("#c-err"), {
    n: G.length, y: { min: 0, max: errMax, ticks: [...Array(errMax + 1).keys()].filter((t) => errMax <= 4 || t % 2 === 0) }, mark,
    label: "Opening mistakes per game",
    layers: [{ kind: "cols", values: err, cls: "wood" }, { kind: "line", values: errRoll, cls: "roll" }],
    tip: (i) => `${head(G[i])}${err[i] == null ? "No engine data yet" : `${err[i]} mistake${err[i] === 1 ? "" : "s"} in moves 1–12${G[i].blunders12 ? ` (${G[i].blunders12} blunder${G[i].blunders12 === 1 ? "" : "s"})` : ""}`}<br>Average, last ${ROLL}: ${errRoll[i] == null ? "–" : errRoll[i].toFixed(1)}`,
    href: href(G),
  });

  const pct0 = { min: 0, max: 100, ticks: [0, 50, 100], fmt: (t) => `${t}%` };
  const accO = G.map((g) => g.accPhase[0]), accORoll = rolling(accO, ROLL), accGRoll = rolling(G.map((g) => g.accGame), ROLL);
  chart(view.querySelector("#c-acc"), {
    n: G.length, y: pct0, mark, height: 200, label: "Accuracy per game over time",
    layers: [{ kind: "dots", values: accO, cls: "wood" }, { kind: "line", values: accORoll, cls: "roll" }, { kind: "line", values: accGRoll, cls: "roll2" }],
    tip: (i) => `${head(G[i])}${G[i].accGame == null ? "No engine data yet" : `Opening ${pc(accO[i])} · whole game ${pc(G[i].accGame)}`}<br>Last ${ROLL}: opening ${pc(accORoll[i])} · game ${pc(accGRoll[i])}`,
    href: href(G),
  });

  const perMove = (xs) => Array.from({ length: BY_MOVE }, (_, k) => mean(xs.map((g) => g.accMove[k])));
  const mvNow = perMove(eng), mvPrev = engPrev.length >= 5 ? perMove(engPrev) : Array(BY_MOVE).fill(null);
  const mvLo = Math.max(0, Math.floor((Math.min(...[...mvNow, ...mvPrev].filter((x) => x != null), 100) - 5) / 10) * 10);
  chart(view.querySelector("#c-move"), {
    n: BY_MOVE, y: { min: mvLo, max: 100, ticks: [mvLo, Math.round((mvLo + 100) / 20) * 10, 100], fmt: (t) => `${t}%` }, height: 200,
    label: "Average accuracy on each of your first moves",
    layers: [{ kind: "line", values: mvPrev, cls: "wood-line" }, { kind: "dots", values: mvPrev, cls: "wood" }, { kind: "line", values: mvNow, cls: "roll" }],
    tip: (k) => `<b>Your move ${k + 1}</b><br>Since the app: ${pc(mvNow[k])}${mvPrev[k] != null ? ` · before: ${pc(mvPrev[k])}` : ""}`,
  });
  view.querySelector("#c-move")?.insertAdjacentHTML("beforeend", `<div class="ch-x"><span>move 1</span><span>move ${BY_MOVE}</span></div>`);

  sysList.forEach(([, xs], k) => {
    const S = xs.slice(0, 30).reverse(), v = S.map((g) => g.accPhase[0]), roll = rolling(v, 5);
    const si = S.findIndex((g) => g.createdAt >= PLAN_SINCE);
    chart(view.querySelector(`#c-sys${k}`), {
      n: S.length, y: pct0, height: 120, mark: si > 0 ? { i: si, label: "plan" } : null, refs: [], label: "Opening accuracy in this system",
      layers: [{ kind: "dots", values: v, cls: "wood" }, { kind: "line", values: roll, cls: "roll" }],
      tip: (i) => `${head(S[i])}Opening accuracy ${pc(v[i])}<br>Last 5: ${pc(roll[i])}`, href: href(S),
    });
  });

  const R = rated.slice(0, 100).reverse();
  if (R.length > 1) {
    const vals = R.map((g) => g.myRating);
    const lo = Math.floor((Math.min(...vals) - 10) / 50) * 50, hi = Math.ceil((Math.max(...vals) + 10) / 50) * 50;
    const tstep = hi - lo > 200 ? 100 : 50;
    const ri = R.findIndex((g) => g.createdAt >= PLAN_SINCE);
    chart(view.querySelector("#c-rating"), {
      n: R.length, height: 200, label: `${speed} rating over the last ${R.length} games`,
      y: { min: lo, max: hi, ticks: Array.from({ length: (hi - lo) / tstep + 1 }, (_, k) => lo + k * tstep) },
      mark: ri > 0 ? { i: ri, label: "gameplan adopted" } : null,
      layers: [{ kind: "line", values: vals, cls: "wood-line" }],
      tip: (i) => `${head(R[i])}Rating ${R[i].myRating}${R[i].ratingDiff ? ` (${R[i].ratingDiff > 0 ? "+" : ""}${R[i].ratingDiff})` : ""}`,
      href: href(R),
    });
  }

  view.querySelector("#li-connect")?.addEventListener("click", signIn);
  const det = view.querySelector("#archive");
  det.addEventListener("toggle", () => { if (det.open && !det.dataset.done) { det.dataset.done = 1; archive(view.querySelector("#archive-in")); } });

  view.querySelector("#an-go")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    const msg = view.querySelector("#an-msg");
    for (let k = 0; k < missing.length; k++) {
      const ok = await analyseHere(missing[k], (i, n) => {
        if (!msg.isConnected) return false;
        msg.textContent = `Game ${k + 1} of ${missing.length}: position ${i} of ${n}…`;
      });
      if (!ok) return;   // left the page
    }
    renderDashboard(view, ctx, archive);
  });
}
