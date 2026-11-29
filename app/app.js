import { Chessground } from "./vendor/chessground.min.js";
import { renderGames, renderReview, renderSavedReview, returnPoint, clearReturnPoint } from "./games.js";
import { renderTrain } from "./train.js";
import { renderExplore } from "./explore.js";
import { renderDrill } from "./drill.js";
import { renderPlay, handleOAuthReturn } from "./play.js";
import { renderDashboard } from "./report.js";
import { clearNode } from "./note.js";
import { loadBook, forkList, fixList, decisions, decide, explored } from "./book.js";

const view = document.getElementById("view");
const STORE = "oc.repertoire.v1";
let DATA = null;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDate = (iso) => new Date(iso + "T12:00:00").toLocaleDateString(undefined, { month: "short", year: "numeric" });
const f1 = (x) => Number(x).toFixed(1), f2 = (x) => Number(x).toFixed(2);
const pct = (a, b) => Math.round((100 * a) / b);
const delta = (s, e) => {
  const d = Math.round((s - e) * 10) / 10;
  return `<span class="delta ${d >= 0 ? "up" : "down"}">${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}</span>`;
};

function loadChoices() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
function saveChoices(c) {
  try { localStorage.setItem(STORE, JSON.stringify(c)); } catch { /* private mode: choices last this session */ }
}
let choices = loadChoices();
let keyHandler = null, leaveHandler = null;
addEventListener("keydown", (e) => keyHandler?.(e));
const ctx = () => ({ plan: { ...DATA.plan, ...Object.fromEntries(Object.entries(choices).filter(([, v]) => v)) }, onKey: (f) => { keyHandler = f; }, onLeave: (f) => { leaveHandler = f; } });

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 2200);
}

function mountBoards(root) {
  root.querySelectorAll(".board[data-fen]").forEach((el) => {
    const shapes = JSON.parse(el.dataset.shapes || "[]");
    Chessground(el, {
      fen: el.dataset.fen.split(" ")[0],
      orientation: el.dataset.orient || "white",
      viewOnly: true,
      coordinates: false,
      drawable: { enabled: false, autoShapes: shapes },
    });
  });
}

/* ------------------------------------------------------------------ report */
// The original archive report, now shown inside the dashboard's "Before the gameplan" section.
function archiveReport(el) {
  const d = DATA, o = d.overall, w = d.by_color.White, b = d.by_color.Black;
  const worst = w.win12 < b.win12 ? "White" : "Black";
  const maxRate = Math.max(...d.by_move.map((m) => m.rate));
  const maxTrend = Math.max(...d.trend.map((t) => t.blunder_pg));
  const firstT = d.trend[0], lastT = d.trend[d.trend.length - 1];

  const grade = (label, s) => `
    <div class="grade"><span class="l">${label}</span>
      <span class="g g${s.grade}">${s.grade}</span>
      <span class="m">${f1(s.win12)}% after move 12</span>
      <span class="m">${f2(s.blunder_pg)} blunders, ${f2(s.mistake_pg)} mistakes / game</span></div>`;

  const openingRows = d.openings.map((r) => `
    <tr><td><span class="side ${r.color.toLowerCase()}" title="${esc(r.color)}"></span>${esc(r.opening)}</td>
      <td><span class="chip ${r.grade}">${r.grade}</span></td>
      <td class="n">${r.games}</td><td class="n">${f1(r.win12)}%</td>
      <td class="n hide-s">${f2(r.blunder_pg)}</td>
      <td class="n">${delta(r.score, r.expected)}</td></tr>`).join("");

  const errCards = d.errors.slice(0, 12).map((e) => {
    const shapes = [{ orig: e.played_uci.slice(0, 2), dest: e.played_uci.slice(2, 4), brush: "red" }];
    if (e.best_uci) shapes.push({ orig: e.best_uci.slice(0, 2), dest: e.best_uci.slice(2, 4), brush: "green" });
    return `<article class="err">
      <div class="meta"><span class="times">${e.count}×</span><span class="small">${esc(e.opening)}</span></div>
      <div class="board" data-fen="${esc(e.fen)}" data-orient="${e.color}" data-shapes='${esc(JSON.stringify(shapes))}'></div>
      <div class="info"><div>${e.move_label} you played <span class="mv bad">${esc(e.played)}</span>, engine plays <span class="mv good">${esc(e.best)}</span></div>
      <div class="small">Costs ${(e.loss / e.count).toFixed(0)} points of winning chance on average · <a href="https://lichess.org/${esc(e.games[0])}${e.color === "black" ? "/black" : ""}" target="_blank" rel="noopener">example game</a></div></div>
    </article>`;
  }).join("");

  el.innerHTML = `
  <div>
    <section class="card-head">
      <div>
        <h1>Your openings grade ${o.grade}. ${worst} is where you bleed.</h1>
        <p class="lede">${o.games} games from ${fmtDate(d.range[0])} to ${fmtDate(d.range[1])}. Stockfish checked every one of your first 12 moves. Grades come from your winning chance after move 12 (50% = equal) and how often you blunder.</p>
      </div>
      <div class="grades">${grade("Overall", o)}${grade("White", w)}${grade("Black", b)}</div>
    </section>

    <section class="two">
      <div>
        <h2>Blunders climb with every move</h2>
        <p class="lede">Share of games with a blunder on each of your first 12 moves. Almost nothing goes wrong in moves 1–4, so the leak is tactics in the early middlegame, not memorised theory.</p>
        <div class="ramp" role="img" aria-label="Blunder rate rises from ${(100 * d.by_move[0].rate).toFixed(1)}% on move 1 to ${(100 * d.by_move[11].rate).toFixed(1)}% on move 12">
          ${d.by_move.map((m) => `<div class="${m.move >= 8 ? "hi" : ""}" style="height:${(100 * m.rate) / maxRate}%" title="Move ${m.move}: ${(100 * m.rate).toFixed(1)}%"></div>`).join("")}
        </div>
        <div class="ramp-x">${d.by_move.map((m) => `<span>${m.move}</span>`).join("")}</div>
        <p class="small">Move number. Moves 8–12: ${(100 * d.by_move.slice(7).reduce((a, m) => a + m.rate, 0) / 5).toFixed(0)}% of games each.</p>
      </div>
      <div>
        <h2>You've halved your opening blunders</h2>
        <p class="lede">Blunders per game in each block of 100 games, oldest first: ${firstT.blunder_pg} then, ${lastT.blunder_pg} now.</p>
        <div class="trend">
          ${d.trend.map((t, i) => `<div class="trow ${i === d.trend.length - 1 ? "last" : ""}">
            <span class="d">${fmtDate(t.from)}</span>
            <span class="bar"><i style="width:${(100 * t.blunder_pg) / maxTrend}%"></i></span>
            <span class="v">${f2(t.blunder_pg)}</span></div>`).join("")}
        </div>
      </div>
    </section>

    <section>
      <h2>Grades by opening</h2>
      <p class="lede">Openings with 5 or more games. "vs rating" is your score minus the score your ratings predicted, in percentage points.</p>
      <div class="scroll"><table>
        <thead><tr><th>Opening</th><th>Grade</th><th class="n">Games</th><th class="n">@12</th><th class="n hide-s">Blunders/g</th><th class="n">vs rating</th></tr></thead>
        <tbody>${openingRows}</tbody></table></div>
    </section>

    <section>
      <h2>The same mistake, again and again</h2>
      <p class="lede">Positions where you played the same losing move at least twice. Red is your move, green is Stockfish's.</p>
      <div class="errors">${errCards}</div>
    </section>
  </div>`;
  mountBoards(el);
}

/* -------------------------------------------------------------- repertoire */
function facingText(slot) {
  const f = DATA.faced;
  const blackTotal = Object.values(f.black).reduce((a, b) => a + b, 0);
  if (slot.context === "white_first") {
    const t = Object.values(f.white).reduce((a, b) => a + b, 0);
    return "So far: " + Object.entries(f.white).slice(0, 3).map(([m, n]) => `1.${esc(m)} in ${pct(n, t)}%`).join(", ") + " of your White games.";
  }
  const n = slot.context === "black_e4" ? f.black.e4 : slot.context === "black_d4" ? f.black.d4 : (f.black.c4 || 0) + (f.black.other || 0);
  return `You face this in ${n} of ${blackTotal} Black games (${pct(n, blackTotal)}%).`;
}

function planText() {
  const lines = [`Opening Camp repertoire for ${DATA.user}`];
  for (const s of DATA.slots) {
    const o = s.options.find((x) => x.id === choices[s.id]);
    lines.push(`${s.title}: ${o ? o.name + " (" + o.setup.join(", ") + ")" : "not chosen"}`);
  }
  return lines.join("\n");
}

function renderDecide() {
  const done = DATA.slots.filter((s) => choices[s.id]).length;
  const planRows = DATA.slots.map((s) => {
    const o = s.options.find((x) => x.id === choices[s.id]);
    return `<div class="plan-row"><div class="k">${esc(s.title)}</div><div class="v ${o ? "" : "none"}">${o ? esc(o.name) : "Not chosen yet"}</div></div>`;
  }).join("");

  const slots = DATA.slots.map((s) => {
    const opts = s.options.map((o) => {
      const chosen = choices[s.id] === o.id;
      const stats = o.stats.length ? `<div class="scroll"><table class="stats">
        <thead><tr><th>Your games</th><th class="n">Games</th><th class="n">@12</th><th class="n">Blund/g</th><th class="n">vs rating</th></tr></thead>
        <tbody>${o.stats.map((r) => `<tr><td>${esc(r.label)}</td><td class="n">${r.games}</td><td class="n">${f1(r.win12)}%</td><td class="n">${f2(r.blunder_pg)}</td><td class="n">${delta(r.score, r.expected)}</td></tr>`).join("")}</tbody></table></div>` : "";
      return `<article class="opt ${chosen ? "chosen" : ""}">
        <div class="opt-top">
          <div class="board" data-fen="${esc(o.fen)}" data-orient="${s.color}"></div>
          <div><span class="tag ${o.recommended ? "rec" : ""}">${o.recommended ? "Recommended" : "Option"}</span>
            <h3>${esc(o.name)}</h3><p class="small">${esc(o.why)}</p></div>
        </div>
        <div><b class="small">Your sequence, move by move</b><div class="setup">${o.setup.map((m, i) => `<span>${i + 1}. ${esc(m)}</span>`).join("")}</div>${o.branch_note ? `<p class="small">${esc(o.branch_note)}</p>` : ""}</div>
        <div class="pc"><div><b>For</b><ul>${o.pros.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div>
          <div><b>Against</b><ul>${o.cons.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div></div>
        ${stats}
        <p class="line">Model line: ${esc(o.line)}</p>
        <button class="btn ${chosen ? "" : "ghost"}" aria-pressed="${chosen}" data-slot="${s.id}" data-opt="${o.id}">${chosen ? "Chosen" : "Play this"}</button>
      </article>`;
    }).join("");
    return `<section class="slot" id="slot-${s.id}"><h2>${esc(s.title)}</h2>
      <p>${esc(s.question)}</p><p class="facing">${facingText(s)}</p>
      <div class="opts">${opts}</div></section>`;
  }).join("");

  view.innerHTML = `<div class="wrap">
    <section>
      <h1>One sequence for each situation</h1>
      <p class="lede">A rigid repertoire: the same moves in the same order every game, so your thinking goes into tactics instead of the opening. Reviews flag the first move that leaves the sequence.</p>
      <div class="plan">
        <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:center">
          <h3>Your gameplan · ${done} of ${DATA.slots.length} decided</h3>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn" id="take-recs">Take all recommendations</button>
            <button class="btn" id="copy-plan">Copy plan</button>
          </div>
        </div>
        <div class="bar"><i style="width:${(100 * done) / DATA.slots.length}%"></i></div>
        <div class="plan-rows">${planRows}</div>
      </div>
    </section>
    ${decisionSection()}
    ${slots}
  </div>`;
  mountBoards(view);
}

function decisionSection() {
  const forks = forkList(choices), fixes = fixList();
  if (!forks.length && !fixes.length) return "";
  const dec = decisions(), ex = explored();
  const orient = (k) => (k.split(" ")[1] === "w" ? "white" : "black");
  const fk = forks.map((f) => {
    const chosen = dec[f.key];
    return `<article class="err"><div class="board" data-fen="${esc(f.key)} 0 1" data-orient="${orient(f.key)}"></div>
      <div class="info"><b>${chosen ? `Chosen: ${esc(chosen)}` : "Undecided"}</b> <span class="small">· in ${Math.max(1, Math.round(100 * (f.reach ?? 0)))}% of your games</span>
      ${f.fork.map((m) => `<div class="dec-row"><span>${esc(m)} <span class="small">tried ${(ex[f.key] || {})[m] || 0}× · ${(f.forkCp?.[m] / 100 >= 0 ? "+" : "") + (f.forkCp?.[m] / 100).toFixed(2)}</span></span>
        <button class="btn ${chosen === m ? "" : "ghost"}" data-fork="${esc(f.key)}" data-san="${esc(m)}">${chosen === m ? "Chosen" : "Choose"}</button></div>`).join("")}
      ${chosen ? `<button class="btn ghost" data-fork="${esc(f.key)}" data-san="">Undo choice</button>` : ""}</div></article>`;
  }).join("");
  const fx = fixes.map((f) => `<li>Sequence says ${esc(f.plan)}, Stockfish says <b>${esc(f.fix)}</b> (${((f.bestCp - f.cp) / 100).toFixed(1)} pawns better).</li>`).join("");
  return `<section><h2>Decision points</h2>
    <p class="lede">The positions you meet most often (2%+ of your games) where Stockfish rates two or three moves of your system as equally good. Play each a few times in Practice, then choose one. After that, the other counts as off gameplan.</p>
    <div class="errors">${fk}</div>
    ${fixes.length ? `<h3 style="margin-top:20px">Sequence corrections</h3><p class="small">Places where the plain move order would be a real mistake, so the gameplan follows Stockfish instead.</p><ul>${fx}</ul>` : ""}</section>`;
}

view.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button");
  if (!btn) return;
  if (btn.dataset.fork !== undefined) {
    decide(btn.dataset.fork, btn.dataset.san || null);
    const y = window.scrollY; renderDecide(); window.scrollTo(0, y);
  } else if (btn.dataset.slot) {
    const { slot, opt } = btn.dataset;
    choices[slot] = choices[slot] === opt ? undefined : opt;
    saveChoices(choices);
    const y = window.scrollY;
    renderDecide();
    window.scrollTo(0, y);
  } else if (btn.id === "take-recs") {
    for (const s of DATA.slots) choices[s.id] = s.options.find((o) => o.recommended).id;
    saveChoices(choices);
    renderDecide();
    toast("Recommendations applied");
  } else if (btn.id === "copy-plan") {
    try { await navigator.clipboard.writeText(planText()); toast("Plan copied"); }
    catch { toast("Copy blocked by the browser"); }
  }
});

/* ------------------------------------------------------------------ router */
function route() {
  const h = location.hash.replace("#", "") || "report";
  const [tab, arg, sub] = h.startsWith("x") && (h === "x" || h.startsWith("x-")) ? ["explore", h.slice(2)] : h.split("/");
  keyHandler = null;
  clearNode(tab === "game" ? "review" : tab === "x" || tab.startsWith("x-") ? "explore" : tab);
  leaveHandler?.(); leaveHandler = null;
  if (tab !== "explore" && tab !== "review") clearReturnPoint();
  const t = tab === "game" ? "games" : tab === "drill" ? "train" : tab === "review" ? (returnPoint()?.opts?.back === "#train" ? "train" : "games") : tab;
  document.querySelectorAll(".tabs a").forEach((a) => a.toggleAttribute("aria-current", false));
  const cur = document.querySelector(`.tabs a[data-tab="${t}"]`) || document.querySelector('.tabs a[data-tab="report"]');
  cur.setAttribute("aria-current", "page");
  if (tab === "game" && arg) renderReview(view, ctx(), arg, sub);
  else if (tab === "review") renderSavedReview(view, ctx());
  else if (tab === "drill") renderDrill(view, ctx());
  else if (cur.dataset.tab === "train") renderTrain(view, ctx());
  else if (cur.dataset.tab === "explore") renderExplore(view, ctx(), arg ? arg.split("-").filter(Boolean) : []);
  else if (cur.dataset.tab === "games") renderGames(view, ctx());
  else if (cur.dataset.tab === "play") renderPlay(view, ctx());
  else if (cur.dataset.tab === "decide") loadBook().then(renderDecide);
  else renderDashboard(view, ctx(), archiveReport);
  window.scrollTo(0, 0);
}

async function boot() {
  try {
    DATA = await (await fetch("data/app-data.json", { cache: "no-cache" })).json();
  } catch {
    view.innerHTML = `<p class="loading">Couldn't load your game data. Check your connection and reload.</p>`;
    return;
  }
  document.getElementById("who").textContent = DATA.user;
  for (const [k, v] of Object.entries(DATA.plan || {})) if (!(k in choices)) choices[k] = v;
  await handleOAuthReturn();
  addEventListener("hashchange", route);
  route();
  if ("serviceWorker" in navigator && location.protocol !== "file:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
boot();
