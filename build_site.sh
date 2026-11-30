#!/usr/bin/env bash
# Assemble the static site in _site/. Everything is self-hosted so the page's CSP can forbid other origins.
set -euo pipefail
cd "$(dirname "$0")"
PYODIDE=0.29.3 THREE=0.170.0
OCP=cadquery_ocp_novtk-7.9.3.0-cp313-cp313-pyemscripten_2025_0_wasm32.whl
rm -rf _site && mkdir -p _site/vendor/pyodide _site/vendor/three/{loaders,controls,utils}
cp -r site/* simplify_step.py LICENSE _site/ && mv _site/LICENSE _site/LICENSE.txt
get() { curl -fsSL --retry 3 -o "$2" "$1"; }
CDN=https://cdn.jsdelivr.net/pyodide/v$PYODIDE/full
for f in pyodide.mjs pyodide.asm.js pyodide.asm.wasm python_stdlib.zip pyodide-lock.json; do get $CDN/$f _site/vendor/pyodide/$f; done
NP=$(python3 -c "import json;print(json.load(open('_site/vendor/pyodide/pyodide-lock.json'))['packages']['numpy']['file_name'])")
get $CDN/$NP _site/vendor/$NP
get https://yeicor.github.io/OCP.wasm/cadquery-ocp-novtk/$OCP _site/vendor/$OCP
TM=trimesh-5.2.2-py3-none-any.whl
python3 -m pip download -q --no-deps --only-binary :all: --python-version 3.13 -d _site/vendor trimesh==5.2.2
N=https://cdn.jsdelivr.net/npm/three@$THREE
get $N/build/three.module.js _site/vendor/three/three.module.js
for f in loaders/GLTFLoader.js controls/OrbitControls.js utils/BufferGeometryUtils.js; do get $N/examples/jsm/$f _site/vendor/three/$f; done
mkdir -p _site/source   # LGPL: corresponding source is offered from the same place as the binary
get https://github.com/Open-Cascade-SAS/OCCT/archive/refs/tags/V7_9_3.tar.gz _site/source/OCCT-7.9.3.tar.gz
get https://github.com/yeicor/OCP.wasm/archive/938e2c380612ad04527d6bb533e89508912b9d65.tar.gz _site/source/OCP.wasm.tar.gz
get https://github.com/CadQuery/OCP/releases/download/7.9.3.0/OCP_src_stubs_Linux.zip _site/source/OCP-7.9.3.0-src.zip
echo "[\"$NP\", \"$OCP\", \"$TM\"]" > _site/vendor/wheels.json
if [ -f vendor.sha256 ]; then sha256sum --quiet -c vendor.sha256; else echo "no vendor.sha256: not verified" >&2; fi
python3 - <<'P'
import base64, hashlib, re
p = "_site/index.html"; s = open(p).read()
h = base64.b64encode(hashlib.sha256(re.search(r'importmap">(.*?)</script>', s)[1].encode()).digest()).decode()
open(p, "w").write(s.replace("sha256-IMPORTMAP", "sha256-" + h))
P
