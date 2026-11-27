// Vertical Stockfish bar next to a board, clamped to +/-5 pawns.
export function addEvalBar(boardEl, orientation = "white") {
  const wrap = document.createElement("div");
  wrap.className = "evalwrap";
  boardEl.parentNode.insertBefore(wrap, boardEl);
  const bar = document.createElement("div");
  bar.className = "evalbar";
  bar.innerHTML = `<i></i><span></span>`;
  wrap.append(bar, boardEl);
  const fill = bar.querySelector("i"), label = bar.querySelector("span");
  let orient = orientation;
  const api = {
    // cp: white's point of view (centipawns); mate: moves to mate, + for White; null = unknown
    set(cp, mate = null) {
      if (cp == null && mate == null) { bar.classList.add("unknown"); label.textContent = "…"; return; }
      bar.classList.remove("unknown");
      const pawns = mate != null ? (mate > 0 ? 5 : -5) : Math.max(-5, Math.min(5, cp / 100));
      const whiteShare = (pawns + 5) / 10;               // 0..1 of the bar belongs to White
      fill.style.height = `${(orient === "white" ? whiteShare : 1 - whiteShare) * 100}%`;
      fill.className = orient === "white" ? "w" : "b";
      label.textContent = mate != null ? `M${Math.abs(mate)}` : `${cp >= 0 ? "+" : "−"}${Math.abs(cp / 100).toFixed(1)}`;
      label.className = (cp ?? mate) >= 0 ? "pos" : "neg";
      bar.title = `Stockfish: ${label.textContent} (White's view, bar capped at ±5)`;
    },
    orient(o) { orient = o; },
  };
  api.set(null);
  return api;
}
