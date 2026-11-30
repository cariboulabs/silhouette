import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
const $ = (id) => document.getElementById(id);
let worker, busy = false, file, url;

function viewer(el) {
  const r = new THREE.WebGLRenderer({ antialias: true, alpha: true }), s = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
  el.append(r.domElement);
  s.add(new THREE.HemisphereLight(0xffffff, 0x8890a0, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6); s.add(sun);
  cam.up.set(0, 0, 1);
  const c = new OrbitControls(cam, r.domElement);
  let obj, rad = 1;
  const draw = () => {
    const w = el.clientWidth, h = el.clientHeight, k = rad * 1.1, a = w / h;
    r.setPixelRatio(devicePixelRatio); r.setSize(w, h, false);
    const x = Math.max(k, k * a), y = Math.max(k, k / a);
    cam.left = -x; cam.right = x; cam.top = y; cam.bottom = -y; cam.updateProjectionMatrix();
    sun.position.copy(cam.position).sub(c.target); r.render(s, cam);
  };
  c.addEventListener("change", draw); new ResizeObserver(draw).observe(el);
  return { c, cam, draw, async show(buf) {
    const g = (await new GLTFLoader().parseAsync(buf, "")).scene;
    g.traverse((m) => { if (m.isMesh) { m.material.side = THREE.DoubleSide; m.material.flatShading = true; m.material.needsUpdate = true; } });
    if (obj) { s.remove(obj); obj.traverse((m) => m.geometry?.dispose()); }
    s.add(obj = g);
    const b = new THREE.Box3().setFromObject(g), q = b.getCenter(new THREE.Vector3());
    rad = b.getSize(new THREE.Vector3()).length() / 2;
    cam.near = -rad * 50; cam.far = rad * 50; cam.zoom = 1;
    cam.position.copy(q).add(new THREE.Vector3(1, -1.3, 0.9).multiplyScalar(rad * 2));
    c.target.copy(q); c.update(); draw();
  } };
}
let A, B;
try {
  A = viewer($("before")); B = viewer($("after"));
  let lock = false;                                  // both views turn together
  for (const [x, y] of [[A, B], [B, A]]) x.c.addEventListener("change", () => {
    if (lock) return; lock = true;
    y.cam.position.copy(x.cam.position); y.c.target.copy(x.c.target); y.cam.zoom = x.cam.zoom; y.c.update(); y.draw();
    lock = false;
  });
} catch { $("views").hidden = true; }                 // no WebGL: conversion still works

const status = (t, err) => { $("status").textContent = t; $("status").classList.toggle("err", !!err); };
const enable = () => { $("go").disabled = $("view").disabled = busy || !file; };
const solo = (on) => { $("simp").hidden = on; $("views").classList.toggle("one", on); };
function start() {
  worker?.terminate();
  worker = new Worker("./worker.js", { type: "module" });
  worker.onerror = () => { busy = false; enable(); status("The engine failed to start. Try a current Chrome, Edge or Firefox.", true); };
  worker.onmessage = async ({ data: m }) => {
    if (m.status) return status(m.status);
    if (m.ready) return busy || status("Ready.");
    busy = false; enable();
    if (m.error) { status(m.error, true); return restart(); }
    if (m.info) { status("Done."); restart(); return shown(m); }
    solo(false); await done(m);
  };
}
// memory is never given back by the engine: use a fresh one per job
function restart() { worker.terminate(); worker = null; }
const cell = (t) => Object.assign(document.createElement("td"), { textContent: t });
async function shown({ info: r, src }) {
  solo(true);
  $("info").textContent = `${r.solids} solids, ${r.faces} faces, size ${r.size_mm.join(" × ")} mm.` +
    (r.n_unreadable ? ` ⚠ ${r.n_unreadable} parts had unusable geometry and are not shown.` : "");
  if (A) await A.show(src);
}
async function done(m) {
  const r = m.rep, mb = (n) => (n / 1e6).toFixed(2) + " MB", t = $("table");
  t.replaceChildren(...[["", "Original", "Simplified"], ["File", mb(file.size), mb(m.step.byteLength)],
    ["Solids", r.solids_in, r.solids_out], ["Faces", r.faces_in, r.faces_out]].map((row) => {
    const tr = document.createElement("tr"); tr.append(...row.map(cell)); return tr; }));
  const n = [`Size ${r.size_mm.join(" × ")} mm. ${r.dropped} parts under ${r.min_size} mm dropped.`];
  if (!r.envelope_ok) n.push(`⚠ Outer size differs from the original by ${r.envelope_error_mm} mm. Do not send.`);
  if (r.invalid_new.length) n.push("⚠ Invalid geometry in output: " + r.invalid_new.slice(0, 5).join(", "));
  if (r.n_unreadable) n.push(`⚠ ${r.n_unreadable} source parts had unusable geometry and are missing.`);
  if (m.step.byteLength > 0.8 * file.size) n.push("Little to remove: single detailed parts are kept exact.");
  n.push("Small parts are missing by design. Check tight clearances against the full model.");
  $("notes").replaceChildren(...n.map((x) => Object.assign(document.createElement("p"), { textContent: x })));
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(new Blob([m.step], { type: "model/step" }));
  $("dl").href = url; $("dl").download = file.name.replace(/\.ste?p$/i, "") + "_simplified.step";
  $("result").hidden = false; status("Done.");
  restart();
  if (B) { await A.show(m.src); await B.show(m.glb); }
}
function pick(f) {
  if (!f || busy) return;
  if (!/\.ste?p$/i.test(f.name)) return status("Please choose a .step or .stp file.", true);
  file = f; $("name").textContent = `${f.name} (${(f.size / 1e6).toFixed(1)} MB)`; $("result").hidden = true; $("info").textContent = ""; enable();
}
$("file").onchange = (e) => { pick(e.target.files[0]); e.target.value = ""; };
const z = $("drop");
for (const ev of ["dragover", "dragleave", "drop"]) document.addEventListener(ev, (e) => {
  e.preventDefault(); z.classList.toggle("over", ev === "dragover"); if (ev === "drop") pick(e.dataTransfer.files[0]); });
for (const o of document.querySelectorAll("output")) { const i = $(o.htmlFor.value), f = () => (o.value = i.value); i.oninput = f; f(); }
async function run(view) {
  busy = true; enable(); $("result").hidden = true; status("Working…"); $("info").textContent = "";
  if (!worker) start();
  let buf;
  try { buf = await file.arrayBuffer(); } catch { busy = false; enable(); return status("Could not read the file.", true); }
  const v = (id) => Number($(id).value), opts = { min_pct: v("pct"), min_hole: v("hole"), overfill: v("fill"), max_faces: v("faces") };
  if (v("abs") > 0) opts.min_size = v("abs");
  worker.postMessage({ buf, opts, view }, [buf]);
}
$("go").onclick = () => run(false);
$("view").onclick = () => run(true);
start();
