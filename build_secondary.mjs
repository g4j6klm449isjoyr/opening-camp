// Builds app/data/secondary.json: "secondary" (trick) openings to explore beside the repertoire.
// For each opening it walks real Lichess games at your levels from the opening's start line:
//   - your moves: Stockfish's best, plus the most played move at the target level when it is close
//   - their moves: every reply with at least 10% share at the target level
// and finds the TRAPS that work at your level: replies at least 4% of players choose that
// Stockfish rates as mistakes (they lose 8+ points of winning chance), with the punishing move.
//
// Usage: node build_secondary.mjs        (needs .lichess_token and Stockfish, like build_book.mjs)
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const { Chess } = await import(pathToFileURL(join(ROOT, "app/vendor/chess.js")).href);
const OUT = join(ROOT, "app/data/secondary.json");
const USER = "hawkmelee";
const TOKEN = readFileSync(join(ROOT, ".lichess_token"), "utf8").trim();
const ENGINE = process.env.CHESS_ENGINE || join(ROOT, "tools/stockfish/stockfish-windows-x86-64-universal.exe");

const { OPENINGS } = await import(pathToFileURL(join(ROOT, "app/secondary.js")).href);

const BUCKETS = [1400, 1600, 1800, 2000, 2200, 2500];
const MID = { 1400: 1500, 1600: 1700, 1800: 1900, 2000: 2100, 2200: 2350, 2500: 2650 };
const SPEEDS = "blitz,rapid";
const MAX_MY_MOVES = 5, MIN_GAMES = 100, EXPAND_SHARE = 0.10, MIN_PATH = 0.02, KEEP_SHARE = 0.01;
const TRAP_SHARE = 0.04, TRAP_LOSS = 8, CLOSE_CP = 40, DEPTH = 14;

const key = (fen) => fen.split(" ").slice(0, 4).join(" ");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wp = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
const uciOf = (m) => m.from + m.to + (m.promotion || "");

// ---------------------------------------------------------------- explorer (own cache file)
let calls = 0;
const CACHE_FILE = join(ROOT, "analysis/explorer_cache_secondary.json");
const CACHE = existsSync(CACHE_FILE) ? JSON.parse(readFileSync(CACHE_FILE, "utf8")) : {};
const saveCache = () => writeFileSync(CACHE_FILE, JSON.stringify(CACHE));
async function explore(ucis, bucket) {
  const url = bucket === "masters"
    ? `https://explorer.lichess.org/masters?moves=15&topGames=0&play=${ucis.join(",")}`
    : `https://explorer.lichess.org/lichess?variant=standard&speeds=${SPEEDS}&ratings=${bucket}&moves=15&topGames=0&recentGames=0&play=${ucis.join(",")}`;
  const hit = CACHE[url];
  if (hit && Date.now() - hit.t < 30 * 864e5) return hit.d;
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}` } });
    calls++;
    if (r.status === 429) { await sleep(61000); continue; }
    if (!r.ok) throw new Error(`explorer ${r.status}`);
    await sleep(400);
    const d = await r.json();
    CACHE[url] = { t: Date.now(), d };
    if (calls % 25 === 0) saveCache();
    return d;
  }
  throw new Error("explorer kept rate-limiting");
}

// ---------------------------------------------------------------- engine
class Engine {
  constructor(path) {
    this.p = spawn(path, [], { stdio: ["pipe", "pipe", "ignore"] });
    this.buf = ""; this.wait = null;
    this.p.stdout.on("data", (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) { const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1); this.wait?.(line); }
    });
    this.send("uci"); this.send("setoption name Threads value 1"); this.send("setoption name Hash value 64");
  }
  send(s) { this.p.stdin.write(s + "\n"); }
  analyse(fen, { multipv = 1, searchmoves = null } = {}) {
    return new Promise((resolve) => {
      const lines = {};
      this.wait = (line) => {
        if (line.startsWith("info") && line.includes(" pv ") && line.includes("multipv")) {
          const k = +line.match(/multipv (\d+)/)[1];
          const sc = line.match(/score (cp|mate) (-?\d+)/);
          lines[k] = { uci: line.split(" pv ")[1].split(" ")[0], cp: sc[1] === "cp" ? +sc[2] : (+sc[2] > 0 ? 1000 : -1000) };
        } else if (line.startsWith("bestmove")) {
          this.wait = null;
          resolve(Object.keys(lines).sort((a, b) => a - b).map((k) => lines[k]));
        }
      };
      this.send(`setoption name MultiPV value ${multipv}`);
      this.send(`position fen ${fen}`);
      this.send(`go depth ${DEPTH}${searchmoves ? " searchmoves " + searchmoves : ""}`);
    });
  }
  quit() { this.send("quit"); }
}

// ---------------------------------------------------------------- build
const u = await (await fetch(`https://lichess.org/api/user/${USER}`)).json();
const rating = u.perfs.blitz.rating, bench = Math.floor((rating + 200) / 50) * 50;
const own = BUCKETS.filter((b) => b <= rating).at(-1);
const buckets = [...new Set([own, ...BUCKETS.filter((b) => MID[b] >= bench - 200 && MID[b] <= bench + 250)])].sort((a, b) => a - b);
const LEVELS = [...buckets, "masters"];
const mids = buckets.map((b) => MID[b]);
const w = (() => {
  if (bench <= mids[0]) return { [buckets[0]]: 1 };
  if (bench >= mids.at(-1)) return { [buckets.at(-1)]: 1 };
  const i = mids.findIndex((m) => m > bench), t = (bench - mids[i - 1]) / (mids[i] - mids[i - 1]);
  return { [buckets[i - 1]]: 1 - t, [buckets[i]]: t };
})();
const engine = new Engine(ENGINE);
const nodes = {};           // fenKey -> {lv: [[uci, san, [n per level]]], tot: [n per level], score: [white, draws, black per level]?, cp, best}
const out = [];

async function levels(ucis) {
  const moves = new Map(), counts = {}, totals = [], res = [];
  for (const [i, lv] of LEVELS.entries()) {
    const d = await explore(ucis, lv);
    totals[i] = d.white + d.draws + d.black;
    res[i] = [d.white, d.draws, d.black];
    for (const m of d.moves) {
      if (!moves.has(m.uci)) moves.set(m.uci, m.san);
      (counts[m.uci] ||= LEVELS.map(() => 0))[i] = m.white + m.draws + m.black;
    }
  }
  const kept = [...moves.keys()].filter((x) => counts[x].some((n, i) => totals[i] && n / totals[i] >= KEEP_SHARE));
  return { moves, counts, totals, res, rows: kept.map((x) => [x, moves.get(x), counts[x]]) };
}
const benchN = (arr) => buckets.reduce((a, b) => a + (w[b] || 0) * (arr[LEVELS.indexOf(b)] || 0), 0);

for (const op of OPENINGS) {
  const line = op.line.split(" ");
  const traps = [];
  const visited = new Set();
  const g0 = new Chess();
  const lineUcis = line.map((s) => uciOf(g0.move(s)));

  async function walk(sans, ucis, pathP) {
    const g = new Chess();
    sans.forEach((s) => g.move(s));
    const k = key(g.fen());
    if (visited.has(k) || g.isGameOver()) return;
    visited.add(k);
    const myTurn = (g.turn() === "w") === (op.color === "white");
    const myMoves = sans.slice(line.length).filter((_, i) => ((line.length + i) % 2 === 0) === (op.color === "white")).length;
    const L = await levels(ucis);
    const total = benchN(L.totals);
    const top = await engine.analyse(g.fen(), { multipv: myTurn ? 2 : 1 });
    const toSan = (x) => new Chess(g.fen()).move({ from: x.slice(0, 2), to: x.slice(2, 4), promotion: x[4] }).san;
    nodes[k] = { lv: L.rows, cp: top[0]?.cp ?? 0, best: top[0] ? toSan(top[0].uci) : null };
    process.stdout.write(`\r${op.id}: ${Object.keys(nodes).length} positions, ${traps.length} traps, ${calls} explorer calls   `);
    if (total < MIN_GAMES || myMoves >= MAX_MY_MOVES || !top.length) return;

    if (myTurn) {
      const next = [top[0].uci];
      const popular = L.rows.map((r) => ({ u: r[0], n: benchN(r[2]) })).sort((a, b) => b.n - a.n)[0];
      if (popular && popular.u !== top[0].uci) {
        const pc = top.find((t) => t.uci === popular.u) || (await engine.analyse(g.fen(), { searchmoves: popular.u }))[0];
        if (pc && top[0].cp - pc.cp <= CLOSE_CP) next.push(popular.u);
      }
      for (const x of next) await walk([...sans, toSan(x)], [...ucis, x], pathP);
      return;
    }
    // their move: find traps, expand common replies
    const best = top[0];
    for (const [x, san, counts] of L.rows) {
      const share = benchN(counts) / total;
      if (share >= TRAP_SHARE && x !== best.uci) {
        const mv = (await engine.analyse(g.fen(), { searchmoves: x }))[0];
        const loss = wp(best.cp) - wp(mv.cp);
        if (loss >= TRAP_LOSS) {
          const after = new Chess(g.fen()); after.move(san);
          const pun = (await engine.analyse(after.fen()))[0];
          const ownIdx = LEVELS.indexOf(own);
          traps.push({ sans: [...sans], san, share: +share.toFixed(3), ownShare: +(counts[ownIdx] / (L.totals[ownIdx] || 1)).toFixed(3),
            loss: +loss.toFixed(1), punish: pun ? new Chess(after.fen()).move({ from: pun.uci.slice(0, 2), to: pun.uci.slice(2, 4), promotion: pun.uci[4] }).san : null,
            evalAfter: pun ? pun.cp : null });
        }
      }
      if (share >= EXPAND_SHARE && pathP * share >= MIN_PATH) await walk([...sans, san], [...ucis, x], pathP * share);
    }
  }
  // the start line itself (so each position on the way has data), then the tree after it
  for (let i = 0; i < line.length; i++) {
    const g = new Chess(); line.slice(0, i).forEach((s) => g.move(s));
    const k = key(g.fen());
    if (!nodes[k]) nodes[k] = { lv: (await levels(lineUcis.slice(0, i))).rows };
  }
  const end = await levels(lineUcis);
  const score = LEVELS.map((lv, i) => {
    const [wh, dr, bl] = end.res[i], n = wh + dr + bl;
    return { level: lv, games: n, score: n ? +(100 * ((op.color === "white" ? wh : bl) + dr / 2) / n).toFixed(1) : null };
  });
  await walk(line, lineUcis, 1);
  traps.sort((a, b) => b.share * b.loss - a.share * a.loss);
  out.push({ ...op, score, traps: traps.slice(0, 12) });
  console.log(`\n${op.id}: ${traps.length} traps`);
  saveCache();
}
engine.quit();
saveCache();
writeFileSync(OUT, JSON.stringify({ built: new Date().toISOString(), rating, bench, buckets, levels: LEVELS, mids: MID, openings: out, nodes }));
console.log(`wrote ${OUT}: ${Object.keys(nodes).length} positions`);
