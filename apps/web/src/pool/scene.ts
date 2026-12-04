// The 3D pool table (Three.js / WebGL). Physics coordinates (x along the table,
// y across) map to 3D as (x, z), with y up and the cloth at y = 0.
// Built for ordinary Android phones: capped pixel ratio, one shadow-casting
// light, shared geometry, and textures drawn once on a canvas (no downloads).
import * as THREE from 'three';
import { BALL_SCALE, FRAME_STRIDE as FS, POCKETS, TABLE, type AimHit, type Ball, type SimEvent, type Vec } from '@shared/pool';
import { itemById } from '@shared/pool-items';

const R = TABLE.ballR;
const HL = TABLE.length / 2;
const HW = TABLE.width / 2;
const CUSHION = 0.05; // nose to the back of the cushion
const RAIL = 0.14; // the wooden rail
const RAIL_TOP = 0.046;
/** The room: floor level, and the walls' distance from the table's centre. */
const FLOOR_Y = RAIL_TOP - 0.79;
const ROOM_X = 2.3;
const ROOM_Z = 1.65;
/** The ECHOSTAKE wall sign: centre height above the floor, size. */
const SIGN_Y = 0.83;
const SIGN_W = 1.6;
const SIGN_H = 0.3;
/** The lobby preview looks at the middle of the table's height (rails to feet). */
const SHOW_TARGET_Y = (RAIL_TOP + FLOOR_Y) / 2 + 0.06;

export const BRAND = { emerald: '#075B3C', black: '#101412', gold: '#D6B46A', ivory: '#F5F1E7', mint: '#39DDA0' };

const BALL_COLORS: Record<number, string> = {
  1: '#f2b705', 2: '#1d4ed8', 3: '#d4202a', 4: '#5b2a86', 5: '#ef7514', 6: '#0b7a3b', 7: '#7a1c1c', 8: '#111111',
};

export interface Look { cloth: string; cue: string; balls: string }
export type SceneMode = 'play' | 'showcase';
/** Gameplay camera: straight down, a three-quarter 3D view, or a low cinematic angle. */
export type CameraView = 'top' | '3d' | 'cinematic';
export const CAMERA_VIEWS: CameraView[] = ['top', '3d', 'cinematic'];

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
function clothTexture(main: string, accent: string, portrait = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = main;
  g.fillRect(0, 0, 1024, 512);
  // Three soft pools of light under the overhead lamps, darker towards the rails.
  const acc = new THREE.Color(accent);
  const rgba = (a: number) => 'rgba(' + Math.round(acc.r * 255) + ',' + Math.round(acc.g * 255) + ',' + Math.round(acc.b * 255) + ',' + a + ')';
  for (const cx of [230, 512, 794]) {
    const pool = g.createRadialGradient(cx, 256, 10, cx, 256, 330);
    pool.addColorStop(0, rgba(0.75));
    pool.addColorStop(1, rgba(0));
    g.fillStyle = pool;
    g.fillRect(0, 0, 1024, 512);
  }
  const edge = g.createRadialGradient(512, 256, 260, 512, 256, 620);
  edge.addColorStop(0, 'rgba(0,0,0,0)');
  edge.addColorStop(1, 'rgba(0,0,0,0.35)');
  g.fillStyle = edge;
  g.fillRect(0, 0, 1024, 512);
  const img = g.getImageData(0, 0, 1024, 512);
  for (let i = 0; i < img.data.length; i += 4) {
    const k = (Math.random() - 0.5) * 14;
    img.data[i] = Math.max(0, Math.min(255, img.data[i]! + k));
    img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1]! + k));
    img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2]! + k));
  }
  g.putImageData(img, 0, 0);
  // A subtle ECHOSTAKE watermark in the centre of the cloth, like a printed tournament
  // cloth. Turned so it reads upright from the camera (portrait: the table runs up the screen).
  g.save();
  g.translate(512, 256);
  if (portrait) g.rotate(Math.PI / 2);
  g.globalAlpha = 0.085;
  g.fillStyle = '#f5f1e7';
  g.font = '800 ' + (portrait ? 44 : 50) + 'px "Space Grotesk", Montserrat, Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  spaced(g, 'ECHOSTAKE', 0, 0, portrait ? 10 : 14);
  g.fillRect(-70, portrait ? 34 : 38, 140, 2);
  g.restore();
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

/**
 * The reflections: a matte black room with a bar of bright lamps over the table
 * and two faint wall strips. Black lacquer then shows clean lamp streaks (like a
 * real lounge) instead of a grey studio wash.
 */
function studioEnvironment(): THREE.Scene {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(new THREE.BoxGeometry(12, 6, 12), new THREE.MeshBasicMaterial({ color: '#040504', side: THREE.BackSide }));
  room.position.y = 2;
  env.add(room);
  const panel = (w: number, h: number, power: number, color = '#fff3dc') =>
    new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
  for (const x of [-0.8, 0, 0.8]) {
    const lamp = panel(0.55, 0.2, 3.5);
    lamp.rotation.x = Math.PI / 2;
    lamp.position.set(x, 1.4, 0);
    env.add(lamp);
  }
  // A long, soft glow from the lamp bar's housing.
  const bar = panel(2.4, 0.5, 0.15);
  bar.rotation.x = Math.PI / 2;
  bar.position.set(0, 1.6, 0);
  env.add(bar);
  // Faint wall strips: a thin highlight along the rails' sides.
  for (const z of [-5.9, 5.9]) {
    const strip = panel(8, 0.14, 1.4, '#e8efe9');
    strip.position.set(0, 1.1, z);
    env.add(strip);
  }
  return env;
}

/** Dark oak floor planks, staggered, with a faint grain. */
function plankTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const g = c.getContext('2d')!;
  const rowH = 64;
  for (let row = 0; row < 1024 / rowH; row++) {
    let x = -Math.random() * 300;
    while (x < 1024) {
      const len = 260 + Math.random() * 320;
      const l = 14 + Math.random() * 10;
      g.fillStyle = 'hsl(' + (24 + Math.random() * 8) + ',35%,' + l * 0.55 + '%)';
      g.fillRect(x, row * rowH, len, rowH);
      for (let k = 0; k < 6; k++) {
        g.strokeStyle = 'rgba(0,0,0,' + (0.12 + Math.random() * 0.15) + ')';
        g.lineWidth = 1;
        const y = row * rowH + 6 + Math.random() * (rowH - 12);
        g.beginPath();
        g.moveTo(x, y);
        g.bezierCurveTo(x + len * 0.3, y + 3, x + len * 0.6, y - 3, x + len, y + 1);
        g.stroke();
      }
      g.fillStyle = 'rgba(0,0,0,0.6)';
      g.fillRect(x, row * rowH, 2, rowH);
      x += len;
    }
    g.fillStyle = 'rgba(0,0,0,0.65)';
    g.fillRect(0, row * rowH, 1024, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = 8;
  return tex;
}

/** A charcoal rug with a thin gold border. */
function rugTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 768;
  const g = c.getContext('2d')!;
  g.fillStyle = '#1b1c1b';
  g.fillRect(0, 0, 1024, 768);
  const img = g.getImageData(0, 0, 1024, 768);
  for (let i = 0; i < img.data.length; i += 4) {
    const k = (Math.random() - 0.5) * 16;
    img.data[i] = img.data[i]! + k;
    img.data[i + 1] = img.data[i + 1]! + k;
    img.data[i + 2] = img.data[i + 2]! + k;
  }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(214,180,106,0.55)';
  g.lineWidth = 6;
  g.strokeRect(34, 34, 1024 - 68, 768 - 68);
  g.lineWidth = 2;
  g.strokeRect(54, 54, 1024 - 108, 768 - 108);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Vertical walnut slats with dark gaps, for the feature wall. */
function slatTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#050403';
  g.fillRect(0, 0, 512, 512);
  for (let x = 0; x < 512; x += 32) {
    const grad = g.createLinearGradient(x, 0, x + 26, 0);
    grad.addColorStop(0, '#2a1a10');
    grad.addColorStop(0.5, '#3b2516');
    grad.addColorStop(1, '#22150d');
    g.fillStyle = grad;
    g.fillRect(x + 3, 0, 26, 512);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/** An abstract emerald-and-gold canvas for the framed art. */
function artTexture(seed: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 320;
  const g = c.getContext('2d')!;
  g.fillStyle = '#0c1210';
  g.fillRect(0, 0, 256, 320);
  for (let i = 0; i < 7; i++) {
    const r = 30 + ((seed * 37 + i * 53) % 90);
    const x = (seed * 71 + i * 97) % 256;
    const y = (seed * 43 + i * 61) % 320;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, i % 3 === 0 ? 'rgba(214,180,106,0.85)' : i % 3 === 1 ? 'rgba(7,91,60,0.9)' : 'rgba(57,221,160,0.45)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 320);
  }
  g.strokeStyle = 'rgba(214,180,106,0.7)';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(20, 260 - seed * 20);
  g.bezierCurveTo(90, 120, 170, 300, 236, 80 + seed * 30);
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Draws text centred at (x, y) with extra space between the letters. */
function spaced(g: CanvasRenderingContext2D, text: string, x: number, y: number, gap: number, stroke = false) {
  const widths = [...text].map((ch) => g.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (text.length - 1);
  let cx = x - total / 2;
  const align = g.textAlign;
  g.textAlign = 'left';
  [...text].forEach((ch, i) => {
    if (stroke) g.strokeText(ch, cx, y);
    else g.fillText(ch, cx, y);
    cx += widths[i]! + gap;
  });
  g.textAlign = align;
}

const BRAND_FONT = '"Space Grotesk", Montserrat, Arial, sans-serif';

/** The sign's letters: champagne gold, with a fine dark edge (transparent around them). */
function signTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 2048;
  c.height = 384;
  const g = c.getContext('2d')!;
  g.font = '800 250px ' + BRAND_FONT;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  const grad = g.createLinearGradient(0, 70, 0, 314);
  grad.addColorStop(0, '#fff3cf');
  grad.addColorStop(0.45, '#e6c987');
  grad.addColorStop(0.55, '#d6b46a');
  grad.addColorStop(1, '#a8823a');
  g.fillStyle = grad;
  spaced(g, 'ECHOSTAKE', 1024, 200, 46);
  g.lineWidth = 3;
  g.strokeStyle = 'rgba(90,64,20,0.8)';
  spaced(g, 'ECHOSTAKE', 1024, 200, 46, true);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** The emerald backlight: the same letters, blurred into a glow (lit wall behind them). */
function haloTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.font = '800 125px ' + BRAND_FONT;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  g.fillStyle = 'rgba(57,221,160,0.9)';
  g.shadowColor = 'rgba(29,190,130,1)';
  for (const blur of [60, 34, 16]) {
    g.shadowBlur = blur;
    spaced(g, 'ECHOSTAKE', 512, 132, 23);
  }
  // A soft wash behind the whole word.
  g.shadowBlur = 0;
  const wash = g.createRadialGradient(512, 128, 20, 512, 128, 520);
  wash.addColorStop(0, 'rgba(29,190,130,0.16)');
  wash.addColorStop(1, 'rgba(29,190,130,0)');
  g.globalCompositeOperation = 'destination-over';
  g.fillStyle = wash;
  g.fillRect(0, 0, 1024, 256);
  return new THREE.CanvasTexture(c);
}

/** A small black plaque with a gold ES monogram, or a short engraved word. */
function plaqueTexture(text: string, wide = false): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = wide ? 512 : 256;
  c.height = wide ? 128 : 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#0b0d0c';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#d6b46a';
  g.lineWidth = wide ? 4 : 6;
  g.strokeRect(10, 10, c.width - 20, c.height - 20);
  const grad = g.createLinearGradient(0, 0, 0, c.height);
  grad.addColorStop(0, '#f3dfa6');
  grad.addColorStop(1, '#b8913f');
  g.fillStyle = grad;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '800 ' + (wide ? 54 : 120) + 'px ' + BRAND_FONT;
  spaced(g, text, c.width / 2, c.height / 2 + 4, wide ? 10 : 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** A soft round glow (collision sparks and the pocket flash). */
function glowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,246,220,0.55)');
  grad.addColorStop(1, 'rgba(255,240,200,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/** The dark, soft contact shadow right under a ball. */
function contactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,0.85)');
  grad.addColorStop(0.35, 'rgba(0,0,0,0.5)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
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
/** A short-lived effect: a collision glint or a pocket flash. */
interface Fx { obj: THREE.Mesh | THREE.Sprite; t0: number; dur: number; scale0: number; scale1: number; opacity: number }
const DROP_MS = 460;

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
  /** Which way the felt watermark currently reads (null: not drawn for an orientation yet). */
  private feltPortrait: boolean | null = null;
  private wallGroups: { g: THREE.Group; inside: (c: THREE.Vector3) => boolean }[] = [];
  private shadows = new Map<number, THREE.Mesh>();
  private shadowGeo = new THREE.PlaneGeometry(R * 3.4, R * 3.4);
  private shadowTex = contactShadowTexture();
  private glowTex = glowTexture();
  private fx: Fx[] = [];
  private key!: THREE.DirectionalLight;
  private lamps: THREE.PointLight[] = [];
  private keyBase = new THREE.Vector3(0.2, 3, 0.5);
  /** Light response: a brief brightening on strikes and a gently swinging lamp. */
  private kick = { t0: 0, amount: 0 };
  private sway = { t0: 0, amp: 0 };
  private shake = { t0: 0, amp: 0 };
  private view: CameraView = '3d';
  /** Where the camera is heading and where it is now (it glides between views). */
  private camGoal = { pos: new THREE.Vector3(), target: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) };
  private camCur = { pos: new THREE.Vector3(), target: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) };
  private camSnap = true;
  private shakeOff = new THREE.Vector3();
  private cine = 0;
  private lastFrame = performance.now();
  /** Called each frame of a shot with the balls' combined speed (m/s); 0 when they stop. */
  onRoll: ((speed: number) => void) | null = null;
  private lastFi = -1;
  private lastT = -1;
  /** Showcase (lobby preview): camera distance that fits the whole table in the frame. */
  private showDist = 2.9;
  private lowEnd: boolean;
  private raf = 0;
  private running = true;
  private mode: SceneMode;
  private drops: Drop[] = [];
  private start = performance.now();
  private look: Look;
  private playing: { frames: number[][]; order: number[]; t0: number; speed: number; events: SimEvent[]; next: number; onEvent?: (e: SimEvent) => void; done: () => void } | null = null;
  private lastPos = new Map<number, Vec>();
  /** Where the cue stick is drawn back to (0..1 of the power). */
  private cuePull = 0;
  private strikeAnim: { t0: number; from: number } | null = null;
  private aimDir: Vec | null = null;
  private portrait = false;

  constructor(private canvas: HTMLCanvasElement, look: Look, mode: SceneMode = 'play', view: CameraView = '3d') {
    this.mode = mode;
    this.view = view;
    this.look = look;
    const lowEnd = (navigator.hardwareConcurrency ?? 4) <= 4;
    this.lowEnd = lowEnd;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowEnd ? 1.5 : 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.9;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene.background = new THREE.Color('#050605');
    // Reflections on the balls and the lacquered rails, without any image files.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const env = studioEnvironment();
    this.scene.environment = pmrem.fromScene(env, 0.02).texture;
    this.scene.environmentIntensity = 0.9;
    env.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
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
    this.scene.add(new THREE.HemisphereLight('#f5f1e7', '#050605', 0.12));
    // The pool lamp: a warm overhead key light that casts the soft shadows...
    const key = new THREE.DirectionalLight('#fff4e0', 1.7);
    key.position.copy(this.keyBase);
    key.castShadow = true;
    const size = this.lowEnd ? 1024 : 2048;
    key.shadow.mapSize.set(size, size);
    key.shadow.camera.left = -1.6;
    key.shadow.camera.right = 1.6;
    key.shadow.camera.top = 1.0;
    key.shadow.camera.bottom = -1.0;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 5;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.002;
    key.shadow.radius = 5;
    this.key = key;
    this.scene.add(key);
    // ...and the three lamps in the bar above the table, for the highlights on the balls.
    this.lamps = [];
    for (const x of [-0.8, 0, 0.8]) {
      const p = new THREE.PointLight('#ffeccc', 0.5, 2.4, 2);
      p.position.set(x, 1.2, 0);
      this.lamps.push(p);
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
      hole.absarc(p.x, -p.y, (i === 1 || i === 4 ? 0.058 : 0.064) * BALL_SCALE, 0, Math.PI * 2, true);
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
    const feltMat = new THREE.MeshStandardMaterial({ map: clothTexture(cloth.colors.main, cloth.colors.accent, this.portrait), roughness: 0.95, metalness: 0, envMapIntensity: 0.35 });
    this.feltPortrait = this.portrait;
    this.felt = new THREE.Mesh(feltGeo, feltMat);
    this.felt.rotation.x = -Math.PI / 2;
    this.felt.receiveShadow = true;
    this.scene.add(this.felt);

    // Pocket holes: deep and black, with a leather liner and gold caps on the rail.
    const holeMat = new THREE.MeshBasicMaterial({ color: '#000000' });
    const liner = new THREE.MeshStandardMaterial({ color: '#050505', roughness: 0.95, envMapIntensity: 0.02 });
    const gold = new THREE.MeshStandardMaterial({ color: '#d6b46a', metalness: 1, roughness: 0.22, envMapIntensity: 1.7 });
    const outerX = HL + CUSHION + RAIL;
    const outerZ = HW + CUSHION + RAIL;
    POCKETS.forEach((p, i) => {
      const side = i === 1 || i === 4;
      const r = (side ? 0.058 : 0.064) * BALL_SCALE;
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.86, 0.09, 32, 1, true), holeMat);
      cup.material.side = THREE.DoubleSide;
      cup.position.set(p.x, -0.045, p.y);
      this.scene.add(cup);
      const bottom = new THREE.Mesh(new THREE.CircleGeometry(r * 0.86, 24), holeMat);
      bottom.rotation.x = -Math.PI / 2;
      bottom.position.set(p.x, -0.088, p.y);
      this.scene.add(bottom);
      // The rail is cut away over the pocket: a black opening (balls still draw over it).
      const open = new THREE.Mesh(new THREE.CircleGeometry(r + 0.004, 40), new THREE.MeshBasicMaterial({ color: '#000000', depthWrite: false }));
      open.rotation.x = -Math.PI / 2;
      open.position.set(p.x, RAIL_TOP + 0.0004, p.y);
      open.renderOrder = 1;
      this.scene.add(open);
      const lip = new THREE.Mesh(new THREE.TorusGeometry(r + 0.004, 0.007, 10, 40), liner);
      lip.rotation.x = Math.PI / 2;
      lip.position.set(p.x, RAIL_TOP - 0.006, p.y);
      this.scene.add(lip);
      // A polished gold cap around the outer side of the pocket, over the rail.
      const sx = Math.sign(p.x) || 0;
      const sz = Math.sign(p.y);
      const arc = side ? Math.PI : Math.PI * 1.5;
      const cap = new THREE.Mesh(new THREE.TorusGeometry(r + 0.022, 0.012, 12, 48, arc), gold);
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

    // The rails: deep black lacquer (clear-coated, so the lamps reflect in it).
    // Satin lacquer: seen from straight above, a mirror finish reflects the lamps and turns the black silver.
    const lacquer = new THREE.MeshPhysicalMaterial({ color: '#070808', roughness: 0.55, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.32, envMapIntensity: 0.35, specularIntensity: 0.4 });
    const railLong = lacquer;
    const railShort = lacquer;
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
    // A thin gold inlay line running round the rails.
    const inlay = (w: number, d: number, x: number, z: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, 0.0016, d), gold);
      m.position.set(x, RAIL_TOP + 0.0006, z);
      this.scene.add(m);
    };
    const iz = HW + CUSHION + RAIL * 0.72;
    const ix = HL + CUSHION + RAIL * 0.72;
    for (const sz of [-1, 1]) inlay(2 * ix + 0.004, 0.004, 0, sz * iz);
    for (const sx of [-1, 1]) inlay(0.004, 2 * iz, sx * ix, 0);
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

    // The apron under the rails, in the same black, with a gold stripe all round.
    const apronH = 0.2;
    const apron = new THREE.Mesh(new THREE.BoxGeometry(2 * outerX - 0.03, apronH, 2 * outerZ - 0.03), railLong);
    apron.position.set(0, RAIL_TOP - railH - apronH / 2, 0);
    apron.castShadow = true;
    this.scene.add(apron);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2 * outerX - 0.02, 0.012, 2 * outerZ - 0.02), gold);
    stripe.position.set(0, RAIL_TOP - railH - 0.045, 0);
    this.scene.add(stripe);
    // Two wide black pedestals with gold pillars and curved gold feet (seen in the showcase).
    const dark = new THREE.MeshPhysicalMaterial({ color: '#0d0f0e', roughness: 0.4, clearcoat: 0.8, clearcoatRoughness: 0.1, envMapIntensity: 0.9 });
    const legTop = RAIL_TOP - railH - apronH;
    const legH = 0.5;
    for (const sx of [-1, 1]) {
      const ped = new THREE.Mesh(new THREE.BoxGeometry(0.34, legH, 2 * outerZ - 0.36), dark);
      ped.position.set(sx * (outerX - 0.42), legTop - legH / 2, 0);
      ped.castShadow = true;
      this.scene.add(ped);
      for (const off of [-0.05, 0.05]) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.018, legH, 0.03), gold);
        pillar.position.set(sx * (outerX - 0.42) + off, legTop - legH / 2, outerZ - 0.18 + 0.001);
        this.scene.add(pillar);
        const pillar2 = pillar.clone();
        pillar2.position.z = -(outerZ - 0.18 + 0.001);
        this.scene.add(pillar2);
      }
      const foot = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.012, 8, 40, Math.PI * 0.5), gold);
      foot.rotation.set(0, Math.PI / 2, Math.PI * 0.75);
      foot.position.set(sx * (outerX - 0.42), legTop - legH + 0.02, 0);
      this.scene.add(foot);
    }
    this.buildRoom(legTop - legH);
  }

  /**
   * The lounge around the table: oak floor, a rug, four dark walls (walnut
   * slats and plaster) with warm LED coves, the illuminated ECHOSTAKE sign on
   * the wall behind the table (both orientations), branded plaques, art, a cue
   * rack, a sideboard, a lit doorway, pendant lamps and ceiling downlights.
   * Walls face inwards only, so a camera outside the room sees through them.
   */
  private buildRoom(floorY: number) {
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshStandardMaterial({ map: plankTexture(), roughness: 0.55, envMapIntensity: 0.5 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = floorY;
    floor.receiveShadow = true;
    this.scene.add(floor);
    const rug = new THREE.Mesh(new THREE.PlaneGeometry(3.9, 2.9), new THREE.MeshStandardMaterial({ map: rugTexture(), roughness: 1, envMapIntensity: 0.1 }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.y = floorY + 0.004;
    rug.receiveShadow = true;
    this.scene.add(rug);

    const H = 3.4;
    const WX = ROOM_X;
    const WZ = ROOM_Z;
    const add = (m: THREE.Object3D, x: number, y: number, z: number, parent: THREE.Object3D = this.scene) => {
      m.position.set(x, y, z);
      parent.add(m);
      return m;
    };
    // One group per wall (with its lights, shelves, furniture): hidden while the camera is
    // outside the room behind that wall, so nothing on it blocks the view.
    const nx = new THREE.Group();
    const px = new THREE.Group();
    const nz = new THREE.Group();
    const pz = new THREE.Group();
    this.scene.add(nx, px, nz, pz);
    this.wallGroups = [
      { g: nx, inside: (c) => c.x > -WX },
      { g: px, inside: (c) => c.x < WX },
      { g: nz, inside: (c) => c.z > -WZ },
      { g: pz, inside: (c) => c.z < WZ },
    ];
    const glow = (power: number, color = '#ffd49a') => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power) });
    const gold = new THREE.MeshStandardMaterial({ color: '#d6b46a', metalness: 1, roughness: 0.25, envMapIntensity: 1.5 });
    const lacquer = new THREE.MeshPhysicalMaterial({ color: '#0b0d0c', roughness: 0.4, clearcoat: 0.8, clearcoatRoughness: 0.15, envMapIntensity: 0.8 });
    const slatMat = (len: number) => {
      const t = slatTexture();
      t.repeat.set(len * 1.5, 3);
      return new THREE.MeshStandardMaterial({ map: t, roughness: 0.6, envMapIntensity: 0.4 });
    };
    const plasterMat = new THREE.MeshStandardMaterial({ color: '#1a1714', roughness: 0.95 });
    const wall = (w: number, mat: THREE.Material, x: number, z: number, rotY: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H), mat);
      m.rotation.y = rotY;
      add(m, x, floorY + H / 2, z);
    };
    wall(2 * WZ, slatMat(2 * WZ), -WX, 0, Math.PI / 2);
    wall(2 * WZ, slatMat(2 * WZ), WX, 0, -Math.PI / 2);
    wall(2 * WX, plasterMat, 0, -WZ, 0);
    wall(2 * WX, plasterMat, 0, WZ, Math.PI);
    const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(2 * WX, 2 * WZ), new THREE.MeshStandardMaterial({ color: '#0c0c0b', roughness: 1 }));
    ceiling.rotation.x = Math.PI / 2;
    add(ceiling, 0, floorY + H, 0);
    const spotGeo = new THREE.CircleGeometry(0.07, 20);
    const spotMat = glow(3, '#fff1d8');
    for (const x of [-1.7, -0.6, 0.6, 1.7]) {
      for (const z of [-1.25, 1.25]) {
        const d = new THREE.Mesh(spotGeo, spotMat);
        d.rotation.x = Math.PI / 2;
        add(d, x, floorY + H - 0.002, z);
      }
    }
    // Warm LED coves round all four walls, high up and along the skirting.
    for (const [y, p] of [[floorY + 1.3, 2.4], [floorY + 0.06, 1.2]] as const) {
      const m = glow(p);
      for (const sx of [-1, 1]) add(new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 2 * WZ), m), sx * (WX - 0.02), y, 0, sx < 0 ? nx : px);
      for (const sz of [-1, 1]) add(new THREE.Mesh(new THREE.BoxGeometry(2 * WX, 0.012, 0.012), m), 0, y, sz * (WZ - 0.02), sz < 0 ? nz : pz);
    }

    // ---- The ECHOSTAKE sign, on the wall behind the table in each orientation ----
    const letters = signTexture();
    const halo = haloTexture();
    const lettersFace = new THREE.MeshStandardMaterial({ map: letters, transparent: true, alphaTest: 0.35, metalness: 0.75, roughness: 0.28, emissive: '#e8c98a', emissiveMap: letters, emissiveIntensity: 0.7, envMapIntensity: 1.4 });
    const lettersEdge = new THREE.MeshStandardMaterial({ map: letters, transparent: true, alphaTest: 0.35, color: '#5b4520', metalness: 0.8, roughness: 0.4 });
    const haloMat = new THREE.MeshBasicMaterial({ map: halo, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.6 });
    const makeSign = (x: number, z: number, rotY: number, parent: THREE.Object3D) => {
      const g = new THREE.Group();
      // A black lacquered panel with a gold frame, mounted on the wall.
      const pw = SIGN_W + 0.34;
      const ph = SIGN_H + 0.2;
      const panel = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, 0.03), lacquer);
      panel.position.z = 0.015;
      panel.receiveShadow = true;
      g.add(panel);
      for (const [w, h, px, py] of [[pw + 0.02, 0.012, 0, ph / 2], [pw + 0.02, 0.012, 0, -ph / 2], [0.012, ph, -pw / 2, 0], [0.012, ph, pw / 2, 0]] as const) {
        const f = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.036), gold);
        f.position.set(px, py, 0.018);
        g.add(f);
      }
      // Emerald backlight glowing on the panel behind the letters.
      // Same letter layout as the gold face (halo canvas is 4:1), so the glow sits right behind each letter.
      const glowPlane = new THREE.Mesh(new THREE.PlaneGeometry(SIGN_W, SIGN_W / 4), haloMat);
      glowPlane.position.z = 0.031;
      g.add(glowPlane);
      // Gold letters standing off the panel: a darker back layer gives them depth.
      const lw = SIGN_W;
      const lh = (SIGN_W * 384) / 2048;
      const edge = new THREE.Mesh(new THREE.PlaneGeometry(lw, lh), lettersEdge);
      edge.position.set(0.002, -0.003, 0.046);
      g.add(edge);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(lw, lh), lettersFace);
      face.position.z = 0.052;
      face.castShadow = true;
      g.add(face);
      // A slim gold picture light above the sign.
      const bar = new THREE.Mesh(new THREE.BoxGeometry(SIGN_W * 0.7, 0.022, 0.05), gold);
      bar.position.set(0, ph / 2 + 0.08, 0.1);
      g.add(bar);
      const barGlow = new THREE.Mesh(new THREE.PlaneGeometry(SIGN_W * 0.68, 0.03), glow(3, '#fff0d0'));
      barGlow.rotation.x = Math.PI / 2;
      barGlow.position.set(0, ph / 2 + 0.068, 0.1);
      g.add(barGlow);
      for (const sx of [-1, 1]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.1), gold);
        arm.position.set(sx * SIGN_W * 0.28, ph / 2 + 0.08, 0.05);
        g.add(arm);
      }
      // Real light from the sign: emerald backlight spill and the warm picture light.
      if (!this.lowEnd) {
        const em = new THREE.PointLight('#2fd79a', 0.5, 1.6, 2);
        em.position.set(0, 0, 0.45);
        g.add(em);
        const warm = new THREE.PointLight('#ffe2b0', 0.8, 1.8, 2);
        warm.position.set(0, ph / 2 + 0.02, 0.35);
        g.add(warm);
      }
      g.rotation.y = rotY;
      add(g, x, floorY + SIGN_Y, z, parent);
    };
    makeSign(WX - 0.005, 0, -Math.PI / 2, px); // behind the table in portrait
    makeSign(0, -WZ + 0.005, 0, nz); // behind the table in landscape

    // Branded plaques: an ES monogram on the slat walls, an engraved plate on the furniture.
    const mono = new THREE.MeshStandardMaterial({ map: plaqueTexture('ES'), metalness: 0.3, roughness: 0.35, envMapIntensity: 1 });
    const plate = new THREE.MeshStandardMaterial({ map: plaqueTexture('ECHOSTAKE', true), metalness: 0.3, roughness: 0.35, envMapIntensity: 1 });
    const monoGeo = new THREE.BoxGeometry(0.17, 0.17, 0.012);
    for (const z of [-1.25, 1.25]) {
      const m = new THREE.Mesh(monoGeo, mono);
      m.rotation.y = -Math.PI / 2;
      add(m, WX - 0.008, floorY + SIGN_Y, z, px);
      const n = new THREE.Mesh(monoGeo, mono);
      n.rotation.y = Math.PI / 2;
      add(n, -WX + 0.008, floorY + 1.6, z * 0.8, nx);
    }

    // +x wall: a low black credenza with gold trim under the sign.
    add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.5, 2.0), lacquer), WX - 0.21, floorY + 0.25, 0, px).castShadow = true;
    add(new THREE.Mesh(new THREE.BoxGeometry(0.43, 0.012, 2.02), gold), WX - 0.21, floorY + 0.505, 0, px);
    const credPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.09), plate);
    credPlate.rotation.y = -Math.PI / 2;
    add(credPlate, WX - 0.425, floorY + 0.3, 0, px);

    // -z wall: a low console under the sign, a lit doorway and one framed artwork.
    add(new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.45, 0.34), lacquer), 0, floorY + 0.225, -WZ + 0.17, nz).castShadow = true;
    add(new THREE.Mesh(new THREE.BoxGeometry(1.82, 0.012, 0.35), gold), 0, floorY + 0.455, -WZ + 0.17, nz);
    add(new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.09), plate), 0, floorY + 0.25, -WZ + 0.342, nz);
    add(new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.2, 0.03), lacquer), 1.65, floorY + 1.1, -WZ + 0.015, nz);
    add(new THREE.Mesh(new THREE.PlaneGeometry(0.96, 2.1), glow(0.32, '#ffcf9a')), 1.65, floorY + 1.05, -WZ + 0.035, nz);
    add(new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.78, 0.03), gold), -1.7, floorY + 1.45, -WZ + 0.015, nz);
    add(new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.7), new THREE.MeshStandardMaterial({ map: artTexture(1), roughness: 0.8 })), -1.7, floorY + 1.45, -WZ + 0.032, nz);

    // +z wall: a gold cue rack with an ECHOSTAKE plate and six cues.
    add(new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.04, 0.06), gold), 0, floorY + 1.55, WZ - 0.04, pz);
    add(new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.04, 0.06), gold), 0, floorY + 0.35, WZ - 0.04, pz);
    const rackPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.09), plate);
    rackPlate.rotation.y = Math.PI;
    add(rackPlate, 0, floorY + 1.66, WZ - 0.01, pz);
    const cueWood = new THREE.MeshPhysicalMaterial({ color: '#d8b880', roughness: 0.35, clearcoat: 0.8 });
    const cueButt = new THREE.MeshPhysicalMaterial({ color: '#141414', roughness: 0.3, clearcoat: 1 });
    for (let i = 0; i < 6; i++) {
      const x = -0.45 + i * 0.18;
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.01, 0.95, 10), cueWood), x, floorY + 1.05, WZ - 0.06, pz);
      add(new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.015, 0.5, 10), cueButt), x, floorY + 0.33, WZ - 0.06, pz);
    }

    // -x wall: a black sideboard with gold trim and a small lamp.
    add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.72, 1.3), lacquer), -WX + 0.22, floorY + 0.36, 0.75, nx).castShadow = true;
    add(new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.012, 1.32), gold), -WX + 0.22, floorY + 0.725, 0.75, nx);
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.16, 24, 1, true), glow(1.1, '#ffd9a6')), -WX + 0.22, floorY + 1.02, 1.15, nx);
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.22, 8), gold), -WX + 0.22, floorY + 0.84, 1.15, nx);

    // Pendant globe lamps near the walls (never over the table, so they never block the view).
    const globe = new THREE.SphereGeometry(0.1, 20, 14);
    const globeMat = glow(2.2, '#ffe2b8');
    const cord = new THREE.CylinderGeometry(0.004, 0.004, 1.2, 6);
    for (const [x, z] of [[1.75, -1.25], [1.75, 1.25], [-1.6, -1.25], [-0.3, 1.3]] as const) {
      add(new THREE.Mesh(globe, globeMat), x, floorY + H - 1.3, z);
      add(new THREE.Mesh(cord, gold), x, floorY + H - 0.6, z);
    }
    // One soft wash for the walls away from the sign (the signs light their own walls).
    if (!this.lowEnd) {
      const p = new THREE.PointLight('#ffcf94', 0.8, 3.2, 2);
      p.position.set(-WX + 0.7, floorY + 1.7, 0.6);
      this.scene.add(p);
    } else this.scene.add(new THREE.AmbientLight('#ffe9c8', 0.12));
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
        const mat = new THREE.MeshPhysicalMaterial({ map: ballTexture(b.n, this.look.balls), roughness: 0.1, clearcoat: 1, clearcoatRoughness: 0.03, metalness: 0, envMapIntensity: 1.5 });
        m = new THREE.Mesh(this.ballGeo, mat);
        m.castShadow = true;
        m.renderOrder = 2;
        // A random starting turn so the numbers aren't all facing up.
        m.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
        this.balls.set(b.n, m);
        this.scene.add(m);
        const sh = new THREE.Mesh(this.shadowGeo, new THREE.MeshBasicMaterial({ map: this.shadowTex, transparent: true, depthWrite: false, opacity: 0.6 }));
        sh.rotation.x = -Math.PI / 2;
        sh.renderOrder = 1;
        this.shadows.set(b.n, sh);
        this.scene.add(sh);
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
    this.shadows.clear();
    this.wallGroups = [];
    this.fx = [];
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
  play(frames: number[][], order: number[], events: SimEvent[], power: number, done: () => void, onEvent?: (e: SimEvent) => void, speed = 1) {
    this.strikeAnim = { t0: performance.now(), from: 0.012 + power * 0.16 };
    this.kick = { t0: performance.now() + 90, amount: 0.06 + power * 0.14 };
    if (power > 0.55) this.sway = { t0: performance.now() + 90, amp: (power - 0.45) * 0.12 };
    const startAt = performance.now() + 95;
    setTimeout(() => {
      this.strikeAnim = null;
      this.cue.visible = false;
      for (const l of [this.aimLine, this.objLine, this.cueLine]) l.visible = false;
      this.ghost.visible = false;
      this.handRing.visible = false;
      this.kitchenZone.visible = false;
    }, 140);
    this.playing = { frames, order, t0: startAt, speed, events: [...events].sort((a, b) => a.t - b.t), next: 0, onEvent, done };
  }
  get busy() {
    return !!this.playing;
  }
  /** Jump to the end of the shot now (e.g. when the app was in the background). */
  finishNow() {
    if (!this.playing) return;
    const p = this.playing;
    this.lastFi = -1;
    this.lastT = -1;
    this.onRoll?.(0);
    this.applyFrame(p.frames[p.frames.length - 1]!, p.order, false);
    this.playing = null;
    p.done();
  }

  /**
   * Shows the balls at a moment of the shot: positions blended between the two
   * recorded frames around it (smooth at any screen refresh rate), and each ball
   * turned by its real spin - so a stunned cue ball visibly skids, a drawn one
   * spins backwards while still moving forwards, and rolling balls roll true.
   */
  private applyFrame(f: number[], order: number[], rollAndDrop: boolean, next?: number[], frac = 0, dt = 0) {
    const axis = new THREE.Vector3();
    order.forEach((n, i) => {
      const m = this.balls.get(n);
      if (!m) return;
      const o = i * FS;
      const on = f[o + 2] === 1;
      const blend = next && next[o + 2] === 1 && on ? frac : 0;
      const x = f[o]! + (blend ? (next![o]! - f[o]!) * blend : 0);
      const y = f[o + 1]! + (blend ? (next![o + 1]! - f[o + 1]!) * blend : 0);
      if (rollAndDrop && on && dt > 0) {
        // Physics spin (about the table's x and y) to 3D: (-wx, 0, -wy).
        const wxp = f[o + 3]! + (blend ? (next![o + 3]! - f[o + 3]!) * blend : 0);
        const wyp = f[o + 4]! + (blend ? (next![o + 4]! - f[o + 4]!) * blend : 0);
        const w = Math.sqrt(wxp * wxp + wyp * wyp);
        if (w > 1e-4) m.rotateOnWorldAxis(axis.set(-wxp / w, 0, -wyp / w), w * dt);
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
          this.drops.push({ mesh: m, from: m.position.clone(), to: new THREE.Vector3(best.x, -0.07, best.y), t0: performance.now() });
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
    this.camera.updateProjectionMatrix();
    const portrait = h > w * 1.05;
    // Turning the phone: jump to the new framing rather than swinging through the room.
    if (portrait !== this.portrait) this.camSnap = true;
    this.portrait = portrait;
    if (this.feltPortrait !== null && this.feltPortrait !== portrait) this.redrawFelt();
    this.fitCamera();
  }

  /** The lobby preview's camera: a low three-quarter view at angle `a` round the table. */
  private placeShowcase(cam: THREE.PerspectiveCamera, a: number, d: number) {
    const el = 0.34; // about 19° above the floor line
    cam.position.set(Math.cos(a) * Math.cos(el) * d, SHOW_TARGET_Y + Math.sin(el) * d, Math.sin(a) * Math.cos(el) * d);
    cam.lookAt(0, SHOW_TARGET_Y, 0);
  }

  /**
   * Fits the preview to its frame: the closest distance at which the whole table
   * (rails down to the feet) stays inside the frame all through the slow sway.
   */
  private fitShowcase() {
    const V = THREE.Vector3;
    const ox = HL + CUSHION + RAIL;
    const oz = HW + CUSHION + RAIL;
    const pts: THREE.Vector3[] = [];
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        pts.push(new V(sx * ox, RAIL_TOP + 0.01, sz * oz), new V(sx * ox, RAIL_TOP - 0.3, sz * oz));
        pts.push(new V(sx * (ox - 0.1), FLOOR_Y, sz * (oz - 0.12)));
      }
    }
    const probe = this.camera.clone();
    const fits = (d: number) => {
      for (const a of [0.31, 0.66, 1.01]) {
        this.placeShowcase(probe, a, d);
        probe.updateMatrixWorld();
        for (const p of pts) {
          const q = p.clone().project(probe);
          if (Math.abs(q.x) > 0.92 || Math.abs(q.y) > 0.88) return false;
        }
      }
      return true;
    };
    let lo = 1;
    let hi = 14;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    this.showDist = hi;
    this.placeShowcase(this.camera, 0.66, hi);
  }

  /** Redraws the cloth so the watermark reads upright after the screen turns. */
  private redrawFelt() {
    const cloth = itemById(this.look.cloth) ?? itemById('cloth-emerald')!;
    const mat = this.felt.material as THREE.MeshStandardMaterial;
    mat.map?.dispose();
    mat.map = clothTexture(cloth.colors.main, cloth.colors.accent, this.portrait);
    mat.needsUpdate = true;
    this.feltPortrait = this.portrait;
  }

  /** Switches the gameplay camera; the camera glides to the new view. */
  setView(view: CameraView) {
    if (view === this.view) return;
    this.view = view;
    this.fitCamera();
  }
  get cameraView() {
    return this.view;
  }

  private fitCamera() {
    const V = THREE.Vector3;
    if (this.mode === 'showcase') {
      this.fitShowcase();
      return;
    }
    const fov = (this.camera.fov * Math.PI) / 180;
    const t = Math.tan(fov / 2);
    if (this.view === 'top') {
      // Long side of the table along the screen's long side; a slight tilt for depth.
      const along = 2 * (HL + CUSHION) + 0.12;
      const across = 2 * (HW + CUSHION) + 0.12;
      const [vert, horiz] = this.portrait ? [along, across] : [across, along];
      const d = Math.max(vert / 2 / t, horiz / 2 / (t * this.camera.aspect)) * 1.02;
      if (this.portrait) this.setGoal(new V(-d * 0.1, d, 0), new V(), new V(1, 0, 0));
      else this.setGoal(new V(0, d, d * 0.1), new V(), new V(0, 0, -1));
      return;
    }
    // 3D: about 55° above the cloth, from behind the head of the table (portrait)
    // or its long side (landscape). Cinematic: lower, about 34°.
    const el = ((this.view === '3d' ? 55 : 34) * Math.PI) / 180;
    const back = this.portrait ? new V(-1, 0, 0) : new V(0, 0, 1);
    const fwd = back.clone().negate();
    const dir = back.clone().multiplyScalar(Math.cos(el)).add(new V(0, Math.sin(el), 0));
    // The whole table must fit: its rail corners and the bottom of the apron.
    const ox = HL + CUSHION + RAIL;
    const oz = HW + CUSHION + RAIL;
    const pts: THREE.Vector3[] = [];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) pts.push(new V(sx * ox, RAIL_TOP, sz * oz), new V(sx * ox, RAIL_TOP - 0.3, sz * oz));
    // The ECHOSTAKE sign on the wall behind the table must show too.
    const signTop = FLOOR_Y + SIGN_Y + SIGN_H / 2 + 0.03;
    const sign = this.portrait
      ? [new V(ROOM_X, signTop, -SIGN_W / 2), new V(ROOM_X, signTop, SIGN_W / 2)]
      : [new V(-SIGN_W / 2, signTop, -ROOM_Z), new V(SIGN_W / 2, signTop, -ROOM_Z)];
    // Leave room at the top of the screen for the room behind the table.
    const top = this.view === '3d' ? (this.portrait ? 0.72 : 0.6) : 0.62;
    const bottom = -0.94;
    const side = 0.95;
    const roof = 0.96;
    const probe = this.camera.clone();
    probe.up.set(0, 1, 0);
    const target = new V();
    const box = (d: number) => {
      probe.position.copy(target).addScaledVector(dir, d);
      probe.lookAt(target);
      probe.updateMatrixWorld();
      let ymin = Infinity;
      let ymax = -Infinity;
      let xmax = 0;
      let sy = -Infinity;
      for (const p of pts) {
        const q = p.clone().project(probe);
        ymin = Math.min(ymin, q.y);
        ymax = Math.max(ymax, q.y);
        xmax = Math.max(xmax, Math.abs(q.x));
      }
      for (const p of sign) {
        const q = p.clone().project(probe);
        sy = Math.max(sy, q.y);
        xmax = Math.max(xmax, Math.abs(q.x));
      }
      return { ymin, ymax, xmax, sy };
    };
    let d = 3;
    for (let iter = 0; iter < 5; iter++) {
      let lo = 0.6;
      let hi = 16;
      for (let i = 0; i < 26; i++) {
        const mid = (lo + hi) / 2;
        const b = box(mid);
        if (b.xmax <= side && b.ymax - b.ymin <= top - bottom && b.sy - b.ymin <= roof - bottom) hi = mid;
        else lo = mid;
      }
      d = hi;
      const b = box(d);
      // Sit the table low on the screen: any spare height goes to the room above it.
      const off = b.ymin - bottom;
      target.addScaledVector(fwd, (off * d * t) / Math.sin(el));
    }
    this.setGoal(target.clone().addScaledVector(dir, d), target, new V(0, 1, 0));
  }

  private setGoal(pos: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3) {
    this.camGoal.pos.copy(pos);
    this.camGoal.target.copy(target);
    this.camGoal.up.copy(up);
  }

  /** Glides the camera towards its goal; in cinematic view it drifts a little while balls run. */
  private updateCamera(now: number, dt: number) {
    const k = this.camSnap ? 1 : 1 - Math.exp(-dt / 170);
    this.camSnap = false;
    let gp = this.camGoal.pos;
    if (this.view === 'cinematic') {
      this.cine += ((this.playing ? 1 : 0) - this.cine) * (1 - Math.exp(-dt / 700));
      if (this.cine > 0.002) {
        const off = gp.clone().sub(this.camGoal.target);
        off.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.05 * this.cine * Math.sin(now / 1900));
        off.multiplyScalar(1 - 0.035 * this.cine);
        gp = off.add(this.camGoal.target);
      }
    } else this.cine = 0;
    this.camCur.pos.lerp(gp, k);
    this.camCur.target.lerp(this.camGoal.target, k);
    this.camCur.up.lerp(this.camGoal.up, k).normalize();
    this.camera.position.copy(this.camCur.pos).add(this.shakeOff);
    this.camera.up.copy(this.camCur.up);
    this.camera.lookAt(this.camCur.target);
  }

  // ---------- effects ----------

  /** Sparks on hard collisions, a flash at the pocket, a tiny camera shake on a big break. */
  private effect(e: SimEvent, now: number) {
    if ((e.kind === 'ball' || e.kind === 'cue') && e.m !== undefined && e.speed > 0.6) {
      const a = this.balls.get(e.n);
      const b = this.balls.get(e.m);
      if (!a || !b) return;
      const k = Math.min(1, e.speed / 4);
      const spark = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: '#fff6e0', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.35 + k * 0.5 }));
      spark.position.set((a.position.x + b.position.x) / 2, R * 1.05, (a.position.z + b.position.z) / 2);
      spark.renderOrder = 7;
      this.scene.add(spark);
      this.fx.push({ obj: spark, t0: now, dur: 150 + k * 120, scale0: R * 1.2, scale1: R * (2.2 + k * 2.6), opacity: 0.35 + k * 0.5 });
      if (e.speed > 3.2 && this.mode === 'play') this.shake = { t0: now, amp: Math.min(0.006, (e.speed - 3) * 0.0016) };
      if (e.speed > 2) this.kick = { t0: now, amount: Math.max(this.currentKick(now), Math.min(0.08, e.speed * 0.012)) };
    } else if (e.kind === 'pocket' && e.m !== undefined) {
      const p = POCKETS[e.m];
      if (!p) return;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.068, 48), new THREE.MeshBasicMaterial({ color: BRAND.gold, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.9, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(p.x, 0.003, p.y);
      ring.renderOrder = 7;
      this.scene.add(ring);
      this.fx.push({ obj: ring, t0: now + DROP_MS * 0.4, dur: 520, scale0: 0.9, scale1: 1.7, opacity: 0.85 });
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: BRAND.mint, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.5 }));
      glow.position.set(p.x, 0.01, p.y);
      glow.renderOrder = 7;
      this.scene.add(glow);
      this.fx.push({ obj: glow, t0: now + DROP_MS * 0.4, dur: 420, scale0: 0.08, scale1: 0.22, opacity: 0.5 });
    }
  }

  private updateFx(now: number) {
    if (!this.fx.length) return;
    this.fx = this.fx.filter((f) => {
      const k = (now - f.t0) / f.dur;
      const mat = f.obj.material as THREE.Material & { opacity: number };
      if (k < 0) {
        f.obj.visible = false;
        return true;
      }
      if (k >= 1) {
        this.scene.remove(f.obj);
        if (f.obj instanceof THREE.Mesh) f.obj.geometry.dispose();
        mat.dispose();
        return false;
      }
      f.obj.visible = true;
      const e = 1 - (1 - k) ** 2;
      const sc = f.scale0 + (f.scale1 - f.scale0) * e;
      f.obj.scale.set(sc, sc, sc);
      mat.opacity = f.opacity * (1 - k) * (1 - k);
      return true;
    });
  }

  /** Each ball's soft contact shadow follows it, fading as it drops into a pocket. */
  private updateShadows() {
    for (const [n, sh] of this.shadows) {
      const b = this.balls.get(n);
      if (!b || !b.visible) {
        sh.visible = false;
        continue;
      }
      const lift = Math.max(0, Math.min(1, b.position.y / R));
      sh.visible = lift > 0.05;
      sh.position.set(b.position.x, 0.0009, b.position.z);
      (sh.material as THREE.MeshBasicMaterial).opacity = 0.6 * lift;
    }
  }

  private currentKick(now: number) {
    const dt = now - this.kick.t0;
    return dt < 0 ? 0 : this.kick.amount * Math.exp(-dt / 260);
  }

  /** The lamp brightens a touch on the strike and swings gently after a hard shot. */
  private updateLight(now: number) {
    if (!this.key) return;
    const k = this.currentKick(now);
    this.key.intensity = 1.7 * (1 + k);
    for (const l of this.lamps) l.intensity = 0.5 * (1 + k * 1.5);
    const st = (now - this.sway.t0) / 1000;
    const sway = st > 0 && this.sway.amp > 0 ? this.sway.amp * Math.exp(-st / 1.6) * Math.sin(st * 3.2) : 0;
    this.key.position.set(this.keyBase.x + sway, this.keyBase.y, this.keyBase.z + sway * 0.4);
    for (const [i, l] of this.lamps.entries()) l.position.x = (i - 1) * 0.8 + sway * 0.4;
    const dt = now - this.shake.t0;
    if (this.mode === 'play' && dt >= 0 && dt < 260 && this.shake.amp > 0) {
      const d = this.shake.amp * (1 - dt / 260);
      this.shakeOff.set(Math.sin(dt * 0.21) * d, 0, Math.cos(dt * 0.17) * d);
    } else this.shakeOff.set(0, 0, 0);
  }

  /** Left/right position of a ball on screen (-1..1), for stereo sound. */
  panOf(n: number): number {
    const m = this.balls.get(n);
    if (!m) return 0;
    const q = m.position.clone().project(this.camera);
    return Math.max(-1, Math.min(1, q.x)) * 0.7;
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
    const frameDt = Math.min(100, now - this.lastFrame);
    this.lastFrame = now;
    if (this.mode === 'showcase') {
      // A slow, gentle sway around the three-quarter view (not a full spin).
      const a = 0.66 + Math.sin((now - this.start) / 7000) * 0.35;
      this.placeShowcase(this.camera, a, this.showDist);
    }
    if (this.playing) {
      const p = this.playing;
      const t = ((now - p.t0) / 1000) * p.speed;
      if (t >= 0) {
        const ft = t * 60;
        const fi = Math.min(p.frames.length - 1, Math.floor(ft));
        const nxt = fi + 1 < p.frames.length ? p.frames[fi + 1] : undefined;
        // Real (shot) time since the last drawn moment, for turning the balls by their spin.
        const simDt = this.lastT < 0 ? 0 : Math.max(0, Math.min(0.1, t - this.lastT));
        this.lastT = t;
        this.applyFrame(p.frames[fi]!, p.order, true, nxt, ft - fi, simDt);
        if (this.onRoll && fi !== this.lastFi && fi > 0) {
          const a = p.frames[fi]!;
          const b = p.frames[fi - 1]!;
          let v = 0;
          for (let i = 0; i < p.order.length; i++) {
            if (a[i * FS + 2] !== 1) continue;
            const dx = a[i * FS]! - b[i * FS]!;
            const dy = a[i * FS + 1]! - b[i * FS + 1]!;
            v += Math.sqrt(dx * dx + dy * dy) * 60;
          }
          this.onRoll(v * p.speed);
        }
        this.lastFi = fi;
        while (p.next < p.events.length && p.events[p.next]!.t <= t) {
          const e = p.events[p.next++]!;
          this.effect(e, now);
          p.onEvent?.(e);
        }
        if (fi >= p.frames.length - 1) {
          this.playing = null;
          this.lastFi = -1;
          this.lastT = -1;
          this.onRoll?.(0);
          p.done();
        }
      }
    }
    if (this.strikeAnim) this.placeCue();
    // Pocket drops.
    this.drops = this.drops.filter((d) => {
      const k = Math.min(1, (now - d.t0) / DROP_MS);
      const slide = Math.min(1, k / 0.55);
      const ease = 1 - (1 - slide) ** 3; // eases out over the pocket lip
      const sink = Math.max(0, (k - 0.3) / 0.7);
      d.mesh.position.set(d.from.x + (d.to.x - d.from.x) * ease, d.from.y + (d.to.y - d.from.y) * sink * sink, d.from.z + (d.to.z - d.from.z) * ease);
      d.mesh.rotateX(0.05 * (1 - k));
      d.mesh.scale.setScalar(1 - sink * 0.12);
      if (k >= 1) {
        d.mesh.visible = false;
        return false;
      }
      return true;
    });
    this.updateShadows();
    this.updateFx(now);
    this.updateLight(now);
    if (this.mode === 'play') this.updateCamera(now, frameDt);
    // A gentle pulse on the ball-in-hand ring.
    if (this.handRing.visible) (this.handRing.material as THREE.MeshBasicMaterial).opacity = 0.55 + Math.sin(now / 240) * 0.3;
    for (const w of this.wallGroups) w.g.visible = w.inside(this.camera.position);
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
