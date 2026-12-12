import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
};
const clamp = THREE.MathUtils.clamp;
const ease = (t) => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const PITCH_LIMIT = THREE.MathUtils.degToRad(85);

let config, renderer, scene, camera, hemi, sun, cove, reticle;
let isFallback = false, modeName = 'day', tween = null, hover = null, statusTimer;
let yaw = 0, pitch = 0, targetYaw = 0, targetPitch = 0;
const velocity = new THREE.Vector3();
const keys = new Set();
const pointers = new Map();
const joy = { id: null, x: 0, y: 0 };
let pinch = 0, spinning = false, solids = [];
const raycaster = new THREE.Raycaster();
const textureLoader = new THREE.TextureLoader();
const lightmapCache = new Map();
const canvas = $('#scene');
const want = { exposure: 1, ambient: 1, directional: 1, environment: .4, cove: 0, color: new THREE.Color(), background: new THREE.Color() };

/* ---------- boot ---------- */
init().catch((error) => {
  console.error(error);
  $('#pct').textContent = `Could not start: ${error.message}`;
});

async function init() {
  const response = await fetch('config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('config.json not found');
  config = await response.json();

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, matchMedia('(pointer: coarse)').matches ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;

  scene = new THREE.Scene();
  scene.background = new THREE.Color('#0B0B0D');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), .04).texture;
  pmrem.dispose();

  camera = new THREE.PerspectiveCamera(config.fov ?? 62, 1, .05, 200);
  camera.rotation.order = 'YXZ';

  hemi = new THREE.HemisphereLight(0xffffff, 0x4a4238, 1);
  sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.position.set(3, 6, 2);
  cove = new THREE.PointLight('#FF9E44', 0, 12, 1.8);
  cove.position.set(0, 2.6, -2);
  scene.add(hemi, sun, cove);

  reticle = new THREE.Mesh(
    new THREE.RingGeometry(.2, .24, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: '#C5A880', transparent: true, opacity: .9, depthWrite: false, toneMapped: false })
  );
  reticle.visible = false;
  reticle.renderOrder = 10;
  reticle.raycast = () => {};
  scene.add(reticle);

  $('#title').textContent = config.projectTitle;
  $('#subtitle').textContent = config.projectSubtitle;
  document.title = `${config.projectTitle} · Studio KV`;
  loadLogo();
  buildUI();
  bindControls();
  resize();
  if (config.cameraPresets?.length) goToPreset(0, true);

  await loadRoom();
  const prefixes = config.collision?.meshes ?? [];
  solids = [...new Set(prefixes.flatMap(findMeshes))];
  findMeshes('Col_').forEach((m) => (m.material = new THREE.MeshBasicMaterial({ visible: false })));
  buildMaterialUI();
  setMode(config.lightingModes.default ?? 'day', true);
  renderer.setAnimationLoop(frame);
  setProgress(1);
  $('#enter').disabled = false;
}

function setProgress(p) {
  $('#bar').style.transform = `scaleX(${p})`;
  $('#pct').textContent = `${Math.round(p * 100)}%`;
}

function loadLogo() {
  const img = new Image();
  img.onload = () => document.querySelectorAll('[data-logo]').forEach((mark) => {
    const copy = img.cloneNode();
    copy.className = mark.getAttribute('class');
    copy.alt = 'Studio KV logo';
    mark.replaceWith(copy);
  });
  img.src = 'assets/logo.png';
}

function status(message, ms) {
  clearTimeout(statusTimer);
  const box = $('#status');
  box.textContent = message;
  box.hidden = false;
  if (ms) statusTimer = setTimeout(() => {
    box.hidden = !isFallback;
    if (isFallback) box.textContent = fallbackMessage;
  }, ms);
}
const fallbackMessage = 'Demo Fallback Room Active — Drop your room.glb into /assets/ to preview';

/* ---------- model ---------- */
async function loadRoom() {
  const draco = new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.7/');
  const loader = new GLTFLoader().setDRACOLoader(draco);
  try {
    const gltf = await loader.loadAsync(config.modelPath, (e) => {
      if (e.total) setProgress(Math.min(e.loaded / e.total, .98));
      else $('#pct').textContent = `${(e.loaded / 1048576).toFixed(1)} MB`;
    });
    scene.add(gltf.scene);
  } catch (error) {
    console.warn('Model not loaded, using fallback room.', error);
    isFallback = true;
    buildFallbackRoom();
    status(fallbackMessage);
  } finally {
    draco.dispose();
  }
}

function buildFallbackRoom() {
  const add = (name, geometry, color, position, rotationY = 0, extra = {}) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: .82, ...extra }));
    mesh.name = name;
    mesh.position.set(...position);
    mesh.rotation.y = rotationY;
    scene.add(mesh);
    return mesh;
  };
  add('Floor_Main', new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2), '#8B6B4A', [0, 0, 0]);
  const wall = new THREE.PlaneGeometry(10, 3.2);
  [[0, -5, 0], [0, 5, Math.PI], [-5, 0, Math.PI / 2], [5, 0, -Math.PI / 2]].forEach(([x, z, r], i) =>
    add(`Wall_Main_${i}`, wall, '#F2EFE9', [x, 1.6, z], r));
  add('Ceiling', new THREE.PlaneGeometry(10, 10).rotateX(Math.PI / 2), '#EDEAE3', [0, 3.2, 0]);
  add('Plinth', new THREE.BoxGeometry(.9, .8, .9), '#D8D2C7', [0, .4, -1.2]);
  add('Decor_Knot', new THREE.TorusKnotGeometry(.22, .07, 128, 20), '#C5A880', [0, 1.18, -1.2], 0, { metalness: .9, roughness: .28 });
  add('Decor_Sphere', new THREE.SphereGeometry(.28, 48, 32), '#3A3A40', [0, 1.08, -1.2], 0, { roughness: .2 });
  add('Window', new THREE.PlaneGeometry(2.6, 2), '#ffffff', [4.99, 1.5, -2], -Math.PI / 2, { emissive: '#fff3df', emissiveIntensity: .7 });
  add('Cove', new THREE.BoxGeometry(8, .04, .04), '#000000', [0, 3.05, -4.95], 0, { emissive: '#FF9E44', emissiveIntensity: 1.5 });
  const grid = new THREE.GridHelper(10, 10, '#C5A880', '#C5A880');
  grid.position.y = .004;
  grid.material.transparent = true;
  grid.material.opacity = .12;
  grid.raycast = () => {};
  scene.add(grid);
}

/* Matches exact names and prefixes, then collects every child mesh */
function findMeshes(target) {
  const found = new Set();
  scene.traverse((node) => {
    if (node.name === target || node.name.startsWith(target)) {
      node.traverse((child) => child.isMesh && found.add(child));
    }
  });
  return [...found];
}

/* ---------- collision ---------- */
const isShown = (o) => !o || (o.visible && isShown(o.parent));

/* First solid surface along a direction, tested at shin, waist and head height */
function blocker(from, direction, distance) {
  const active = solids.filter(isShown);
  let nearest = null;
  for (const height of [.35, 1, config.eyeHeight]) {
    raycaster.set(new THREE.Vector3(from.x, height, from.z), direction);
    raycaster.far = distance;
    const hit = raycaster.intersectObjects(active, false)[0];
    if (hit && (!nearest || hit.distance < nearest.distance)) nearest = hit;
  }
  raycaster.far = Infinity;
  return nearest;
}

/* Removes the part of the velocity that points into a wall, so you slide along it */
function collide(dt) {
  if (config.collision?.enabled === false) return;
  const radius = config.collision?.radius ?? .25;
  for (let pass = 0; pass < 3; pass++) {
    const speed = velocity.length();
    if (speed < 1e-4) return;
    const direction = velocity.clone().normalize();
    const hit = blocker(camera.position, direction, speed * dt + radius);
    if (!hit) return;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).setY(0).normalize();
    if (normal.dot(direction) > 0) normal.negate();
    velocity.addScaledVector(normal, -velocity.dot(normal));
  }
  velocity.set(0, 0, 0);
}

/* Stops a floor-click glide short of anything in the way */
function reachable(to) {
  const offset = to.clone().sub(camera.position).setY(0);
  const length = offset.length();
  if (config.collision?.enabled === false || !length) return to;
  const radius = config.collision?.radius ?? .25;
  offset.normalize();
  const hit = blocker(camera.position, offset, length + radius);
  if (!hit) return to;
  return camera.position.clone().addScaledVector(offset, Math.max(0, hit.distance - radius)).setY(to.y);
}

/* ---------- object options ---------- */
function showOption(group, chosen) {
  group.swatches.forEach((s) => scene.traverse((node) => {
    if (node.name.startsWith(s.object)) node.visible = s === chosen;
  }));
}

/* ---------- materials ---------- */
function placeholderTexture(swatch) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = swatch.color;
  g.fillRect(0, 0, 512, 512);
  const name = swatch.name.toLowerCase();
  g.strokeStyle = 'rgba(60,40,25,.28)';
  if (name.includes('oak')) {
    for (let y = 0; y <= 512; y += 64) g.strokeRect((y % 128) * 2, y, 512, 64);
  } else if (name.includes('marble')) {
    g.strokeStyle = 'rgba(90,90,95,.3)';
    for (let i = 0; i < 9; i++) {
      g.beginPath();
      g.moveTo(Math.random() * 512, 0);
      g.bezierCurveTo(Math.random() * 512, 170, Math.random() * 512, 340, Math.random() * 512, 512);
      g.stroke();
    }
  }
  for (let i = 0; i < 2500; i++) {
    g.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},.05)`;
    g.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
  }
  return new THREE.CanvasTexture(c);
}

async function swapMaterial(group, swatch) {
  const request = (group.request = (group.request ?? 0) + 1);
  const meshes = findMeshes(group.target);
  if (!meshes.length) return status(`No mesh named "${group.target}" in the model`, 3500);

  let base;
  try {
    base = await textureLoader.loadAsync(swatch.texture);
  } catch {
    if (!isFallback) return status(`Missing texture: ${swatch.texture}`, 3500);
    base = placeholderTexture(swatch);
  }
  if (request !== group.request) return base.dispose(); // a newer click won

  const retired = new Set();
  const created = [];
  meshes.forEach((mesh) => {
    // Clone once so meshes sharing a material are not repainted by accident
    if (!mesh.userData.ownMaterial) {
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone();
      mesh.userData.ownMaterial = true;
    }
    [mesh.material].flat().forEach((material) => {
      const old = material.map;
      const map = base.clone();
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 8;
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      if (old) {
        map.repeat.copy(old.repeat);
        map.offset.copy(old.offset);
        map.center.copy(old.center);
        map.rotation = old.rotation;
        map.channel = old.channel;
        map.flipY = old.flipY;
        retired.add(old);
      } else {
        map.flipY = isFallback; // glTF UVs expect flipY = false
        const repeat = group.repeat ?? (isFallback ? 3 : 1);
        map.repeat.set(repeat, repeat);
      }
      map.needsUpdate = true;
      // lightMap, lightMapIntensity and aoMap live on the material and are left untouched
      material.map = map;
      material.color.set('#ffffff');
      material.needsUpdate = true;
      created.push(map);
    });
  });
  // Free GPU memory: previous swatch clones, or the original maps on first swap
  (group.textures ?? [...retired]).forEach((t) => t.dispose());
  group.textures = created;
}

/* ---------- lighting ---------- */
function setMode(name, instant = false) {
  const modes = config.lightingModes;
  const mode = modes[name];
  if (!mode) return;
  modeName = name;
  Object.assign(want, {
    exposure: mode.exposure, ambient: mode.ambient, directional: mode.directional,
    environment: mode.environment, cove: isFallback ? mode.cove ?? 0 : 0
  });
  want.color.set(mode.color);
  want.background.set(mode.background);

  if (modes.mode === 'meshGroup') {
    scene.traverse((node) => {
      if (node.name.startsWith('Room_Day')) node.visible = name === 'day';
      if (node.name.startsWith('Room_Evening')) node.visible = name === 'evening';
    });
  } else {
    Object.entries(mode.lightmaps ?? {}).forEach(([target, path]) => applyLightmap(name, target, path, mode.lightmapIntensity ?? 1));
  }
  if (instant) blendLights(1);
  document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === name));
}

async function applyLightmap(name, target, path, intensity) {
  if (!lightmapCache.has(path)) {
    lightmapCache.set(path, textureLoader.loadAsync(path).then((t) => {
      t.flipY = false;
      t.channel = 1; // second UV map in Blender
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    }));
  }
  try {
    const texture = await lightmapCache.get(path);
    if (name !== modeName) return;
    findMeshes(target).forEach((mesh) => {
      if (!mesh.geometry.attributes.uv1) return status(`${mesh.name} needs a second UV map for lightmaps`, 3500);
      if (!mesh.userData.ownMaterial) {
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone();
        mesh.userData.ownMaterial = true;
      }
      [mesh.material].flat().forEach((m) => {
        m.lightMap = texture;
        m.lightMapIntensity = intensity;
        m.needsUpdate = true;
      });
    });
  } catch {
    status(`Missing lightmap: ${path}`, 3500);
  }
}

function blendLights(k) {
  const mix = (a, b) => a + (b - a) * k;
  renderer.toneMappingExposure = mix(renderer.toneMappingExposure, want.exposure);
  hemi.intensity = mix(hemi.intensity, want.ambient);
  sun.intensity = mix(sun.intensity, want.directional);
  cove.intensity = mix(cove.intensity, want.cove);
  scene.environmentIntensity = mix(scene.environmentIntensity, want.environment);
  hemi.color.lerp(want.color, k);
  sun.color.lerp(want.color, k);
  scene.background.lerp(want.background, k);
}

/* ---------- UI ---------- */
function buildUI() {
  (config.cameraPresets ?? []).forEach((preset, i) => {
    const button = el('button', '', preset.label);
    button.onclick = () => goToPreset(i);
    $('#presets').append(button);
  });
  document.querySelectorAll('#modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  $('#enter').onclick = () => {
    $('#loader').classList.add('done');
    canvas.focus();
  };
  const toggleHelp = (open) => {
    $('#help').hidden = !open;
    $('#helpBtn').setAttribute('aria-expanded', open);
  };
  $('#helpBtn').onclick = () => toggleHelp($('#help').hidden);
  $('#hideBtn').onclick = () => {
    toggleHelp(false);
    document.body.classList.add('hud-off');
  };
  $('#spinBtn').onclick = () => {
    spinning = !spinning;
    tween = null;
    $('#spinBtn').setAttribute('aria-pressed', spinning);
  };
  $('#restore').onclick = () => document.body.classList.remove('hud-off');

  const root = document.documentElement;
  const request = root.requestFullscreen || root.webkitRequestFullscreen;
  if (!request) $('#fullBtn').hidden = true; // iPhone Safari has no element fullscreen
  $('#fullBtn').onclick = () => {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    } else request.call(root);
  };
}

function buildMaterialUI() {
  config.materialGroups.forEach((group) => {
    const isObject = group.type === 'object';
    if (isObject && !group.swatches.some((s) => findMeshes(s.object).length)) return;
    const wrap = el('div', 'group');
    const text = el('div');
    const finish = el('span', 'finish', isFallback || isObject ? group.swatches[0].name : 'As exported');
    text.append(el('span', 'label', group.label), finish);
    wrap.append(text);
    let selected = finish.textContent;
    group.swatches.forEach((swatch, i) => {
      const button = el('button', 'swatch');
      button.title = swatch.name;
      button.setAttribute('aria-label', `${group.label}: ${swatch.name}`);
      button.style.backgroundColor = swatch.color;
      const img = new Image();
      img.onload = () => (button.style.backgroundImage = `url("${swatch.texture}")`);
      if (swatch.texture) img.src = swatch.texture;
      button.onmouseenter = () => (finish.textContent = swatch.name);
      button.onmouseleave = () => (finish.textContent = selected);
      button.onclick = () => {
        selected = finish.textContent = swatch.name;
        wrap.querySelectorAll('.swatch').forEach((b) => b.classList.toggle('active', b === button));
        if (isObject) showOption(group, swatch);
        else swapMaterial(group, swatch);
      };
      wrap.append(button);
      if ((isFallback || isObject) && i === 0) button.click();
    });
    $('#materials').append(wrap);
  });
}

/* ---------- camera ---------- */
function goToPreset(index, instant = false) {
  const preset = config.cameraPresets[index];
  const position = new THREE.Vector3(...preset.position);
  const target = new THREE.Vector3(...preset.target);
  document.querySelectorAll('#presets button').forEach((b, i) => b.classList.toggle('active', i === index));
  if (instant) {
    camera.position.copy(position);
    lookFrom(position, target);
    return;
  }
  const forward = new THREE.Vector3(0, 0, -1).applyEuler(camera.rotation);
  const fromTarget = camera.position.clone().addScaledVector(forward, position.distanceTo(target));
  startTween(position, fromTarget, target);
}

function startTween(toPosition, fromTarget = null, toTarget = null) {
  velocity.set(0, 0, 0);
  tween = { start: performance.now(), fromPosition: camera.position.clone(), toPosition, fromTarget, toTarget };
}

function lookFrom(position, target) {
  const d = target.clone().sub(position);
  yaw = targetYaw = Math.atan2(-d.x, -d.z);
  pitch = targetPitch = clamp(Math.atan2(d.y, Math.hypot(d.x, d.z)), -PITCH_LIMIT, PITCH_LIMIT);
  camera.rotation.set(pitch, yaw, 0);
}

function clampToBounds(p) {
  const b = config.bounds;
  if (!b) return p;
  p.x = clamp(p.x, b.minX, b.maxX);
  p.z = clamp(p.z, b.minZ, b.maxZ);
  return p;
}

/* Returns a point only if the FIRST visible surface under the pointer is walkable */
function floorPoint(x, y) {
  const rect = canvas.getBoundingClientRect();
  raycaster.setFromCamera(new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1), camera);
  const visible = (o) => !o || (o.visible && visible(o.parent));
  const hit = raycaster.intersectObjects(scene.children, true).find((h) => h.object.isMesh && visible(h.object));
  if (!hit) return null;
  for (let node = hit.object; node; node = node.parent) {
    if (config.walkableMeshes.some((name) => node.name.startsWith(name))) return hit.point;
  }
  return null;
}

/* ---------- input ---------- */
function bindControls() {
  const moveKeys = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || !$('#loader').classList.contains('done')) return;
    keys.add(e.code);
    if (moveKeys.includes(e.code)) {
      e.preventDefault();
      tween = null;
    }
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => {
    keys.clear();
    [...pointers.keys()].forEach((id) => release({ pointerId: id, type: 'pointercancel' }));
  });
  addEventListener('resize', resize);
  addEventListener('gesturestart', (e) => e.preventDefault());
  canvas.tabIndex = 0;
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  const stopSpin = () => {
    spinning = false;
    $('#spinBtn').setAttribute('aria-pressed', false);
  };
  addEventListener('keydown', (e) => moveKeys.includes(e.code) && stopSpin());
  canvas.addEventListener('pointerdown', stopSpin);
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    const touch = e.pointerType === 'touch';
    if (touch) document.body.classList.add('touch');
    const ring = $('#joystick').getBoundingClientRect();
    const centreX = ring.left + ring.width / 2, centreY = ring.top + ring.height / 2;
    const onRing = touch && Math.hypot(e.clientX - centreX, e.clientY - centreY) < 80;
    const isJoy = touch && joy.id === null && (onRing || (e.clientX < innerWidth * .4 && e.clientY > innerHeight * .4));
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: 0, isJoy });
    if (isJoy) {
      joy.id = e.pointerId;
      const p = pointers.get(e.pointerId);
      if (onRing) {
        // Touching the resting ring works like a pad: below centre walks backward at once
        Object.assign(p, { startX: centreX, startY: centreY, moved: 99 });
        tween = null;
        steer(p);
      } else {
        Object.assign($('#joystick').style, { left: `${e.clientX - 56}px`, top: `${e.clientY - 56}px`, bottom: 'auto' });
      }
    }
    if (lookPointers().length === 2) {
      pinch = spread();
      lookPointers().forEach((p) => (p.moved = 99)); // a pinch is never a tap
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) {
      if (e.pointerType === 'mouse') hover = { x: e.clientX, y: e.clientY };
      return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    p.moved = Math.max(p.moved, Math.hypot(p.x - p.startX, p.y - p.startY));
    if (p.moved < 5 && !p.isJoy) return;
    tween = null;
    if (p.isJoy) {
      steer(p);
    } else if (lookPointers().length >= 2) {
      const next = spread();
      camera.fov = clamp(camera.fov - (next - pinch) * .1, 45, 75);
      camera.updateProjectionMatrix();
      pinch = next;
    } else {
      canvas.classList.add('dragging');
      const speed = (config.lookSensitivity ?? .0032) * (config.invertDrag ? -1 : 1);
      targetYaw += dx * speed;
      targetPitch = clamp(targetPitch + dy * speed, -PITCH_LIMIT, PITCH_LIMIT);
    }
  });

  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerleave', () => {
    hover = null;
    reticle.visible = false;
    canvas.classList.remove('can-walk');
  });
}

function steer(p) {
  const jx = p.x - p.startX, jy = p.y - p.startY;
  const k = Math.min(1, 45 / (Math.hypot(jx, jy) || 1));
  joy.x = (jx * k) / 45;
  joy.y = (jy * k) / 45;
  $('#joystick i').style.transform = `translate(${jx * k}px, ${jy * k}px)`;
}

const lookPointers = () => [...pointers.values()].filter((p) => !p.isJoy);
const spread = () => {
  const [a, b] = lookPointers();
  return Math.hypot(a.x - b.x, a.y - b.y);
};

function release(e) {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  pointers.delete(e.pointerId);
  canvas.classList.remove('dragging');
  if (e.pointerId === joy.id) {
    Object.assign(joy, { id: null, x: 0, y: 0 });
    $('#joystick').removeAttribute('style');
    $('#joystick i').style.transform = '';
  }
  if (e.type === 'pointerup' && p.moved < 5) {
    $('#help').hidden = true;
    const point = floorPoint(e.clientX, e.clientY);
    if (point) startTween(reachable(clampToBounds(new THREE.Vector3(point.x, config.eyeHeight, point.z))));
  }
}

/* ---------- loop ---------- */
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}

let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, .05);
  last = now;
  const damp = (rate) => 1 - Math.exp(-rate * dt);

  if (tween) {
    const t = clamp((now - tween.start) / 1200, 0, 1), k = ease(t);
    camera.position.lerpVectors(tween.fromPosition, tween.toPosition, k);
    if (tween.toTarget) lookFrom(camera.position, tween.fromTarget.clone().lerp(tween.toTarget, k));
    if (t === 1) tween = null;
  } else {
    const down = (...codes) => (codes.some((c) => keys.has(c)) ? 1 : 0);
    const forward = down('KeyW', 'ArrowUp') - down('KeyS', 'ArrowDown') - joy.y;
    const side = down('KeyD', 'ArrowRight') - down('KeyA', 'ArrowLeft') + joy.x;
    const boost = down('ShiftLeft', 'ShiftRight', 'KeyE') ? 1.8 : down('KeyQ') ? .5 : 1;
    const wish = new THREE.Vector3(
      -Math.sin(yaw) * forward + Math.cos(yaw) * side, 0,
      -Math.cos(yaw) * forward - Math.sin(yaw) * side
    );
    if (wish.length() > 1) wish.normalize();
    velocity.lerp(wish.multiplyScalar(config.walkSpeed * boost), damp(10));
    if (velocity.lengthSq() > 1e-5) {
      collide(dt);
      camera.position.addScaledVector(velocity, dt);
      clampToBounds(camera.position);
      camera.position.y += (config.eyeHeight - camera.position.y) * damp(8);
    }
    if (spinning) targetYaw += (config.spinSpeed ?? .18) * dt;
    yaw += (targetYaw - yaw) * damp(16);
    pitch += (targetPitch - pitch) * damp(16);
    camera.rotation.set(pitch, yaw, 0);
  }

  if (hover && !pointers.size) {
    const point = floorPoint(hover.x, hover.y);
    reticle.visible = !!point && !document.body.classList.contains('hud-off');
    if (point) reticle.position.set(point.x, point.y + .012, point.z);
    canvas.classList.toggle('can-walk', !!point);
    hover = null;
  }
  blendLights(damp(4));
  renderer.render(scene, camera);
}
