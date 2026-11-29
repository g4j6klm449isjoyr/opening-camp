// Play: real Lichess games inside the app (Lichess Board API), then review them at once.
// Sign-in is Lichess's own OAuth page (PKCE): the app only ever gets permission to play
// games (scope board:play); the token stays on this device.
// Fair play: while a game is running this screen shows NO engine, book or gameplan help.
import { Chessground } from "./vendor/chessground.min.js";
import { Chess } from "./vendor/chess.js";
import { log } from "./log.js";

const LI = "https://lichess.org";
const TOK = "oc.lichess.token.v1", PKCE = "oc.lichess.pkce.v1", PREF = "oc.play.v1";
const CLIENT_ID = "opening-camp";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ls = { get: (k, d = null) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } },
  del: (k) => { try { localStorage.removeItem(k); } catch { /* */ } } };
const token = () => ls.get(TOK)?.access_token || null;
export const lichessToken = token;
const redirectUri = () => location.origin + location.pathname;

// ------------------------------------------------------------------ OAuth (PKCE)
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export async function signIn() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const state = b64url(crypto.getRandomValues(new Uint8Array(12)));
  ls.set(PKCE, { verifier, state, back: location.hash || "#play" });
  const q = new URLSearchParams({ response_type: "code", client_id: CLIENT_ID, redirect_uri: redirectUri(), code_challenge_method: "S256",
    code_challenge: challenge, scope: "board:play", state });
  location.href = `${LI}/oauth?${q}`;
}
// Called once at start-up: finishes a sign-in if Lichess just sent us back with ?code=
export async function handleOAuthReturn() {
  const q = new URLSearchParams(location.search);
  if (!q.has("code") && !q.has("error")) return;
  const saved = ls.get(PKCE);
  history.replaceState(null, "", location.pathname + (saved?.back || "#play"));
  if (!q.has("code") || !saved || q.get("state") !== saved.state) return;
  try {
    const r = await fetch(`${LI}/api/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code: q.get("code"), code_verifier: saved.verifier, redirect_uri: redirectUri(), client_id: CLIENT_ID }) });
    if (r.ok) ls.set(TOK, await r.json());
  } catch { /* shown as signed out */ }
  ls.del(PKCE);
}

// ------------------------------------------------------------------ API helpers
const api = (path, opts = {}) => fetch(LI + path, { ...opts, headers: { Authorization: `Bearer ${token()}`, ...(opts.headers || {}) } });
const form = (o) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(o) });
// newline-delimited JSON stream; resolves when the stream ends
async function stream(path, onObj, signal, opts = {}) {
  const r = await api(path, { ...opts, signal });
  if (!r.ok) throw new Error(`${r.status}`);
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (line) { try { onObj(JSON.parse(line)); } catch { /* */ } }
    }
  }
}

const SEEKS = [[10, 0], [10, 5], [15, 10], [30, 0]];           // Lichess lets apps seek rapid or slower only
const CHALLENGE = [[3, 0], [3, 2], [5, 0], [5, 3], [10, 0], [15, 10]];

// ------------------------------------------------------------------ screen
let active = null;   // {abort: AbortController} for the open streams of this screen

export async function renderPlay(view, ctx) {
  active?.abort.abort();
  const A = { abort: new AbortController() };
  active = A;
  ctx.onLeave?.(() => A.abort.abort());

  if (window.OC_ARTIFACT) {
    view.innerHTML = `<div class="wrap"><section><h1>Play on Lichess</h1><p class="lede">This copy can't reach Lichess. Play from the
      <a href="https://g4j6klm449isjoyr.github.io/opening-camp/app/#play">full app</a>, then review the game there or here.</p></section></div>`;
    return;
  }
  if (!token()) {
    view.innerHTML = `<div class="wrap"><section><h1>Play on Lichess</h1>
      <p class="lede">Play real Lichess games here, then review them against your gameplan the moment they end.</p>
      <button class="btn" id="signin">Connect Lichess</button>
      <p class="small" style="margin-top:12px">You sign in on Lichess's own page. The app only gets permission to play games for you (nothing else), and the key stays on this device.</p></section></div>`;
    view.querySelector("#signin").addEventListener("click", signIn);
    return;
  }

  let me;
  try { const r = await api("/api/account"); if (r.status === 401) throw new Error("401"); me = await r.json(); }
  catch (e) {
    if (String(e.message) === "401") { ls.del(TOK); return renderPlay(view, ctx); }
    view.innerHTML = `<div class="wrap"><section><h1>Play on Lichess</h1><p class="lede">Can't reach Lichess right now. Check your connection.</p></section></div>`;
    return;
  }
  const p = { seek: 0, ch: 2, rated: true, ai: 4, color: "random", friend: "", ...ls.get(PREF, {}) };
  const save = () => ls.set(PREF, p);
  const label = ([m, s]) => `${m}+${s}`;

  view.innerHTML = `<div class="wrap">
    <section class="tr-head"><h1>Play on Lichess</h1>
      <p class="lede">Signed in as <b>${esc(me.username)}</b>. During a game this screen shows no engine, book or plan (Lichess fair-play rules). Review opens the moment it ends.</p>
      <div id="playing"></div>
    </section>
    <section class="play-grid">
      <article class="pcard"><h3>Find an opponent</h3>
        <p class="small">Lichess only lets apps seek rapid or slower games. For blitz, challenge a friend or the Lichess computer below.</p>
        <div class="seg tc" role="group" aria-label="Time control">${SEEKS.map((t, i) => `<button class="btn ${p.seek === i ? "" : "ghost"}" data-seek="${i}">${label(t)}</button>`).join("")}</div>
        <label class="chk"><input type="checkbox" id="rated" ${p.rated ? "checked" : ""}> Rated</label>
        <button class="btn" id="go-seek">Seek game</button> <span class="small" id="seek-status"></span>
      </article>
      <article class="pcard"><h3>Challenge</h3>
        <div class="seg tc" role="group" aria-label="Time control">${CHALLENGE.map((t, i) => `<button class="btn ${p.ch === i ? "" : "ghost"}" data-ch="${i}">${label(t)}</button>`).join("")}</div>
        <div class="seg" role="group" aria-label="Colour">${["white", "random", "black"].map((c) => `<button class="btn ${p.color === c ? "" : "ghost"}" data-colour="${c}">${c[0].toUpperCase() + c.slice(1)}</button>`).join("")}</div>
        <form id="friend-form" class="row"><input id="friend" placeholder="Lichess username" value="${esc(p.friend)}" autocomplete="off" autocapitalize="off"><button class="btn">Challenge</button></form>
        <div class="row"><label class="small" for="ai">Lichess computer level</label>
          <select id="ai">${[1, 2, 3, 4, 5, 6, 7, 8].map((l) => `<option ${p.ai === l ? "selected" : ""}>${l}</option>`).join("")}</select>
          <button class="btn ghost" id="go-ai">Play computer</button></div>
        <p class="small" id="ch-status"></p>
      </article>
    </section>
    <p class="small"><button class="linkish" id="signout">Disconnect Lichess</button></p></div>`;

  const $ = (s) => view.querySelector(s);
  let seekAbort = null;

  async function showPlaying() {
    try {
      const d = await (await api("/api/account/playing")).json();
      $("#playing").innerHTML = (d.nowPlaying || []).map((g) => `<button class="btn" data-open="${esc(g.gameId)}">Resume vs ${esc(g.opponent?.username || "?")} (${esc(g.speed)})${g.isMyTurn ? " · your move" : ""}</button>`).join(" ");
    } catch { /* */ }
  }
  showPlaying();

  // incoming events: a game started (from a seek, a challenge, or elsewhere)
  stream("/api/stream/event", (e) => {
    if (e.type === "gameStart") { seekAbort?.abort(); openGame(view, ctx, e.game.gameId || e.game.id, me, A); }
  }, A.abort.signal).catch(() => {});

  view.querySelector(".wrap").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.seek) { p.seek = +b.dataset.seek; save(); view.querySelectorAll("[data-seek]").forEach((x) => x.classList.toggle("ghost", x !== b)); }
    if (b.dataset.ch) { p.ch = +b.dataset.ch; save(); view.querySelectorAll("[data-ch]").forEach((x) => x.classList.toggle("ghost", x !== b)); }
    if (b.dataset.colour) { p.color = b.dataset.colour; save(); view.querySelectorAll("[data-colour]").forEach((x) => x.classList.toggle("ghost", x !== b)); }
    if (b.dataset.open) openGame(view, ctx, b.dataset.open, me, A);
    if (b.id === "go-seek") {
      if (seekAbort) { seekAbort.abort(); seekAbort = null; $("#seek-status").textContent = ""; b.textContent = "Seek game"; return; }
      const [m, s] = SEEKS[p.seek];
      seekAbort = new AbortController();
      b.textContent = "Cancel seek"; $("#seek-status").textContent = `Looking for a ${m}+${s} opponent…`;
      log("play-seek", { time: m, inc: s, rated: p.rated });
      stream("/api/board/seek", () => {}, seekAbort.signal, form({ rated: p.rated, time: m, increment: s, color: "random" }))
        .catch((err) => { if (err.name !== "AbortError") $("#seek-status").textContent = `Seek failed (${err.message}).`; })
        .finally(() => { b.textContent = "Seek game"; });
    }
    if (b.id === "go-ai") {
      const [m, s] = CHALLENGE[p.ch];
      p.ai = +$("#ai").value; save();
      const r = await api("/api/challenge/ai", form({ level: p.ai, "clock.limit": m * 60, "clock.increment": s, color: p.color }));
      const d = await r.json().catch(() => ({}));
      if (r.ok && (d.id || d.game?.id)) openGame(view, ctx, d.id || d.game.id, me, A);
      else $("#ch-status").textContent = `Couldn't start: ${esc(d.error || r.status)}`;
    }
    if (b.id === "signout") { ls.del(TOK); renderPlay(view, ctx); }
  });
  $("#rated").addEventListener("change", (e) => { p.rated = e.target.checked; save(); });
  $("#friend-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#friend").value.trim();
    if (!name) return;
    p.friend = name; save();
    const [m, s] = CHALLENGE[p.ch];
    const r = await api(`/api/challenge/${encodeURIComponent(name)}`, form({ rated: p.rated, "clock.limit": m * 60, "clock.increment": s, color: p.color }));
    const d = await r.json().catch(() => ({}));
    $("#ch-status").textContent = r.ok ? `Challenge sent to ${name}. The game opens here when they accept.` : `Couldn't challenge: ${d.error || r.status}`;
  });
}

// ------------------------------------------------------------------ one game
function openGame(view, ctx, id, me, A) {
  const G = { id, color: "white", moves: [], wtime: 0, btime: 0, status: "started", stamp: Date.now(), drawOffer: false };
  view.innerHTML = `<div class="wrap"><section class="rv play-game">
    <div class="rv-board">
      <div class="clock top" id="clk-top"><span class="nm" id="nm-top"></span><b id="t-top">-:--</b></div>
      <div class="board" id="pl-board"></div>
      <div class="clock bottom" id="clk-bot"><span class="nm" id="nm-bot"></span><b id="t-bot">-:--</b></div>
      <div class="nav"><button class="btn ghost" id="pl-abort">Abort</button><button class="btn ghost" id="pl-draw">Offer draw</button><button class="btn ghost" id="pl-resign">Resign</button></div>
    </div>
    <div class="rv-side"><div class="pcard" id="pl-status"><span class="small">Connecting to the game…</span></div><div class="moves" id="pl-moves"></div></div>
  </section></div>`;
  const $ = (s) => view.querySelector(s);
  const cg = Chessground($("#pl-board"), { coordinates: true, movable: { free: false, showDests: true, events: { after: onMove } },
    premovable: { enabled: true }, drawable: { enabled: true }, animation: { duration: 150 } });
  const chess = () => { const c = new Chess(); for (const u of G.moves) c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); return c; };
  const fmt = (ms) => { ms = Math.max(0, ms); const s = Math.ceil(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : (ms / 1000).toFixed(1); };

  function sync() {
    const c = chess(), turn = c.turn() === "w" ? "white" : "black";
    const dests = new Map();
    if (G.status === "started" && turn === G.color) for (const m of c.moves({ verbose: true })) dests.set(m.from, [...(dests.get(m.from) || []), m.to]);
    const last = G.moves.at(-1);
    cg.set({ fen: c.fen(), orientation: G.color, turnColor: turn, check: c.inCheck(), lastMove: last ? [last.slice(0, 2), last.slice(2, 4)] : undefined,
      movable: { color: G.status === "started" ? G.color : undefined, dests } });
    const sans = c.history();
    $("#pl-moves").innerHTML = sans.map((s, i) => `<span class="mv-b">${i % 2 === 0 ? `<i>${i / 2 + 1}.</i>` : ""}${esc(s)}</span>`).join("");
    if (G.status === "started" && turn === G.color) cg.playPremove();
  }
  function clocks() {
    const c = chess(), running = G.status === "started" && G.moves.length >= 2;
    const el = Date.now() - G.stamp;
    const w = G.wtime - (running && c.turn() === "w" ? el : 0), b = G.btime - (running && c.turn() === "b" ? el : 0);
    const mine = G.color === "white" ? w : b, theirs = G.color === "white" ? b : w;
    $("#t-bot").textContent = fmt(mine); $("#t-top").textContent = fmt(theirs);
    $("#clk-bot").classList.toggle("low", mine < 20000); $("#clk-bot").classList.toggle("run", running && (c.turn() === "w") === (G.color === "white"));
    $("#clk-top").classList.toggle("run", running && (c.turn() === "w") !== (G.color === "white"));
  }
  const tick = setInterval(() => { if (!view.querySelector("#pl-board")) return clearInterval(tick); clocks(); }, 100);
  A.abort.signal.addEventListener("abort", () => clearInterval(tick));

  function onState(s) {
    G.moves = (s.moves || "").split(" ").filter(Boolean);
    G.wtime = s.wtime; G.btime = s.btime; G.stamp = Date.now(); G.status = s.status;
    const offer = G.color === "white" ? s.bdraw : s.wdraw;
    sync(); clocks();
    if (G.status !== "started") return finished(s);
    $("#pl-abort").hidden = G.moves.length >= 2;
    $("#pl-status").innerHTML = offer ? `<b>Your opponent offers a draw.</b> <button class="btn" id="pl-accept">Accept</button> <button class="btn ghost" id="pl-decline">Decline</button>`
      : `<span class="small">${chess().turn() === G.color[0] ? "Your move." : "Opponent to move."} Pawns promote to a queen.</span>`;
  }
  function finished(s) {
    clearInterval(tick);
    const res = !s.winner ? "Draw" : s.winner === G.color ? "You won" : "You lost";
    $("#pl-status").innerHTML = `<b>${res}</b> <span class="small">(${esc(s.status)})</span>
      <p><a class="btn" href="#game/${esc(G.id)}">Review against your gameplan</a></p><p><button class="btn ghost" id="pl-again">Play again</button></p>`;
    view.querySelectorAll(".play-game .nav button").forEach((b) => (b.hidden = true));
    log("play-end", { game: G.id, status: s.status, winner: s.winner || null, color: G.color });
  }

  async function onMove(from, to) {
    const c = chess();
    const piece = c.get(from);
    const promo = piece?.type === "p" && (to[1] === "8" || to[1] === "1") ? "q" : "";
    const uci = from + to + promo;
    G.moves.push(uci);   // optimistic; the stream confirms
    sync();
    const r = await api(`/api/board/game/${G.id}/move/${uci}`, { method: "POST" });
    if (!r.ok) { G.moves.pop(); sync(); $("#pl-status").innerHTML = `<span class="small">Lichess refused that move.</span>`; }
  }

  view.querySelector(".play-game").addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.id === "pl-resign" && confirm("Resign this game?")) api(`/api/board/game/${G.id}/resign`, { method: "POST" });
    if (b.id === "pl-abort") api(`/api/board/game/${G.id}/abort`, { method: "POST" });
    if (b.id === "pl-draw" || b.id === "pl-accept") { api(`/api/board/game/${G.id}/draw/yes`, { method: "POST" }); if (b.id === "pl-draw") b.textContent = "Draw offered"; }
    if (b.id === "pl-decline") api(`/api/board/game/${G.id}/draw/no`, { method: "POST" });
    if (b.id === "pl-again") renderPlay(view, ctx);
  });

  stream(`/api/board/game/stream/${id}`, (o) => {
    if (o.type === "gameFull") {
      G.color = o.white?.id === me.id ? "white" : "black";
      const opp = G.color === "white" ? o.black : o.white;
      $("#nm-bot").textContent = `${me.username}`;
      $("#nm-top").textContent = `${opp?.aiLevel ? `Lichess computer, level ${opp.aiLevel}` : opp?.name || "?"}${opp?.rating ? ` (${opp.rating})` : ""}`;
      log("play-start", { game: id, color: G.color, speed: o.speed, rated: o.rated });
      onState(o.state);
    } else if (o.type === "gameState") onState(o);
  }, A.abort.signal).catch(() => { if (G.status === "started") $("#pl-status").innerHTML = `<span class="small">Lost the connection to the game. <a href="https://lichess.org/${esc(id)}${G.color === "black" ? "/black" : ""}" target="_blank" rel="noopener">Open it on Lichess</a>.</span>`; });
}
