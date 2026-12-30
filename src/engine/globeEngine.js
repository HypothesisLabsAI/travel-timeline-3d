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
  MONUMENT_NAMES,
} from '../core/constants.js';
import {
  haversineKm,
  llToUnit,
  llToVec,
  slerpUnit,
  orientOnSphere,
  placeUprightOnGlobe,
} from '../core/geo.js';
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

function disposeGroup(group) {
  if (!group) return;
  group.traverse((obj) => {
    if (obj.geometry && typeof obj.geometry.dispose === 'function') {
      obj.geometry.dispose();
    }
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach((m) => m?.dispose?.());
      } else if (typeof obj.material.dispose === 'function') {
        obj.material.dispose();
      }
    }
  });
  group.clear();
}

export class GlobeReelEngine {
  constructor(hudCanvas, { onTimeUpdate, onStateChange } = {}) {
    this.hudCanvas = hudCanvas;
    this.hudCanvas.width = STAGE_W;
    this.hudCanvas.height = STAGE_H;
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
    this.camSamples = [];
    this.nodeMap = new Map();
    this.monumentMap = new Map();
    this.visitedTimes = new Map();
    this.monthColors = new Map();
    this.pulseRings = [];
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
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Lighting
    const sunLight = new THREE.DirectionalLight('#fff8eb', 2.05);
    sunLight.position.copy(this.sunDir.clone().multiplyScalar(220));
    this.scene.add(sunLight);
    this.scene.add(new THREE.AmbientLight('#8fb8e6', 0.94));
    this.scene.add(new THREE.HemisphereLight('#e0f2fe', '#0b182e', 0.72));
    const rimLight = new THREE.DirectionalLight('#38bdf8', 0.55);
    rimLight.position.set(-140, 80, -140);
    this.scene.add(rimLight);

    // Persistent space & atmosphere layers
    this.scene.add(createStars());
    this.scene.add(createAtmosphere(GLOBE_R));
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

    // Dynamic group cleared on every plan update
    this.dynamicGroup = new THREE.Group();
    this.scene.add(this.dynamicGroup);
    this.earthMat = null;
  }

  async init(initialPlan) {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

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

    dayTex.colorSpace = THREE.SRGBColorSpace;
    nightTex.colorSpace = THREE.SRGBColorSpace;
    dayTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    // Terrain displacement mesh from earth_topo.png
    const tc = document.createElement('canvas');
    tc.width = topoImg.width;
    tc.height = topoImg.height;
    const tx = tc.getContext('2d');
    tx.drawImage(topoImg, 0, 0);
    const tpx = tx.getImageData(0, 0, tc.width, tc.height).data;

    const sGeo = new THREE.SphereGeometry(GLOBE_R, 180, 96);
    const sPos = sGeo.attributes.position;
    const sUv = sGeo.attributes.uv;
    for (let i = 0; i < sPos.count; i++) {
      const u = sUv.getX(i);
      const v = 1.0 - sUv.getY(i);
      const ix = Math.min(tc.width - 1, Math.floor(u * tc.width));
      const iy = Math.min(tc.height - 1, Math.floor(v * tc.height));
      const hVal = tpx[(iy * tc.width + ix) * 4] / 255.0;
      const rr = GLOBE_R + hVal * 1.05;
      const vx = sPos.getX(i);
      const vy = sPos.getY(i);
      const vz = sPos.getZ(i);
      const len = Math.hypot(vx, vy, vz) || 1;
      sPos.setXYZ(i, (vx / len) * rr, (vy / len) * rr, (vz / len) * rr);
    }
    sGeo.computeVertexNormals();

    this.earthMat = new THREE.ShaderMaterial({
      uniforms: {
        uDay: { value: dayTex },
        uNight: { value: nightTex },
        uSun: { value: this.sunDir.clone() },
        uNightMix: { value: 0.0 },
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
        uniform vec3 uSun;
        uniform float uNightMix;
        varying vec2 vUv; varying vec3 vNormalW;
        void main() {
          vec3 day = texture2D(uDay, vUv).rgb;
          vec3 night = texture2D(uNight, vUv).rgb;
          float ndl = max(0.0, dot(vNormalW, normalize(uSun)));
          vec3 graded = pow(max(day, vec3(0.0)), vec3(1.10));
          vec3 litDay = graded * (0.68 + 0.84 * ndl);
          vec3 litNight = graded * 0.14 + night * 1.9;
          gl_FragColor = vec4(mix(litDay, litNight, uNightMix), 1.0);
        }
      `,
    });
    this.scene.add(new THREE.Mesh(sGeo, this.earthMat));

    // Country borders
    if (Array.isArray(bordersRes)) {
      const bMat = new THREE.LineBasicMaterial({ color: '#dbeafe', transparent: true, opacity: 0.26 });
      for (const seg of bordersRes) {
        if (!Array.isArray(seg) || seg.length < 2) continue;
        const bp = seg.map((p) => llToVec(p[0], p[1], GLOBE_R + 0.1));
        this.scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(bp), bMat));
      }
    }

    this.ready = true;
    this.setPlan(initialPlan, { resetTime: true });
  }

  setPlan(plan, { resetTime = false } = {}) {
    if (!this.ready || !plan) return;
    this.plan = plan;
    this.stats = computePlanStats(plan);
    this.duration = plan.durationSec;
    this.introDur = Math.min(2.2, Math.max(1.2, this.duration * 0.095));
    this.outroDur = Math.min(3.2, Math.max(2.0, this.duration * 0.125));

    // Clear previous trip geometry
    disposeGroup(this.dynamicGroup);
    this.legs = [];
    this.nodeMap.clear();
    this.monumentMap.clear();
    this.visitedTimes.clear();
    this.monthColors.clear();
    this.pulseRings = [];

    // Sort active trips chronologically by month for the animation playback
    const activeTrips = [...plan.trips]
      .filter((t) => t.stops.length >= 2)
      .sort((a, b) => a.monthIdx - b.monthIdx);

    if (activeTrips.length > 0) {
      this.homeStop = activeTrips[0].stops[0];
    } else if (plan.trips[0]?.stops[0]) {
      this.homeStop = plan.trips[0].stops[0];
    }

    // Update sun direction softly toward average trip longitude so routes are well-lit
    const allUnits = [];
    for (const tr of activeTrips) {
      this.monthColors.set(tr.monthIdx, tr.color);
      for (const s of tr.stops) {
        allUnits.push(llToUnit(s.lon, s.lat));
      }
    }
    const centroidUnit = allUnits.length
      ? allUnits.reduce((acc, u) => acc.add(u), new THREE.Vector3()).normalize()
      : llToUnit(this.homeStop.lon, this.homeStop.lat);

    // Move sun direction gently toward centroid so user's region stays brightly illuminated
    if (this.earthMat) {
      this.sunDir.copy(centroidUnit.clone().add(new THREE.Vector3(0.25, 0.45, 0.25)).normalize());
      this.earthMat.uniforms.uSun.value.copy(this.sunDir);
    }

    // Compute trip time windows across [introDur, duration - outroDur]
    const playWindow = Math.max(4, this.duration - this.introDur - this.outroDur);
    const flatMeta = [];
    for (const trip of activeTrips) {
      for (let i = 1; i < trip.stops.length; i++) {
        const from = trip.stops[i - 1];
        const to = trip.stops[i];
        const straight = haversineKm(from.lat, from.lon, to.lat, to.lon);
        const distKm =
          typeof to.distanceKm === 'number' && to.distanceKm > 0
            ? to.distanceKm
            : straight * (to.mode === 'flight' ? 1 : 1.18);
        flatMeta.push({ trip, from, to, distKm, mode: to.mode, weight: legWeight(distKm) });
      }
    }

    const totalWeight = flatMeta.reduce((acc, m) => acc + m.weight, 0) || 1;
    let curT = this.introDur;
    let cumKm = 0;

    const placeKey = (s) => `${s.label.toLowerCase()}|${s.lat.toFixed(2)}|${s.lon.toFixed(2)}`;
    const homeKey = placeKey(this.homeStop);
    this.visitedTimes.set(homeKey, 0);

    // Build route tubes & legs
    for (const m of flatMeta) {
      const dur = playWindow * (m.weight / totalWeight);
      const t0 = curT;
      const t1 = curT + dur;
      curT = t1;

      const uA = llToUnit(m.from.lon, m.from.lat);
      const uB = llToUnit(m.to.lon, m.to.lat);
      const isFlight = m.mode === 'flight';
      let samplePos;
      let sampleGround;
      let sampleTan;
      let curve;
      const groundVecs = [];

      if (isFlight) {
        const arcH = Math.max(0.85, Math.min(9.5, m.distKm * 0.002 + 0.72));
        samplePos = (f) => {
          const u = slerpUnit(uA, uB, clamp01(f));
          return u.multiplyScalar(GLOBE_R + 0.14 + arcH * Math.sin(Math.PI * clamp01(f)));
        };
        sampleGround = (f) => slerpUnit(uA, uB, clamp01(f)).multiplyScalar(GLOBE_R + 0.12);
        sampleTan = (f) => {
          const eps = 0.015;
          return samplePos(Math.min(1, f + eps)).sub(samplePos(Math.max(0, f - eps))).normalize();
        };
        const vecs = [];
        for (let i = 0; i <= 64; i++) {
          const f = i / 64;
          vecs.push(samplePos(f));
          groundVecs.push(sampleGround(f));
        }
        curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal');
      } else if (Array.isArray(m.to.routePts) && m.to.routePts.length >= 2) {
        const vecs = m.to.routePts.map((p) => llToVec(p[0], p[1], GLOBE_R + 0.16));
        curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal');
        samplePos = (f) => curve.getPointAt(clamp01(f));
        sampleGround = (f) => {
          const p = curve.getPointAt(clamp01(f));
          return p.clone().normalize().multiplyScalar(p.length() - 0.02);
        };
        sampleTan = (f) => {
          const eps = 0.025;
          const p0 = curve.getPointAt(clamp01(f - eps));
          const p1 = curve.getPointAt(clamp01(f + eps));
          const d = p1.clone().sub(p0);
          return d.lengthSq() > 1e-8 ? d.normalize() : curve.getTangentAt(clamp01(f)).normalize();
        };
      } else {
        // Gentle geodesic curve fallback if no OSRM route is loaded yet
        const vecs = [];
        for (let i = 0; i <= 40; i++) {
          const f = i / 40;
          vecs.push(slerpUnit(uA, uB, f).multiplyScalar(GLOBE_R + 0.16));
        }
        curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal');
        samplePos = (f) => curve.getPointAt(clamp01(f));
        sampleGround = (f) => {
          const p = curve.getPointAt(clamp01(f));
          return p.clone().normalize().multiplyScalar(p.length() - 0.02);
        };
        sampleTan = (f) => curve.getTangentAt(clamp01(f)).normalize();
      }

      const length = curve.getLength();
      const segs = Math.max(96, Math.min(340, Math.round(length * 28)));
      const tubeGeo = new THREE.TubeGeometry(curve, segs, isFlight ? TUBE_R_FLIGHT : TUBE_R_GROUND, 6, false);
      const tubeMat = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        emissive: m.trip.color,
        emissiveIntensity: 1.05,
        roughness: 0.18,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      tubeMesh.geometry.setDrawRange(0, 0);
      this.dynamicGroup.add(tubeMesh);

      const glowGeo = new THREE.TubeGeometry(curve, segs, (isFlight ? TUBE_R_FLIGHT : TUBE_R_GROUND) * 2.15, 6, false);
      const glowMat = new THREE.MeshBasicMaterial({
        color: m.trip.color,
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
      });
      const glowMesh = new THREE.Mesh(glowGeo, glowMat);
      glowMesh.geometry.setDrawRange(0, 0);
      this.dynamicGroup.add(glowMesh);

      let shadowLine = null;
      if (isFlight) {
        const sGeo = new THREE.BufferGeometry().setFromPoints(groundVecs);
        shadowLine = new THREE.Line(
          sGeo,
          new THREE.LineBasicMaterial({ color: m.trip.color, transparent: true, opacity: 0.26 })
        );
        shadowLine.geometry.setDrawRange(0, 0);
        this.dynamicGroup.add(shadowLine);
      }

      const startKm = cumKm;
      const endKm = cumKm + m.distKm;
      cumKm = endKm;

      const toKey = placeKey(m.to);
      if (!this.visitedTimes.has(toKey)) {
        this.visitedTimes.set(toKey, t1 - 0.04);
      }

      this.legs.push({
        trip: m.trip,
        from: m.from,
        to: m.to,
        fromKey: placeKey(m.from),
        toKey,
        mode: m.mode,
        color: m.trip.color,
        distanceKm: m.distKm,
        isNightReturn: isFlight && m.distKm > 3200,
        samplePos,
        sampleGround,
        sampleTan,
        length,
        tubeMesh,
        glowMesh,
        shadowLine,
        totalIndices: tubeGeo.index ? tubeGeo.index.count : tubeGeo.attributes.position.count,
        totalGlowIndices: glowGeo.index ? glowGeo.index.count : glowGeo.attributes.position.count,
        totalShadowVerts: shadowLine ? shadowLine.geometry.attributes.position.count : 0,
        t0,
        t1,
        startKm,
        endKm,
      });
    }

    // Build stop discs & miniature landmarks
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

    // Home pulsing beacon rings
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

    // Build camera timeline using global centroid & max angular spread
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

    // Compute angular radius so outro globe always frames ALL trips nicely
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

    // Gaussian smoothing for silky cinema camera movement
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

    if (!activeLeg || activeFrac <= 0.004 || activeFrac >= 0.996) return;
    const env = Math.min(1, activeFrac / 0.09) * Math.min(1, (1 - activeFrac) / 0.09);
    const pos = activeLeg.samplePos(activeFrac);
    const up = pos.clone().normalize();
    const fwd = activeLeg.sampleTan(activeFrac);
    const userScale = this.plan?.vehicleScale || 1.05;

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
      const topPos = pos.clone().addScaledVector(up, TUBE_R_GROUND + 0.008);
      const s = (0.45 + 0.55 * env) * userScale;
      this.groundGlow.visible = true;
      this.groundGlow.position.copy(pos.clone().addScaledVector(up, TUBE_R_GROUND + 0.003));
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

  _project(vec3) {
    const p = vec3.clone().project(this.camera);
    if (p.z < -1 || p.z > 1) return null;
    const camDir = this.camera.position.clone().sub(vec3).normalize();
    if (vec3.clone().normalize().dot(camDir) < -0.04) return null;
    return [(p.x * 0.5 + 0.5) * STAGE_W, (-p.y * 0.5 + 0.5) * STAGE_H];
  }

  _drawHUD(t, activeLeg, currentKm, activeFrac, nightBlend) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, STAGE_W, STAGE_H);
    ctx.drawImage(this.glCanvas, 0, 0, STAGE_W, STAGE_H);

    // Cinema top & bottom scrims
    const tg = ctx.createLinearGradient(0, 0, 0, 460);
    tg.addColorStop(0, 'rgba(2,5,12,0.95)');
    tg.addColorStop(0.55, 'rgba(2,5,12,0.52)');
    tg.addColorStop(1, 'rgba(2,5,12,0)');
    ctx.fillStyle = tg;
    ctx.fillRect(0, 0, STAGE_W, 460);

    const bg = ctx.createLinearGradient(0, STAGE_H - 520, 0, STAGE_H);
    bg.addColorStop(0, 'rgba(2,5,12,0)');
    bg.addColorStop(0.42, 'rgba(2,5,12,0.62)');
    bg.addColorStop(1, 'rgba(2,5,12,0.96)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, STAGE_H - 520, STAGE_W, 520);

    const outroStartT = this.duration - this.outroDur;
    const isOutro = t >= outroStartT;
    const outroBlend = easeInOutSine(clamp01((t - outroStartT) / 0.75));
    const fontFamily = '"Inter", system-ui, -apple-system, sans-serif';

    // City badges with country code
    const candidateKeys = isOutro
      ? [...this.seenStops.keys()].slice(0, 12)
      : activeLeg
        ? [activeLeg.toKey, ...(activeLeg.fromKey !== activeLeg.toKey ? [activeLeg.fromKey] : [])]
        : [];

    const placed = [];
    for (const key of candidateKeys) {
      const info = this.seenStops.get(key);
      if (!info) continue;
      const s = info.stop;
      const sp = this._project(llToVec(s.lon, s.lat, GLOBE_R + (s.monument && this.plan.showMonuments ? 0.85 : 0.36)));
      if (!sp) continue;
      const [sx, sy] = sp;
      if (sx < 50 || sx > STAGE_W - 50 || sy < 350 || sy > 1430) continue;

      ctx.save();
      ctx.font = `700 22px ${fontFamily}`;
      const cc = s.country && s.country !== 'UN' ? s.country : '•';
      const tw = ctx.measureText(s.label).width;
      const badgeW = 36;
      const pw = tw + badgeW + 26;
      const ph = 40;
      const px = Math.max(24, Math.min(STAGE_W - pw - 24, sx - pw / 2));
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

      // Compact country code pill (reliable across all OSes/fonts)
      ctx.fillStyle = !isOutro && activeLeg && key === activeLeg.toKey ? activeLeg.color : 'rgba(56,189,248,0.24)';
      ctx.beginPath();
      ctx.roundRect(px + 8, py + 8, 30, 24, 5);
      ctx.fill();
      ctx.font = `800 13px ${fontFamily}`;
      ctx.fillStyle = !isOutro && activeLeg && key === activeLeg.toKey ? '#02050c' : '#e0f2fe';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cc, px + 23, py + 20.5);

      ctx.font = `700 22px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.fillText(s.label, px + badgeW + 12, py + ph / 2 + 1);

      if (!isOutro && activeLeg && key === activeLeg.toKey && activeFrac > 0.68) {
        ctx.globalAlpha = easeOutCubic(clamp01((activeFrac - 0.68) / 0.16));
        ctx.font = `800 22px ${fontFamily}`;
        ctx.fillStyle = activeLeg.color;
        ctx.textAlign = 'center';
        ctx.shadowColor = 'rgba(0,0,0,0.92)';
        ctx.shadowBlur = 12;
        ctx.fillText(`+${Math.round(activeLeg.distanceKm).toLocaleString('en-US')} km`, px + pw / 2, py - 14);
      }
      ctx.restore();
    }

    // Opening Title
    if (t < this.introDur + 0.25) {
      const a = easeOutCubic(clamp01(t / 0.4)) * (1 - easeInOutSine(clamp01((t - (this.introDur - 0.5)) / 0.55)));
      ctx.save();
      ctx.globalAlpha = a;
      ctx.textAlign = 'center';
      ctx.font = `800 24px ${fontFamily}`;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(this.plan.eyebrow.toUpperCase(), STAGE_W / 2, 180);
      ctx.font = `900 84px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.82)';
      ctx.shadowBlur = 24;
      ctx.fillText(this.plan.title, STAGE_W / 2, 272);
      ctx.shadowBlur = 0;
      ctx.font = `600 25px ${fontFamily}`;
      ctx.fillStyle = 'rgba(226,232,240,0.92)';
      ctx.fillText(
        `${this.stats.totalTrips} Trips  •  ${this.stats.totalPlaces} Places  •  ${this.stats.totalKm.toLocaleString('en-US')} km`,
        STAGE_W / 2,
        326
      );
      ctx.restore();
    }

    // Active centered hero header + odometer
    if (t >= this.introDur - 0.2 && outroBlend < 0.99 && activeLeg) {
      const hudA = easeOutCubic(clamp01((t - (this.introDur - 0.2)) / 0.35)) * (1 - outroBlend);
      const monthLabel = `${MONTHS_FULL[activeLeg.trip.monthIdx]} ${this.plan.year}`;
      const monName = this.plan.showMonuments && activeLeg.to.monument ? MONUMENT_NAMES[activeLeg.to.monument] : null;
      ctx.save();
      ctx.globalAlpha = hudA;
      ctx.textAlign = 'center';

      ctx.font = `800 22px ${fontFamily}`;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(this.plan.eyebrow.toUpperCase(), STAGE_W / 2, 128);

      ctx.font = `900 72px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.88)';
      ctx.shadowBlur = 24;
      ctx.fillText(monthLabel, STAGE_W / 2, 210);

      ctx.shadowBlur = 0;
      const pillTxt = `${activeLeg.to.label}  •  ${MODE_LABELS[activeLeg.mode]}${monName ? '  •  ' + monName : ''}`;
      ctx.font = `700 22px ${fontFamily}`;
      const ptw = ctx.measureText(pillTxt).width;
      const pillW = Math.min(STAGE_W - 88, ptw + 68);
      const pillH = 44;
      const pillX = (STAGE_W - pillW) / 2;
      const pillY = 236;
      ctx.fillStyle = 'rgba(7, 14, 26, 0.86)';
      ctx.strokeStyle = activeLeg.color;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 22);
      ctx.fill();
      ctx.stroke();
      this._drawModeIcon(activeLeg.mode, pillX + 26, pillY + pillH / 2, 22, activeLeg.color);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillTxt, pillX + 46, pillY + pillH / 2 + 1);

      if (activeLeg.mode === 'flight') {
        const altStr = activeLeg.distanceKm > 650 ? 'ALT 35,000 FT' : 'ALT 24,000 FT';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'alphabetic';
        ctx.font = `700 17px ${fontFamily}`;
        ctx.fillStyle = 'rgba(203,213,225,0.82)';
        ctx.fillText(nightBlend > 0.2 ? `NIGHT FLIGHT  •  ${altStr}` : altStr, STAGE_W / 2, 308);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `900 94px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.88)';
      ctx.shadowBlur = 24;
      ctx.fillText(Math.round(currentKm).toLocaleString('en-US'), STAGE_W / 2, 1602);
      ctx.shadowBlur = 0;
      ctx.font = `800 20px ${fontFamily}`;
      ctx.fillStyle = activeLeg.color;
      ctx.fillText(`KILOMETRES · APPROX.  •  ${activeLeg.trip.name.toUpperCase()}`, STAGE_W / 2, 1640);
      ctx.restore();
    }

    // Outro summary globe stats
    if (outroBlend > 0.01) {
      ctx.save();
      ctx.globalAlpha = outroBlend;
      ctx.textAlign = 'center';
      ctx.font = `800 24px ${fontFamily}`;
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(this.plan.eyebrow.toUpperCase(), STAGE_W / 2, 168);
      ctx.font = `900 104px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(0,0,0,0.88)';
      ctx.shadowBlur = 26;
      ctx.fillText(`${this.stats.totalKm.toLocaleString('en-US')} KM`, STAGE_W / 2, 272);
      ctx.shadowBlur = 12;
      ctx.font = `700 24px ${fontFamily}`;
      ctx.fillStyle = 'rgba(226,232,240,0.92)';
      ctx.fillText(this.plan.title.toUpperCase(), STAGE_W / 2, 322);

      const cw = 900;
      const ch = 122;
      const cx = (STAGE_W - cw) / 2;
      const cy = 1508;
      ctx.shadowBlur = 0;
      ctx.fillStyle = 'rgba(7,14,26,0.86)';
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(cx, cy, cw, ch, 24);
      ctx.fill();
      ctx.stroke();

      [
        { v: String(this.stats.totalPlaces), l: 'PLACES' },
        { v: String(this.stats.totalTrips), l: 'TRIPS' },
        { v: String(this.stats.totalCountries), l: this.stats.totalCountries === 1 ? 'COUNTRY' : 'COUNTRIES' },
        { v: String(this.stats.totalModes), l: this.stats.totalModes === 1 ? 'MODE' : 'MODES' },
      ].forEach((st, i) => {
        const sx = cx + (cw / 4) * (i + 0.5);
        ctx.font = `900 46px ${fontFamily}`;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(st.v, sx, cy + 60);
        ctx.font = `700 18px ${fontFamily}`;
        ctx.fillStyle = 'rgba(203,213,225,0.86)';
        ctx.fillText(st.l, sx, cy + 94);
      });
      ctx.restore();
    }

    // Full-width 12-month color strip with always-colorful trip month labels
    if (t >= Math.max(0.6, this.introDur - 0.4)) {
      const barAlpha = easeOutCubic(clamp01((t - Math.max(0.6, this.introDur - 0.4)) / 0.35));
      const activeMonthIdx = isOutro ? -1 : activeLeg ? activeLeg.trip.monthIdx : -1;
      const activeTripProg = (() => {
        if (!activeLeg || isOutro) return 0;
        const tLegs = this.legs.filter((l) => l.trip.id === activeLeg.trip.id);
        if (!tLegs.length) return 0;
        return clamp01((t - tLegs[0].t0) / Math.max(0.01, tLegs[tLegs.length - 1].t1 - tLegs[0].t0));
      })();

      const padX = 44;
      const gap = 8;
      const barTotalW = STAGE_W - padX * 2;
      const segW = (barTotalW - gap * 11) / 12;
      const barCenterY = 1712;

      ctx.save();
      ctx.globalAlpha = barAlpha;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      MONTHS_SHORT.forEach((mLabel, mIdx) => {
        const sx = padX + mIdx * (segW + gap);
        const tripColor = this.monthColors.get(mIdx) || null;
        const isActive = !isOutro && mIdx === activeMonthIdx;
        const isPast = isOutro ? Boolean(tripColor) : activeMonthIdx >= 0 && mIdx < activeMonthIdx;

        const h = isActive ? 14 : tripColor ? (isOutro || isPast ? 10 : 7) : 4;
        const y = barCenterY - h / 2;

        ctx.shadowBlur = 0;
        if (tripColor && !isActive && !isPast) {
          ctx.save();
          ctx.globalAlpha = barAlpha * 0.45;
          ctx.fillStyle = tripColor;
          ctx.beginPath();
          ctx.roundRect(sx, y, segW, h, h / 2);
          ctx.fill();
          ctx.restore();
        } else {
          ctx.fillStyle = isActive ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.16)';
          ctx.beginPath();
          ctx.roundRect(sx, y, segW, h, h / 2);
          ctx.fill();
        }

        if (isActive && tripColor) {
          const fw = Math.max(h, segW * Math.max(0.24, activeTripProg));
          ctx.shadowColor = tripColor;
          ctx.shadowBlur = 18;
          ctx.fillStyle = tripColor;
          ctx.beginPath();
          ctx.roundRect(sx, y, fw, h, h / 2);
          ctx.fill();
        } else if (isPast && tripColor) {
          ctx.shadowColor = tripColor;
          ctx.shadowBlur = isOutro ? 12 : 6;
          ctx.fillStyle = tripColor;
          ctx.beginPath();
          ctx.roundRect(sx, y, segW, h, h / 2);
          ctx.fill();
        }

        const labelY = barCenterY + 38;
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

        ctx.shadowBlur = tripColor ? (isActive || isOutro ? 12 : 6) : 0;
        ctx.shadowColor = tripColor || 'rgba(0,0,0,0.9)';
        if (tripColor) {
          ctx.font = isActive
            ? `900 24px ${fontFamily}`
            : isOutro
              ? `900 23px ${fontFamily}`
              : `800 21px ${fontFamily}`;
          ctx.fillStyle = tripColor;
        } else {
          ctx.font = `600 17px ${fontFamily}`;
          ctx.fillStyle = 'rgba(203,213,225,0.58)';
        }
        ctx.fillText(mLabel, sx + segW / 2, labelY + 1);
      });
      ctx.restore();
    }

    // Attribution footer
    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.textAlign = 'center';
    ctx.font = `600 16px ${fontFamily}`;
    ctx.fillStyle = '#CBD5E1';
    ctx.fillText('NASA Blue & Black Marble  •  Natural Earth  •  © OSM', STAGE_W / 2, 1868);
    ctx.restore();
  }

  renderAt(t) {
    if (!this.ready || !this.plan) return;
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

    let activeLeg = null;
    let activeFrac = 0;
    let currentKm = 0;
    let nightBlend = 0;

    for (const leg of this.legs) {
      if (clampedT >= leg.t1) {
        leg.tubeMesh.geometry.setDrawRange(0, leg.totalIndices);
        leg.glowMesh.geometry.setDrawRange(0, leg.totalGlowIndices);
        if (leg.shadowLine) leg.shadowLine.geometry.setDrawRange(0, leg.totalShadowVerts);
        currentKm = leg.endKm;
        activeLeg = leg;
      } else if (clampedT >= leg.t0 && clampedT < leg.t1) {
        const f = easeInOutSine(clamp01((clampedT - leg.t0) / (leg.t1 - leg.t0)));
        leg.tubeMesh.geometry.setDrawRange(0, Math.floor((leg.totalIndices * f) / 36) * 36);
        leg.glowMesh.geometry.setDrawRange(0, Math.floor((leg.totalGlowIndices * f) / 36) * 36);
        if (leg.shadowLine) leg.shadowLine.geometry.setDrawRange(0, Math.floor(leg.totalShadowVerts * f));
        currentKm = lerp(leg.startKm, leg.endKm, f);
        activeLeg = leg;
        activeFrac = f;
        if (leg.isNightReturn) nightBlend = Math.sin(f * Math.PI);
      } else {
        leg.tubeMesh.geometry.setDrawRange(0, 0);
        leg.glowMesh.geometry.setDrawRange(0, 0);
        if (leg.shadowLine) leg.shadowLine.geometry.setDrawRange(0, 0);
      }
    }

    if (this.earthMat) {
      this.earthMat.uniforms.uNightMix.value = nightBlend * 0.85;
    }

    const outroStartT = this.duration - this.outroDur;
    const isOutro = clampedT >= outroStartT;
    const outroShrink = isOutro ? 1 - easeInOutSine(clamp01((clampedT - outroStartT) / 0.9)) * 0.65 : 1.0;

    for (const [k, mesh] of this.nodeMap) {
      const vt = this.visitedTimes.get(k);
      mesh.visible = vt !== undefined && clampedT >= vt;
    }
    for (const [k, mon] of this.monumentMap) {
      const vt = this.visitedTimes.get(k);
      if (vt === 0) {
        mon.visible = true;
        mon.scale.setScalar(0.68 * outroShrink);
      } else if (vt !== undefined && clampedT >= vt - 0.35) {
        mon.visible = true;
        const age = clamp01((clampedT - (vt - 0.35)) / 0.32);
        mon.scale.setScalar(Math.max(0.01, easeOutBack(age) * 0.7 * outroShrink));
      } else {
        mon.visible = false;
      }
    }

    this._updateVehicle(activeLeg, activeFrac);
    this.renderer.render(this.scene, this.camera);
    this._drawHUD(clampedT, activeLeg, currentKm, activeFrac, nightBlend);
  }

  play() {
    if (this.exporting || this.playing) return;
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
    if (this.exporting) return;
    this.renderAt(t);
    this.onTimeUpdate(this.currentTime, this.duration);
  }

  cancelExport() {
    this.exportCancel = true;
  }

  async exportVideo(onProgress = () => {}) {
    if (this.exporting) return null;
    if (typeof MediaRecorder === 'undefined' || typeof this.hudCanvas.captureStream !== 'function') {
      throw new Error('Video recording is not supported in this browser. Try Chrome, Edge, or Safari.');
    }

    this.pause();
    this.exporting = true;
    this.exportCancel = false;
    this.onStateChange({ playing: false, exporting: true });

    const candidates = [
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const stream = this.hudCanvas.captureStream(30);
    const recorder = new MediaRecorder(
      stream,
      mimeType ? { mimeType, videoBitsPerSecond: 6_500_000 } : { videoBitsPerSecond: 6_500_000 }
    );

    const chunks = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    const donePromise = new Promise((resolve, reject) => {
      recorder.onstop = () => {
        if (this.exportCancel) {
          resolve(null);
          return;
        }
        const finalType = mimeType || 'video/webm';
        const ext = finalType.includes('mp4') ? 'mp4' : 'webm';
        resolve({ blob: new Blob(chunks, { type: finalType }), ext, mimeType: finalType });
      };
      recorder.onerror = (ev) => reject(ev.error || new Error('Recording failed.'));
    });

    this.renderAt(0);
    recorder.start(100);
    const startTs = performance.now();
    const totalMs = this.duration * 1000;

    try {
      await new Promise((resolve) => {
        const step = (now) => {
          if (this.exportCancel) {
            resolve();
            return;
          }
          const elapsed = now - startTs;
          const t = Math.min(this.duration, elapsed / 1000);
          this.renderAt(t);
          this.onTimeUpdate(t, this.duration);
          onProgress(clamp01(elapsed / totalMs), t, this.duration);
          if (elapsed >= totalMs) {
            resolve();
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });

      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
      return await donePromise;
    } finally {
      stream.getTracks().forEach((tr) => tr.stop());
      this.exporting = false;
      this.exportCancel = false;
      this.onStateChange({ playing: false, exporting: false });
    }
  }

  dispose() {
    this.pause();
    disposeGroup(this.dynamicGroup);
    this.renderer.dispose();
  }
}
