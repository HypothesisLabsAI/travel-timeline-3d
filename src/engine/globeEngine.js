import * as THREE from 'three';
import {
  STAGE_W,
  STAGE_H,
  GLOBE_R,
  TUBE_R_GROUND,
  TUBE_R_FLIGHT,
  MONTHS_SHORT,
  MONTHS_FULL,
  MODE_LABELS,
  MODE_STYLE_ID,
  LINE_STYLE_TO_ID,
  MONUMENT_NAMES,
  ASPECT_RATIO_MAP,
  convertDistance,
} from '../core/constants.js';

export function getExportFormatInfo() {
  const supported =
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';
  if (!supported) {
    return { supported: false, mimeType: '', ext: 'webm', label: 'Unsupported', isWebmOnly: true };
  }
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const isMp4 = mimeType.includes('mp4');
  return {
    supported: true,
    mimeType,
    ext: isMp4 ? 'mp4' : 'webm',
    label: isMp4 ? 'MP4 (H.264)' : mimeType.includes('vp9') ? 'WebM (VP9)' : 'WebM',
    isWebmOnly: !isMp4,
  };
}
import { haversineKm } from '../core/geoMath.js';
import {
  llToUnit,
  llToVec,
  slerpUnit,
  orientOnSphere,
  placeUprightOnGlobe,
} from './sphereMath.js';
import { computePlanStats } from '../core/schema.js';
import {
  createStars,
  createAtmosphere,
  createClouds,
  createGroundContactGlow,
  buildBigCar,
  buildBigBus,
  buildBigTrain,
  buildBigPlane,
  buildPlaneShadow,
  buildMonument,
} from './models.js';

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const lerp = (a, b, u) => a + (b - a) * u;
const easeInOutSine = (u) => -(Math.cos(Math.PI * clamp01(u)) - 1) * 0.5;
const easeOutCubic = (u) => 1 - Math.pow(1 - clamp01(u), 3);
const easeOutBack = (u) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(clamp01(u) - 1, 3) + c1 * Math.pow(clamp01(u) - 1, 2);
};

function legWeight(distKm) {
  const base = Math.max(0.5, Math.min(2.4, Math.pow(Math.max(1, distKm) / 260, 0.46)));
  if (distKm > 2500) return 2.35;
  if (distKm < 35) return 0.6;
  return base;
}

function disposeMaterial(mat, disposed = new Set()) {
  if (!mat || disposed.has(mat)) return;
  disposed.add(mat);
  for (const prop of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap']) {
    const tex = mat[prop];
    if (tex && !disposed.has(tex) && typeof tex.dispose === 'function') {
      disposed.add(tex);
      tex.dispose();
    }
  }
  if (mat.uniforms) {
    for (const key of Object.keys(mat.uniforms)) {
      const val = mat.uniforms[key]?.value;
      if (val && val.isTexture && !disposed.has(val) && typeof val.dispose === 'function') {
        disposed.add(val);
        val.dispose();
      }
    }
  }
  if (typeof mat.dispose === 'function') {
    mat.dispose();
  }
}

function disposeObject3D(root, disposed = new Set()) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.geometry && !disposed.has(obj.geometry) && typeof obj.geometry.dispose === 'function') {
      disposed.add(obj.geometry);
      obj.geometry.dispose();
    }
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach((m) => disposeMaterial(m, disposed));
      } else {
        disposeMaterial(obj.material, disposed);
      }
    }
  });
}

function disposeGroup(group) {
  if (!group) return;
  disposeObject3D(group);
  group.clear();
}

function resolveLineStyleId(plan, trip, tripIdx, mode) {
  if (trip.lineStyle && Object.hasOwn(LINE_STYLE_TO_ID, trip.lineStyle)) {
    return LINE_STYLE_TO_ID[trip.lineStyle];
  }
  const globalMode = plan.lineStyleMode || 'by_mode';
  if (globalMode === 'solid') return 0;
  if (globalMode === 'dotted') return 1;
  if (globalMode === 'rail') return 2;
  if (globalMode === 'dashed') return 3;
  if (globalMode === 'by_trip') return [0, 3, 2, 1][tripIdx % 4];
  return MODE_STYLE_ID[mode] ?? 0;
}

function createRouteShaderMaterial(hexColor, styleId, curveLen) {
  const repeats = Math.max(4.0, Math.min(260.0, curveLen * (styleId === 1 ? 5.2 : styleId === 2 ? 7.5 : 4.2)));
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(hexColor) },
      uProgress: { value: 0.0 },
      uStyle: { value: styleId },
      uRepeats: { value: repeats },
      uTime: { value: 0.0 },
      uOpacity: { value: 1.0 },
      uComet: { value: 1.0 },
      uPulse: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uProgress;
      uniform float uStyle;
      uniform float uRepeats;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uComet;
      uniform float uPulse;
      varying vec2 vUv;

      void main() {
        if (vUv.x > uProgress || uProgress <= 0.001) discard;

        float distFromHead = max(0.0, uProgress - vUv.x);
        float comet = exp(-distFromHead / 0.095) * uComet;
        float tailMask = 1.0;

        if (uStyle > 0.5 && uStyle < 1.5) {
          float phase = fract(vUv.x * uRepeats - uTime * 1.15);
          float dotMask = smoothstep(0.06, 0.20, phase) * (1.0 - smoothstep(0.56, 0.72, phase));
          tailMask = max(dotMask, smoothstep(0.035, 0.0, distFromHead) * uComet);
        } else if (uStyle > 1.5 && uStyle < 2.5) {
          float phase = fract(vUv.x * uRepeats);
          float tick = smoothstep(0.04, 0.14, phase) * (1.0 - smoothstep(0.46, 0.58, phase));
          tailMask = max(tick, 0.26);
        } else if (uStyle > 2.5) {
          float phase = fract(vUv.x * uRepeats);
          float dash = smoothstep(0.02, 0.08, phase) * (1.0 - smoothstep(0.66, 0.74, phase));
          tailMask = max(dash, smoothstep(0.03, 0.0, distFromHead) * uComet);
        }

        float alpha = tailMask * uOpacity;
        if (alpha < 0.03) discard;

        float whiteMix = clamp(0.40 + comet * 0.62 + uPulse * 0.45, 0.0, 1.0);
        vec3 col = mix(uColor, vec3(1.0), whiteMix);
        col *= (1.05 + comet * 0.55 + uPulse * 0.65);

        gl_FragColor = vec4(col, clamp(alpha + uPulse * 0.35 + comet * 0.28, 0.0, 1.0));
      }
    `,
    transparent: true,
    depthWrite: false,
  });
}

function createGlowHaloMaterial(hexColor) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(hexColor) },
      uProgress: { value: 0.0 },
      uOpacity: { value: 0.2 },
      uPulse: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uProgress;
      uniform float uOpacity;
      uniform float uPulse;
      varying vec2 vUv;
      void main() {
        if (vUv.x > uProgress || uProgress <= 0.001) discard;
        float distFromHead = max(0.0, uProgress - vUv.x);
        float tip = exp(-distFromHead / 0.12) * 0.22;
        float a = clamp(uOpacity + tip + uPulse * 0.34, 0.0, 0.65);
        gl_FragColor = vec4(uColor * (1.1 + uPulse * 0.6), a);
      }
    `,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
}

export class GlobeReelEngine {
  constructor(hudCanvas, { onTimeUpdate, onStateChange } = {}) {
    this.hudCanvas = hudCanvas;
    this.stageW = STAGE_W;
    this.stageH = STAGE_H;
    this.aspectRatio = '9:16';
    this.hudCanvas.width = this.stageW;
    this.hudCanvas.height = this.stageH;
    this.ctx = hudCanvas.getContext('2d');

    this.glCanvas = document.createElement('canvas');
    this.glCanvas.width = STAGE_W;
    this.glCanvas.height = STAGE_H;

    this.onTimeUpdate = onTimeUpdate || (() => {});
    this.onStateChange = onStateChange || (() => {});

    this.ready = false;
    this.playing = false;
    this.exporting = false;
    this.currentTime = 0;
    this.duration = 24.0;
    this.introDur = 2.2;
    this.outroDur = 3.0;
    this.rafId = null;
    this.lastFrameTs = 0;
    this.exportCancel = false;

    this.plan = null;
    this.stats = { totalKm: 0, totalLegs: 0, totalPlaces: 0, totalTrips: 0, totalCountries: 1, totalModes: 0 };
    this.legs = [];
    this.tripOrder = [];
    this.tripById = new Map();
    this.camSamples = [];
    this.nodeMap = new Map();
    this.monumentMap = new Map();
    this.visitedTimes = new Map();
    this.arrivalEvents = new Map();
    this.monthColors = new Map();
    this.monthTripColors = new Map();
    this.tripRanges = new Map();
    this.pulseRings = [];
    this.shockwaves = [];
    this.homeStop = { lat: 51.5072, lon: -0.1276, label: 'London', country: 'GB' };

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#02050c');
    this.camera = new THREE.PerspectiveCamera(42, STAGE_W / STAGE_H, 0.15, 700);
    this.sunDir = llToUnit(40, 22);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.glCanvas,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(STAGE_W, STAGE_H, false);
    this.renderer.setPixelRatio(1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Lighting
    const sunLight = new THREE.DirectionalLight('#fff8eb', 2.05);
    sunLight.position.copy(this.sunDir.clone().multiplyScalar(220));
    this.scene.add(sunLight);
    this.scene.add(new THREE.AmbientLight('#8fb8e6', 0.94));
    this.scene.add(new THREE.HemisphereLight('#e0f2fe', '#0b182e', 0.72));
    const rimLight = new THREE.DirectionalLight('#38bdf8', 0.58);
    rimLight.position.set(-140, 80, -140);
    this.scene.add(rimLight);

    // Persistent space & atmosphere layers
    this.starsMesh = createStars();
    this.scene.add(this.starsMesh);
    this.atmoMesh = createAtmosphere(GLOBE_R);
    this.scene.add(this.atmoMesh);
    this.cloudMesh = createClouds(GLOBE_R);
    this.scene.add(this.cloudMesh);

    // Reusable 3D vehicles
    this.bigCar = buildBigCar();
    this.bigCar.visible = false;
    this.scene.add(this.bigCar);

    this.bigBus = buildBigBus();
    this.bigBus.visible = false;
    this.scene.add(this.bigBus);

    this.bigTrain = buildBigTrain();
    this.bigTrain.visible = false;
    this.scene.add(this.bigTrain);

    this.groundGlow = createGroundContactGlow();
    this.groundGlow.visible = false;
    this.scene.add(this.groundGlow);

    this.bigPlane = buildBigPlane();
    this.bigPlane.visible = false;
    this.scene.add(this.bigPlane);

    this.planeShadow = buildPlaneShadow();
    this.planeShadow.visible = false;
    this.scene.add(this.planeShadow);

    // Persistent globe & border layers populated in init()
    this.earthMesh = null;
    this.earthMat = null;
    this.dayTex = null;
    this.nightTex = null;
    this.borderGroup = new THREE.Group();
    this.scene.add(this.borderGroup);
    this.borderMat = null;

    // Dynamic group cleared on every plan update
    this.dynamicGroup = new THREE.Group();
    this.scene.add(this.dynamicGroup);

    // Lifecycle & WebGL context loss handling
    this._disposed = false;
    this._contextLost = false;
    this._onContextLost = (e) => {
      e.preventDefault();
      this._contextLost = true;
      this.pause();
      if (this.exporting) {
        this.exportCancel = true;
      }
      this.onStateChange({ playing: false, exporting: this.exporting, contextLost: true });
    };
    this._onContextRestored = () => {
      this._contextLost = false;
      this.onStateChange({ playing: false, exporting: this.exporting, contextLost: false });
      if (this.ready && this.plan && !this._disposed) {
        this.renderAt(this.currentTime);
      }
    };
    this.glCanvas.addEventListener('webglcontextlost', this._onContextLost, false);
    this.glCanvas.addEventListener('webglcontextrestored', this._onContextRestored, false);
  }

  async init(initialPlan) {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
    if (this._disposed) return;

    const [bordersRes, dayTex, nightTex, topoImg] = await Promise.all([
      fetch('/data/borders_slim.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      new THREE.TextureLoader().loadAsync('/globe/earth_blue.jpg'),
      new THREE.TextureLoader().loadAsync('/globe/earth_night.jpg'),
      new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = '/globe/earth_topo.png';
      }),
    ]);

    if (this._disposed) {
      dayTex.dispose();
      nightTex.dispose();
      return;
    }

    dayTex.colorSpace = THREE.SRGBColorSpace;
    nightTex.colorSpace = THREE.SRGBColorSpace;
    dayTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.dayTex = dayTex;
    this.nightTex = nightTex;

    // Terrain displacement mesh from earth_topo.png
    const tc = document.createElement('canvas');
    tc.width = topoImg.width;
    tc.height = topoImg.height;
    const tx = tc.getContext('2d');
    const hasTopo = tc.width > 0 && tc.height > 0 && Boolean(tx);
    let tpx = null;
    if (hasTopo) {
      tx.drawImage(topoImg, 0, 0);
      tpx = tx.getImageData(0, 0, tc.width, tc.height).data;
    }

    const sGeo = new THREE.SphereGeometry(GLOBE_R, 180, 96);
    if (tpx) {
      const sPos = sGeo.attributes.position;
      const sUv = sGeo.attributes.uv;
      for (let i = 0; i < sPos.count; i++) {
        const u = sUv.getX(i);
        const v = 1.0 - sUv.getY(i);
        const ix = Math.max(0, Math.min(tc.width - 1, Math.floor(u * tc.width)));
        const iy = Math.max(0, Math.min(tc.height - 1, Math.floor(v * tc.height)));
        const hVal = tpx[(iy * tc.width + ix) * 4] / 255.0;
        const rr = GLOBE_R + hVal * 1.05;
        const vx = sPos.getX(i);
        const vy = sPos.getY(i);
        const vz = sPos.getZ(i);
        const len = Math.hypot(vx, vy, vz) || 1;
        sPos.setXYZ(i, (vx / len) * rr, (vy / len) * rr, (vz / len) * rr);
      }
      sGeo.computeVertexNormals();
    }

    this.earthMat = new THREE.ShaderMaterial({
      uniforms: {
        uDay: { value: dayTex },
        uNight: { value: nightTex },
        uSun: { value: this.sunDir.clone() },
        uNightMix: { value: 0.0 },
        uGolden: { value: 0.0 },
        uThemeTint: { value: new THREE.Vector3(1.0, 1.0, 1.0) },
        uSaturation: { value: 1.0 },
      },
      vertexShader: `
        varying vec2 vUv; varying vec3 vNormalW;
        void main() {
          vUv = uv;
          vNormalW = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uDay, uNight;
        uniform vec3 uSun, uThemeTint;
        uniform float uNightMix, uGolden, uSaturation;
        varying vec2 vUv; varying vec3 vNormalW;
        void main() {
          vec3 day = texture2D(uDay, vUv).rgb;
          vec3 night = texture2D(uNight, vUv).rgb;
          float ndl = max(0.0, dot(vNormalW, normalize(uSun)));
          vec3 graded = pow(max(day, vec3(0.0)), vec3(1.10));
          float lum = dot(graded, vec3(0.299, 0.587, 0.114));
          graded = mix(vec3(lum), graded, uSaturation) * uThemeTint;
          vec3 litDay = graded * (0.68 + 0.84 * ndl);
          vec3 goldenTint = litDay * vec3(1.18, 1.02, 0.82) + vec3(0.04, 0.02, 0.0) * ndl;
          vec3 dayOrGold = mix(litDay, goldenTint, uGolden);
          vec3 litNight = graded * 0.14 + night * 1.9;
          gl_FragColor = vec4(mix(dayOrGold, litNight, uNightMix), 1.0);
        }
      `,
    });
    this.earthMesh = new THREE.Mesh(sGeo, this.earthMat);
    this.scene.add(this.earthMesh);

    if (Array.isArray(bordersRes)) {
      this.borderMat = new THREE.LineBasicMaterial({ color: '#dbeafe', transparent: true, opacity: 0.26 });
      const coords = [];
      for (const seg of bordersRes) {
        if (!Array.isArray(seg) || seg.length < 2) continue;
        for (let i = 1; i < seg.length; i++) {
          const a = llToVec(seg[i - 1][0], seg[i - 1][1], GLOBE_R + 0.1);
          const b = llToVec(seg[i][0], seg[i][1], GLOBE_R + 0.1);
          coords.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
      }
      if (coords.length > 0) {
        const borderGeo = new THREE.BufferGeometry();
        borderGeo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
        this.borderGroup.add(new THREE.LineSegments(borderGeo, this.borderMat));
      }
    }

    this.ready = true;
    this.setPlan(initialPlan, { resetTime: true });
  }

  _applyStageSize(aspectId = '9:16') {
    const spec = ASPECT_RATIO_MAP[aspectId] || ASPECT_RATIO_MAP['9:16'];
    if (this.stageW === spec.w && this.stageH === spec.h && this.aspectRatio === spec.id) return;
    this.aspectRatio = spec.id;
    this.stageW = spec.w;
    this.stageH = spec.h;
    this.hudCanvas.width = this.stageW;
    this.hudCanvas.height = this.stageH;
    this.glCanvas.width = this.stageW;
    this.glCanvas.height = this.stageH;
    this.camera.aspect = this.stageW / this.stageH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.stageW, this.stageH, false);
  }

  _applyTheme(themeId = 'midnight') {
    const themes = {
      midnight: { bg: '#02050c', border: '#dbeafe', borderOp: 0.26, tint: [1.0, 1.0, 1.0], sat: 1.0 },
      vintage:  { bg: '#120e09', border: '#fde68a', borderOp: 0.36, tint: [1.08, 0.94, 0.74], sat: 0.45 },
      minimal:  { bg: '#05070b', border: '#94a3b8', borderOp: 0.44, tint: [0.56, 0.62, 0.72], sat: 0.14 },
    };
    const th = Object.hasOwn(themes, themeId) ? themes[themeId] : themes.midnight;
    this.scene.background = new THREE.Color(th.bg);
    if (this.borderMat) {
      this.borderMat.color.set(th.border);
      this.borderMat.opacity = th.borderOp;
    }
    if (this.earthMat?.uniforms?.uThemeTint) {
      this.earthMat.uniforms.uThemeTint.value.set(th.tint[0], th.tint[1], th.tint[2]);
      this.earthMat.uniforms.uSaturation.value = th.sat;
    }
  }

  setPlan(plan, { resetTime = false } = {}) {
    if (!this.ready || !plan || this.exporting || this._disposed) return;
    this.plan = plan;
    this._applyStageSize(plan.aspectRatio);
    this._applyTheme(plan.globeTheme);
    this.stats = computePlanStats(plan);
    this.duration = plan.durationSec;
    this.introDur = Math.min(2.2, Math.max(1.2, this.duration * 0.095));
    this.outroDur = Math.min(3.4, Math.max(2.2, this.duration * 0.13));

    disposeGroup(this.dynamicGroup);
    this.legs = [];
    this.tripOrder = [];
    this.tripById.clear();
    this.nodeMap.clear();
    this.monumentMap.clear();
    this.visitedTimes.clear();
    this.arrivalEvents.clear();
    this.monthColors.clear();
    this.monthTripColors.clear();
    this.tripRanges.clear();
    this.pulseRings = [];
    this.shockwaves = [];

    const activeTrips = [...plan.trips]
      .filter((t) => t.stops.length >= 2)
      .sort((a, b) => a.monthIdx - b.monthIdx);

    if (activeTrips.length > 0) {
      this.homeStop = activeTrips[0].stops[0];
    } else if (plan.trips[0]?.stops[0]) {
      this.homeStop = plan.trips[0].stops[0];
    }

    const allUnits = [];
    activeTrips.forEach((tr) => {
      this.monthColors.set(tr.monthIdx, tr.color);
      let mList = this.monthTripColors.get(tr.monthIdx);
      if (!mList) {
        mList = [];
        this.monthTripColors.set(tr.monthIdx, mList);
      }
      if (!mList.includes(tr.color)) {
        mList.push(tr.color);
      }
      this.tripOrder.push(tr.id);
      this.tripById.set(tr.id, tr);
      for (const s of tr.stops) {
        allUnits.push(llToUnit(s.lon, s.lat));
      }
    });

    const centroidSum = allUnits.reduce((acc, u) => acc.add(u), new THREE.Vector3());
    const centroidUnit = centroidSum.lengthSq() > 1e-8
      ? centroidSum.normalize()
      : llToUnit(this.homeStop.lon, this.homeStop.lat);

    if (this.earthMat) {
      const sunSum = centroidUnit.clone().add(new THREE.Vector3(0.25, 0.45, 0.25));
      this.sunDir.copy(sunSum.lengthSq() > 1e-8 ? sunSum.normalize() : new THREE.Vector3(0, 1, 0));
      this.earthMat.uniforms.uSun.value.copy(this.sunDir);
    }

    const playWindow = Math.max(4, this.duration - this.introDur - this.outroDur);
    const flatMeta = [];
    activeTrips.forEach((trip, tripIdx) => {
      for (let i = 1; i < trip.stops.length; i++) {
        const from = trip.stops[i - 1];
        const to = trip.stops[i];
        const straight = haversineKm(from.lat, from.lon, to.lat, to.lon);
        const distKm =
          typeof to.distanceKm === 'number' && to.distanceKm > 0
            ? to.distanceKm
            : straight * (to.mode === 'flight' ? 1 : 1.18);
        flatMeta.push({ trip, tripIdx, from, to, distKm, mode: to.mode, weight: legWeight(distKm) });
      }
    });

    const totalWeight = flatMeta.reduce((acc, m) => acc + m.weight, 0) || 1;
    const thickness = Math.max(0.5, Math.min(2.2, Number(plan.lineThickness) || 1.0));
    const fanOut = plan.fanOutCorridors !== false;
    const groundR = TUBE_R_GROUND * thickness;
    const flightR = TUBE_R_FLIGHT * thickness;
    this.activeGroundR = groundR;

    let curT = this.introDur;
    let cumKm = 0;
    const pairCounter = new Map();

    const placeKey = (s) => `${s.label.toLowerCase()}|${s.lat.toFixed(2)}|${s.lon.toFixed(2)}`;
    const homeKey = placeKey(this.homeStop);
    this.visitedTimes.set(homeKey, 0);

    flatMeta.forEach((m, legIdx) => {
      const dur = playWindow * (m.weight / totalWeight);
      const t0 = curT;
      const t1 = curT + dur;
      curT = t1;

      const fromKey = placeKey(m.from);
      const toKey = placeKey(m.to);
      const pairKey = [fromKey, toKey].sort().join('<->');
      const occ = pairCounter.get(pairKey) || 0;
      pairCounter.set(pairKey, occ + 1);
      const laneIdx = fanOut ? (occ === 0 ? 0 : occ % 2 === 1 ? Math.ceil(occ / 2) : -occ / 2) : 0;

      const uA = llToUnit(m.from.lon, m.from.lat);
      const uB = llToUnit(m.to.lon, m.to.lat);
      const isFlight = m.mode === 'flight';

      // Stable perpendicular direction across repeated pairs for metro-style corridor separation
      const [sA, sB] = fromKey <= toKey ? [uA, uB] : [uB, uA];
      const midSum = sA.clone().add(sB);
      let midN;
      if (midSum.lengthSq() > 1e-8) {
        midN = midSum.normalize();
      } else {
        // Antipodal fallback: pick an orthogonal unit axis to sA
        const refAxis = Math.abs(sA.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
        midN = new THREE.Vector3().crossVectors(sA, refAxis).normalize();
      }
      const perp = new THREE.Vector3().crossVectors(midN, sB.clone().sub(sA));
      if (perp.lengthSq() > 1e-8) {
        perp.normalize();
      } else {
        const refAxis = Math.abs(midN.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
        perp.crossVectors(midN, refAxis).normalize();
      }
      const laneAmp = isFlight ? laneIdx * 0.24 : laneIdx * 0.085;
      const chordDist = uA.distanceTo(uB);
      const dedupePoints = (pts, minDist = 1e-4) => {
        const out = [];
        for (const p of pts) {
          if (!out.length || out[out.length - 1].distanceTo(p) >= minDist) {
            out.push(p);
          }
        }
        return out;
      };

      let samplePos;
      let sampleGround;
      let sampleTan;
      let curve = null;
      const groundVecs = [];

      if (chordDist < 1e-4 && !(Array.isArray(m.to.routePts) && m.to.routePts.length >= 2)) {
        const staticPos = uA.clone().multiplyScalar(GLOBE_R + (isFlight ? 0.14 : 0.16));
        const staticGround = uA.clone().multiplyScalar(GLOBE_R + 0.12);
        samplePos = () => staticPos.clone();
        sampleGround = () => staticGround.clone();
        sampleTan = () => perp.clone();
      } else if (isFlight) {
        const arcH = Math.max(0.85, Math.min(9.5, m.distKm * 0.002 + 0.72));
        samplePos = (f) => {
          const cf = clamp01(f);
          const u = slerpUnit(uA, uB, cf);
          const p = u.multiplyScalar(GLOBE_R + 0.14 + arcH * Math.sin(Math.PI * cf));
          if (laneAmp !== 0) p.addScaledVector(perp, laneAmp * Math.sin(Math.PI * cf));
          return p;
        };
        sampleGround = (f) => {
          const cf = clamp01(f);
          const p = slerpUnit(uA, uB, cf).multiplyScalar(GLOBE_R + 0.12);
          if (laneAmp !== 0) p.addScaledVector(perp, laneAmp * 0.65 * Math.sin(Math.PI * cf));
          return p;
        };
        sampleTan = (f) => {
          const eps = 0.015;
          const d = samplePos(Math.min(1, f + eps)).sub(samplePos(Math.max(0, f - eps)));
          return d.lengthSq() > 1e-8 ? d.normalize() : perp.clone();
        };
        const rawVecs = [];
        for (let i = 0; i <= 64; i++) {
          const f = i / 64;
          rawVecs.push(samplePos(f));
          groundVecs.push(sampleGround(f));
        }
        const vecs = dedupePoints(rawVecs);
        if (vecs.length >= 2) {
          curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal');
        }
      } else if (Array.isArray(m.to.routePts) && m.to.routePts.length >= 2) {
        const raw = m.to.routePts;
        const rawVecs = raw.map((p, idx) => {
          const f = raw.length > 1 ? idx / (raw.length - 1) : 0;
          const v = llToVec(p[0], p[1], GLOBE_R + 0.16);
          if (laneAmp !== 0) v.addScaledVector(perp, laneAmp * Math.sin(Math.PI * f));
          return v;
        });
        const vecs = dedupePoints(rawVecs);
        if (vecs.length >= 2) {
          curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal');
          samplePos = (f) => curve.getPointAt(clamp01(f));
          sampleGround = (f) => {
            const p = curve.getPointAt(clamp01(f));
            const pl = p.length();
            return pl > 1e-8
              ? p.clone().multiplyScalar((pl - 0.02) / pl)
              : uA.clone().multiplyScalar(GLOBE_R + 0.14);
          };
          sampleTan = (f) => {
            const eps = 0.025;
            const p0 = curve.getPointAt(clamp01(f - eps));
            const p1 = curve.getPointAt(clamp01(f + eps));
            const d = p1.clone().sub(p0);
            if (d.lengthSq() > 1e-8) return d.normalize();
            const tan = curve.getTangentAt(clamp01(f));
            return tan.lengthSq() > 1e-8 ? tan.normalize() : perp.clone();
          };
        } else {
          const staticPos = vecs[0] || uA.clone().multiplyScalar(GLOBE_R + 0.16);
          const staticGround = staticPos.clone().normalize().multiplyScalar(Math.max(0.1, staticPos.length() - 0.02));
          samplePos = () => staticPos.clone();
          sampleGround = () => staticGround.clone();
          sampleTan = () => perp.clone();
        }
      } else {
        const rawVecs = [];
        for (let i = 0; i <= 40; i++) {
          const f = i / 40;
          const v = slerpUnit(uA, uB, f).multiplyScalar(GLOBE_R + 0.16);
          if (laneAmp !== 0) v.addScaledVector(perp, laneAmp * Math.sin(Math.PI * f));
          rawVecs.push(v);
        }
        const vecs = dedupePoints(rawVecs);
        if (vecs.length >= 2) {
          curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal');
          samplePos = (f) => curve.getPointAt(clamp01(f));
          sampleGround = (f) => {
            const p = curve.getPointAt(clamp01(f));
            const pl = p.length();
            return pl > 1e-8
              ? p.clone().multiplyScalar((pl - 0.02) / pl)
              : uA.clone().multiplyScalar(GLOBE_R + 0.14);
          };
          sampleTan = (f) => {
            const tan = curve.getTangentAt(clamp01(f));
            return tan.lengthSq() > 1e-8 ? tan.normalize() : perp.clone();
          };
        } else {
          const staticPos = uA.clone().multiplyScalar(GLOBE_R + 0.16);
          const staticGround = uA.clone().multiplyScalar(GLOBE_R + 0.14);
          samplePos = () => staticPos.clone();
          sampleGround = () => staticGround.clone();
          sampleTan = () => perp.clone();
        }
      }

      const rawLength = curve ? curve.getLength() : 0;
      const hasValidCurve = Boolean(curve && Number.isFinite(rawLength) && rawLength >= 1e-4);
      const length = hasValidCurve ? rawLength : 0;
      const segs = Math.max(96, Math.min(340, Math.round(length * 28)));
      const styleId = resolveLineStyleId(plan, m.trip, m.tripIdx, m.mode);

      let tubeMat = null;
      let tubeMesh = null;
      let glowMat = null;
      let glowMesh = null;
      let shadowLine = null;

      if (hasValidCurve) {
        const tubeGeo = new THREE.TubeGeometry(curve, segs, isFlight ? flightR : groundR, 6, false);
        tubeMat = createRouteShaderMaterial(m.trip.color, styleId, length);
        tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
        this.dynamicGroup.add(tubeMesh);

        const glowGeo = new THREE.TubeGeometry(curve, segs, (isFlight ? flightR : groundR) * 1.75, 6, false);
        glowMat = createGlowHaloMaterial(m.trip.color);
        glowMesh = new THREE.Mesh(glowGeo, glowMat);
        this.dynamicGroup.add(glowMesh);

        if (isFlight && groundVecs.length >= 2) {
          const sGeo = new THREE.BufferGeometry().setFromPoints(groundVecs);
          shadowLine = new THREE.Line(
            sGeo,
            new THREE.LineBasicMaterial({ color: m.trip.color, transparent: true, opacity: 0.22 })
          );
          shadowLine.geometry.setDrawRange(0, 0);
          this.dynamicGroup.add(shadowLine);
        }
      }

      const startKm = cumKm;
      const endKm = cumKm + m.distKm;
      cumKm = endKm;

      if (!this.visitedTimes.has(toKey)) {
        this.visitedTimes.set(toKey, t1 - 0.04);
      }
      if (!this.arrivalEvents.has(toKey)) this.arrivalEvents.set(toKey, []);
      this.arrivalEvents.get(toKey).push(t1 - 0.08);

      // Arrival shockwave ring
      const sm = new THREE.MeshBasicMaterial({
        color: m.trip.color,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const sRing = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.365, 32), sm);
      sRing.rotation.x = -Math.PI / 2;
      const sHolder = new THREE.Group();
      sHolder.add(sRing);
      placeUprightOnGlobe(sHolder, m.to.lon, m.to.lat, GLOBE_R + 0.18);
      sHolder.visible = false;
      this.dynamicGroup.add(sHolder);
      this.shockwaves.push({ holder: sHolder, mat: sm, tFire: t1 - 0.1 });

      // Subtle warm golden-hour trigger for coastal / island / tropical stops
      const coastalHint = /(beach|coast|island|bay|goa|kochi|varkala|rameswaram|phu|jaipur|santorini|bali|maui|miami|hawaii)/i;
      const isGoldenMood = !isFlight && (coastalHint.test(m.to.label) || coastalHint.test(m.from.label));

      this.legs.push({
        trip: m.trip,
        tripId: m.trip.id,
        from: m.from,
        to: m.to,
        fromKey,
        toKey,
        legNum: legIdx + 1,
        mode: m.mode,
        color: m.trip.color,
        distanceKm: m.distKm,
        isNightReturn: isFlight && m.distKm > 3200,
        isGoldenMood,
        samplePos,
        sampleGround,
        sampleTan,
        length,
        tubeMesh,
        tubeMat,
        glowMesh,
        glowMat,
        shadowLine,
        totalShadowVerts: shadowLine ? shadowLine.geometry.attributes.position.count : 0,
        t0,
        t1,
        startKm,
        endKm,
      });
      const existingRange = this.tripRanges.get(m.trip.id);
      if (!existingRange) {
        this.tripRanges.set(m.trip.id, { t0, t1 });
      } else {
        if (t0 < existingRange.t0) existingRange.t0 = t0;
        if (t1 > existingRange.t1) existingRange.t1 = t1;
      }
    });

    const seenStops = new Map();
    for (const trip of activeTrips) {
      for (const s of trip.stops) {
        const k = placeKey(s);
        if (!seenStops.has(k)) seenStops.set(k, { stop: s, color: k === homeKey ? trip.color : '#2FE5F5' });
      }
    }
    this.seenStops = seenStops;

    for (const [k, info] of seenStops) {
      const disc = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.21, 0.06, 16),
        new THREE.MeshStandardMaterial({ color: info.color, emissive: info.color, emissiveIntensity: 0.9 })
      );
      placeUprightOnGlobe(disc, info.stop.lon, info.stop.lat, GLOBE_R + 0.14);
      disc.visible = k === homeKey;
      this.dynamicGroup.add(disc);
      this.nodeMap.set(k, disc);

      if (plan.showMonuments && info.stop.monument) {
        const mon = buildMonument(info.stop.monument);
        placeUprightOnGlobe(mon, info.stop.lon, info.stop.lat, GLOBE_R + 0.12, 15);
        mon.visible = k === homeKey;
        this.dynamicGroup.add(mon);
        this.monumentMap.set(k, mon);
      }
    }

    const homeColor = activeTrips[0]?.color || '#FFB830';
    for (let i = 0; i < 3; i++) {
      const rm = new THREE.MeshBasicMaterial({
        color: homeColor,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.32, 0.44, 32), rm);
      ring.rotation.x = -Math.PI / 2;
      const holder = new THREE.Group();
      holder.add(ring);
      placeUprightOnGlobe(holder, this.homeStop.lon, this.homeStop.lat, GLOBE_R + 0.2);
      this.dynamicGroup.add(holder);
      this.pulseRings.push({ holder, mat: rm });
    }

    this._buildCameraTimeline(centroidUnit, allUnits);

    if (resetTime) {
      this.currentTime = 0;
    } else {
      this.currentTime = Math.min(this.currentTime, this.duration);
    }
    this.renderAt(this.currentTime);
    this.onTimeUpdate(this.currentTime, this.duration);
  }

  _buildCameraTimeline(centroidUnit, allUnits) {
    const step = 0.05;
    const nSteps = Math.max(2, Math.round(this.duration / step) + 1);
    const raw = [];

    let maxAngle = 0.15;
    for (const u of allUnits) {
      maxAngle = Math.max(maxAngle, Math.acos(Math.max(-1, Math.min(1, centroidUnit.dot(u)))));
    }
    const outroAlt = Math.max(58, Math.min(126, 48 + maxAngle * 56));
    const introAlt = Math.max(105, Math.min(128, outroAlt + 16));

    const homeUnit = llToUnit(this.homeStop.lon, this.homeStop.lat);
    const introStartUnit = slerpUnit(centroidUnit, homeUnit, 0.2);
    const outroStartT = this.duration - this.outroDur;

    const orbCam = (targetVec, alt, southTilt, westTilt) => {
      const n = targetVec.clone().normalize();
      const upRef = Math.abs(n.y) > 0.94 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
      const east = new THREE.Vector3().crossVectors(upRef, n).normalize();
      const north = new THREE.Vector3().crossVectors(n, east).normalize();
      return targetVec
        .clone()
        .addScaledVector(n, alt)
        .addScaledVector(north, -alt * southTilt)
        .addScaledVector(east, alt * westTilt);
    };

    for (let i = 0; i < nSteps; i++) {
      const t = i * step;
      if (t < this.introDur) {
        const u = easeInOutSine(clamp01(t / this.introDur));
        const logAlt = Math.exp(lerp(Math.log(introAlt), Math.log(16.0), u));
        const focus = slerpUnit(introStartUnit, homeUnit, u).multiplyScalar(GLOBE_R);
        const cp = orbCam(focus, logAlt, lerp(0.08, 0.24, u), lerp(-0.12, -0.02, u));
        raw.push({ tx: focus.x, ty: focus.y, tz: focus.z, px: cp.x, py: cp.y, pz: cp.z });
      } else if (t >= outroStartT) {
        const u = easeInOutSine(clamp01((t - outroStartT) / Math.min(1.9, this.outroDur * 0.72)));
        const lastPos = this.legs.length
          ? this.legs[this.legs.length - 1].samplePos(1).clone().normalize()
          : homeUnit;
        const driftAngle = (t - outroStartT) * 0.012;
        const rotY = new THREE.Matrix4().makeRotationY(driftAngle);
        const driftedCentroid = centroidUnit.clone().applyMatrix4(rotY).normalize();
        const focus = slerpUnit(lastPos, driftedCentroid, u).multiplyScalar(GLOBE_R);
        const logAlt = Math.exp(lerp(Math.log(16.5), Math.log(outroAlt), u));
        const cp = orbCam(focus, logAlt, lerp(0.24, 0.14, u), lerp(-0.02, 0.04, u));
        raw.push({ tx: focus.x, ty: focus.y, tz: focus.z, px: cp.x, py: cp.y, pz: cp.z });
      } else if (this.legs.length > 0) {
        let active = this.legs[0];
        let f = 1;
        for (const leg of this.legs) {
          if (t >= leg.t0 && t <= leg.t1) {
            active = leg;
            f = easeInOutSine(clamp01((t - leg.t0) / (leg.t1 - leg.t0)));
            break;
          }
          if (t > leg.t1) {
            active = leg;
            f = 1;
          }
        }
        const vp = active.samplePos(f);
        const surf = vp.clone().normalize().multiplyScalar(GLOBE_R);
        let alt = 16.2;
        let st = 0.22;
        let wt = -0.02;
        if (active.mode === 'flight') {
          if (active.distanceKm > 5000) {
            alt = 68.0;
            st = 0.18;
            wt = 0.02;
          } else if (active.distanceKm > 2200) {
            alt = 44.0;
            st = 0.22;
            wt = 0.02;
          } else if (active.distanceKm > 650) {
            alt = 25.5;
            st = 0.24;
            wt = -0.02;
          } else {
            alt = 18.5;
            st = 0.24;
            wt = -0.02;
          }
        }
        const cp = orbCam(surf, alt, st, wt);
        raw.push({ tx: vp.x, ty: vp.y, tz: vp.z, px: cp.x, py: cp.y, pz: cp.z });
      } else {
        const focus = homeUnit.clone().multiplyScalar(GLOBE_R);
        const cp = orbCam(focus, 46, 0.16, 0.0);
        raw.push({ tx: focus.x, ty: focus.y, tz: focus.z, px: cp.x, py: cp.y, pz: cp.z });
      }
    }

    this.camSamples = raw.map((_, i) => {
      let wS = 0;
      let tx = 0;
      let ty = 0;
      let tz = 0;
      let px = 0;
      let py = 0;
      let pz = 0;
      const rad = 14;
      for (let j = Math.max(0, i - rad); j <= Math.min(nSteps - 1, i + rad); j++) {
        const d = (j - i) / 7.0;
        const w = Math.exp(-0.5 * d * d);
        const s = raw[j];
        tx += s.tx * w;
        ty += s.ty * w;
        tz += s.tz * w;
        px += s.px * w;
        py += s.py * w;
        pz += s.pz * w;
        wS += w;
      }
      return { t: i * step, tx: tx / wS, ty: ty / wS, tz: tz / wS, px: px / wS, py: py / wS, pz: pz / wS };
    });
  }

  _sampleCam(t) {
    if (!this.camSamples.length) return { tx: 0, ty: 0, tz: 0, px: 0, py: 0, pz: 150 };
    if (t <= 0) return this.camSamples[0];
    if (t >= this.duration) return this.camSamples[this.camSamples.length - 1];
    const step = 0.05;
    const idx = Math.floor(t / step);
    const a = this.camSamples[Math.min(this.camSamples.length - 1, idx)];
    const b = this.camSamples[Math.min(this.camSamples.length - 1, idx + 1)];
    const u = clamp01((t - a.t) / step);
    return {
      tx: lerp(a.tx, b.tx, u),
      ty: lerp(a.ty, b.ty, u),
      tz: lerp(a.tz, b.tz, u),
      px: lerp(a.px, b.px, u),
      py: lerp(a.py, b.py, u),
      pz: lerp(a.pz, b.pz, u),
    };
  }

  _updateVehicle(activeLeg, activeFrac) {
    this.bigCar.visible = false;
    this.bigBus.visible = false;
    this.bigTrain.visible = false;
    this.groundGlow.visible = false;
    this.bigPlane.visible = false;
    this.planeShadow.visible = false;

    if (!activeLeg || activeLeg.length < 1e-4 || activeFrac <= 0.004 || activeFrac >= 0.996) return;
    const env = Math.min(1, activeFrac / 0.09) * Math.min(1, (1 - activeFrac) / 0.09);
    const pos = activeLeg.samplePos(activeFrac);
    if (pos.lengthSq() < 1e-8) return;
    const up = pos.clone().normalize();
    const fwd = activeLeg.sampleTan(activeFrac);
    if (fwd.lengthSq() < 1e-8) return;
    const userScale = this.plan?.vehicleScale || 1.05;
    const gOffset = (this.activeGroundR || TUBE_R_GROUND) + 0.008;

    if (activeLeg.mode === 'flight') {
      this.bigPlane.visible = true;
      this.bigPlane.position.copy(pos);
      const sc = Math.min(1.15, Math.max(0.45, activeLeg.length / 32.0)) * userScale;
      this.bigPlane.scale.setScalar(sc * (0.42 + 0.58 * env));
      this.bigPlane.userData.trimMat.color.set(activeLeg.color);
      this.bigPlane.userData.trimMat.emissive.set(activeLeg.color);
      orientOnSphere(this.bigPlane, pos, fwd);

      const gp = activeLeg.sampleGround(activeFrac);
      this.planeShadow.visible = true;
      this.planeShadow.position.copy(gp);
      this.planeShadow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), gp.clone().normalize());
      this.planeShadow.scale.setScalar(sc * (0.68 + Math.sin(activeFrac * Math.PI) * 0.45));
    } else {
      const topPos = pos.clone().addScaledVector(up, gOffset);
      const s = (0.45 + 0.55 * env) * userScale;
      this.groundGlow.visible = true;
      this.groundGlow.position.copy(pos.clone().addScaledVector(up, Math.max(0.003, gOffset - 0.005)));
      this.groundGlow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
      this.groundGlow.scale.setScalar(s * 1.15);

      if (activeLeg.mode === 'car') {
        this.bigCar.visible = true;
        this.bigCar.position.copy(topPos);
        this.bigCar.scale.setScalar(s * 1.12);
        orientOnSphere(this.bigCar, topPos, fwd);
      } else if (activeLeg.mode === 'bus') {
        this.bigBus.visible = true;
        this.bigBus.position.copy(topPos);
        this.bigBus.scale.setScalar(s * 1.06);
        this.bigBus.userData.stripeMat.color.set(activeLeg.color);
        this.bigBus.userData.stripeMat.emissive.set(activeLeg.color);
        orientOnSphere(this.bigBus, topPos, fwd);
      } else if (activeLeg.mode === 'train') {
        this.bigTrain.visible = true;
        this.bigTrain.position.copy(topPos);
        this.bigTrain.scale.setScalar(s * 1.04);
        this.bigTrain.userData.stripeMat.color.set(activeLeg.color);
        this.bigTrain.userData.stripeMat.emissive.set(activeLeg.color);
        orientOnSphere(this.bigTrain, topPos, fwd);
      }
    }
  }

  _drawModeIcon(mode, x, y, size, color) {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.scale(size / 24, size / 24);
    if (mode === 'flight') {
      ctx.beginPath();
      ctx.moveTo(0, -10);
      ctx.lineTo(2.5, -3);
      ctx.lineTo(10, 3);
      ctx.lineTo(10, 5);
      ctx.lineTo(2.5, 2);
      ctx.lineTo(2, 7.5);
      ctx.lineTo(5, 9.5);
      ctx.lineTo(5, 11);
      ctx.lineTo(0, 9.5);
      ctx.lineTo(-5, 11);
      ctx.lineTo(-5, 9.5);
      ctx.lineTo(-2, 7.5);
      ctx.lineTo(-2.5, 2);
      ctx.lineTo(-10, 5);
      ctx.lineTo(-10, 3);
      ctx.lineTo(-2.5, -3);
      ctx.closePath();
      ctx.fill();
    } else if (mode === 'train') {
      ctx.beginPath();
      ctx.roundRect(-7, -9, 14, 15, 3);
      ctx.stroke();
      ctx.fillRect(-4.5, -5.5, 9, 5);
      ctx.beginPath();
      ctx.moveTo(-4, 6);
      ctx.lineTo(-7, 10);
      ctx.moveTo(4, 6);
      ctx.lineTo(7, 10);
      ctx.stroke();
    } else if (mode === 'car') {
      ctx.beginPath();
      ctx.moveTo(-8, 1);
      ctx.lineTo(-5, -5);
      ctx.lineTo(5, -5);
      ctx.lineTo(8, 1);
      ctx.lineTo(9, 1);
      ctx.lineTo(9, 6);
      ctx.lineTo(-9, 6);
      ctx.lineTo(-9, 1);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(-5, 6.5, 2.2, 0, Math.PI * 2);
      ctx.arc(5, 6.5, 2.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (mode === 'bus') {
      ctx.beginPath();
      ctx.roundRect(-8, -8, 16, 14, 2.5);
      ctx.stroke();
      ctx.fillRect(-5.5, -5, 11, 5.5);
      ctx.beginPath();
      ctx.arc(-4.5, 8, 1.8, 0, Math.PI * 2);
      ctx.arc(4.5, 8, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawLegendChip(cx, cy, alpha) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    const cw = 680;
    const ch = 40;
    const x = cx - cw / 2;
    const y = cy - ch / 2;
    ctx.fillStyle = 'rgba(6, 12, 24, 0.80)';
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(x, y, cw, ch, 20);
    ctx.fill();
    ctx.stroke();

    const styleForMode = (m) => {
      const id = resolveLineStyleId(this.plan, { lineStyle: '' }, 0, m);
      return ['solid', 'dot', 'tick', 'dash'][id] || 'solid';
    };
    const items = [
      { label: 'CAR', style: styleForMode('car'), color: '#E2E8F0' },
      { label: 'BUS', style: styleForMode('bus'), color: '#5EF27C' },
      { label: 'TRAIN', style: styleForMode('train'), color: '#FFB830' },
      { label: 'FLIGHT', style: styleForMode('flight'), color: '#FF45A8' },
    ];
    ctx.font = '700 15px "Inter", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const colW = cw / items.length;
    items.forEach((it, idx) => {
      const ix = x + idx * colW + 26;
      ctx.strokeStyle = it.color;
      ctx.fillStyle = it.color;
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      if (it.style === 'solid') {
        ctx.beginPath();
        ctx.moveTo(ix, cy);
        ctx.lineTo(ix + 38, cy);
        ctx.stroke();
      } else if (it.style === 'dash') {
        ctx.setLineDash([10, 6]);
        ctx.beginPath();
        ctx.moveTo(ix, cy);
        ctx.lineTo(ix + 38, cy);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (it.style === 'tick') {
        ctx.globalAlpha = alpha * 0.4;
        ctx.beginPath();
        ctx.moveTo(ix, cy);
        ctx.lineTo(ix + 38, cy);
        ctx.stroke();
        ctx.globalAlpha = alpha;
        for (let k = 0; k < 4; k++) ctx.fillRect(ix + 2 + k * 10, cy - 3.5, 4, 7);
      } else {
        for (let k = 0; k < 4; k++) {
          ctx.beginPath();
          ctx.arc(ix + 4 + k * 10, cy, 3.0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.fillStyle = '#E2E8F0';
      ctx.fillText(it.label, ix + 48, cy + 1);
    });
    ctx.restore();
  }

  _project(vec3) {
    const p = vec3.clone().project(this.camera);
    if (p.z < -1 || p.z > 1) return null;
    const camDir = this.camera.position.clone().sub(vec3).normalize();
    if (vec3.clone().normalize().dot(camDir) < -0.04) return null;
    return [(p.x * 0.5 + 0.5) * this.stageW, (-p.y * 0.5 + 0.5) * this.stageH];
  }

  _drawHUD(t, activeLeg, currentKm, activeFrac, nightBlend, outroPulseIdx) {
    const ctx = this.ctx;
    const W = this.stageW;
    const H = this.stageH;
    const s = Math.min(1, Math.max(0.62, H / 1920));
    const unit = this.plan.distanceUnit === 'mi' ? 'mi' : 'km';
    const unitShort = unit.toUpperCase();
    const unitLong = unit === 'mi' ? 'MILES' : 'KILOMETRES';
    const displayKm = Math.round(convertDistance(currentKm, unit));
    const displayTotal = Math.round(convertDistance(this.stats.totalKm, unit));

    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.glCanvas, 0, 0, W, H);

    const topGradH = Math.round(460 * s);
    const tg = ctx.createLinearGradient(0, 0, 0, topGradH);
    tg.addColorStop(0, 'rgba(2,5,12,0.95)');
    tg.addColorStop(0.55, 'rgba(2,5,12,0.52)');
    tg.addColorStop(1, 'rgba(2,5,12,0)');
    ctx.fillStyle = tg;
    ctx.fillRect(0, 0, W, topGradH);

    const botGradH = Math.round(540 * s);
    const bg = ctx.createLinearGradient(0, H - botGradH, 0, H);
    bg.addColorStop(0, 'rgba(2,5,12,0)');
    bg.addColorStop(0.42, 'rgba(2,5,12,0.62)');
    bg.addColorStop(1, 'rgba(2,5,12,0.96)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, H - botGradH, W, botGradH);

    const outroStartT = this.duration - this.outroDur;
    const isOutro = t >= outroStartT;
    const outroBlend = easeInOutSine(clamp01((t - outroStartT) / 0.75));
    const fontFamily = '"Inter", system-ui, -apple-system, sans-serif';

    const candidateKeys = isOutro
      ? [...this.seenStops.keys()].slice(0, 12)
      : activeLeg
        ? [activeLeg.toKey, ...(activeLeg.fromKey !== activeLeg.toKey ? [activeLeg.fromKey] : [])]
        : [];

    const placed = [];
    for (const key of candidateKeys) {
      const info = this.seenStops.get(key);
      if (!info) continue;
      const stStop = info.stop;
      const sp = this._project(llToVec(stStop.lon, stStop.lat, GLOBE_R + (stStop.monument && this.plan.showMonuments ? 0.85 : 0.36)));
      if (!sp) continue;
      const [sx, sy] = sp;
      if (sx < 50 || sx > W - 50 || sy < topGradH * 0.65 || sy > H - botGradH * 0.8) continue;

      ctx.save();
      ctx.font = `700 ${Math.round(22 * Math.max(0.85, s))}px ${fontFamily}`;
      const cc = stStop.country && stStop.country !== 'UN' ? stStop.country : '•';
      const maxBadgeW = W - 48;
      const badgeW = 36;
      const labelPad = 26;
      const maxLabelW = Math.max(0, maxBadgeW - badgeW - labelPad);
      const tw = Math.min(maxLabelW, ctx.measureText(stStop.label).width);
      const pw = Math.min(maxBadgeW, tw + badgeW + labelPad);
      const ph = 40;
      const px = Math.max(24, Math.min(W - pw - 24, sx - pw / 2));
      const py = sy - ph - 14;
      const hits = placed.some((b) => !(px + pw < b.x || px > b.x + b.w || py + ph < b.y || py > b.y + b.h));
      if (hits && (!activeLeg || key !== activeLeg.toKey)) {
        ctx.restore();
        continue;
      }
      placed.push({ x: px, y: py, w: pw, h: ph });

      ctx.globalAlpha = isOutro ? outroBlend * 0.96 : 0.96;
      ctx.fillStyle = 'rgba(6, 12, 24, 0.88)';
      ctx.strokeStyle = !isOutro && activeLeg && key === activeLeg.toKey ? activeLeg.color : 'rgba(255,255,255,0.24)';
      ctx.lineWidth = !isOutro && activeLeg && key === activeLeg.toKey ? 2.4 : 1.3;
      ctx.beginPath();
      ctx.roundRect(px, py, pw, ph, 10);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = !isOutro && activeLeg && key === activeLeg.toKey ? activeLeg.color : 'rgba(56,189,248,0.24)';
      ctx.beginPath();
      ctx.roundRect(px + 8, py + 8, 30, 24, 5);
      ctx.fill();
      ctx.font = `800 13px ${fontFamily}`;
      ctx.fillStyle = !isOutro && activeLeg && key === activeLeg.toKey ? '#02050c' : '#e0f2fe';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cc, px + 23, py + 20.5, 26);

      ctx.font = `700 ${Math.round(22 * Math.max(0.85, s))}px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.fillText(stStop.label, px + badgeW + 12, py + ph / 2 + 1, Math.max(0, pw - badgeW - labelPad));

      if (!isOutro && activeLeg && key === activeLeg.toKey && activeFrac > 0.64) {
        const legDisp = Math.round(convertDistance(activeLeg.distanceKm, unit));
        ctx.globalAlpha = easeOutCubic(clamp01((activeFrac - 0.64) / 0.16));
        ctx.font = `800 22px ${fontFamily}`;
        ctx.fillStyle = activeLeg.color;
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(0,0,0,0.92)';
        ctx.shadowBlur = 12;
        ctx.fillText(`+${legDisp.toLocaleString('en-US')} ${unit}`, px + pw / 2, py - 14, W - 80);
      }
      ctx.restore();
    }

    // Opening Title
    if (t < this.introDur + 0.25) {
      const a = easeOutCubic(clamp01(t / 0.4)) * (1 - easeInOutSine(clamp01((t - (this.introDur - 0.5)) / 0.55)));
      ctx.save();
      ctx.globalAlpha = a;
      ctx.textAlign = 'center';
      ctx.font = `800 ${Math.round(24 * s)}px ${fontFamily}`;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(this.plan.eyebrow.toUpperCase(), W / 2, Math.round(180 * s), W - 80);
      ctx.font = `900 ${Math.round(84 * s)}px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.82)';
      ctx.shadowBlur = 24;
      ctx.fillText(this.plan.title, W / 2, Math.round(272 * s), W - 80);
      ctx.shadowBlur = 0;
      ctx.font = `600 ${Math.round(25 * s)}px ${fontFamily}`;
      ctx.fillStyle = 'rgba(226,232,240,0.92)';
      ctx.fillText(
        `${this.stats.totalTrips} Trips  •  ${this.stats.totalPlaces} Places  •  ${displayTotal.toLocaleString('en-US')} ${unit}`,
        W / 2,
        Math.round(326 * s),
        W - 80
      );
      ctx.restore();
    }

    // Active centered hero header + optional From → To breadcrumb pill
    if (t >= this.introDur && outroBlend < 0.99 && activeLeg) {
      const hudA = easeOutCubic(clamp01((t - this.introDur) / 0.35)) * (1 - outroBlend);
      const monthLabel = `${MONTHS_FULL[activeLeg.trip.monthIdx]} ${this.plan.year}`;
      const monName = this.plan.showMonuments && activeLeg.to.monument ? MONUMENT_NAMES[activeLeg.to.monument] : null;
      const showCrumb = this.plan.showRouteBreadcrumb !== false;

      ctx.save();
      ctx.globalAlpha = hudA;
      ctx.textAlign = 'center';

      ctx.font = `800 ${Math.round(22 * s)}px ${fontFamily}`;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(this.plan.eyebrow.toUpperCase(), W / 2, Math.round(128 * s), W - 80);

      ctx.font = `900 ${Math.round(72 * s)}px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.88)';
      ctx.shadowBlur = 24;
      ctx.fillText(monthLabel, W / 2, Math.round(210 * s), W - 80);

      ctx.shadowBlur = 0;
      const pillTxt = showCrumb
        ? `${activeLeg.from.label} → ${activeLeg.to.label}  •  ${MODE_LABELS[activeLeg.mode]}  •  ${activeLeg.legNum}/${this.legs.length}`
        : `${activeLeg.to.label}  •  ${MODE_LABELS[activeLeg.mode]}${monName ? '  •  ' + monName : ''}`;
      ctx.font = showCrumb ? `700 ${Math.round(21 * Math.max(0.82, s))}px ${fontFamily}` : `700 ${Math.round(22 * Math.max(0.82, s))}px ${fontFamily}`;
      const ptw = ctx.measureText(pillTxt).width;
      const pillW = Math.min(W - 60, ptw + 66);
      const pillH = Math.round(44 * Math.max(0.85, s));
      const pillX = (W - pillW) / 2;
      const pillY = Math.round(236 * s);
      ctx.fillStyle = 'rgba(7, 14, 26, 0.88)';
      ctx.strokeStyle = activeLeg.color;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, pillH / 2);
      ctx.fill();
      ctx.stroke();
      this._drawModeIcon(activeLeg.mode, pillX + 26, pillY + pillH / 2, 21, activeLeg.color);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillTxt, pillX + 46, pillY + pillH / 2 + 1, pillW - 58);

      const subParts = [];
      if (showCrumb && monName) subParts.push(monName);
      if (activeLeg.mode === 'flight') {
        const altStr = activeLeg.distanceKm > 650 ? 'ALT 35,000 FT' : 'ALT 24,000 FT';
        subParts.push(nightBlend > 0.2 ? `NIGHT FLIGHT  •  ${altStr}` : altStr);
      }
      if (subParts.length) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.font = `700 ${Math.round(17 * Math.max(0.85, s))}px ${fontFamily}`;
        ctx.fillStyle = 'rgba(203,213,225,0.86)';
        ctx.fillText(subParts.join('  •  '), W / 2, pillY + pillH + Math.round(28 * s), W - 80);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `900 ${Math.round(94 * s)}px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.88)';
      ctx.shadowBlur = 24;
      ctx.fillText(displayKm.toLocaleString('en-US'), W / 2, H - Math.round(318 * s), W - 80);
      ctx.shadowBlur = 0;
      ctx.font = `800 ${Math.round(20 * Math.max(0.82, s))}px ${fontFamily}`;
      ctx.fillStyle = activeLeg.color;
      ctx.fillText(`${unitLong} · APPROX.  •  ${activeLeg.trip.name.toUpperCase()}`, W / 2, H - Math.round(280 * s), W - 80);
      ctx.restore();
    }

    // Outro summary globe stats + optional mode legend
    if (outroBlend > 0.01) {
      ctx.save();
      ctx.globalAlpha = outroBlend;
      ctx.textAlign = 'center';
      ctx.font = `800 ${Math.round(24 * s)}px ${fontFamily}`;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(this.plan.eyebrow.toUpperCase(), W / 2, Math.round(168 * s), W - 80);
      ctx.font = `900 ${Math.round(104 * s)}px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.88)';
      ctx.shadowBlur = 26;
      ctx.fillText(`${displayTotal.toLocaleString('en-US')} ${unitShort}`, W / 2, Math.round(272 * s), W - 80);
      ctx.shadowBlur = 12;
      ctx.font = `700 ${Math.round(24 * Math.max(0.82, s))}px ${fontFamily}`;
      ctx.fillStyle = 'rgba(226,232,240,0.92)';
      ctx.fillText(this.plan.title.toUpperCase(), W / 2, Math.round(322 * s), W - 80);

      if (this.plan.showModeLegend !== false && this.plan.lineStyleMode !== 'solid') {
        this._drawLegendChip(W / 2, H - Math.round(452 * s), outroBlend * 0.94);
      }

      const cw = Math.min(W - 80, 900);
      const ch = Math.round(122 * s);
      const cx = (W - cw) / 2;
      const cy = H - Math.round(412 * s);
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(7,14,26,0.86)';
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(cx, cy, cw, ch, Math.round(24 * s));
      ctx.fill();
      ctx.stroke();

      [
        { v: String(this.stats.totalPlaces), l: 'PLACES' },
        { v: String(this.stats.totalTrips), l: 'TRIPS' },
        { v: String(this.stats.totalCountries), l: this.stats.totalCountries === 1 ? 'COUNTRY' : 'COUNTRIES' },
        { v: String(this.stats.totalModes), l: this.stats.totalModes === 1 ? 'MODE' : 'MODES' },
      ].forEach((st, i) => {
        const sx = cx + (cw / 4) * (i + 0.5);
        ctx.font = `900 ${Math.round(46 * s)}px ${fontFamily}`;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(st.v, sx, cy + Math.round(60 * s));
        ctx.font = `700 ${Math.round(18 * Math.max(0.75, s))}px ${fontFamily}`;
        ctx.fillStyle = 'rgba(203,213,225,0.86)';
        ctx.fillText(st.l, sx, cy + Math.round(94 * s));
      });
      ctx.restore();
    }

    // Full-width 12-month color strip with replay wave sync
    if (t >= Math.max(0.6, this.introDur - 0.4)) {
      const barAlpha = easeOutCubic(clamp01((t - Math.max(0.6, this.introDur - 0.4)) / 0.35));
      const activeMonthIdx = isOutro ? -1 : activeLeg ? activeLeg.trip.monthIdx : -1;
      const waveTrip =
        isOutro && outroPulseIdx >= 0 && outroPulseIdx < this.tripOrder.length
          ? this.tripById.get(this.tripOrder[outroPulseIdx]) || null
          : null;
      const waveMonthIdx = waveTrip ? waveTrip.monthIdx : -1;

      const activeTripProg = (() => {
        if (!activeLeg || isOutro) return 0;
        const range = this.tripRanges.get(activeLeg.trip.id);
        if (!range) return 0;
        return clamp01((t - range.t0) / Math.max(0.01, range.t1 - range.t0));
      })();

      const padX = Math.round(44 * Math.max(1, W / 1080));
      const gap = 8;
      const barTotalW = Math.min(W - 88, Math.max(760, W - padX * 2));
      const barStartX = (W - barTotalW) / 2;
      const segW = (barTotalW - gap * 11) / 12;
      const barCenterY = H - Math.round(208 * s);

      ctx.save();
      ctx.globalAlpha = barAlpha;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      MONTHS_SHORT.forEach((mLabel, mIdx) => {
        const sx = barStartX + mIdx * (segW + gap);
        const mColors = this.monthTripColors.get(mIdx) || [];
        const fallbackColor = this.monthColors.get(mIdx) || null;
        const isActive = (!isOutro && mIdx === activeMonthIdx) || (isOutro && mIdx === waveMonthIdx);
        const tripColor =
          !isOutro && mIdx === activeMonthIdx && activeLeg
            ? activeLeg.color
            : isOutro && mIdx === waveMonthIdx && waveTrip
              ? waveTrip.color
              : fallbackColor;
        const isPast = isOutro ? Boolean(tripColor) : activeMonthIdx >= 0 && mIdx < activeMonthIdx;

        const h = isActive ? 14 : tripColor ? (isOutro || isPast ? 10 : 7) : 4;
        const y = barCenterY - h / 2;

        ctx.shadowBlur = 0;
        if (tripColor && !isActive && !isPast) {
          ctx.save();
          ctx.globalAlpha = barAlpha * 0.45;
          ctx.beginPath();
          ctx.roundRect(sx, y, segW, h, h / 2);
          ctx.clip();
          if (mColors.length > 1) {
            const sliceW = segW / mColors.length;
            mColors.forEach((c, ci) => {
              ctx.fillStyle = c;
              ctx.fillRect(sx + ci * sliceW, y, sliceW + 0.5, h);
            });
          } else {
            ctx.fillStyle = tripColor;
            ctx.fillRect(sx, y, segW, h);
          }
          ctx.restore();
        } else {
          ctx.fillStyle = isActive ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.16)';
          ctx.beginPath();
          ctx.roundRect(sx, y, segW, h, h / 2);
          ctx.fill();
        }

        if (isActive && tripColor) {
          const fw = isOutro ? segW : Math.max(h, segW * Math.max(0.24, activeTripProg));
          ctx.shadowColor = tripColor;
          ctx.shadowBlur = 20;
          ctx.fillStyle = tripColor;
          ctx.beginPath();
          ctx.roundRect(sx, y, fw, h, h / 2);
          ctx.fill();
        } else if (isPast && tripColor) {
          ctx.save();
          ctx.shadowColor = mColors.length > 1 ? mColors[0] : tripColor;
          ctx.shadowBlur = isOutro ? 10 : 6;
          ctx.beginPath();
          ctx.roundRect(sx, y, segW, h, h / 2);
          ctx.clip();
          if (mColors.length > 1) {
            const sliceW = segW / mColors.length;
            mColors.forEach((c, ci) => {
              ctx.fillStyle = c;
              ctx.fillRect(sx + ci * sliceW, y, sliceW + 0.5, h);
            });
          } else {
            ctx.fillStyle = tripColor;
            ctx.fillRect(sx, y, segW, h);
          }
          ctx.restore();
        }

        const labelY = barCenterY + Math.round(38 * Math.max(0.75, s));
        if (isActive && tripColor) {
          ctx.shadowBlur = 0;
          ctx.fillStyle = 'rgba(7, 14, 26, 0.92)';
          ctx.strokeStyle = tripColor;
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.roundRect(sx - 2, labelY - 19, segW + 4, 38, 9);
          ctx.fill();
          ctx.stroke();
        }

        ctx.shadowBlur = tripColor ? (isActive || isOutro ? 14 : 6) : 0;
        ctx.shadowColor = tripColor || 'rgba(0,0,0,0.9)';
        if (tripColor) {
          ctx.font = isActive
            ? `900 ${Math.round(24 * Math.max(0.78, s))}px ${fontFamily}`
            : isOutro
              ? `900 ${Math.round(23 * Math.max(0.78, s))}px ${fontFamily}`
              : `800 ${Math.round(21 * Math.max(0.78, s))}px ${fontFamily}`;
          ctx.fillStyle = tripColor;
        } else {
          ctx.font = `600 ${Math.round(17 * Math.max(0.8, s))}px ${fontFamily}`;
          ctx.fillStyle = 'rgba(203,213,225,0.58)';
        }
        ctx.fillText(mLabel, sx + segW / 2, labelY + 1);
      });
      ctx.restore();
    }

    if (isOutro && this.plan.outroWatermark) {
      ctx.save();
      ctx.globalAlpha = outroBlend * 0.72;
      ctx.textAlign = 'center';
      ctx.font = `700 ${Math.round(20 * Math.max(0.8, s))}px ${fontFamily}`;
      ctx.fillStyle = '#e2e8f0';
      ctx.fillText(this.plan.outroWatermark, W / 2, H - Math.round(92 * s), W - 80);
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.textAlign = 'center';
    ctx.font = `600 ${Math.round(16 * Math.max(0.8, s))}px ${fontFamily}`;
    ctx.fillStyle = '#CBD5E1';
    ctx.fillText('NASA Blue & Black Marble  •  Natural Earth  •  © OSM', W / 2, H - Math.round(52 * s), W - 80);
    ctx.restore();
  }

  renderAt(t) {
    if (this._disposed || this._contextLost || !this.ready || !this.plan) return;
    const clampedT = Math.max(0, Math.min(this.duration, t));
    this.currentTime = clampedT;

    const cam = this._sampleCam(clampedT);
    this.camera.position.set(cam.px, cam.py, cam.pz);
    this.camera.lookAt(cam.tx, cam.ty, cam.tz);

    const alt = this.camera.position.length() - GLOBE_R;
    this.cloudMesh.rotation.y = clampedT * 0.012;
    this.cloudMesh.material.opacity = clamp01((alt - 16) / 38) * 0.36;
    this.cloudMesh.visible = this.cloudMesh.material.opacity > 0.01;

    this.pulseRings.forEach((pr, i) => {
      const p = (clampedT * 0.95 + i / 3) % 1;
      const s = 0.6 + p * 3.6;
      pr.holder.children[0].scale.set(s, s, 1);
      pr.mat.opacity = (1 - p) * 0.52;
    });

    const outroStartT = this.duration - this.outroDur;
    const isOutro = clampedT >= outroStartT;
    const useWave = this.plan.outroReplayWave !== false;
    const useComet = this.plan.cometTail !== false;
    const useShock = this.plan.arrivalShockwaves !== false;
    const useMood = this.plan.ambientMood !== false;

    let outroPulseIdx = -1;
    const waveSlot = this.tripOrder.length > 0 ? Math.min(0.55, Math.max(0.32, (this.outroDur - 0.5) / Math.max(1, this.tripOrder.length))) : 0.42;
    if (isOutro && useWave) {
      const rel = clampedT - outroStartT - 0.15;
      if (rel >= 0 && rel < this.tripOrder.length * waveSlot) {
        outroPulseIdx = Math.floor(rel / waveSlot);
      } else if (rel >= this.tripOrder.length * waveSlot) {
        outroPulseIdx = this.tripOrder.length;
      }
    }

    let activeLeg = null;
    let activeFrac = 0;
    let currentKm = 0;
    let nightBlend = 0;
    let goldenBlend = 0;

    for (const leg of this.legs) {
      if (clampedT >= leg.t0 && clampedT < leg.t1) {
        activeLeg = leg;
        activeFrac = easeInOutSine(clamp01((clampedT - leg.t0) / (leg.t1 - leg.t0)));
        currentKm = lerp(leg.startKm, leg.endKm, activeFrac);
        if (leg.isNightReturn) nightBlend = Math.sin(activeFrac * Math.PI);
        if (useMood && leg.isGoldenMood) goldenBlend = Math.sin(activeFrac * Math.PI) * 0.7;
      } else if (clampedT >= leg.t1) {
        currentKm = leg.endKm;
        if (!activeLeg || leg.t1 > activeLeg.t1) activeLeg = leg;
      }
    }

    const activeTripId = !isOutro && activeLeg ? activeLeg.tripId : null;
    for (const leg of this.legs) {
      let prog = 0.0;
      let op = 0.0;
      let comet = 0.0;
      let pulse = 0.0;

      if (clampedT >= leg.t1) {
        prog = 1.0;
        if (isOutro) {
          op = useWave ? 0.72 : 0.92;
          if (outroPulseIdx >= 0 && this.tripOrder[outroPulseIdx] === leg.tripId) {
            const localU = ((clampedT - outroStartT - 0.15) % waveSlot) / waveSlot;
            pulse = Math.sin(localU * Math.PI);
            op = 1.0;
          } else if (useWave && outroPulseIdx >= this.tripOrder.length) {
            op = 0.92;
          }
        } else {
          op = useComet ? (leg.tripId === activeTripId ? 0.94 : 0.48) : 0.92;
        }
      } else if (clampedT >= leg.t0 && clampedT < leg.t1) {
        prog = activeFrac;
        op = 1.0;
        comet = useComet ? 1.0 : 0.0;
      }

      if (leg.tubeMat) {
        leg.tubeMat.uniforms.uProgress.value = prog;
        leg.tubeMat.uniforms.uTime.value = clampedT;
        leg.tubeMat.uniforms.uOpacity.value = op;
        leg.tubeMat.uniforms.uComet.value = comet;
        leg.tubeMat.uniforms.uPulse.value = pulse;
      }

      if (leg.glowMat) {
        leg.glowMat.uniforms.uProgress.value = prog;
        leg.glowMat.uniforms.uOpacity.value = prog > 0 ? op * 0.22 : 0.0;
        leg.glowMat.uniforms.uPulse.value = pulse;
      }

      if (leg.shadowLine) {
        leg.shadowLine.geometry.setDrawRange(0, Math.floor(leg.totalShadowVerts * prog));
        leg.shadowLine.material.opacity = prog > 0 ? op * 0.22 : 0.0;
      }
    }

    const moodMode = this.plan.lightingMood || 'auto';
    let finalNight = nightBlend;
    let finalGolden = goldenBlend;
    if (moodMode === 'day') {
      finalNight = 0.0;
      finalGolden = 0.0;
    } else if (moodMode === 'golden') {
      finalNight = 0.0;
      finalGolden = 1.0;
    } else if (moodMode === 'night') {
      finalNight = 1.0;
      finalGolden = 0.0;
    }
    if (this.earthMat) {
      this.earthMat.uniforms.uNightMix.value = finalNight * 0.85;
      this.earthMat.uniforms.uGolden.value = finalGolden;
    }
    if (this.atmoMesh?.material?.uniforms?.uColor) {
      this.atmoMesh.material.uniforms.uColor.value.set(
        finalNight > 0.25 ? '#60a5fa' : finalGolden > 0.2 ? '#fbbf24' : '#22d3ee'
      );
    }

    this.shockwaves.forEach((sw) => {
      if (!useShock) {
        sw.holder.visible = false;
        return;
      }
      const age = clampedT - sw.tFire;
      if (age >= 0 && age <= 0.9) {
        const p = age / 0.9;
        const sc = 0.35 + easeOutCubic(p) * 3.1;
        sw.holder.visible = true;
        sw.holder.children[0].scale.set(sc, sc, 1);
        sw.mat.opacity = (1 - p) * 0.62;
      } else {
        sw.holder.visible = false;
      }
    });

    const outroShrink = isOutro ? 1 - easeInOutSine(clamp01((clampedT - outroStartT) / 0.9)) * 0.65 : 1.0;

    for (const [k, mesh] of this.nodeMap) {
      const vt = this.visitedTimes.get(k);
      mesh.visible = vt !== undefined && clampedT >= vt;
    }
    for (const [k, mon] of this.monumentMap) {
      const vt = this.visitedTimes.get(k);
      let bounce = 1.0;
      if (useShock) {
        const evs = this.arrivalEvents.get(k) || [];
        for (const evT of evs) {
          const age = clampedT - evT;
          if (age >= 0 && age <= 0.45) {
            bounce = Math.max(bounce, 1.0 + Math.sin((age / 0.45) * Math.PI) * 0.34);
          }
        }
      }
      if (vt === 0) {
        mon.visible = true;
        mon.scale.setScalar(0.68 * outroShrink * bounce);
      } else if (vt !== undefined && clampedT >= vt - 0.35) {
        mon.visible = true;
        const age = clamp01((clampedT - (vt - 0.35)) / 0.32);
        mon.scale.setScalar(Math.max(0.01, easeOutBack(age) * 0.7 * outroShrink * bounce));
      } else {
        mon.visible = false;
      }
    }

    this._updateVehicle(activeLeg, activeFrac);
    this.renderer.render(this.scene, this.camera);
    this._drawHUD(clampedT, activeLeg, currentKm, activeFrac, nightBlend, outroPulseIdx);
  }

  play() {
    if (!this.ready || this._disposed || this._contextLost || this.exporting || this.playing) return;
    if (this.currentTime >= this.duration - 0.05) this.currentTime = 0;
    this.playing = true;
    this.lastFrameTs = performance.now();
    this.onStateChange({ playing: true, exporting: false });
    const tick = (now) => {
      if (!this.playing) return;
      const dt = Math.min(0.1, (now - this.lastFrameTs) / 1000);
      this.lastFrameTs = now;
      const nextT = this.currentTime + dt;
      if (nextT >= this.duration) {
        this.renderAt(this.duration);
        this.onTimeUpdate(this.duration, this.duration);
        this.pause();
        return;
      }
      this.renderAt(nextT);
      this.onTimeUpdate(nextT, this.duration);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  pause() {
    this.playing = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.onStateChange({ playing: false, exporting: this.exporting });
  }

  togglePlay() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(t) {
    if (!this.ready || this._disposed || this._contextLost || this.exporting) return;
    this.renderAt(t);
    this.onTimeUpdate(this.currentTime, this.duration);
  }

  cancelExport() {
    this.exportCancel = true;
  }

  getRenderStats() {
    const info = this.renderer?.info?.render;
    return {
      calls: info?.calls ?? 0,
      triangles: info?.triangles ?? 0,
      lines: info?.lines ?? 0,
      borderChildren: this.borderGroup?.children?.length ?? 0,
    };
  }

  captureCoverPng() {
    if (!this.ready || this._disposed || this._contextLost) {
      return Promise.reject(new Error('3D globe preview is not ready.'));
    }
    this.renderAt(this.currentTime);
    return new Promise((resolve, reject) => {
      if (typeof this.hudCanvas.toBlob !== 'function') {
        reject(new Error('PNG export is not supported in this browser.'));
        return;
      }
      this.hudCanvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('Failed to capture cover image.'));
          return;
        }
        resolve({ blob, width: this.stageW, height: this.stageH });
      }, 'image/png');
    });
  }

  async exportVideo(onProgress = () => {}, { audioUrl = null, onVisibilityWarning = null } = {}) {
    if (this.exporting) return null;
    if (!this.ready || this._disposed || this._contextLost) {
      throw new Error(
        this._contextLost
          ? 'WebGL graphics context is lost. Please wait for recovery or reload the page.'
          : '3D globe engine is not ready yet.'
      );
    }
    const fmt = getExportFormatInfo();
    if (!fmt.supported) {
      throw new Error('Video recording is not supported in this browser. Try Chrome, Edge, or Safari.');
    }

    this.pause();
    this.exporting = true;
    this.exportCancel = false;
    this.onStateChange({ playing: false, exporting: true });

    const mimeType = fmt.mimeType;
    let stream = null;
    let audioCtx = null;
    let audioEl = null;
    let onVisChange = null;
    let recorder = null;
    let exportRafId = null;
    let doneTimeoutId = null;
    let cancelled = false;
    let failed = false;
    let failedErr = null;
    let settled = false;
    let resolveDone = () => {};
    let rejectDone = () => {};

    const armDoneTimeout = (onTimeout) => {
      if (settled || doneTimeoutId !== null) return;
      doneTimeoutId = setTimeout(() => {
        doneTimeoutId = null;
        if (!settled) onTimeout();
      }, 10_000);
    };

    try {
      stream = this.hudCanvas.captureStream(30);
      if (typeof onVisibilityWarning === 'function' && typeof document !== 'undefined') {
        onVisChange = () => {
          if (document.hidden) onVisibilityWarning(true);
        };
        document.addEventListener('visibilitychange', onVisChange);
      }
      if (audioUrl && typeof AudioContext !== 'undefined') {
        try {
          audioEl = new Audio(audioUrl);
          audioEl.loop = true;
          audioEl.currentTime = 0;
          audioCtx = new AudioContext();
          const source = audioCtx.createMediaElementSource(audioEl);
          const dest = audioCtx.createMediaStreamDestination();
          source.connect(dest);
          const [audioTrack] = dest.stream.getAudioTracks();
          if (audioTrack) stream.addTrack(audioTrack);
          await audioEl.play().catch(() => {});
        } catch {
          // Continue silent if browser blocks local audio capture
        }
      }
      recorder = new MediaRecorder(
        stream,
        mimeType ? { mimeType, videoBitsPerSecond: 6_500_000 } : { videoBitsPerSecond: 6_500_000 }
      );

      const chunks = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const donePromise = new Promise((resolve, reject) => {
        resolveDone = (val) => {
          if (settled) return;
          settled = true;
          if (doneTimeoutId !== null) {
            clearTimeout(doneTimeoutId);
            doneTimeoutId = null;
          }
          resolve(val);
        };
        rejectDone = (err) => {
          if (settled) return;
          settled = true;
          if (doneTimeoutId !== null) {
            clearTimeout(doneTimeoutId);
            doneTimeoutId = null;
          }
          reject(err);
        };
        recorder.onstop = () => {
          if (failed) {
            rejectDone(failedErr || new Error('Recording failed.'));
            return;
          }
          if (cancelled || this.exportCancel) {
            resolveDone(null);
            return;
          }
          const finalType = mimeType || 'video/webm';
          const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
          resolveDone({ blob: new Blob(chunks, { type: finalType }), ext, mimeType: finalType });
        };
        recorder.onerror = (ev) => {
          failed = true;
          failedErr = ev.error || new Error('Recording failed.');
          rejectDone(failedErr);
        };
      });
      // Prevent unhandled rejection if setup or rAF throws before awaiting donePromise
      donePromise.catch(() => {});

      this.renderAt(0);
      recorder.start(100);
      const startTs = performance.now();
      const totalMs = this.duration * 1000;

      await new Promise((resolve) => {
        const step = (now) => {
          if (this.exportCancel || this._contextLost || this._disposed) {
            cancelled = true;
            exportRafId = null;
            resolve();
            return;
          }
          if (failed) {
            exportRafId = null;
            resolve();
            return;
          }
          try {
            const elapsed = now - startTs;
            const t = Math.max(0, Math.min(this.duration, elapsed / 1000));
            this.renderAt(t);
            this.onTimeUpdate(t, this.duration);
            onProgress(clamp01(elapsed / totalMs), t, this.duration);
            if (elapsed >= totalMs) {
              exportRafId = null;
              resolve();
              return;
            }
            exportRafId = requestAnimationFrame(step);
          } catch (err) {
            failed = true;
            failedErr = err;
            exportRafId = null;
            resolve();
          }
        };
        exportRafId = requestAnimationFrame(step);
      });

      if (recorder.state !== 'inactive') {
        armDoneTimeout(() => {
          if (failed) {
            rejectDone(failedErr || new Error('Recording failed.'));
          } else if (cancelled || this.exportCancel) {
            resolveDone(null);
          } else {
            rejectDone(new Error('Recording timed out while finalizing video.'));
          }
        });
        recorder.stop();
      } else if (failed) {
        rejectDone(failedErr || new Error('Recording failed.'));
      } else if (cancelled || this.exportCancel) {
        resolveDone(null);
      } else {
        armDoneTimeout(() => resolveDone(null));
      }

      if (failed && failedErr) {
        throw failedErr;
      }
      return await donePromise;
    } finally {
      if (exportRafId !== null) {
        cancelAnimationFrame(exportRafId);
        exportRafId = null;
      }
      if (doneTimeoutId !== null) {
        clearTimeout(doneTimeoutId);
        doneTimeoutId = null;
      }
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore errors when stopping an already-faulted recorder
        }
      }
      if (onVisChange && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisChange);
        onVisChange = null;
      }
      if (audioEl) {
        try {
          audioEl.pause();
          audioEl.src = '';
        } catch {
          // ignore
        }
        audioEl = null;
      }
      if (audioCtx) {
        try {
          await audioCtx.close();
        } catch {
          // ignore
        }
        audioCtx = null;
      }
      if (stream) {
        stream.getTracks().forEach((tr) => tr.stop());
      }
      this.exporting = false;
      this.exportCancel = false;
      this.onStateChange(
        this._contextLost
          ? { playing: false, exporting: false, contextLost: true }
          : { playing: false, exporting: false }
      );
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this.exporting) {
      this.exportCancel = true;
    }
    this.pause();

    if (this._onContextLost) {
      this.glCanvas.removeEventListener('webglcontextlost', this._onContextLost, false);
      this._onContextLost = null;
    }
    if (this._onContextRestored) {
      this.glCanvas.removeEventListener('webglcontextrestored', this._onContextRestored, false);
      this._onContextRestored = null;
    }

    const disposed = new Set();
    if (this.dynamicGroup) {
      disposeObject3D(this.dynamicGroup, disposed);
      this.dynamicGroup.clear();
    }
    if (this.borderGroup) {
      disposeObject3D(this.borderGroup, disposed);
      this.borderGroup.clear();
    }
    for (const obj of [
      this.earthMesh,
      this.starsMesh,
      this.atmoMesh,
      this.cloudMesh,
      this.groundGlow,
      this.planeShadow,
      this.bigCar,
      this.bigBus,
      this.bigTrain,
      this.bigPlane,
    ]) {
      if (obj) disposeObject3D(obj, disposed);
    }
    if (this.earthMat) disposeMaterial(this.earthMat, disposed);
    if (this.borderMat) disposeMaterial(this.borderMat, disposed);
    for (const tex of [this.dayTex, this.nightTex]) {
      if (tex && !disposed.has(tex) && typeof tex.dispose === 'function') {
        disposed.add(tex);
        tex.dispose();
      }
    }

    this.scene.clear();
    this.earthMesh = null;
    this.earthMat = null;
    this.borderMat = null;
    this.dayTex = null;
    this.nightTex = null;
    this.legs = [];
    this.pulseRings = [];
    this.shockwaves = [];
    this.nodeMap.clear();
    this.monumentMap.clear();
    this.visitedTimes.clear();
    this.arrivalEvents.clear();
    this.monthColors.clear();
    this.monthTripColors.clear();
    this.tripRanges.clear();
    this.tripById.clear();
    this.ready = false;

    this.renderer.dispose();
  }
}
