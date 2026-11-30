# step-simplifier

Turns any STEP file into a light envelope model: same origin, same outer size, far fewer faces.

## Run the web page

    docker run --rm -p 127.0.0.1:7860:7860 ghcr.io/cariboulabs/step-simplifier

Open http://localhost:7860. There is no login: to serve it to the company, put it behind the VPN or an
authenticating proxy. Uploads stay on that machine and are removed after about an hour.

## Command line

    pip install -r requirements.txt
    python simplify_step.py in.step out.step --min-pct 5

## What it does

| Part | Result |
|---|---|
| smaller than `--min-pct` / `--min-size` | dropped, unless touching small parts form one component, or it sets the outer size |
| constant-thickness (PCB, sheet) | outline plus holes of at least `--min-hole` |
| round or blocky | cylinder / box |
| more than `--max-faces` and under half the model size | box |
| everything else | kept exactly |

The output is read back and checked for outer size and valid geometry.

## Limits

- A single detailed part is kept exact; features such as fillets and text are not removed.
- Flat files (no assembly tree) are grouped into components by contact only.
- "Same outer size" is for the whole model. Dropped parts can stick out locally: not for tight clearance checks.
- It hides little: exact parts keep all their detail. Review before sharing confidential designs.
- Never commit customer CAD here (`.gitignore` blocks STEP files).
