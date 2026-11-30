// Copyright (c) 2026 Caribou Labs. All rights reserved. See LICENSE.txt.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
const RED = new THREE.MeshStandardMaterial({ color: 0xe5484d, side: THREE.DoubleSide, flatShading: true });
export class Viewer {
  constructor(el) {
    this.el = el; this.rad = 1; this.parts = new Map();
    this.r = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.s = new THREE.Scene();
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.cam.up.set(0, 0, 1);
    el.append(this.r.domElement);
    this.s.add(new THREE.HemisphereLight(0xffffff, 0x8890a0, 2.2));
    this.sun = new THREE.DirectionalLight(0xffffff, 1.6); this.s.add(this.sun);
    this.c = new OrbitControls(this.cam, this.r.domElement);
    this.c.addEventListener("change", () => this.draw());
    new ResizeObserver(() => this.draw()).observe(el);
  }
  draw() {
    const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return;
    const k = this.rad * 1.08, a = w / h, x = Math.max(k, k * a), y = Math.max(k, k / a), c = this.cam;
    const size = w + "x" + h + "@" + devicePixelRatio;
    if (size !== this.size) { this.size = size; this.r.setPixelRatio(devicePixelRatio); this.r.setSize(w, h, false); }
    c.left = -x; c.right = x; c.top = y; c.bottom = -y; c.near = -this.rad * 50; c.far = this.rad * 50; c.updateProjectionMatrix();
    this.sun.position.copy(c.position).sub(this.c.target); this.r.render(this.s, c);
  }
  clear() {
    this.obj?.traverse((m) => { m.geometry?.dispose(); if (m.isMesh && m.userData.mat) m.userData.mat.dispose(); });
    if (this.obj) this.s.remove(this.obj);
    this.obj = null; this.parts.clear(); this.draw();
  }
  async show(buf) {
    const g = (await new GLTFLoader().parseAsync(buf, "")).scene;
    this.clear();
    g.traverse((m) => {
      if (!m.isMesh) return;
      m.material.side = THREE.DoubleSide; m.material.flatShading = true; m.material.needsUpdate = true;
      m.userData.mat = m.material;
      const k = /^p(\d+)$/.exec(m.name) || /^p(\d+)$/.exec(m.parent?.name || "");
      if (k) this.parts.set(+k[1], m);
    });
    this.s.add(this.obj = g); this.draw();
  }
  frame() {
    const b = new THREE.Box3().setFromObject(this.obj);
    this.mid = b.getCenter(new THREE.Vector3()); this.rad = b.getSize(new THREE.Vector3()).length() / 2;
    this.look(1, -1.3, 0.9);
  }
  look(x, y, z) {
    if (!this.mid) return;
    this.cam.zoom = 1; this.c.target.copy(this.mid);
    this.cam.position.copy(this.mid).add(new THREE.Vector3(x, y, z).normalize().multiplyScalar(this.rad * 4));
    this.c.update(); this.draw();
  }
  mark(list) {
    const s = new Set(list);
    for (const [k, m] of this.parts) m.material = s.has(k) ? RED : m.userData.mat;
    this.draw();
  }
  copy(v) {
    this.cam.position.copy(v.cam.position); this.c.target.copy(v.c.target); this.cam.zoom = v.cam.zoom;
    this.rad = v.rad; this.mid = v.mid; this.c.update(); this.draw();
  }
}
