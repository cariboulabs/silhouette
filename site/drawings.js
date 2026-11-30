// Copyright (c) 2026 Caribou Labs. All rights reserved. See LICENSE.txt.
// Small drawings that change with the settings. All input is numeric.
const svg = (s) => `<svg viewBox="0 0 300 84" aria-hidden="true">${s}</svg>`;
const arrow = `<path class="ar" d="M139 42h22m-6-5 6 5-6 5"/>`;
const text = (x, t) => `<text x="${x}" y="80" text-anchor="middle">${t}</text>`;
export const draw = {
  size(v) {                                        // a board to scale: each part is p % of its diagonal (125 units)
    const parts = [[8, 8, 18, 1], [40, 8, 12, 1], [64, 10, 8, .6], [84, 9, 5, .6], [98, 10, 3, .6], [10, 46, 14, .5], [42, 50, 6, .6], [58, 50, 4, .6], [72, 50, 2, 1], [86, 50, 2, 1], [98, 48, 4.5, 1]];
    const board = (x, after) => `<rect class="pcb" x="${x}" y="4" width="112" height="56" rx="3"/>` + parts.map(([px, py, k, r]) => {
      const gone = k < v, d = k * 1.25;
      return gone && after ? "" : `<rect class="${gone ? "gone" : "keep"}" x="${x + px}" y="${4 + py * .9}" width="${d}" height="${d * r}"/>`; }).join("");
    const L = v * 1.25;
    return svg(board(8, false) + `<path class="diag" d="M8 60 120 4"/>` + `<text class="on" x="84" y="38" text-anchor="middle">100%</text>` +
      `<path class="ar" d="M139 32h22m-6-5 6 5-6 5"/>` + board(180, true) +
      `<path class="lim" d="M8 68v8M8 72h${L}M${8 + L} 68v8"/><text x="${14 + L}" y="76">Limit: ${v}%</text>` + `<text x="236" y="76" text-anchor="middle">Result</text>`);
  },
  hole(v) {                                        // v: mm
    const h = [0.6, 1.2, 2.2, 3.2, 5, 8]; let x = 34, s = `<rect class="keep" x="8" y="12" width="284" height="50" rx="5"/>`;
    for (const d of h) { const r = 2 + d * 2; s += `<circle class="${d < v ? "fill" : "void"}" cx="${x + r}" cy="37" r="${r}"/><text x="${x + r}" y="80" text-anchor="middle">${d}</text>`; x += 2 * r + 24; }
    return svg(s);
  },
  empty(v) {                                       // v: 0..0.9; the drawn bracket is 55 % empty
    const on = v >= 0.55, u = (x) => `<path class="keep" d="M${x} 8h12v41h66V8h12v54H${x}z"/>`;
    return svg(`<path class="air" d="M32 8h66v41H32z"/>` + u(20) + `<text x="65" y="32" text-anchor="middle">55%</text>` + arrow +
      (on ? `<rect class="block" x="190" y="8" width="90" height="54"/>` : u(190)) + text(65, "Part") + text(235, on ? "Block" : "No change"));
  },
  faces(v) {                                       // the drawn connector has 250 faces
    const on = v < 250, c = (x) => `<path class="keep" d="M${x} 14h14v-6h14v6h14v-6h14v6h14v-6h14v6h6v46h-90z"/>` +
      [0, 1, 2, 3, 4, 5].map((k) => `<rect class="void" x="${x + 7 + k * 13.5}" y="28" width="8" height="20"/>`).join("");
    return svg(c(20) + arrow + (on ? `<rect class="block" x="190" y="8" width="90" height="52"/>` : c(190)) + text(65, "250 faces") + text(235, on ? "Block, 6 faces" : "No change"));
  },
};
