// Copyright (c) 2026 Caribou Labs. All rights reserved. See LICENSE.txt.
import { loadPyodide } from "./vendor/pyodide/pyodide.mjs";
let py, session, job = 0;
const prog = (f, text) => postMessage({ job, prog: f, text });
const ready = (async () => {
  py = await loadPyodide({ indexURL: new URL("./vendor/pyodide/", import.meta.url).href, stdout: () => {}, stderr: () => {} });
  const list = await (await fetch("./vendor/wheels.json")).json();
  await py.loadPackage(list.map((w) => new URL("./vendor/" + w, import.meta.url).href), { messageCallback: () => {} });
  py.FS.writeFile("simplify_step.py", await (await fetch("./simplify_step.py")).text());
  py.globals.set("_prog", prog);
  session = await py.runPythonAsync(`
import sys, json; sys.path.insert(0, '.')
import simplify_step as s
s.progress = lambda f, t: _prog(float(f), t)
class W(s.Session):
    def do(self, op, arg):
        if op == "open": r = self.open("/i.step", "/o.glb")
        elif op == "preview": r = self.preview(json.loads(arg), "/o.glb")
        elif op == "write":
            a = json.loads(arg); r = self.write(a["opts"], "/o.step", a["pcurves"])
        else:
            a = json.loads(arg); s.progress(0.1, "Checking the result"); r = s.verify("/i.step", a["LO"], a["HI"])
        return json.dumps(r)
W()`);
  postMessage({ ready: true });
})();
ready.catch((e) => postMessage({ error: "The engine did not start. " + e.message, fatal: true }));
let queue = Promise.resolve();
onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
const OOM = /MemoryError|OutOfMemory|bad_alloc|out of memory|memory access out of bounds|enlarge memory|buffer allocation failed|invalid (typed )?array length/i;
async function handle({ id, op, buf, opts }) {
  job = id;
  try {
    await ready;
    if (buf) { py.FS.writeFile("/i.step", new Uint8Array(buf)); buf = null; }
    const info = JSON.parse(session.do(op, JSON.stringify(opts || {})));
    const path = { open: "/o.glb", preview: "/o.glb", write: "/o.step" }[op];
    let out = null;
    if (path) { out = py.FS.readFile(path).buffer; py.FS.unlink(path); }
    if (op === "open" || op === "check") py.FS.unlink("/i.step");
    postMessage({ job, op, info, out, heap: py._module.HEAP8.length }, out ? [out] : []);
  } catch (e) {
    const t = String(e.message || e).trim().split("\n").pop();
    const known = /ValueError: (.*)/.exec(t);
    // a real out-of-memory often arrives as another error ("function signature mismatch"), so also look at the heap
    const oom = OOM.test(String(e.message || e)) || py?._module.HEAP8.length > 0.95 * 4294901760;
    postMessage({ job, op, oom, error: known ? known[1] : "The tool cannot process this file. " + t.slice(0, 160), fatal: oom || !known || op === "open" });
  }
}
