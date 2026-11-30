// Copyright (c) 2026 Caribou Labs. All rights reserved. See LICENSE.txt.
// Small drawings that change with the settings. All input is numeric.
const svg = (s) => `<svg viewBox="0 0 300 84" aria-hidden="true">${s}</svg>`;
const arrow = `<path class="ar" d="M139 42h22m-6-5 6 5-6 5"/>`;
const text = (x, t) => `<text x="${x}" y="80" text-anchor="middle">${t}</text>`;
export const draw = {
  size(v) {                                        // v: 0..20 % of the model
    const p = [1.5, 3, 4.5, 6.5, 9, 12.5, 17, 22]; let x = 14, s = "";
    for (const k of p) { const d = 4 + k * 1.9, gone = k < v; s += `<rect class="${gone ? "gone" : "keep"}" x="${x}" y="${66 - d}" width="${d}" height="${d}" rx="2"/>`; x += d + 9; }
    return svg(`<path class="ln" d="M6 67H294"/>` + s);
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
