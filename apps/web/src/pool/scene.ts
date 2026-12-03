// The 3D pool table (Three.js / WebGL). Physics coordinates (x along the table,
// y across) map to 3D as (x, z), with y up and the cloth at y = 0.
// Built for ordinary Android phones: capped pixel ratio, one shadow-casting
// light, shared geometry, and textures drawn once on a canvas (no downloads).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { POCKETS, TABLE, type AimHit, type Ball, type SimEvent, type Vec } from '@shared/pool';
import { itemById } from '@shared/pool-items';

const R = TABLE.ballR;
const HL = TABLE.length / 2;
const HW = TABLE.width / 2;
const CUSHION = 0.05; // nose to the back of the cushion
const RAIL = 0.14; // the wooden rail
const RAIL_TOP = 0.046;

export const BRAND = { emerald: '#075B3C', black: '#101412', gold: '#D6B46A', ivory: '#F5F1E7', mint: '#39DDA0' };

const BALL_COLORS: Record<number, string> = {
  1: '#f2b705', 2: '#1d4ed8', 3: '#d4202a', 4: '#5b2a86', 5: '#ef7514', 6: '#0b7a3b', 7: '#7a1c1c', 8: '#111111',
};

export interface Look { cloth: string; cue: string; balls: string }
export type SceneMode = 'play' | 'showcase';

/** Draws one ball's texture: colour, stripe band and number circles (equirectangular). */
function ballTexture(n: number, set: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  const gold = set === 'balls-gold';
  const neon = set === 'balls-neon';
  const ivory = neon ? '#0d1311' : gold ? '#f5f1e7' : '#fbf8ef';
  const col = n === 0 ? ivory : neon ? (n === 8 ? '#0d1311' : '#39dda0') : (BALL_COLORS[n > 8 ? n - 8 : n] ?? '#111');
  if (n === 0) {
    g.fillStyle = neon ? '#e9fff6' : '#fbf8ef';
    g.fillRect(0, 0, 512, 256);
    // Small red dots so the cue ball's spin can be seen.
    g.fillStyle = '#c81e3a';
    for (const [x, y] of [[128, 128], [384, 128], [0, 128], [256, 40], [256, 216]]) {
      g.beginPath();
      g.arc(x!, y!, 9, 0, Math.PI * 2);
      g.fill();
    }
  } else if (n > 8) {
    g.fillStyle = ivory;
    g.fillRect(0, 0, 512, 256);
    g.fillStyle = col;
    g.fillRect(0, 64, 512, 128);
  } else {
    g.fillStyle = col;
    g.fillRect(0, 0, 512, 256);
  }
  if (n > 0) {
    for (const cx of [128, 384]) {
      g.fillStyle = neon ? '#0d1311' : gold && n === 8 ? '#111' : '#fbf8ef';
      g.beginPath();
      g.ellipse(cx, 128, 44, 50, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = neon ? '#39dda0' : gold ? '#b8913f' : '#141414';
      g.font = `bold ${n > 9 ? 52 : 60}px "Space Grotesk", Arial, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(n), cx, 132);
    }
  }
  // A faint sheen variation so the ball doesn't look flat.
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(255,255,255,0.06)');
  grad.addColorStop(1, 'rgba(0,0,0,0.08)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Cloth: a fine woven noise with a soft lamp-lit centre. */
function clothTexture(main: string, accent: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(512, 256, 40, 512, 256, 640);
  grad.addColorStop(0, accent);
  grad.addColorStop(1, main);
  g.fillStyle = grad;
  g.fillRect(0, 0, 1024, 512);
  const img = g.getImageData(0, 0, 1024, 512);
  for (let i = 0; i < img.data.length; i += 4) {
    const k = (Math.random() - 0.5) * 14;
    img.data[i] = Math.max(0, Math.min(255, img.data[i]! + k));
    img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1]! + k));
    img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2]! + k));
  }
  g.putImageData(img, 0, 0);
  // Head string and foot spot, very subtle.
  g.strokeStyle = 'rgba(255,255,255,0.10)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(256, 30);
  g.lineTo(256, 482);
  g.stroke();
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.beginPath();
  g.arc(768, 256, 5, 0, Math.PI * 2);
  g.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Dark walnut: long sinuous grain lines over a rich brown, for polished rails. */
function woodTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d')!;
  const base = g.createLinearGradient(0, 0, 0, 256);
  base.addColorStop(0, '#3a2115');
  base.addColorStop(0.5, '#4a2a19');
  base.addColorStop(1, '#2e1a10');
  g.fillStyle = base;
  g.fillRect(0, 0, 1024, 256);
  for (let i = 0; i < 70; i++) {
    const y0 = Math.random() * 256;
    const amp = 2 + Math.random() * 7;
    const freq = 0.004 + Math.random() * 0.01;
    const ph = Math.random() * 6.28;
    g.strokeStyle = Math.random() < 0.5 ? 'rgba(18,8,4,' + (0.25 + Math.random() * 0.35) + ')' : 'rgba(120,70,40,' + (0.12 + Math.random() * 0.2) + ')';
    g.lineWidth = 0.6 + Math.random() * 2.4;
    g.beginPath();
    for (let x = 0; x <= 1024; x += 8) {
      const y = y0 + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 3.1 + ph) * amp * 0.25;
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** The floor under the table: a dark vignette so the table glows in the middle. */
function floorTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(256, 256, 20, 256, 256, 256);
  grad.addColorStop(0, '#2a1e17');
  grad.addColorStop(0.5, '#140e0b');
  grad.addColorStop(1, '#070908');
  g.fillStyle = grad;
  g.fillRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** A guide line from `from` along `dir`, at most `len` long, stopping at the cushions. */
function onCloth(from: Vec, dir: Vec, len: number): Vec {
  const l = Math.sqrt(dir.x * dir.x + dir.y * dir.y) || 1;
  const ux = dir.x / l;
  const uy = dir.y / l;
  let t = len;
  if (ux > 0) t = Math.min(t, (HL - R - from.x) / ux);
  if (ux < 0) t = Math.min(t, (-HL + R - from.x) / ux);
  if (uy > 0) t = Math.min(t, (HW - R - from.y) / uy);
  if (uy < 0) t = Math.min(t, (-HW + R - from.y) / uy);
  t = Math.max(0, t);
  return { x: from.x + ux * t, y: from.y + uy * t };
}

interface Drop { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; t0: number }

export class PoolScene {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private balls = new Map<number, THREE.Mesh>();
  private ballGeo = new THREE.SphereGeometry(R, 40, 28);
  private cue = new THREE.Group();
  private aimLine: THREE.Line;
  private objLine: THREE.Line;
  private cueLine: THREE.Line;
  private ghost: THREE.Mesh;
  private handRing: THREE.Mesh;
  private kitchenZone: THREE.Mesh;
  private felt!: THREE.Mesh;
  private trimMats: THREE.MeshPhysicalMaterial[] = [];
  private raf = 0;
  private running = true;
  private mode: SceneMode;
  private drops: Drop[] = [];
  private start = performance.now();
  private look: Look;
  private playing: { frames: number[][]; order: number[]; t0: number; events: SimEvent[]; next: number; onEvent?: (e: SimEvent) => void; done: () => void } | null = null;
  private lastPos = new Map<number, Vec>();
  /** Where the cue stick is drawn back to (0..1 of the power). */
  private cuePull = 0;
  private strikeAnim: { t0: number; from: number } | null = null;
  private aimDir: Vec | null = null;
  private portrait = false;

  constructor(private canvas: HTMLCanvasElement, look: Look, mode: SceneMode = 'play') {
    this.mode = mode;
    this.look = look;
    const lowEnd = (navigator.hardwareConcurrency ?? 4) <= 4;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowEnd ? 1.5 : 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.82;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene.background = new THREE.Color('#0b0806');
    // Reflections on the balls and the lacquered rails, without any image files.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    // Faint overall: strong studio reflections turned the black rails silver and the felt pale.
    this.scene.environmentIntensity = 0.28;
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(mode === 'showcase' ? 34 : 38, 1, 0.05, 30);
    this.buildLights();
    this.buildTable();
    this.buildCue();

    // Aiming guide.
    const lineMat = (color: string, opacity: number, dashed = false) =>
      dashed ? new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: 0.025, gapSize: 0.018, depthTest: false }) : new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false });
    const lineGeo = () => new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    this.aimLine = new THREE.Line(lineGeo(), lineMat(BRAND.ivory, 0.85, true));
    this.objLine = new THREE.Line(lineGeo(), lineMat(BRAND.mint, 0.9));
    this.cueLine = new THREE.Line(lineGeo(), lineMat(BRAND.ivory, 0.35));
    for (const l of [this.aimLine, this.objLine, this.cueLine]) {
      l.renderOrder = 5;
      l.visible = false;
      this.scene.add(l);
    }
    this.ghost = new THREE.Mesh(new THREE.RingGeometry(R * 0.92, R, 40), new THREE.MeshBasicMaterial({ color: BRAND.ivory, transparent: true, opacity: 0.8, depthTest: false }));
    this.ghost.rotation.x = -Math.PI / 2;
    this.ghost.renderOrder = 6;
    this.ghost.visible = false;
    this.scene.add(this.ghost);
    this.handRing = new THREE.Mesh(new THREE.RingGeometry(R * 1.25, R * 1.55, 48), new THREE.MeshBasicMaterial({ color: BRAND.mint, transparent: true, opacity: 0.85, depthTest: false }));
    this.handRing.rotation.x = -Math.PI / 2;
    this.handRing.renderOrder = 6;
    this.handRing.visible = false;
    this.scene.add(this.handRing);
    this.kitchenZone = new THREE.Mesh(new THREE.PlaneGeometry(HL / 2, TABLE.width), new THREE.MeshBasicMaterial({ color: BRAND.mint, transparent: true, opacity: 0.07, depthWrite: false }));
    this.kitchenZone.rotation.x = -Math.PI / 2;
    this.kitchenZone.position.set(-HL + HL / 4, 0.0012, 0);
    this.kitchenZone.visible = false;
    this.scene.add(this.kitchenZone);

    this.resize();
    this.loop();
  }

  // ---------- building the table ----------

  private buildLights() {
    this.scene.add(new THREE.HemisphereLight('#f5f1e7', '#0a0d0c', 0.18));
    // The pool lamp: a warm key light over the table that casts the shadows...
    const key = new THREE.DirectionalLight('#fff4dc', 1.55);
    key.position.set(0.3, 3, 0.6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -1.6;
    key.shadow.camera.right = 1.6;
    key.shadow.camera.top = 1.0;
    key.shadow.camera.bottom = -1.0;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 5;
    key.shadow.bias = -0.0004;
    key.shadow.radius = 4;
    this.scene.add(key);
    // ...and two soft fill lights from the lamp's ends.
    for (const x of [-0.55, 0.55]) {
      const p = new THREE.PointLight('#ffe9c2', 0.6, 2.2, 2);
      p.position.set(x, 1.25, 0);
      this.scene.add(p);
    }
  }

  private buildTable() {
    const cloth = itemById(this.look.cloth) ?? itemById('cloth-emerald')!;
    // Cloth with real holes for the pockets.
    const shape = new THREE.Shape();
    const ex = HL + CUSHION;
    const ey = HW + CUSHION;
    shape.moveTo(-ex, -ey);
    shape.lineTo(ex, -ey);
    shape.lineTo(ex, ey);
    shape.lineTo(-ex, ey);
    shape.lineTo(-ex, -ey);
    POCKETS.forEach((p, i) => {
      const hole = new THREE.Path();
      hole.absarc(p.x, -p.y, i === 1 || i === 4 ? 0.058 : 0.064, 0, Math.PI * 2, true);
      shape.holes.push(hole);
    });
    const feltGeo = new THREE.ShapeGeometry(shape, 24);
    // UVs across the full cloth rectangle.
    const pos = feltGeo.attributes.position!;
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = (pos.getX(i) + ex) / (2 * ex);
      uv[i * 2 + 1] = (pos.getY(i) + ey) / (2 * ey);
    }
    feltGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const feltMat = new THREE.MeshStandardMaterial({ map: clothTexture(cloth.colors.main, cloth.colors.accent), roughness: 0.92, metalness: 0 });
    this.felt = new THREE.Mesh(feltGeo, feltMat);
    this.felt.rotation.x = -Math.PI / 2;
    this.felt.receiveShadow = true;
    this.scene.add(this.felt);

    // Pocket holes: deep and black, with a leather liner and chrome caps on the rail.
    const holeMat = new THREE.MeshBasicMaterial({ color: '#000000' });
    const liner = new THREE.MeshStandardMaterial({ color: '#0b0806', roughness: 0.7, envMapIntensity: 0.2 });
    const chrome = new THREE.MeshStandardMaterial({ color: '#dfe3e6', metalness: 1, roughness: 0.16, envMapIntensity: 3.2 });
    const outerX = HL + CUSHION + RAIL;
    const outerZ = HW + CUSHION + RAIL;
    POCKETS.forEach((p, i) => {
      const side = i === 1 || i === 4;
      const r = side ? 0.058 : 0.064;
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.86, 0.09, 32, 1, true), holeMat);
      cup.material.side = THREE.DoubleSide;
      cup.position.set(p.x, -0.045, p.y);
      this.scene.add(cup);
      const bottom = new THREE.Mesh(new THREE.CircleGeometry(r * 0.86, 24), holeMat);
      bottom.rotation.x = -Math.PI / 2;
      bottom.position.set(p.x, -0.088, p.y);
      this.scene.add(bottom);
      const lip = new THREE.Mesh(new THREE.TorusGeometry(r + 0.004, 0.007, 10, 40), liner);
      lip.rotation.x = Math.PI / 2;
      lip.position.set(p.x, RAIL_TOP - 0.006, p.y);
      this.scene.add(lip);
      // A polished chrome cap around the outer side of the pocket, over the rail.
      const sx = Math.sign(p.x) || 0;
      const sz = Math.sign(p.y);
      const arc = side ? Math.PI : Math.PI * 1.5;
      const cap = new THREE.Mesh(new THREE.TorusGeometry(r + 0.022, 0.012, 12, 48, arc), chrome);
      cap.scale.set(1, 1, 0.55); // flatter than round tube, like a pressed cap
      const g = new THREE.Group();
      cap.rotation.x = -Math.PI / 2;
      g.add(cap);
      const out = Math.atan2(sz, sx); // outward, in the x-z plane
      g.rotation.y = -out - arc / 2;
      g.position.set(p.x, RAIL_TOP - 0.002, p.y);
      g.traverse((o) => ((o as THREE.Mesh).castShadow = true));
      this.scene.add(g);
    });

    // Cushions: felt-covered, slightly darker, broken at the pocket mouths.
    const cushionMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(cloth.colors.main).multiplyScalar(0.8), roughness: 0.9 });
    const cushionH = 0.04;
    const addCushion = (x0: number, x1: number, z0: number, z1: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(x1 - x0), cushionH, Math.abs(z1 - z0)), cushionMat);
      m.position.set((x0 + x1) / 2, cushionH / 2, (z0 + z1) / 2);
      m.receiveShadow = true;
      this.scene.add(m);
    };
    const cm = TABLE.cornerMouth + 0.006;
    const sm = TABLE.sideMouth + 0.004;
    for (const sz of [-1, 1]) {
      const z0 = sz * HW;
      const z1 = sz * (HW + CUSHION);
      addCushion(-HL + cm, -sm, z0, z1);
      addCushion(sm, HL - cm, z0, z1);
    }
    for (const sx of [-1, 1]) addCushion(sx * HL, sx * (HL + CUSHION), -HW + cm, HW - cm);

    // The rails: polished dark walnut with visible grain.
    const grainLong = woodTexture();
    const grainShort = woodTexture();
    grainShort.center.set(0.5, 0.5);
    grainShort.rotation = Math.PI / 2;
    const woodMat = (map: THREE.Texture) => new THREE.MeshPhysicalMaterial({ map, roughness: 0.42, clearcoat: 0.85, clearcoatRoughness: 0.14, envMapIntensity: 0.55 });
    const railLong = woodMat(grainLong);
    const railShort = woodMat(grainShort);
    const railH = 0.09;
    const addRail = (w: number, d: number, x: number, z: number, mat: THREE.Material) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, railH, d), mat);
      m.position.set(x, RAIL_TOP - railH / 2, z);
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);
    };
    addRail(2 * outerX, RAIL, 0, HW + CUSHION + RAIL / 2, railLong);
    addRail(2 * outerX, RAIL, 0, -(HW + CUSHION + RAIL / 2), railLong);
    addRail(RAIL, 2 * (HW + CUSHION), HL + CUSHION + RAIL / 2, 0, railShort);
    addRail(RAIL, 2 * (HW + CUSHION), -(HL + CUSHION + RAIL / 2), 0, railShort);
    // Mother-of-pearl sight dots.
    const pearl = new THREE.MeshPhysicalMaterial({ color: BRAND.ivory, roughness: 0.2, clearcoat: 1, iridescence: 0.6 });
    const dotGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 0.002, 16);
    const dot = (x: number, z: number) => {
      const d = new THREE.Mesh(dotGeo, pearl);
      d.position.set(x, RAIL_TOP + 0.001, z);
      this.scene.add(d);
    };
    const dz = HW + CUSHION + RAIL * 0.4;
    const dx = HL + CUSHION + RAIL * 0.4;
    for (let k = 1; k <= 7; k++) if (k !== 4) for (const sz of [-1, 1]) dot(-HL + (k * TABLE.length) / 8, sz * dz);
    for (let k = 1; k <= 3; k++) for (const sx of [-1, 1]) dot(sx * dx, -HW + (k * TABLE.width) / 4);

    // The apron under the rails, in the same wood, with a chrome stripe all round.
    const apronH = 0.2;
    const apron = new THREE.Mesh(new THREE.BoxGeometry(2 * outerX - 0.03, apronH, 2 * outerZ - 0.03), railLong);
    apron.position.set(0, RAIL_TOP - railH - apronH / 2, 0);
    apron.castShadow = true;
    this.scene.add(apron);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2 * outerX - 0.02, 0.014, 2 * outerZ - 0.02), chrome);
    stripe.position.set(0, RAIL_TOP - railH - 0.045, 0);
    this.scene.add(stripe);
    // Two wide pedestals with chrome pillars and curved chrome feet (seen in the showcase).
    const dark = new THREE.MeshPhysicalMaterial({ map: grainShort, color: '#7a6a60', roughness: 0.45, clearcoat: 0.7, envMapIntensity: 0.5 });
    const legTop = RAIL_TOP - railH - apronH;
    const legH = 0.5;
    for (const sx of [-1, 1]) {
      const ped = new THREE.Mesh(new THREE.BoxGeometry(0.34, legH, 2 * outerZ - 0.36), dark);
      ped.position.set(sx * (outerX - 0.42), legTop - legH / 2, 0);
      ped.castShadow = true;
      this.scene.add(ped);
      for (const off of [-0.05, 0.05]) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.018, legH, 0.03), chrome);
        pillar.position.set(sx * (outerX - 0.42) + off, legTop - legH / 2, outerZ - 0.18 + 0.001);
        this.scene.add(pillar);
        const pillar2 = pillar.clone();
        pillar2.position.z = -(outerZ - 0.18 + 0.001);
        this.scene.add(pillar2);
      }
      const foot = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.012, 8, 40, Math.PI * 0.5), chrome);
      foot.rotation.set(0, Math.PI / 2, Math.PI * 0.75);
      foot.position.set(sx * (outerX - 0.42), legTop - legH + 0.02, 0);
      this.scene.add(foot);
    }
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshStandardMaterial({ map: floorTexture(), roughness: 0.85 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = legTop - legH;
    floor.receiveShadow = true;
    this.scene.add(floor);
  }

  private buildCue() {
    const cue = itemById(this.look.cue) ?? itemById('cue-maple')!;
    const len = 1.42;
    const shaftLen = len * 0.58;
    const buttLen = len - shaftLen;
    const wood = new THREE.MeshPhysicalMaterial({ color: cue.id === 'cue-maple' ? '#e2c48f' : new THREE.Color(cue.colors.main).lerp(new THREE.Color('#ffffff'), 0.15), roughness: 0.35, clearcoat: 0.9 });
    const butt = new THREE.MeshPhysicalMaterial({ color: cue.id === 'cue-maple' ? cue.colors.accent : cue.colors.main, roughness: 0.3, clearcoat: 1, metalness: cue.id === 'cue-sovereign' ? 0.9 : 0.1 });
    const ring = new THREE.MeshPhysicalMaterial({ color: cue.colors.accent === '#101412' ? BRAND.gold : cue.colors.accent, metalness: 0.9, roughness: 0.25 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, y: number) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.y = y;
      m.castShadow = true;
      this.cue.add(m);
    };
    // Built along +y from the tip (y = 0), then turned to lie along the aim.
    add(new THREE.CylinderGeometry(0.0062, 0.0062, 0.008, 16), new THREE.MeshStandardMaterial({ color: '#2a6fc9', roughness: 0.9 }), 0.004);
    add(new THREE.CylinderGeometry(0.0064, 0.0064, 0.022, 16), new THREE.MeshPhysicalMaterial({ color: '#f5f1e7', roughness: 0.3 }), 0.019);
    add(new THREE.CylinderGeometry(0.0095, 0.0066, shaftLen, 20), wood, 0.03 + shaftLen / 2);
    add(new THREE.CylinderGeometry(0.0102, 0.0102, 0.02, 20), ring, 0.03 + shaftLen + 0.01);
    add(new THREE.CylinderGeometry(0.0145, 0.0102, buttLen - 0.05, 20), butt, 0.05 + shaftLen + (buttLen - 0.05) / 2);
    add(new THREE.CylinderGeometry(0.0146, 0.0146, 0.012, 20), ring, 0.03 + len - 0.06);
    add(new THREE.CylinderGeometry(0.015, 0.0148, 0.04, 20), new THREE.MeshStandardMaterial({ color: '#0b0b0b', roughness: 0.6 }), 0.03 + len - 0.02);
    this.cue.visible = false;
    this.scene.add(this.cue);
  }

  // ---------- balls ----------

  setBalls(list: Ball[]) {
    const seen = new Set<number>();
    for (const b of list) {
      seen.add(b.n);
      let m = this.balls.get(b.n);
      if (!m) {
        const mat = new THREE.MeshPhysicalMaterial({ map: ballTexture(b.n, this.look.balls), roughness: 0.14, clearcoat: 1, clearcoatRoughness: 0.04, metalness: 0, envMapIntensity: 2.2 });
        m = new THREE.Mesh(this.ballGeo, mat);
        m.castShadow = true;
        // A random starting turn so the numbers aren't all facing up.
        m.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
        this.balls.set(b.n, m);
        this.scene.add(m);
      }
      m.visible = b.on;
      m.scale.setScalar(1);
      m.position.set(b.x, R, b.y);
      this.lastPos.set(b.n, { x: b.x, y: b.y });
    }
    for (const [n, m] of this.balls) if (!seen.has(n)) m.visible = false;
    this.drops = [];
  }

  /** Changes the cloth, cue or ball set (rebuilds the affected parts). */
  setLook(look: Look) {
    const changed = look.cloth !== this.look.cloth || look.cue !== this.look.cue || look.balls !== this.look.balls;
    if (!changed) return;
    this.look = look;
    // Simplest robust path: rebuild everything except the renderer.
    const keep = new Set<THREE.Object3D>([this.aimLine, this.objLine, this.cueLine, this.ghost, this.handRing, this.kitchenZone]);
    for (const child of [...this.scene.children]) if (!keep.has(child)) this.scene.remove(child);
    this.balls.clear();
    this.cue = new THREE.Group();
    this.buildLights();
    this.buildTable();
    this.buildCue();
  }

  // ---------- aiming ----------

  /** Shows the cue and the aiming guide (dir: aim direction from the cue ball). */
  setAim(dir: Vec | null, power: number, hit: AimHit | null, opts: { guideLength?: number } = {}) {
    this.aimDir = dir;
    const cueBall = this.balls.get(0);
    const show = !!dir && !!cueBall?.visible;
    this.cue.visible = show;
    for (const l of [this.aimLine, this.objLine, this.cueLine]) l.visible = false;
    this.ghost.visible = false;
    if (!show || !dir || !cueBall) return;
    this.cuePull = power;
    this.placeCue();
    const c = cueBall.position;
    const y = R * 0.98;
    const set = (line: THREE.Line, a: Vec, b: Vec) => {
      const g = line.geometry as THREE.BufferGeometry;
      g.setFromPoints([new THREE.Vector3(a.x, y, a.y), new THREE.Vector3(b.x, y, b.y)]);
      if (line.material instanceof THREE.LineDashedMaterial) line.computeLineDistances();
      line.visible = true;
    };
    if (hit && hit.kind !== 'none') {
      set(this.aimLine, { x: c.x, y: c.z }, hit.point);
      if (hit.kind === 'ball') {
        this.ghost.position.set(hit.point.x, R * 0.99, hit.point.y);
        this.ghost.visible = true;
        const ob = this.balls.get(hit.ball!);
        const k = opts.guideLength ?? 0.32;
        if (ob && hit.objectDir) set(this.objLine, { x: ob.position.x, y: ob.position.z }, onCloth({ x: ob.position.x, y: ob.position.z }, hit.objectDir, k));
        if (hit.cueDir) set(this.cueLine, hit.point, onCloth(hit.point, hit.cueDir, k * 0.6));
      }
    }
  }

  /** Puts the cue behind the cue ball along the aim, pulled back by the power. */
  private placeCue() {
    const cb = this.balls.get(0);
    if (!cb || !this.aimDir) return;
    const len = Math.sqrt(this.aimDir.x ** 2 + this.aimDir.y ** 2) || 1;
    const ux = this.aimDir.x / len;
    const uz = this.aimDir.y / len;
    let pull = 0.012 + this.cuePull * 0.16;
    if (this.strikeAnim) {
      const k = Math.min(1, (performance.now() - this.strikeAnim.t0) / 90);
      pull = this.strikeAnim.from * (1 - k) - 0.01 * k;
    }
    const tip = new THREE.Vector3(cb.position.x - ux * (R + pull), R + 0.006, cb.position.z - uz * (R + pull));
    this.cue.position.copy(tip);
    // Point the cue's +y axis backwards (away from the ball), tilted up a little.
    const back = new THREE.Vector3(-ux, 0.09, -uz).normalize();
    this.cue.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), back);
  }

  /** Ball in hand: a glowing ring around the cue ball (and the area behind the line on the break). */
  setBallInHand(on: boolean, kitchen: boolean) {
    this.handRing.visible = on;
    this.kitchenZone.visible = on && kitchen;
    const cb = this.balls.get(0);
    if (cb) this.handRing.position.set(cb.position.x, R * 0.2, cb.position.z);
  }
  moveCueBall(p: Vec) {
    const cb = this.balls.get(0);
    if (!cb) return;
    cb.visible = true;
    cb.position.set(p.x, R, p.y);
    this.handRing.position.set(p.x, R * 0.2, p.y);
    this.lastPos.set(0, { ...p });
  }

  // ---------- playing a shot ----------

  /** The cue strikes, then the balls move through the recorded frames. */
  play(frames: number[][], order: number[], events: SimEvent[], power: number, done: () => void, onEvent?: (e: SimEvent) => void) {
    this.strikeAnim = { t0: performance.now(), from: 0.012 + power * 0.16 };
    const startAt = performance.now() + 95;
    setTimeout(() => {
      this.strikeAnim = null;
      this.cue.visible = false;
      for (const l of [this.aimLine, this.objLine, this.cueLine]) l.visible = false;
      this.ghost.visible = false;
      this.handRing.visible = false;
      this.kitchenZone.visible = false;
    }, 140);
    this.playing = { frames, order, t0: startAt, events: [...events].sort((a, b) => a.t - b.t), next: 0, onEvent, done };
  }
  get busy() {
    return !!this.playing;
  }
  /** Jump to the end of the shot now (e.g. when the app was in the background). */
  finishNow() {
    if (!this.playing) return;
    const p = this.playing;
    this.applyFrame(p.frames[p.frames.length - 1]!, p.order, false);
    this.playing = null;
    p.done();
  }

  private applyFrame(f: number[], order: number[], rollAndDrop: boolean) {
    order.forEach((n, i) => {
      const m = this.balls.get(n);
      if (!m) return;
      const x = f[i * 3]!;
      const y = f[i * 3 + 1]!;
      const on = f[i * 3 + 2] === 1;
      const last = this.lastPos.get(n);
      if (rollAndDrop && last && on) {
        const dx = x - last.x;
        const dz = y - last.y;
        const d = Math.sqrt(dx * dx + dz * dz);
        if (d > 1e-6) m.rotateOnWorldAxis(new THREE.Vector3(dz / d, 0, -dx / d), d / R);
      }
      if (on) {
        m.position.set(x, R, y);
        m.visible = true;
      } else if (m.visible && !this.drops.some((dr) => dr.mesh === m)) {
        if (rollAndDrop) {
          // Into the nearest pocket: slide in and sink.
          let best = POCKETS[0]!;
          let bd = Infinity;
          for (const p of POCKETS) {
            const dd = (p.x - m.position.x) ** 2 + (p.y - m.position.z) ** 2;
            if (dd < bd) {
              bd = dd;
              best = p;
            }
          }
          this.drops.push({ mesh: m, from: m.position.clone(), to: new THREE.Vector3(best.x, -0.06, best.y), t0: performance.now() });
        } else m.visible = false;
      }
      this.lastPos.set(n, { x, y });
    });
  }

  // ---------- camera and loop ----------

  resize() {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.portrait = h > w * 1.05;
    this.fitCamera();
  }

  private fitCamera() {
    const fov = (this.camera.fov * Math.PI) / 180;
    const t = Math.tan(fov / 2);
    if (this.mode === 'showcase') {
      this.camera.position.set(2.2, 0.95, 1.7);
      this.camera.lookAt(0, -0.12, 0);
      return;
    }
    // Long side of the table along the screen's long side; a slight tilt for depth.
    const along = 2 * (HL + CUSHION) + 0.12;
    const across = 2 * (HW + CUSHION) + 0.12;
    const [vert, horiz] = this.portrait ? [along, across] : [across, along];
    const d = Math.max(vert / 2 / t, horiz / 2 / (t * this.camera.aspect)) * 1.02;
    if (this.portrait) {
      this.camera.up.set(1, 0, 0);
      this.camera.position.set(-d * 0.1, d, 0);
    } else {
      this.camera.up.set(0, 0, -1);
      this.camera.position.set(0, d, d * 0.1);
    }
    this.camera.lookAt(0, 0, 0);
  }

  /** Screen position to a point on the cloth (null: off the table). */
  toTable(clientX: number, clientY: number): Vec | null {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -R);
    const p = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, p)) return null;
    return { x: p.x, y: p.z };
  }

  private loop = () => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    if (this.mode === 'showcase') {
      // A slow, gentle sway around the three-quarter view (not a full spin).
      const a = 0.66 + Math.sin((now - this.start) / 7000) * 0.35;
      this.camera.position.set(Math.cos(a) * 2.75, 0.95, Math.sin(a) * 2.75);
      this.camera.lookAt(0, -0.12, 0);
    }
    if (this.playing) {
      const p = this.playing;
      const t = (now - p.t0) / 1000;
      if (t >= 0) {
        const fi = Math.min(p.frames.length - 1, Math.floor(t * 60));
        this.applyFrame(p.frames[fi]!, p.order, true);
        while (p.next < p.events.length && p.events[p.next]!.t <= t) p.onEvent?.(p.events[p.next++]!);
        if (fi >= p.frames.length - 1) {
          this.playing = null;
          p.done();
        }
      }
    }
    if (this.strikeAnim) this.placeCue();
    // Pocket drops.
    this.drops = this.drops.filter((d) => {
      const k = Math.min(1, (now - d.t0) / 320);
      d.mesh.position.lerpVectors(d.from, d.to, k * k);
      d.mesh.scale.setScalar(1 - k * 0.15);
      if (k >= 1) {
        d.mesh.visible = false;
        return false;
      }
      return true;
    });
    // A gentle pulse on the ball-in-hand ring.
    if (this.handRing.visible) (this.handRing.material as THREE.MeshBasicMaterial).opacity = 0.55 + Math.sin(now / 240) * 0.3;
    this.renderer.render(this.scene, this.camera);
  };

  /** Pause drawing (tab hidden) or resume. */
  setRunning(on: boolean) {
    if (on === this.running) return;
    this.running = on;
    if (on) this.loop();
    else cancelAnimationFrame(this.raf);
  }

  dispose() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        (mat as THREE.MeshStandardMaterial).map?.dispose();
        mat.dispose();
      }
    });
    this.renderer.dispose();
  }
}
