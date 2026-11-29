// Small SVG charts for the Report: one x slot per game (oldest left), hover/tap shows the game,
// click opens its review. Colours come from the app's tokens (styles.css), never from text.
const NS = "http://www.w3.org/2000/svg";
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* spec = {
     n,                      number of games (x slots)
     y: {min, max, ticks:[], fmt},
     layers: [{kind:"line"|"dots"|"cols", values:[num|null], cls, clsOf?(i)}],
     refs: [{y, label}],     horizontal reference lines (e.g. 50%)
     mark: {i, label},       vertical marker before slot i (e.g. "plan adopted")
     tip(i) -> html, href(i) -> "#game/..", label: accessible name, height }   */
export function chart(el, spec) {
  el.classList.add("ch");
  const H = spec.height || 180, padL = 34, padR = 10, padT = 12, padB = 8;
  let W = 0, step = 0;
  const xOf = (i) => padL + (i + 0.5) * step;
  const yOf = (v) => padT + (1 - (v - spec.y.min) / (spec.y.max - spec.y.min)) * (H - padT - padB);

  function draw() {
    W = el.clientWidth;
    if (!W) return;
    step = (W - padL - padR) / Math.max(1, spec.n);
    const grid = spec.y.ticks.map((t) => `<line x1="${padL}" x2="${W - padR}" y1="${yOf(t)}" y2="${yOf(t)}" class="ch-grid"/>
      <text x="${padL - 6}" y="${yOf(t) + 4}" class="ch-tick" text-anchor="end">${esc(spec.y.fmt ? spec.y.fmt(t) : t)}</text>`).join("");
    const refs = (spec.refs || []).map((r) => `<line x1="${padL}" x2="${W - padR}" y1="${yOf(r.y)}" y2="${yOf(r.y)}" class="ch-ref"/>`).join("");
    const mark = spec.mark && spec.mark.i > 0 && spec.mark.i < spec.n ? (() => {
      const x = padL + spec.mark.i * step;
      const right = x < W - 120;
      return `<line x1="${x}" x2="${x}" y1="${padT - 8}" y2="${H - padB}" class="ch-mark"/>
        <text x="${right ? x + 5 : x - 5}" y="${padT}" class="ch-tick ch-marklabel" text-anchor="${right ? "start" : "end"}">${esc(spec.mark.label)}</text>`;
    })() : "";
    const layers = spec.layers.map((L) => {
      if (L.kind === "line") {
        let d = "", pen = false;
        L.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`; pen = true; });
        const last = L.values.length - 1 - [...L.values].reverse().findIndex((v) => v != null);
        const end = last >= 0 && last < L.values.length && L.values[last] != null ? `<circle cx="${xOf(last)}" cy="${yOf(L.values[last])}" r="4" class="${L.cls} ch-end"/>` : "";
        return `<path d="${d}" class="ch-line ${L.cls}"/>${L.endDot === false ? "" : end}`;
      }
      if (L.kind === "dots") {
        return L.values.map((v, i) => v == null ? "" : `<circle cx="${xOf(i)}" cy="${yOf(v)}" r="${Math.max(2.5, Math.min(4.5, step / 2 - 1))}" class="ch-dot ${L.clsOf ? L.clsOf(i) : L.cls}"/>`).join("");
      }
      if (L.kind === "cols") {
        const w = Math.max(2, Math.min(24, step - 2)), base = yOf(spec.y.min);
        return L.values.map((v, i) => {
          if (!v) return "";
          const top = yOf(v), h = base - top, r = Math.min(4, w / 2, h);
          const x0 = xOf(i) - w / 2;
          return `<path d="M${x0},${base}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + w - r}Q${x0 + w},${top} ${x0 + w},${top + r}V${base}Z" class="ch-col ${L.clsOf ? L.clsOf(i) : L.cls}"/>`;
        }).join("");
      }
      return "";
    }).join("");
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(spec.label || "")}">
      ${grid}${refs}${mark}<line x1="${padL}" x2="${W - padR}" y1="${H - padB}" y2="${H - padB}" class="ch-base"/>
      ${layers}<line class="ch-cross" x1="0" x2="0" y1="${padT - 4}" y2="${H - padB}" visibility="hidden"/>
      <rect class="ch-hit" x="${padL}" y="0" width="${W - padL - padR}" height="${H}"/></svg><div class="ch-tip" hidden></div>`;
  }

  const slotAt = (e) => {
    const b = el.getBoundingClientRect();
    const i = Math.floor((e.clientX - b.left - padL) / step);
    return i >= 0 && i < spec.n ? i : null;
  };
  el.addEventListener("pointermove", (e) => {
    const i = slotAt(e), tip = el.querySelector(".ch-tip"), cross = el.querySelector(".ch-cross");
    if (i == null || !tip) { if (tip) tip.hidden = true; cross?.setAttribute("visibility", "hidden"); return; }
    const x = xOf(i);
    cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
    tip.innerHTML = spec.tip(i);
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.max(0, Math.min(W - tw, x - tw / 2))}px`;
  });
  el.addEventListener("pointerleave", () => { const t = el.querySelector(".ch-tip"); if (t) t.hidden = true; el.querySelector(".ch-cross")?.setAttribute("visibility", "hidden"); });
  el.addEventListener("click", (e) => { const i = slotAt(e); const h = i != null && spec.href?.(i); if (h) location.hash = h; });
  new ResizeObserver(draw).observe(el);
  draw();
}

// Horizontal bars with the label on the left and the count at the tip.
export function hbars(rows, max) {
  return `<div class="hb">${rows.map((r) => `<a class="hb-row" href="${esc(r.href || "#")}">
    <span class="hb-l">${r.label}</span>
    <span class="hb-bar"><i style="width:${Math.max(4, (100 * r.value) / max)}%"></i></span>
    <span class="hb-v">${esc(r.valueText ?? r.value)}</span></a>`).join("")}</div>`;
}
