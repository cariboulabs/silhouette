import { loadPyodide } from "./vendor/pyodide/pyodide.mjs";
const say = (t) => postMessage({ status: t });
let py;
const ready = (async () => {
  say("Loading engine (first visit downloads it, then it is cached)…");
  py = await loadPyodide({ indexURL: new URL("./vendor/pyodide/", import.meta.url).href, stdout: () => {}, stderr: () => {} });
  const list = await (await fetch("./vendor/wheels.json")).json();
  await py.loadPackage(list.map((w) => new URL("./vendor/" + w, import.meta.url).href), { messageCallback: () => {} });
  py.FS.writeFile("simplify_step.py", await (await fetch("./simplify_step.py")).text());
  await py.runPythonAsync("import sys; sys.path.insert(0, '.'); import simplify_step");
  postMessage({ ready: true });
})();
ready.catch((e) => postMessage({ error: "Engine failed to load: " + e.message, fatal: true }));
onmessage = async ({ data }) => {
  try {
    await ready;
    if (!data.view) say("Simplifying… large files take a minute or more.");
    py.FS.writeFile("/i.step", new Uint8Array(data.buf));
    data.buf = null;
    const get = (p) => py.FS.readFile(p).buffer;
    if (data.view) {
      say("Opening… large files take up to a minute.");
      const info = JSON.parse(await py.runPythonAsync(`import json, simplify_step as s\njson.dumps(s.view("/i.step", "/s.glb"))`));
      const src = get("/s.glb");
      return postMessage({ info, src }, [src]);
    }
    py.globals.set("opts", JSON.stringify(data.opts));
    const rep = await py.runPythonAsync(`
import json, simplify_step as s
json.dumps(s.run("/i.step", "/o.step", glb="/o.glb", src_glb="/s.glb", **json.loads(opts)))`);
    const m = { rep: JSON.parse(rep), step: get("/o.step"), glb: get("/o.glb"), src: get("/s.glb") };
    postMessage(m, [m.step, m.glb, m.src]);
  } catch (e) {
    const t = String(e.message || e).trim().split("\n").pop();
    // after an engine crash its memory is unusable: the page starts a new worker
    postMessage({ error: /ValueError|RuntimeError: STEP/.test(t) ? t.replace(/^\w+: /, "") : "Could not process this file (" + t.slice(0, 160) + ")", fatal: true });
  }
};
