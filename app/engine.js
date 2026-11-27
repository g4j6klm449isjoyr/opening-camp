// Stockfish (WASM, single thread) in a web worker. One request at a time.
export class Engine {
  constructor() {
    this.w = new Worker("vendor/stockfish.js");
    this.listeners = [];
    this.w.onmessage = (e) => { const line = String(e.data); this.listeners.forEach((f) => f(line)); };
    this.queue = Promise.resolve();
    this.ready = this.cmd(["uci", "setoption name Hash value 32", "isready"], (l) => l === "readyok");
  }
  cmd(lines, done) {
    return new Promise((resolve) => {
      const f = (line) => { const r = done(line); if (r) { this.listeners = this.listeners.filter((x) => x !== f); resolve(r === true ? line : r); } };
      this.listeners.push(f);
      lines.forEach((l) => this.w.postMessage(l));
    });
  }
  run(task) { this.queue = this.queue.then(() => this.ready).then(task); return this.queue; }

  // Full-strength evaluation: {cp (side to move POV), best (uci)}
  analyse(fen, depth = 12) {
    return this.run(() => {
      let cp = 0;
      return this.cmd(["setoption name UCI_LimitStrength value false", "setoption name MultiPV value 1", `position fen ${fen}`, `go depth ${depth}`], (line) => {
        const s = line.match(/score (cp|mate) (-?\d+)/);
        if (s) cp = s[1] === "cp" ? +s[2] : +s[2] > 0 ? 1000 : -1000;
        if (line.startsWith("bestmove")) return { cp, best: line.split(" ")[1] };
      });
    });
  }

  // Top lines: [{cp (side to move POV), pv: [uci...]}], best first.
  lines(fen, depth = 14, multipv = 3) {
    return this.run(() => {
      const found = {};
      return this.cmd(["setoption name UCI_LimitStrength value false", `setoption name MultiPV value ${multipv}`, `position fen ${fen}`, `go depth ${depth}`], (line) => {
        if (line.startsWith("info") && line.includes(" pv ")) {
          const k = +(line.match(/multipv (\d+)/)?.[1] || 1);
          const s = line.match(/score (cp|mate) (-?\d+)/);
          if (s) found[k] = { cp: s[1] === "cp" ? +s[2] : +s[2] > 0 ? 1000 : -1000, mate: s[1] === "mate" ? +s[2] : null, pv: line.split(" pv ")[1].trim().split(" ") };
        }
        if (line.startsWith("bestmove")) return Object.keys(found).sort((a, b) => a - b).map((k) => found[k]);
      });
    });
  }

  // Evaluation (side to move POV) when restricted to one move.
  evalMove(fen, uci, depth = 12) {
    return this.run(() => {
      let cp = 0;
      return this.cmd(["setoption name UCI_LimitStrength value false", "setoption name MultiPV value 1", `position fen ${fen}`, `go depth ${depth} searchmoves ${uci}`], (line) => {
        const s = line.match(/score (cp|mate) (-?\d+)/);
        if (s) cp = s[1] === "cp" ? +s[2] : +s[2] > 0 ? 1000 : -1000;
        if (line.startsWith("bestmove")) return { cp };
      });
    });
  }

  // A move at roughly the given Elo (Stockfish's own scale; minimum 1320).
  play(fen, elo, movetime = 500) {
    return this.run(() => this.cmd([
      "setoption name MultiPV value 1", "setoption name UCI_LimitStrength value true", `setoption name UCI_Elo value ${Math.max(1320, Math.min(3190, elo))}`,
      `position fen ${fen}`, `go movetime ${movetime}`,
    ], (line) => (line.startsWith("bestmove") ? line.split(" ")[1] : null)));
  }
}

let shared = null;
export const getEngine = () => (shared ||= new Engine());
