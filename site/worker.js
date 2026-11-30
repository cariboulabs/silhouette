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
        else: r = self.save(json.loads(arg), "/o.step")
        return json.dumps(r)
W()`);
  postMessage({ ready: true });
})();
ready.catch((e) => postMessage({ error: "The engine did not start. " + e.message, fatal: true }));
let queue = Promise.resolve();
onmessage = ({ data }) => { queue = queue.then(() => handle(data)); };
async function handle({ id, op, buf, opts }) {
  job = id;
  try {
    await ready;
    if (op === "open") { py.FS.writeFile("/i.step", new Uint8Array(buf)); buf = null; }
    const info = JSON.parse(session.do(op, JSON.stringify(opts || {})));
    if (op === "open") py.FS.unlink("/i.step");
    const out = py.FS.readFile(op === "save" ? "/o.step" : "/o.glb").buffer;
    postMessage({ job, op, info, out }, [out]);
  } catch (e) {
    const t = String(e.message || e).trim().split("\n").pop();
    const known = /ValueError: (.*)/.exec(t);
    postMessage({ job, op, error: known ? known[1] : "The tool cannot process this file. " + t.slice(0, 160), fatal: !known || op === "open" });
  }
}
