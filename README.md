<img src="site/mark.svg" width="64" height="64" alt="">

# Silhouette

Turns a STEP or IGES model into a light model: same origin, same outer size, far fewer faces.
It writes STEP (exact solids), STL (mesh, mm) or GLB (glTF mesh with colours, metres, Y up).

**Use it in your browser: <https://cariboulabs.github.io/silhouette/>**. Free, by Caribou Labs. The file stays on your computer.

Use the result to share a product for integration and fit, or to show it in a viewer, without sending the heavy model.

## Web page

`site/` is a static page that runs `silhouette.py` in the visitor's browser (Pyodide + OCP.wasm).
Files are not uploaded; a CSP limits connections to the page's own origin. Every push to `main` tests and
deploys it to GitHub Pages at the address above. **The page, including `silhouette.py`, is public.**

    ./build_site.sh && python3 -m http.server -d _site

Dependencies are pinned and checked against `vendor.sha256`.

## Command line

    pip install -r requirements.txt
    python silhouette.py in.step out.step --min-pct 5
    python silhouette.py in.igs out.glb

The output format follows the file name: `.step`/`.stp`, `.stl` or `.glb`.

## What it does

| Part | Result |
|---|---|
| smaller than `--min-pct` / `--min-size` | dropped, unless touching small parts form one component, or it sets the outer size |
| constant-thickness (PCB, sheet) | outline plus holes of at least `--min-hole` |
| round or blocky | cylinder / box |
| more than `--max-faces` and under half the model size | box |
| everything else | kept exactly |

The output is read back and checked for outer size, and a STEP output also for valid geometry.

## Limits

- A single detailed part is kept exact; features such as fillets and text are not removed.
- Flat files (no assembly tree) are grouped into components by contact only.
- "Same outer size" is for the whole model. Dropped parts can stick out locally: not for tight clearance checks.
- It hides little: exact parts keep all their detail. Review before sharing confidential designs.
- Never commit customer CAD here (`.gitignore` blocks STEP, IGES, STL and GLB files).

## Licence

MIT, see `LICENSE`. Third-party components keep their own licences (`site/licenses.html`); Open CASCADE is LGPL 2.1.
