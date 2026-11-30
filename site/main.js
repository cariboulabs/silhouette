// Copyright (c) 2026 Caribou Labs. All rights reserved. See LICENSE.txt.
import { Viewer } from "./viewer.js";
import { draw } from "./drawings.js";
const $ = (id) => document.getElementById(id), mb = (n) => (n / 1e6).toFixed(2) + " MB", num = (n) => n.toLocaleString("en");
let A, B, worker, spare, file, url, id = 0, active = null, next = null, opened = false, removed = [], t0 = 0, shownFrac = 0;
try {
  A = new Viewer($("before")); B = new Viewer($("after"));
  let lock = false;
  for (const [x, y] of [[A, B], [B, A]]) x.c.addEventListener("change", () => { if (!lock) { lock = true; y.copy(x); lock = false; } });
} catch { A = B = null; $("nogl").hidden = false; }

// --- engine: one worker for each file. A spare starts early, so the next file does not wait. ---
function make() {
  const w = new Worker("./worker.js", { type: "module" });
  w.onerror = () => { if (w === worker) fail("The engine did not start. Use a current version of Chrome, Edge or Firefox."); else if (w === spare) spare = null; };
  w.onmessage = ({ data }) => receive(w, data);
  return w;
}
function fresh() { worker?.terminate(); worker = spare || make(); spare = null; opened = false; active = next = null; }
function send(op, extra = {}, transfer = []) {
  active = { id: ++id, op }; t0 = performance.now(); shownFrac = 0;
  worker.postMessage({ id, op, ...extra }, transfer);
  bar(0, op === "open" ? (worker.up ? "Read the STEP file" : "Start the engine") : op === "preview" ? "Update the preview" : "Write the STEP file");
  sync();
}
const LABEL = { "Reading STEP file": "Read the STEP file (estimated time)", "Building 3D model": "Make the 3D model", "Preparing view": "Prepare the view",
  "Updating preview": "Update the preview", "Writing STEP": "Write the STEP file", "Checking the result": "Examine the result",
  "Rewriting with full curve data": "Write the file again with all curve data", Done: "Completed" };
async function receive(w, m) {
  if (m.ready) { w.up = true; return; }
  if (w !== worker) { if (w === spare && m.fatal) spare = null; return; }
  if (m.error && !active) { if (m.fatal) fail(m.error); return; }
  if (!active || (m.job && m.job !== active.id)) return;
  if (m.prog !== undefined) { active.read = m.text === "Reading STEP file" ? performance.now() : 0; return bar(m.prog, LABEL[m.text] || m.text); }
  const op = active.op;
  if (m.error) return fail(m.error, m.fatal);
  bar(1, "Completed"); active = null;
  try {
    if (op === "open") await onOpen(m); else if (op === "preview") await onPreview(m); else onSave(m);
  } catch (e) { return fail("The view cannot show this model. " + e.message); }
  sync(); if (!active) idle(op === "save" ? "The STEP file is ready." : "The preview is ready.");
  if (next && !active) { const f = next; next = null; f(); }
}
function fail(t, dead = true) {
  active = next = null; idle("The task stopped."); $("error").textContent = t; $("error").hidden = false;
  if (dead) { worker?.terminate(); worker = null; opened = false; }
  sync();
}
function bar(f, text) {
  shownFrac = Math.max(shownFrac, f);
  $("prog").value = shownFrac; $("pct-text").textContent = Math.round(shownFrac * 100) + "%"; $("stage").textContent = text;
}
setInterval(() => {
  if (!active) return;
  $("time").textContent = Math.round((performance.now() - t0) / 1000) + " s";
  // OCCT gives no progress while it reads: go toward 50 % at a speed that the file size sets
  if (active.read) bar(0.02 + 0.47 * (1 - Math.exp(-(performance.now() - active.read) / 1000 / Math.max(1, file.size / 5e6))), $("stage").textContent);
}, 200);

// --- results ---
async function onOpen(m) {
  opened = true; const r = m.info;
  $("chip-a").textContent = `${mb(file.size)} · ${num(r.solids)} solids · ${num(r.faces)} faces`;
  $("dims").textContent = `Dimensions: ${r.size_mm.join(" × ")} mm.` + (r.n_unreadable ? ` ⚠ ${r.n_unreadable} parts have incorrect geometry. The tool cannot use them.` : "");
  if (A) { await A.show(m.out); A.frame(); B.copy(A); }
  spare ||= make();
  send("preview", { opts: opts() });
}
async function onPreview(m) {
  const r = m.info; removed = r.removed;
  $("chip-b").textContent = `${num(r.solids_out)} solids · ${num(r.faces_out)} faces`;
  const pc = r.faces_in ? Math.round(100 * (1 - r.faces_out / r.faces_in)) : 0;
  $("summary").replaceChildren(...[[pc + "%", "fewer faces"], [num(r.dropped), "parts removed"], [num(r.kinds.box + r.kinds.cylinder + r.clusters + r.restored_for_envelope), "parts made simple"], [num(r.kinds.exact), "parts not changed"]]
    .map(([a, b]) => { const d = document.createElement("div"), x = document.createElement("b"); x.textContent = a; d.append(x, b); return d; }));
  $("limit").textContent = `Minimum part size: ${r.min_size} mm`;
  if (B) { await B.show(m.out); A.mark($("red").checked ? removed : []); B.copy(A); }
  document.body.classList.add("previewed");
}
function onSave(m) {
  const r = m.info, n = [];
  if (!r.envelope_ok) n.push(`⚠ WARNING: The outer dimensions are not the same (${r.envelope_error_mm} mm difference). Do not use this file.`);
  if (r.invalid_new.length) n.push("⚠ WARNING: These parts have incorrect geometry: " + r.invalid_new.slice(0, 5).join(", "));
  if (r.n_unreadable) n.push(`⚠ ${r.n_unreadable} parts are missing because their geometry is incorrect.`);
  if (m.out.byteLength > 0.8 * file.size) n.push("The file is not much smaller. The tool does not remove features from a single part.");
  if (r.envelope_ok && !r.invalid_new.length) n.unshift("✓ The outer dimensions and the geometry are correct.");
  n.push("Small parts are not in this file. Do not use it to measure small clearances.");
  $("notes").replaceChildren(...n.map((x) => Object.assign(document.createElement("p"), { textContent: x })));
  $("sizes").textContent = `${mb(file.size)} → ${mb(m.out.byteLength)}`;
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(new Blob([m.out], { type: "model/step" }));
  $("dl").href = url; $("dl").download = file.name.replace(/\.ste?p$/i, "") + "_simplified.step";
  $("result").hidden = false; $("chip-b").textContent = `${mb(m.out.byteLength)} · ${num(r.solids_out)} solids · ${num(r.faces_out)} faces`;
  $("dl").focus({ preventScroll: true });
}

// --- controls ---
const IDS = ["size", "hole", "empty", "faces"], val = (k) => Number($(k).value);
const opts = () => ({ ...($("mm").value > 0 ? { min_size: Number($("mm").value) } : { min_pct: val("size") }), min_hole: val("hole"), overfill: val("empty"), max_faces: val("faces") });
const show = { size: (v) => v + "%", hole: (v) => v + " mm", empty: (v) => Math.round(v * 100) + "%", faces: (v) => num(v) };
function paint(k) { $("o-" + k).textContent = show[k](val(k)); $("d-" + k).innerHTML = draw[k](val(k)); }
let timer;
function changed() {
  if (!opened) return;
  $("result").hidden = true; clearTimeout(timer);
  timer = setTimeout(() => { if (!opened) return; const f = () => send("preview", { opts: opts() }); active ? (next = f) : f(); }, 250);
}
for (const k of IDS) { $(k).oninput = () => { if (k === "size") $("mm").value = ""; paint(k); changed(); }; paint(k); }
$("mm").oninput = changed;
$("reset").onclick = () => { for (const k of IDS) { $(k).value = $(k).defaultValue; paint(k); } $("mm").value = ""; changed(); };
$("red").onchange = () => A?.mark($("red").checked ? removed : []);
$("go").onclick = () => { clearTimeout(timer); next = null; if (active) return; send("save", { opts: opts() }); };
$("cancel").onclick = () => { fresh(); file = null; reset(); sync(); idle("The task is cancelled. Select a file to start again."); };
function idle(t) { $("stage").textContent = t; $("pct-text").textContent = $("time").textContent = ""; }
for (const b of document.querySelectorAll("[data-look]")) b.onclick = () => { if (A && opened) { A.look(...b.dataset.look.split(",").map(Number)); B.copy(A); } };
function reset() {
  for (const k of ["chip-a", "chip-b", "dims", "limit"]) $(k).textContent = "";
  $("summary").replaceChildren(); $("result").hidden = $("error").hidden = true; removed = [];
  $("name").textContent = file ? file.name : "Put a STEP file here"; document.body.classList.remove("previewed");
  A?.clear(); B?.clear();
}
function sync() {
  $("go").disabled = !opened || !!active; $("busy").classList.toggle("on", !!active);
  document.body.classList.toggle("loaded", opened); document.body.classList.toggle("loading", active?.op === "open");
}
async function pick(f) {
  if (!f) return;
  if (!/\.ste?p$/i.test(f.name)) { $("error").textContent = "Select a .step or .stp file."; $("error").hidden = false; return; }
  clearTimeout(timer);
  if (!worker || active || opened) fresh();
  file = f; reset();
  let buf;
  try { buf = await f.arrayBuffer(); } catch { return fail("The browser cannot read this file."); }
  if (file === f) send("open", { buf }, [buf]);
}
$("file").onchange = (e) => { pick(e.target.files[0]); e.target.value = ""; };
let depth = 0; const over = (n) => document.body.classList.toggle("over", (depth = Math.max(0, n)) > 0);
document.addEventListener("dragenter", (e) => { e.preventDefault(); over(depth + 1); });
document.addEventListener("dragleave", () => over(depth - 1));
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => { e.preventDefault(); over(0); pick(e.dataTransfer.files[0]); });
worker = make(); sync();
