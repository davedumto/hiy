// The 3D layer: the iPhone that travels with the first two sections, the MacBook whose lid opens as you scroll, the push into
// the Mac's screen, clicks on that screen, and the two-pass render. One fixed full-screen canvas draws both devices over the page.
// Ported from the design bundle; the placement and scroll maths are unchanged. What is new: it takes its elements and screens as
// arguments, it can be stopped (`dispose`), and it hides the faded header and nav from keyboards while they are invisible.
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

const PHONE_SCREEN_MATERIAL = "4130c6244c49c5d5712e";
const MAC_SCREEN_MATERIAL = "HlQwFCAPWzetDQy";
const MAC_LID_NODE = /RcexTyyhpuJYATQ/;

/**
 * @param {object} o
 * @param {HTMLElement} o.root                the landing page's root element
 * @param {import("./demo.ts").Demo} o.demo
 * @param {ReturnType<typeof import("./screens.js").createScreens>} o.screens
 * @param {boolean} o.reduceMotion
 * @param {{ phone: string, mac: string }} o.models   where the two compressed models are served
 * @returns {() => void} stops everything: the loop, the listeners, the renderer
 */
export function startScene({ root, demo: S, screens, reduceMotion: reduce, models }) {
  const stages = [...root.querySelectorAll(".stage:not(.macstage)")];
  const macStage = root.querySelector("#macstage");
  const canvas = root.querySelector("#gl");
  const sec = root.querySelector("#everywhere");
  const headEl = sec.querySelector(".head"), ctrlEl = sec.querySelector(".ctrl"), navEl = root.querySelector("#lp-nav");
  const stops = [];
  const listen = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); stops.push(() => target.removeEventListener(type, fn, opts)); };
  let dead = false, raf = 0, renderer = null;

  /* drag to turn, on whichever stage the pointer is on */
  const spin = { v: 0, a: 0, drag: false, lx: 0, mx: 0, my: 0 };
  stages.forEach((st) => {
    listen(st, "pointerdown", (e) => { spin.drag = true; spin.lx = e.clientX; st.setPointerCapture(e.pointerId); });
    listen(st, "pointermove", (e) => { if (!spin.drag) return; const d = (e.clientX - spin.lx) / 180; spin.a += d; spin.v = d; spin.lx = e.clientX; });
    const up = () => { spin.drag = false; };
    listen(st, "pointerup", up); listen(st, "pointercancel", up);
  });
  listen(window, "pointermove", (e) => { spin.mx = e.clientX / innerWidth - 0.5; spin.my = e.clientY / innerHeight - 0.5; });

  function activeStage() {
    let best = stages[0], bd = 1e9; const c = innerHeight / 2;
    for (const s of stages) { const r = s.getBoundingClientRect(); const d = Math.abs(r.top + r.height / 2 - c); if (d < bd) { bd = d; best = s; } }
    return best;
  }

  /* the pill that flies from a button to the phone, used by the try-it form */
  S.fx.screenPoint = () => ({ x: innerWidth * 0.7, y: innerHeight * 0.5 });
  S.fx.fly = (text, from) => {
    if (reduce) return;
    const r = from.getBoundingClientRect(); const el = document.createElement("div"); el.className = "fly"; el.textContent = text; document.body.append(el);
    const p0 = { x: r.left + r.width / 2, y: r.top + r.height / 2 }, p1 = S.fx.screenPoint(), t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 420), e = 1 - Math.pow(1 - k, 3);
      el.style.left = p0.x + (p1.x - p0.x) * e + "px"; el.style.top = p0.y + (p1.y - p0.y) * e - Math.sin(k * Math.PI) * 120 + "px";
      el.style.opacity = String(1 - k * 0.6); el.style.transform = `translate(-50%,-50%) scale(${1 - k * 0.55})`;
      if (k < 1 && !dead) requestAnimationFrame(step); else { el.remove(); S.fx.kick = performance.now() / 1000; }
    };
    requestAnimationFrame(step);
  };

  /* no WebGL, or the models did not load: the same two screens in plain frames */
  function fallback() {
    canvas.remove();
    const lap = document.createElement("div"); lap.className = "fallback lap"; lap.append(screens.macCanvas); macStage.append(lap);
    const size = screens.macSize;
    const onClick = (e) => { const r = screens.macCanvas.getBoundingClientRect(); screens.macClick((e.clientX - r.left) / r.width * size.width, (e.clientY - r.top) / r.height * size.height); };
    listen(macStage, "click", onClick);
    const box = document.createElement("div"); box.className = "fallback"; box.append(screens.phoneCanvas);
    let current = null;
    const loop = () => {
      if (dead) return;
      screens.drawPhone(); screens.drawMac();
      const mr = macStage.getBoundingClientRect(); screens.macDemo(mr.top < innerHeight * 0.5 && mr.bottom > innerHeight * 0.3);
      const st = activeStage(); if (st !== current) { st.append(box); current = st; }
      S.fx.screenPoint = () => { const r = box.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.6 }; };
      raf = requestAnimationFrame(loop);
    };
    loop();
  }

  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch { renderer = null; }
  if (!renderer) fallback();
  else {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
    const scene = new THREE.Scene();
    const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(new RoomEnvironment(renderer), 0.04).texture;
    const cam = new THREE.PerspectiveCamera(28, innerWidth / innerHeight, 0.1, 200); cam.position.set(0, 0, 46);
    const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(-6, 10, 12); scene.add(key);
    const rim = new THREE.DirectionalLight(0xffffff, 1.2); rim.position.set(10, -4, -8); scene.add(rim);

    const tex = new THREE.CanvasTexture(screens.phoneCanvas); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const pivot = new THREE.Group(); scene.add(pivot);
    let phone = null, screenMesh = null, phoneH = 16, phoneW = 7.6;

    const resize = () => { renderer.setSize(innerWidth, innerHeight, false); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); };
    listen(window, "resize", resize); resize();

    const loadGlb = (src, ok, bad) => { const ld = new GLTFLoader(); ld.setMeshoptDecoder(MeshoptDecoder); ld.load(src, ok, undefined, bad); };
    loadGlb(models.phone, (gltf) => {
      if (dead) return;
      phone = gltf.scene; phone.updateMatrixWorld(true);
      // the screen is the flat black panel on the front
      phone.traverse((o) => { if (o.isMesh && o.material && o.material.name === PHONE_SCREEN_MATERIAL) screenMesh = o; });
      if (!screenMesh) phone.traverse((o) => { if (!o.isMesh) return; o.geometry.computeBoundingBox(); const s = o.geometry.boundingBox.getSize(new THREE.Vector3()); const d = [s.x, s.y, s.z].sort((a, b) => a - b); if (d[0] < 0.02 && d[1] > 5 && (!screenMesh || d[1] * d[2] > screenMesh.userData.area)) { screenMesh = o; o.userData.area = d[1] * d[2]; } });
      // stand the phone up so the screen faces the camera
      const holder = new THREE.Group(); holder.add(phone);
      if (screenMesh) {
        const nrm = screenMesh.geometry.attributes.normal, n = new THREE.Vector3(), tmp = new THREE.Vector3();
        if (nrm) for (let i = 0; i < nrm.count; i++) n.add(tmp.fromBufferAttribute(nrm, i));
        n.transformDirection(screenMesh.matrixWorld);
        if (n.lengthSq() > 1e-6) holder.quaternion.setFromUnitVectors(n.normalize(), new THREE.Vector3(0, 0, 1));
        holder.updateMatrixWorld(true);
        const sb = new THREE.Box3().setFromObject(screenMesh), ss = sb.getSize(new THREE.Vector3());
        if (ss.x > ss.y) { holder.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), Math.PI / 2); holder.updateMatrixWorld(true); }
      }
      const outer = new THREE.Group(); outer.add(holder); outer.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(outer); const c = box.getCenter(new THREE.Vector3()); holder.position.sub(c);
      pivot.add(outer); outer.updateMatrixWorld(true);
      phoneH = box.getSize(new THREE.Vector3()).y; phoneW = box.getSize(new THREE.Vector3()).x;
      const body = new THREE.Color(0x2B2B2E);
      phone.traverse((o) => {
        if (!o.isMesh || o === screenMesh) return;
        const m = o.material;
        if (m && m.color) {
          const hsl = {}; m.color.getHSL(hsl);
          if (hsl.s > 0.25 && hsl.h > 0.42 && hsl.h < 0.58) { const l = hsl.l; m.color.copy(body).offsetHSL(0, 0, (l - 0.36) * 0.35); m.metalness = Math.max(m.metalness ?? 0, 0.55); m.roughness = Math.min(m.roughness ?? 1, 0.38); }
        }
      });
      if (screenMesh) {
        const geo = screenMesh.geometry.clone(); const pos = geo.attributes.position; const v = new THREE.Vector3();
        pivot.updateMatrixWorld(true); const inv = pivot.matrixWorld.clone().invert();
        const pts = []; const lo = new THREE.Vector2(1e9, 1e9), hi = new THREE.Vector2(-1e9, -1e9);
        for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(screenMesh.matrixWorld).applyMatrix4(inv); pts.push(v.x, v.y); lo.min(new THREE.Vector2(v.x, v.y)); hi.max(new THREE.Vector2(v.x, v.y)); }
        const uv = new Float32Array(pos.count * 2);
        for (let i = 0; i < pos.count; i++) { uv[i * 2] = (pts[i * 2] - lo.x) / (hi.x - lo.x); uv[i * 2 + 1] = (pts[i * 2 + 1] - lo.y) / (hi.y - lo.y); }
        geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
        screenMesh.geometry = geo;
        screenMesh.material = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
      }
      document.documentElement.dataset.ready = "3d";
    }, () => { if (dead) return; renderer.setAnimationLoop(null); renderer.dispose(); renderer = null; fallback(); });

    /* ---------- MacBook ---------- */
    const macTex = new THREE.CanvasTexture(screens.macCanvas); macTex.colorSpace = THREE.SRGBColorSpace; macTex.flipY = false; macTex.anisotropy = 8;
    const macPivot = new THREE.Group(); scene.add(macPivot); macPivot.visible = false;
    const baseParts = []; let lidHinge = null, macScreen = null, macW = 0.32, macH = 0.3, scrC = null, scrRx = 0.38, scrW = 0.3, scrH = 0.19;
    loadGlb(models.mac, (gltf) => {
      if (dead) return;
      const rootNode = gltf.scene; rootNode.updateMatrixWorld(true);
      let lid = null;
      rootNode.traverse((o) => { if (!lid && MAC_LID_NODE.test(o.name)) lid = o; if (o.isMesh && o.material && o.material.name === MAC_SCREEN_MATERIAL) macScreen = o; });
      if (macScreen) { const em = macScreen.material.emissiveMap; if (em && em.image) screens.mac.wall = em.image; macScreen.material = new THREE.MeshBasicMaterial({ map: macTex, toneMapped: false }); }
      const box = new THREE.Box3().setFromObject(rootNode), c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
      macW = size.x; macH = size.y + size.z * 0.35;
      const holder = new THREE.Group(); holder.add(rootNode); rootNode.position.sub(c); holder.updateMatrixWorld(true);
      rootNode.traverse((o) => { if (o.isMesh) baseParts.push(o); });
      if (lid) { const lb = new THREE.Box3().setFromObject(lid); lidHinge = new THREE.Group(); lidHinge.position.set(0, lb.min.y, lb.max.z); holder.add(lidHinge); holder.updateMatrixWorld(true); lidHinge.attach(lid); }
      macPivot.add(holder); macPivot.updateMatrixWorld(true);
      if (macScreen) {
        // centre of the display in the laptop's own space
        const sb = new THREE.Box3().setFromObject(macScreen, true); scrC = sb.getCenter(new THREE.Vector3());
        // find the tilt that stands the display upright: the one with the least depth
        let best = 1e9;
        for (let a = -0.6; a <= 1.2; a += 0.004) {
          macPivot.rotation.x = a; macPivot.updateMatrixWorld(true);
          const b = new THREE.Box3().setFromObject(macScreen, true), z = b.max.z - b.min.z;
          if (z < best) { best = z; scrRx = a; scrW = b.max.x - b.min.x; scrH = b.max.y - b.min.y; }
        }
        macPivot.rotation.x = 0; macPivot.updateMatrixWorld(true);
      }
      macPivot.visible = true;
    }, () => {});
    const ray2 = new THREE.Raycaster(), ndc = new THREE.Vector2();
    const macUV = (e) => { if (!macScreen) return null; const r = canvas.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height * 2 - 1)); ray2.setFromCamera(ndc, cam); const h = ray2.intersectObject(macScreen, false)[0]; return h && h.uv ? h.uv : null; };
    const { width: MAC_W, height: MAC_H } = screens.macSize;
    listen(macStage, "pointermove", (e) => { const uv = macUV(e); macStage.classList.toggle("over", !!uv); if (uv) screens.macMove(uv.x * MAC_W, uv.y * MAC_H); });
    listen(macStage, "pointerleave", () => macStage.classList.remove("over"));
    listen(macStage, "click", (e) => { const uv = macUV(e); if (uv) screens.macClick(uv.x * MAC_W, uv.y * MAC_H); });

    const cl = THREE.MathUtils.clamp, eio = (x) => { x = cl(x, 0, 1); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
    const E = new THREE.Euler(), V = new THREE.Vector3(), C0 = new THREE.Vector3(), C1 = new THREE.Vector3();
    // world point at a screen position on the z = 0 plane
    const ray = new THREE.Raycaster(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), hitPoint = new THREE.Vector3();
    const toWorld = (x, y) => { ray.setFromCamera(new THREE.Vector2(x / innerWidth * 2 - 1, -(y / innerHeight * 2 - 1)), cam); ray.ray.intersectPlane(plane, hitPoint); return hitPoint.clone(); };
    const tgt = { x: 0, y: 0, s: 1, ry: 0 }; const cur = { x: 0, y: 0, s: 1, ry: 0, init: false };
    S.fx.screenPoint = () => { const v = new THREE.Vector3(cur.x, cur.y + phoneH * 0.08 * cur.s, 0).project(cam); return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight }; };

    const clock = new THREE.Clock(); const roll = { x: 0, y: 0, z: 0 };
    // a header or nav that has faded out must also leave the tab order
    const fadeOut = (el, opacity) => { el.style.opacity = String(opacity); el.style.visibility = opacity < 0.02 ? "hidden" : ""; };
    renderer.setAnimationLoop(() => {
      const t = clock.getElapsedTime();
      screens.drawPhone(); tex.needsUpdate = true;
      const mrr = macStage.getBoundingClientRect(), macVis = mrr.bottom > -50 && mrr.top < innerHeight + 50;
      if (macVis) { screens.drawMac(); macTex.needsUpdate = true; }
      const sr = sec.getBoundingClientRect(), v = -sr.top / innerHeight, pinEnd = sr.height / innerHeight - 1;
      const lidT = reduce ? (v > -0.3 ? 1 : 0) : cl(v / 0.9, 0, 1);  // lid opens
      const zm = eio((v - 1.0) / 1.0);                             // camera pushes into the screen
      screens.macDemo(lidT > 0.25 && v < pinEnd + 0.3);
      fadeOut(headEl, cl(1 - zm * 1.8, 0, 1));
      fadeOut(navEl, cl(1 - zm * 1.6, 0, 1));
      if (macPivot.visible) {
        const wH = 2 * cam.position.z * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)), wW = wH * innerWidth / innerHeight;
        const wide = innerWidth > 760;
        const hb = headEl.getBoundingClientRect().bottom - mrr.top + 14, cb = ctrlEl.getBoundingClientRect().top - mrr.top - 10, band = Math.max(120, cb - hb);
        const ms = Math.min(innerWidth * (wide ? 0.78 : 0.96) / innerHeight * wH / macW, band / innerHeight * wH * 0.9 / macH);
        const mp = toWorld(mrr.left + mrr.width / 2, mrr.top + hb + band * 0.52);
        const rx0 = 0.2 + (reduce ? 0 : -spin.my * 0.03 * (1 - zm));
        if (lidHinge) lidHinge.rotation.x = (1 - eio(lidT)) * 1.86;
        if (macScreen) { const inside = zm > 0.97; for (const o of baseParts) { let n = o, onLid = false; while (n) { if (n === lidHinge) { onLid = true; break; } n = n.parent; } o.visible = onLid ? (o === macScreen || !inside) : !inside; } }
        if (scrC && zm > 0) {
          const fill = wW / wH >= scrW / scrH, sZ = fill ? Math.max(wW / scrW, wH / scrH) : Math.min(wW / scrW, wH / scrH);
          E.set(rx0, 0, 0); C0.copy(scrC).multiplyScalar(ms).applyEuler(E).add(mp);       // screen centre now
          C1.copy(toWorld(innerWidth / 2, innerHeight / 2 + Math.min(0, mrr.top))); C1.z = 0; if (fill) C1.y += wH / 2 - sZ * scrH / 2;    // centre of the viewport
          const rx = rx0 + (scrRx - rx0) * zm, sc = ms * Math.pow(sZ / ms, zm);
          E.set(rx, 0, 0); V.copy(scrC).multiplyScalar(sc).applyEuler(E);
          macPivot.position.copy(C0.lerp(C1, zm)).sub(V); macPivot.scale.setScalar(sc); macPivot.rotation.set(rx, 0, 0);
        } else { macPivot.position.set(mp.x, mp.y, 0); macPivot.scale.setScalar(ms); macPivot.rotation.set(rx0, 0, 0); }
      }
      const st = activeStage(), r = st.getBoundingClientRect();
      const p = toWorld(r.left + r.width / 2, r.top + r.height / 2);
      const worldH = 2 * cam.position.z * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
      tgt.x = p.x; tgt.y = p.y; tgt.s = Math.min(r.height / innerHeight * worldH * 0.92 / phoneH, r.width / innerHeight * worldH * 0.78 / phoneW); tgt.ry = parseFloat(st.dataset.ry || 0);
      if (!cur.init) { Object.assign(cur, tgt); cur.init = true; }
      const k = reduce ? 1 : 0.08;
      const px = cur.x, py = cur.y;
      cur.x += (tgt.x - cur.x) * k; cur.y += (tgt.y - cur.y) * k; cur.s += (tgt.s - cur.s) * k; cur.ry += (tgt.ry - cur.ry) * k;
      const vx = (cur.x - px) / Math.max(0.4, cur.s), vy = (cur.y - py) / Math.max(0.4, cur.s);
      roll.z += (THREE.MathUtils.clamp(-vx * 1.1, -0.55, 0.55) - roll.z) * 0.12; roll.x += (THREE.MathUtils.clamp(vy * 0.7, -0.35, 0.35) - roll.x) * 0.12; roll.y += (THREE.MathUtils.clamp(vx * 1.6, -0.9, 0.9) - roll.y) * 0.1;
      if (!spin.drag) { spin.a += spin.v; spin.v *= 0.94; spin.a *= 0.965; }
      const kickAmt = S.fx.kick ? Math.max(0, 1 - (performance.now() / 1000 - S.fx.kick) / 0.6) : 0;
      pivot.position.set(cur.x, cur.y + (reduce ? 0 : Math.sin(t * 1.1) * 0.18) + kickAmt * 0.9 * Math.sin(kickAmt * Math.PI), 0);
      pivot.scale.setScalar(cur.s * (1 + kickAmt * 0.04));
      pivot.rotation.y = cur.ry + roll.y + spin.a + (reduce ? 0 : spin.mx * 0.35 + Math.sin(t * 0.5) * 0.05) + kickAmt * 0.25 * Math.sin(kickAmt * 9);
      pivot.rotation.x = (reduce ? 0 : -spin.my * 0.18) + 0.04 + roll.x;
      pivot.rotation.z = (reduce ? 0 : Math.sin(t * 0.7) * 0.015) + roll.z;
      // two passes: the laptop, then the phone clipped to the area above the Mac section
      const macReady = macPivot.visible, phoneOn = pivot.visible;
      renderer.autoClear = false; renderer.setScissorTest(false); renderer.clear();
      if (macReady && sr.top < innerHeight) {
        pivot.visible = false;
        const clip = zm > 0 && mrr.top < 0;
        if (clip) { renderer.setScissorTest(true); renderer.setScissor(0, Math.max(0, innerHeight - mrr.bottom), innerWidth, Math.max(0, Math.min(innerHeight, mrr.bottom))); }
        renderer.render(scene, cam); renderer.setScissorTest(false);
      }
      const room = Math.min(innerHeight, sr.top);
      if (phoneOn && room > 0) {
        pivot.visible = true; macPivot.visible = false;
        if (room < innerHeight) { renderer.setScissorTest(true); renderer.setScissor(0, innerHeight - room, innerWidth, room); }
        renderer.render(scene, cam); renderer.setScissorTest(false);
      }
      macPivot.visible = macReady; pivot.visible = phoneOn;
    });
    stops.push(() => { tex.dispose(); macTex.dispose(); pm.dispose(); });
  }

  return function dispose() {
    dead = true;
    cancelAnimationFrame(raf);
    stops.forEach((s) => s());
    if (renderer) { renderer.setAnimationLoop(null); renderer.dispose(); }
    delete S.fx.fly; delete S.fx.kick;
    delete document.documentElement.dataset.ready;
  };
}
