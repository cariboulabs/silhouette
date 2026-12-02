// Copyright (c) 2026 Caribou Labs. All rights reserved. See LICENSE.txt.
import { Viewer } from "./viewer.js";
import { draw } from "./drawings.js";
const $ = (id) => document.getElementById(id), mb = (n) => (n / 1e6).toFixed(2) + " MB", num = (n) => n.toLocaleString("en");
let A, B, worker, spare, file, url, id = 0, active = null, next = null, opened = false, removed = [], t0 = 0, shownFrac = 0;
let checker = null, saving = null, heap = 0, blind = false, pickNo = 0;
// Each engine is 32-bit: 4.29 GB at most. Measured: 0.31 GB to start, then up to about 7 x the file size.
// Output formats: STEP keeps exact solids; STL and GLB are meshes for printers and viewers.
const FORMATS = { step: { ext: ".step", mime: "model/step", name: "STEP" }, stl: { ext: ".stl", mime: "model/stl", name: "STL" }, glb: { ext: ".glb", mime: "model/gltf-binary", name: "GLB" } };
const READS = /\.(step|stp|iges|igs)$/i, ext = (n) => n.slice(n.lastIndexOf(".")).toLowerCase(), fmt = () => FORMATS[document.querySelector("[name=fmt]:checked").value];
const LIMIT = 4.29e9, need = (f) => 0.31e9 + 7 * f.size, big = (f) => need(f) > 0.5 * LIMIT, gb = (n) => (n / 1e9).toFixed(1) + " GB";
// --- popup: gives true for the first button. Esc gives false. Popups wait for each other. ---
let popups = Promise.resolve();
function popup(title, text, yes = "OK", no = "") {
  return (popups = popups.then(() => new Promise((done) => {
    const d = $("popup");
    $("popup-title").textContent = title; $("popup-text").textContent = text;
    $("popup-yes").textContent = yes; $("popup-no").textContent = no; $("popup-no").hidden = !no;
    $("popup-yes").onclick = () => d.close("yes"); $("popup-no").onclick = () => d.close("");
    d.returnValue = ""; d.onclose = () => done(d.returnValue === "yes"); d.showModal();
  })));
}
try {
  A = new Viewer($("before")); B = new Viewer($("after"));
  let lock = false;
  for (const [x, y] of [[A, B], [B, A]]) x.c.addEventListener("change", () => { if (!lock) { lock = true; y.copy(x); lock = false; } });
} catch { A = B = null; $("nogl").hidden = false; }

// --- engine: one worker for each file. A spare starts early, so the next file does not wait. ---
function make() {
  const w = new Worker("./worker.js", { type: "module" });
  w.onerror = () => { if (w === worker || w === checker) receive(w, { error: (w.up ? "The engine stopped. It possibly did not have enough memory." : "The engine did not start. Use a current version of Chrome, Edge or Firefox."), fatal: true }); else if (w === spare) spare = null; };
  w.onmessage = ({ data }) => receive(w, data);
  return w;
}
function endCheck() { checker?.terminate(); checker = null; saving = null; }
function fresh() { endCheck(); heap = 0; worker?.terminate(); worker = spare || make(); spare = null; opened = false; active = next = null; }
function send(op, extra = {}, transfer = [], w = worker) {
  active = { id: ++id, op }; t0 = performance.now(); shownFrac = 0;
  w.postMessage({ id, op, ...extra }, transfer);
  bar(0, op === "open" ? (w.up ? "Read the file" : "Start the engine") : op === "preview" ? "Update the preview" : op === "check" ? "Examine the result" : "Write the file");
  sync();
}
const LABEL = { "Reading the file": "Read the file (estimated time)", "Building 3D model": "Make the 3D model", "Preparing view": "Prepare the view",
  "Updating preview": "Update the preview", "Writing the file": "Write the file", "Checking the result": "Examine the result",
  "Rewriting with full curve data": "Write the file again with all curve data", Done: "Completed" };
async function receive(w, m) {
  if (m.ready) { w.up = true; return; }
  if (w !== worker && w !== checker) { if (w === spare && m.fatal) spare = null; return; }
  if (m.error && (!active || (w === worker && active.op === "check"))) { if (m.fatal && w === worker) fail(m.error, true, m.oom); return; }
  if (!active || (m.job && m.job !== active.id)) return;
  if (m.prog !== undefined) { active.read = m.text === "Reading the file" ? performance.now() : 0; return bar(m.prog, LABEL[m.text] || m.text); }
  const op = active.op;
  if (m.error && op === "check") return unchecked(m);
  if (m.error) return fail(m.error, m.fatal, m.oom);
  if (w === worker && m.heap) heap = m.heap;
  bar(1, "Completed"); active = null;
  try {
    if (op === "open") await onOpen(m); else if (op === "preview") await onPreview(m); else if (op === "write") onWrite(m); else onCheck(m);
  } catch (e) { return fail(String(e.message || e), false); }
  sync(); if (!active) idle(op === "check" ? "The file is ready." : "The preview is ready.");
  if (next && !active) { const f = next; next = null; f(); }
}
async function fail(t, dead = true, oom = false) {
  const f = file, n = pickNo, op = active?.op;
  active = next = null; endCheck(); idle("The task stopped.");
  if (dead) { worker?.terminate(); worker = null; opened = false; }
  sync();
  const why = oom ? "The engine used all the memory that the browser permits. More RAM in the computer does not always help.\n\n" +
    (op === "open" ? "This file is too large for the browser. Use the command line version, which does not have this limit."
      : "A larger minimum part size uses less memory. The command line version does not have this limit.") : t;
  const again = dead && f && op !== "open";
  const yes = await popup(oom ? "Not enough memory" : "The task stopped", why + (again ? "\n\nThe engine must open the file again." + (oom ? " It will use twice the minimum part size." : " Your settings stay the same.") : ""),
    again ? (oom ? "Open with a larger size" : "Open the file again") : "OK", again ? "Close" : "");
  if (!again || !yes || n !== pickNo) return;
  if (oom) { if ($("mm").value > 0) $("mm").value *= 2; else { $("size").value = 2 * val("size") || 5; paint("size"); } }
  pick(f);
}
// The view is optional: if it fails, the engine is still good and the user can make the file.
async function see(f) {
  if (!A || blind) return;
  try { await f(); } catch (e) {
    blind = true; try { A.clear(); B.clear(); } catch {}
    popup("The view cannot show this model", "You can still make the file.\n\n" + String(e.message || e).slice(0, 160));
  }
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
  const f = file; opened = true; const r = m.info;
  $("chip-a").textContent = `${mb(file.size)} · ${num(r.solids)} solids · ${num(r.faces)} faces`;
  $("dims").textContent = `Dimensions: ${r.size_mm.join(" × ")} mm.` + (r.n_unreadable ? ` ⚠ ${r.n_unreadable} parts have incorrect geometry. The tool cannot use them.` : "");
  await see(async () => { await A.show(m.out); A.frame(); B.copy(A); });
  if (file !== f) return;
  if (!big(f)) spare ||= make();
  send("preview", { opts: opts() });
}
async function onPreview(m) {
  const r = m.info; removed = r.removed;
  $("chip-b").textContent = `${num(r.solids_out)} solids · ${num(r.faces_out)} faces`;
  const pc = r.faces_in ? Math.round(100 * (1 - r.faces_out / r.faces_in)) : 0;
  $("summary").replaceChildren(...[[pc + "%", "fewer faces"], [num(r.dropped), "parts removed"], [num(r.kinds.box + r.kinds.cylinder + r.clusters + r.restored_for_envelope), "parts made simple"], [num(r.kinds.exact), "parts not changed"]]
    .map(([a, b]) => { const d = document.createElement("div"), x = document.createElement("b"); x.textContent = a; d.append(x, b); return d; }));
  $("limit").textContent = `Minimum part size: ${r.min_size} mm`;
  await see(async () => { await B.show(m.out); A.mark($("red").checked ? removed : []); B.copy(A); });
  document.body.classList.add("previewed");
}
// Save in stages: write -> check in a new engine -> (only if necessary) write with curve data -> check again.
// Each engine has its own memory, and a check engine stops when it is done.
function onWrite(m) {
  saving = { ...saving, info: m.info, out: m.out };
  checker = spare || make(); spare = null;
  const buf = m.out.slice(0);
  send("check", { buf, opts: { src: "/i" + saving.fmt.ext, LO: m.info.LO, HI: m.info.HI } }, [buf], checker);
}
function onCheck(m) {
  const { info, out, opts, pcurves, fmt: f } = saving;
  checker.terminate(); checker = null;
  const invalid_new = m.info.invalid_parts.filter((x) => !info.src_bad.includes(x));
  if (invalid_new.length && !pcurves) { saving = { opts, pcurves: 1, fmt: f }; return send("write", { opts: { opts, pcurves: 1, dst: "/o" + f.ext } }); }
  saving = null; if (!big(file)) spare ||= make();
  onSave({ info: { ...info, ...m.info, invalid_new }, out, fmt: f });
}
async function unchecked(m) {
  const s = saving, n = pickNo; active = null; endCheck(); sync(); idle("The check stopped.");
  const text = (m.oom ? "There was not enough memory to check the file." : m.error) + "\n\nThe file is written, but the tool did not examine its dimensions and geometry.";
  if (await popup("The file is not checked", text, "Keep the file", "Discard") && n === pickNo && !active) { onSave({ info: { ...s.info, unchecked: true }, out: s.out, fmt: s.fmt }); idle("The file is not checked."); return; }
  if (next && !active && opened) { const f = next; next = null; f(); }
}
function onSave(m) {
  const r = m.info, n = [], f = m.fmt, mesh = f !== FORMATS.step;
  if (r.unchecked) { n.push("⚠ WARNING: This file is not checked. Examine it before you use it."); Object.assign(r, { envelope_ok: true, invalid_new: [] }); }
  if (!r.envelope_ok) n.push(`⚠ WARNING: The outer dimensions are not the same (${r.envelope_error_mm} mm difference). Do not use this file.`);
  if (r.invalid_new.length) n.push("⚠ WARNING: These parts have incorrect geometry: " + r.invalid_new.slice(0, 5).join(", "));
  if (r.n_unreadable) n.push(`⚠ ${r.n_unreadable} parts are missing because their geometry is incorrect.`);
  if (!mesh && m.out.byteLength > 0.8 * file.size) n.push("The file is not much smaller. The tool does not remove features from a single part.");
  if (!r.unchecked && r.envelope_ok && !r.invalid_new.length) n.unshift(mesh ? "✓ The outer dimensions are correct." : "✓ The outer dimensions and the geometry are correct.");
  if (mesh) n.push(f === FORMATS.stl ? "STL has no parts, colours or exact curves. The units are mm." : "GLB is for viewers. It has no exact curves. The units are metres, Y is up.");
  n.push("Small parts are not in this file. Do not use it to measure small clearances.");
  $("notes").replaceChildren(...n.map((x) => Object.assign(document.createElement("p"), { textContent: x })));
  $("sizes").textContent = `${mb(file.size)} → ${mb(m.out.byteLength)}`;
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(new Blob([m.out], { type: f.mime }));
  $("dl").href = url; $("dl").download = file.name.replace(READS, "") + "_silhouette" + f.ext; $("dl").textContent = `Download the ${f.name} file`;
  $("result").hidden = false; $("chip-b").textContent = [mb(m.out.byteLength), f !== FORMATS.stl && `${num(r.solids_out)} ${mesh ? "parts" : "solids"}`, mesh ? `${num(r.triangles)} triangles` : `${num(r.faces_out)} faces`].filter(Boolean).join(" · ");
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
for (const r of document.querySelectorAll("[name=fmt]")) r.onchange = () => { $("result").hidden = true; $("go").textContent = `Make the ${fmt().name} file`; };
$("reset").onclick = () => { for (const k of IDS) { $(k).value = $(k).defaultValue; paint(k); } $("mm").value = ""; changed(); };
$("red").onchange = () => A?.mark($("red").checked ? removed : []);
$("go").onclick = async () => { clearTimeout(timer); next = null; if (active || !opened) return;
  const o = opts(), n = pickNo;
  if (heap > 0.75 * LIMIT && !await popup("Memory is almost full", `The engine uses ${gb(heap)} of ${gb(LIMIT)}. It can stop while it makes the file. A larger minimum part size uses less memory.`, "Continue", "Cancel")) return;
  if (n !== pickNo || active || !opened) return;
  const f = fmt(); $("result").hidden = true; saving = { opts: o, pcurves: 0, fmt: f }; send("write", { opts: { opts: o, pcurves: 0, dst: "/o" + f.ext } }); };
$("cancel").onclick = () => { pickNo++; fresh(); file = null; reset(); sync(); idle("The task is cancelled. Select a file to start again."); };
function idle(t) { $("stage").textContent = t; $("pct-text").textContent = $("time").textContent = ""; }
for (const b of document.querySelectorAll("[data-look]")) b.onclick = () => { if (A && opened) { A.look(...b.dataset.look.split(",").map(Number)); B.copy(A); } };
function reset() {
  for (const k of ["chip-a", "chip-b", "dims", "limit"]) $(k).textContent = "";
  $("summary").replaceChildren(); $("result").hidden = true; blind = false; removed = [];
  $("name").textContent = file ? file.name : "Put a STEP or IGES file here"; document.body.classList.remove("previewed");
  A?.clear(); B?.clear();
}
function sync() {
  $("go").disabled = !opened || !!active; $("busy").classList.toggle("on", !!active);
  document.body.classList.toggle("loaded", opened); document.body.classList.toggle("loading", active?.op === "open");
}
async function pick(f) {
  if (!f) return;
  if (!READS.test(f.name)) { popup("Incorrect file type", "Select a STEP file (.step, .stp) or an IGES file (.iges, .igs)."); return; }
  const n = ++pickNo, warn = Math.min(LIMIT, (navigator.deviceMemory || 8) * 0.5e9);
  if (need(f) > 0.5 * LIMIT || need(f) > warn) {
    const ok = await popup("This is a large file", `${f.name} is ${mb(f.size)}. The engine can need about ${gb(need(f))} of memory. The browser permits ${gb(LIMIT)}.` + (need(f) > LIMIT ? " It will probably stop." : " It can stop or be slow.") + "\n\nThe command line version does not have this limit.", "Continue", "Cancel");
    if (!ok || n !== pickNo) return;
  }
  clearTimeout(timer);
  if (!worker || active || opened) fresh();
  file = f; reset();
  let buf;
  try { buf = await f.arrayBuffer(); } catch { return fail("The browser cannot read this file."); }
  if (n === pickNo) send("open", { buf, opts: { src: "/i" + ext(f.name) } }, [buf]);
}
$("file").onchange = (e) => { pick(e.target.files[0]); e.target.value = ""; };
let depth = 0; const over = (n) => document.body.classList.toggle("over", (depth = Math.max(0, n)) > 0);
document.addEventListener("dragenter", (e) => { e.preventDefault(); over(depth + 1); });
document.addEventListener("dragleave", () => over(depth - 1));
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => { e.preventDefault(); over(0); pick(e.dataTransfer.files[0]); });
worker = make(); sync();
