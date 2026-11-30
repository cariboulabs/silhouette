"""Web page around simplify_step.py. Each job runs in its own process and temp folder."""
import json, os, re, subprocess, sys, tempfile, threading, time
import gradio as gr

HERE = os.path.dirname(os.path.abspath(__file__))
TIMEOUT = int(os.environ.get("JOB_TIMEOUT", "600"))


def job(src, pct, hole, fill, faces, abs_size):
    if not src:
        raise gr.Error("Upload a STEP file first.")
    stem = re.sub(r"[^\w.-]+", "_", os.path.splitext(os.path.basename(src))[0]).lstrip("-.") or "model"
    d = tempfile.mkdtemp(dir=os.environ["GRADIO_TEMP_DIR"])
    out, rep, g, sg = (os.path.join(d, n) for n in (stem + "_simplified.step", "r.json", "o.glb", "s.glb"))
    cmd = [sys.executable, os.path.join(HERE, "simplify_step.py"), src, out, "--min-hole", str(hole),
           "--overfill", str(fill), "--max-faces", str(int(faces)), "--glb", g, "--src-glb", sg, "--report", rep]
    # the slider is a percentage of model size unless an absolute mm value is given
    cmd += ["--min-size", str(abs_size)] if abs_size else ["--min-pct", str(pct)]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        raise gr.Error(f"Gave up after {TIMEOUT} s.")
    if p.returncode or not os.path.exists(rep):
        raise gr.Error((re.findall(r"error: .*", p.stderr) or ["Could not process this file."])[-1])
    r = json.load(open(rep))
    mb = lambda b: f"{b / 1e6:.2f} MB"
    L, W, H = r["size_mm"]
    md = [f"### {mb(r['bytes_in'])} → {mb(r['bytes_out'])}",
          f"| | Original | Simplified |\n|---|---|---|\n| Solids | {r['solids_in']} | {r['solids_out']} |\n"
          f"| Faces | {r['faces_in']} | {r['faces_out']} |",
          f"Size {L} × {W} × {H} mm. Parts under {r['min_size']} mm dropped: {r['dropped']}."]
    if not r["envelope_ok"]:
        md.append(f"⚠️ **Outer size differs from the original by {r['envelope_error_mm']} mm. Do not send.**")
    if r["invalid_new"]:
        md.append("⚠️ **Invalid geometry in output:** " + ", ".join(r["invalid_new"][:5]))
    if r["n_unreadable"]:
        md.append(f"⚠️ {r['n_unreadable']} source parts had unusable geometry and are missing.")
    if r["bytes_out"] > 0.8 * r["bytes_in"]:
        md.append("ℹ️ Little to remove. A single detailed part is kept exact; this tool does not strip its features.")
    md.append("Small parts are missing by design. Check clearances against the full model.")
    return out, sg, g, "\n\n".join(md)


def janitor(root, age, every):
    """Customer CAD must not pile up; Gradio's own cache cleanup only knows some of the files."""
    while True:
        for d, _, files in os.walk(root, topdown=False):
            for f in files:
                try:
                    if time.time() - os.path.getmtime(os.path.join(d, f)) > age:
                        os.remove(os.path.join(d, f))
                except OSError:
                    pass
        time.sleep(every)


os.environ.setdefault("GRADIO_TEMP_DIR", tempfile.mkdtemp(prefix="stepsimp_"))
with gr.Blocks(title="STEP simplifier") as ui:
    gr.Markdown("# STEP simplifier\nDrop a STEP file, get a light envelope model. Files are deleted after about an hour.")
    with gr.Row():
        with gr.Column(scale=1):
            f = gr.File(label="STEP file", file_types=[".step", ".stp"])
            pct = gr.Slider(0, 20, 5, step=.5, label="Drop parts smaller than (% of model diagonal)")
            with gr.Accordion("More options", open=False):
                abs_size = gr.Number(0, label="...or drop parts smaller than (mm). 0 = use slider", minimum=0)
                hole = gr.Slider(0, 20, 2, step=.1, label="Keep plate holes at least (mm)")
                fill = gr.Slider(0, .9, .5, step=.05, label="Roughness: allowed empty space in a block")
                faces = gr.Slider(10, 1000, 100, step=10, label="Turn parts into blocks above this many faces")
            go = gr.Button("Simplify", variant="primary")
            res = gr.File(label="Result")
            info = gr.Markdown()
        with gr.Column(scale=2):
            b = gr.Model3D(label="Simplified", height=380)
            a = gr.Model3D(label="Original", height=380)
    go.click(job, [f, pct, hole, fill, faces, abs_size], [res, a, b, info], concurrency_limit=2)

if __name__ == "__main__":
    threading.Thread(target=janitor, daemon=True, args=(
        os.environ["GRADIO_TEMP_DIR"], int(os.environ.get("KEEP_SECONDS", "3600")), 60)).start()
    ui.launch(server_name=os.environ.get("HOST", "127.0.0.1"), server_port=int(os.environ.get("PORT", "7860")),
              max_file_size="300mb")
