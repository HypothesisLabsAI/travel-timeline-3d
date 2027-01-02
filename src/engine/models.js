import * as THREE from 'three';

export function createStars() {
  const n = 2000;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  let seed = 5521;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < n; i++) {
    const th = rnd() * Math.PI * 2;
    const ph = Math.acos(2 * rnd() - 1);
    const rr = 220 + rnd() * 200;
    pos[i * 3] = rr * Math.sin(ph) * Math.cos(th);
    pos[i * 3 + 1] = rr * Math.cos(ph);
    pos[i * 3 + 2] = rr * Math.sin(ph) * Math.sin(th);
    const b = 0.52 + rnd() * 0.48;
    col[i * 3] = b * 0.92;
    col[i * 3 + 1] = b * 0.96;
    col[i * 3 + 2] = b;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return new THREE.Points(
    g,
    new THREE.PointsMaterial({ size: 1.15, vertexColors: true, transparent: true, opacity: 0.76 })
  );
}

export function createAtmosphere(radius) {
  const g = new THREE.SphereGeometry(radius * 1.1, 64, 48);
  const m = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color('#22d3ee') } },
    vertexShader: `
      varying vec3 vN, vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying vec3 vN, vV;
      void main() {
        float rim = pow(clamp(1.0 - max(0.0, dot(vN, vV)), 0.0, 1.0), 3.8);
        gl_FragColor = vec4(uColor * 1.4, rim * 0.58);
      }
    `,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
  });
  return new THREE.Mesh(g, m);
}

export function createClouds(radius) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const x = c.getContext('2d');
  x.clearRect(0, 0, 1024, 512);
  let seed = 8899;
  const rnd = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 360; i++) {
    const cx = rnd() * 1024;
    const cy = rnd() * 512;
    const rx = 20 + rnd() * 88;
    const ry = 8 + rnd() * 24;
    const grad = x.createRadialGradient(cx, cy, 2, cx, cy, rx);
    grad.addColorStop(0, `rgba(255,255,255,${0.04 + rnd() * 0.1})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    x.save();
    x.translate(cx, cy);
    x.scale(1, ry / rx);
    x.fillStyle = grad;
    x.beginPath();
    x.arc(0, 0, rx, 0, Math.PI * 2);
    x.fill();
    x.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  return new THREE.Mesh(
    new THREE.SphereGeometry(radius + 1.05, 64, 40),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.34, depthWrite: false })
  );
}

export function createGroundContactGlow() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(32, 32, 3, 32, 32, 30);
  g.addColorStop(0, 'rgba(0,0,0,0.78)');
  g.addColorStop(0.55, 'rgba(0,0,0,0.38)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95, 0.95),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false })
  );
  mesh.rotation.x = -Math.PI / 2;
  const grp = new THREE.Group();
  grp.add(mesh);
  return grp;
}

export function buildBigCar() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#ef4444',
    emissive: '#b91c1c',
    emissiveIntensity: 0.42,
    roughness: 0.22,
    metalness: 0.32,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    emissive: '#e2e8f0',
    emissiveIntensity: 0.22,
    roughness: 0.2,
  });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#09111f', roughness: 0.1, metalness: 0.8 });
  const tireMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.85 });
  const railMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.65, roughness: 0.25 });
  const headMat = new THREE.MeshBasicMaterial({ color: '#fef08a' });
  const tailMat = new THREE.MeshBasicMaterial({ color: '#ff2d55' });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.14, 0.58), bodyMat);
  body.position.y = 0.11;
  g.add(body);
  g.userData.bodyMat = bodyMat;

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.13, 0.33), roofMat);
  cabin.position.set(0, 0.23, -0.04);
  g.add(cabin);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.088, 0.28), glassMat);
  glass.position.set(0, 0.22, -0.04);
  g.add(glass);

  for (const sx of [-0.11, 0.11]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.018, 0.26), railMat);
    rail.position.set(sx, 0.305, -0.04);
    g.add(rail);
  }
  const wg = new THREE.CylinderGeometry(0.068, 0.068, 0.062, 12);
  wg.rotateZ(Math.PI / 2);
  for (const sx of [-0.165, 0.165]) {
    for (const sz of [-0.17, 0.17]) {
      const w = new THREE.Mesh(wg, tireMat);
      w.position.set(sx, 0.068, sz);
      g.add(w);
    }
  }
  for (const sx of [-0.105, 0.105]) {
    const hl = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), headMat);
    hl.position.set(sx, 0.115, 0.295);
    g.add(hl);
    const tl = new THREE.Mesh(new THREE.SphereGeometry(0.028, 8, 8), tailMat);
    tl.position.set(sx, 0.115, -0.295);
    g.add(tl);
  }
  return g;
}

export function buildBigBus() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    emissive: '#e2e8f0',
    emissiveIntensity: 0.28,
    roughness: 0.22,
    metalness: 0.18,
  });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#09111f', roughness: 0.08, metalness: 0.85 });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: '#FFB830',
    emissive: '#FFB830',
    emissiveIntensity: 0.85,
    roughness: 0.25,
  });
  const acMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.35, metalness: 0.35 });
  const tireMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.85 });
  const headMat = new THREE.MeshBasicMaterial({ color: '#fef08a' });

  const shell = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.3, 0.76), bodyMat);
  shell.position.y = 0.2;
  g.add(shell);
  const wins = new THREE.Mesh(new THREE.BoxGeometry(0.356, 0.11, 0.68), glassMat);
  wins.position.set(0, 0.255, 0.02);
  g.add(wins);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.055, 0.74), stripeMat);
  stripe.position.set(0, 0.145, 0);
  g.add(stripe);
  g.userData.stripeMat = stripeMat;

  for (const sz of [-0.14, 0.16]) {
    const ac = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.052, 0.16), acMat);
    ac.position.set(0, 0.375, sz);
    g.add(ac);
  }
  const wg = new THREE.CylinderGeometry(0.068, 0.068, 0.064, 12);
  wg.rotateZ(Math.PI / 2);
  for (const sx of [-0.17, 0.17]) {
    for (const sz of [-0.23, 0.22]) {
      const w = new THREE.Mesh(wg, tireMat);
      w.position.set(sx, 0.068, sz);
      g.add(w);
    }
  }
  for (const sx of [-0.11, 0.11]) {
    const hl = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), headMat);
    hl.position.set(sx, 0.105, 0.388);
    g.add(hl);
  }
  return g;
}

export function buildBigTrain() {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: '#e2e8f0',
    emissive: '#94a3b8',
    emissiveIntensity: 0.22,
    roughness: 0.2,
    metalness: 0.45,
  });
  const glassMat = new THREE.MeshStandardMaterial({ color: '#09111f', roughness: 0.08, metalness: 0.88 });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: '#FFB830',
    emissive: '#FFB830',
    emissiveIntensity: 0.9,
    roughness: 0.22,
  });
  const roofMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.38, metalness: 0.6 });
  const headMat = new THREE.MeshBasicMaterial({ color: '#e0f2fe' });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.24, 0.64), bodyMat);
  body.position.set(0, 0.17, -0.05);
  g.add(body);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.17, 0.3, 14), bodyMat);
  nose.rotation.x = Math.PI / 2;
  nose.scale.set(0.95, 1.0, 0.72);
  nose.position.set(0, 0.13, 0.39);
  g.add(nose);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.086, 0.16), glassMat);
  visor.position.set(0, 0.22, 0.26);
  visor.rotation.x = 0.28;
  g.add(visor);
  const wins = new THREE.Mesh(new THREE.BoxGeometry(0.326, 0.075, 0.56), glassMat);
  wins.position.set(0, 0.2, -0.07);
  g.add(wins);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.33, 0.052, 0.62), stripeMat);
  stripe.position.set(0, 0.115, -0.04);
  g.add(stripe);
  g.userData.stripeMat = stripeMat;

  const pantoBase = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.036, 0.2), roofMat);
  pantoBase.position.set(0, 0.31, -0.15);
  g.add(pantoBase);
  const pantoWire = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.026, 0.038), stripeMat);
  pantoWire.position.set(0, 0.35, -0.15);
  g.add(pantoWire);
  const hl = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), headMat);
  hl.position.set(0, 0.13, 0.54);
  g.add(hl);
  return g;
}

export function buildBigPlane() {
  const g = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({
    color: '#f8fafc',
    emissive: '#cbd5e1',
    emissiveIntensity: 0.15,
    roughness: 0.2,
    metalness: 0.38,
  });
  const dark = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.26 });
  const trim = new THREE.MeshStandardMaterial({
    color: '#38bdf8',
    emissive: '#0284c7',
    emissiveIntensity: 0.5,
    roughness: 0.24,
  });

  const fuse = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 1.36, 14), body);
  fuse.rotation.x = Math.PI / 2;
  g.add(fuse);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), body);
  nose.scale.set(1, 0.9, 1.85);
  nose.position.set(0, -0.01, 0.65);
  g.add(nose);
  const tail = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.46, 12), body);
  tail.rotation.x = -Math.PI / 2;
  tail.position.set(0, 0.02, -0.89);
  g.add(tail);
  const glass = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.052, 0.15), dark);
  glass.position.set(0, 0.08, 0.61);
  g.add(glass);

  const ws = new THREE.Shape();
  ws.moveTo(0, 0.25);
  ws.lineTo(1.12, -0.22);
  ws.lineTo(1.12, -0.35);
  ws.lineTo(0, -0.14);
  ws.lineTo(-1.12, -0.35);
  ws.lineTo(-1.12, -0.22);
  ws.closePath();
  const wings = new THREE.Mesh(new THREE.ExtrudeGeometry(ws, { depth: 0.036, bevelEnabled: false }), body);
  wings.rotation.x = Math.PI / 2;
  wings.position.set(0, -0.01, 0.14);
  g.add(wings);

  for (const s of [-1, 1]) {
    const wl = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.15, 0.11), trim);
    wl.position.set(s * 1.11, 0.06, -0.2);
    wl.rotation.z = s * -0.18;
    g.add(wl);
    const eng = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.055, 0.32, 12), trim);
    eng.rotation.x = Math.PI / 2;
    eng.position.set(s * 0.4, -0.09, 0.15);
    g.add(eng);
  }

  const ht = new THREE.Shape();
  ht.moveTo(0, 0.12);
  ht.lineTo(0.42, -0.1);
  ht.lineTo(0.42, -0.17);
  ht.lineTo(0, -0.07);
  ht.lineTo(-0.42, -0.17);
  ht.lineTo(-0.42, -0.1);
  ht.closePath();
  const hTail = new THREE.Mesh(new THREE.ExtrudeGeometry(ht, { depth: 0.026, bevelEnabled: false }), body);
  hTail.rotation.x = Math.PI / 2;
  hTail.position.set(0, 0.06, -0.8);
  g.add(hTail);

  const vt = new THREE.Shape();
  vt.moveTo(0, 0);
  vt.lineTo(0.3, 0);
  vt.lineTo(0.4, 0.42);
  vt.lineTo(0.22, 0.42);
  vt.closePath();
  const vFin = new THREE.Mesh(new THREE.ExtrudeGeometry(vt, { depth: 0.03, bevelEnabled: false }), trim);
  vFin.rotation.y = Math.PI / 2;
  vFin.position.set(-0.015, 0.05, -0.64);
  g.add(vFin);
  g.userData.trimMat = trim;

  const pL = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), new THREE.MeshBasicMaterial({ color: '#ff3b30' }));
  pL.position.set(-1.12, 0.02, -0.2);
  g.add(pL);
  const pR = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), new THREE.MeshBasicMaterial({ color: '#34c759' }));
  pR.position.set(1.12, 0.02, -0.2);
  g.add(pR);
  return g;
}

export function buildPlaneShadow() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const x = c.getContext('2d');
  const grad = x.createRadialGradient(64, 64, 4, 64, 64, 58);
  grad.addColorStop(0, 'rgba(0,0,0,0.62)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = grad;
  x.fillRect(0, 0, 128, 128);
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(2.3, 2.3),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false })
  );
  m.rotation.x = -Math.PI / 2;
  const grp = new THREE.Group();
  grp.add(m);
  return grp;
}

export function buildMonument(type) {
  const g = new THREE.Group();
  const baseMat = new THREE.MeshStandardMaterial({ color: '#142238', roughness: 0.45, metalness: 0.3 });
  const stone = new THREE.MeshStandardMaterial({ color: '#e7dfd3', roughness: 0.6 });
  const white = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.35 });
  const gold = new THREE.MeshStandardMaterial({
    color: '#fbbf24',
    roughness: 0.25,
    metalness: 0.85,
    emissive: '#b45309',
    emissiveIntensity: 0.25,
  });
  const aqua = new THREE.MeshStandardMaterial({ color: '#22d3ee', roughness: 0.2, metalness: 0.3 });

  const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.44, 0.08, 20), baseMat);
  pad.position.y = 0.04;
  g.add(pad);

  const box = (w, h, d, m, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  };
  const cyl = (rt, rb, h, m, x = 0, y = 0, z = 0, s = 12) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, s), m);
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  };

  if (type === 'shaniwar_wada') {
    box(0.5, 0.26, 0.42, stone, 0, 0.21, 0);
    box(0.18, 0.19, 0.44, new THREE.MeshStandardMaterial({ color: '#1e1b18' }), 0, 0.16, 0);
    cyl(0.08, 0.09, 0.34, stone, -0.24, 0.25, 0.18, 10);
    cyl(0.08, 0.09, 0.34, stone, 0.24, 0.25, 0.18, 10);
    cyl(0.008, 0.008, 0.24, gold, -0.24, 0.52, 0.18, 6);
    box(0.13, 0.06, 0.014, new THREE.MeshBasicMaterial({ color: '#f97316' }), -0.17, 0.58, 0.18);
  } else if (type === 'charminar') {
    box(0.32, 0.32, 0.32, white, 0, 0.24, 0);
    for (const sx of [-0.17, 0.17]) {
      for (const sz of [-0.17, 0.17]) {
        cyl(0.032, 0.04, 0.54, white, sx, 0.34, sz, 10);
        const dm = new THREE.Mesh(new THREE.SphereGeometry(0.044, 10, 8), gold);
        dm.position.set(sx, 0.62, sz);
        g.add(dm);
      }
    }
  } else if (type === 'meenakshi') {
    ['#ec4899', '#fbbf24', '#10b981', '#38bdf8', '#f8fafc'].forEach((c, i) => {
      box(0.44 - i * 0.068, 0.085, 0.34 - i * 0.05, new THREE.MeshStandardMaterial({ color: c, roughness: 0.42 }), 0, 0.12 + i * 0.082, 0);
    });
  } else if (type === 'pamban_bridge') {
    const water = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 20), aqua);
    water.position.y = 0.065;
    g.add(water);
    box(0.84, 0.05, 0.16, new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.5 }), 0, 0.22, 0);
    for (const x of [-0.3, -0.1, 0.1, 0.3]) box(0.04, 0.18, 0.14, stone, x, 0.13, 0);
  } else if (type === 'padmanabhaswamy' || type === 'mahalaxmi') {
    for (let i = 0; i < 5; i++) box(0.42 - i * 0.065, 0.085, 0.32 - i * 0.046, i === 4 ? gold : stone, 0, 0.12 + i * 0.085, 0);
  } else if (type === 'lighthouse_cliff') {
    box(0.46, 0.18, 0.4, new THREE.MeshStandardMaterial({ color: '#b45309' }), 0, 0.17, 0);
    cyl(0.04, 0.06, 0.4, white, 0.06, 0.42, 0, 12);
    const lb = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), new THREE.MeshBasicMaterial({ color: '#fef08a' }));
    lb.position.set(0.06, 0.64, 0);
    g.add(lb);
  } else if (type === 'fishing_nets') {
    const water = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 20), aqua);
    water.position.y = 0.065;
    g.add(water);
    const arm = box(0.48, 0.024, 0.024, new THREE.MeshStandardMaterial({ color: '#78350f' }), 0.05, 0.32, 0);
    arm.rotation.z = 0.4;
    const net = new THREE.Mesh(
      new THREE.PlaneGeometry(0.28, 0.28),
      new THREE.MeshBasicMaterial({ color: '#cbd5e1', side: THREE.DoubleSide, transparent: true, opacity: 0.72 })
    );
    net.position.set(0.2, 0.22, 0);
    net.rotation.x = -Math.PI / 2.2;
    g.add(net);
  } else if (type === 'vidhana_soudha') {
    box(0.56, 0.22, 0.32, white, 0, 0.19, 0);
    const d = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), white);
    d.position.set(0, 0.35, 0);
    g.add(d);
    for (const sx of [-0.21, 0.21]) {
      const sd = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), gold);
      sd.position.set(sx, 0.33, 0);
      g.add(sd);
    }
  } else if (type === 'bibi_ka_maqbara') {
    box(0.36, 0.22, 0.36, white, 0, 0.19, 0);
    const dm = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), white);
    dm.scale.set(1, 1.2, 1);
    dm.position.set(0, 0.39, 0);
    g.add(dm);
    for (const sx of [-0.23, 0.23]) {
      for (const sz of [-0.23, 0.23]) cyl(0.018, 0.024, 0.42, white, sx, 0.26, sz, 8);
    }
  } else if (type === 'india_gate') {
    box(0.13, 0.44, 0.18, stone, -0.17, 0.3, 0);
    box(0.13, 0.44, 0.18, stone, 0.17, 0.3, 0);
    box(0.5, 0.15, 0.22, stone, 0, 0.54, 0);
  } else if (type === 'golden_temple') {
    const pool = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 20), aqua);
    pool.position.y = 0.065;
    g.add(pool);
    box(0.28, 0.24, 0.28, gold, 0, 0.2, 0);
    const dm = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), gold);
    dm.position.set(0, 0.37, 0);
    g.add(dm);
  } else if (type === 'stupa') {
    box(0.36, 0.14, 0.36, white, 0, 0.15, 0);
    const dm = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), white);
    dm.position.set(0, 0.32, 0);
    g.add(dm);
    cyl(0.008, 0.048, 0.26, gold, 0, 0.54, 0, 10);
  } else if (type === 'pine_pagoda') {
    const grass = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 20), new THREE.MeshStandardMaterial({ color: '#16a34a' }));
    grass.position.y = 0.065;
    g.add(grass);
    for (const [px, pz, s] of [
      [-0.2, -0.09, 1.0],
      [0.2, -0.07, 0.9],
      [-0.14, 0.17, 0.78],
    ]) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.075 * s, 0.32 * s, 8), new THREE.MeshStandardMaterial({ color: '#14532d' }));
      cone.position.set(px, 0.22 * s, pz);
      g.add(cone);
    }
    box(0.15, 0.17, 0.15, new THREE.MeshStandardMaterial({ color: '#dc2626' }), 0.04, 0.16, 0.04);
  } else if (type === 'gateway_of_india') {
    box(0.15, 0.42, 0.2, stone, -0.19, 0.29, 0);
    box(0.15, 0.42, 0.2, stone, 0.19, 0.29, 0);
    box(0.56, 0.15, 0.24, stone, 0, 0.52, 0);
    const d = new THREE.Mesh(new THREE.SphereGeometry(0.095, 12, 10), gold);
    d.position.set(0, 0.61, 0);
    g.add(d);
    for (const sx of [-0.24, 0.24]) {
      const sd = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), gold);
      sd.position.set(sx, 0.61, 0);
      g.add(sd);
    }
  } else if (type === 'one_pillar_pagoda') {
    const pond = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.04, 20), aqua);
    pond.position.y = 0.065;
    g.add(pond);
    cyl(0.05, 0.06, 0.22, stone, 0, 0.19, 0, 10);
    const rf = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.16, 4), gold);
    rf.rotation.y = Math.PI / 4;
    rf.position.set(0, 0.39, 0);
    g.add(rf);
  } else if (type === 'fansipan_terraces') {
    ['#15803d', '#16a34a', '#22c55e', '#4ade80'].forEach((c, i) => {
      cyl(0.34 - i * 0.072, 0.38 - i * 0.072, 0.085, new THREE.MeshStandardMaterial({ color: c }), 0, 0.12 + i * 0.082, 0, 16);
    });
    cyl(0.012, 0.012, 0.2, gold, 0, 0.5, 0, 6);
  } else if (type === 'karst_bay') {
    const sea = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 20), aqua);
    sea.position.y = 0.065;
    g.add(sea);
    for (const [kx, kz, kh, kr] of [
      [-0.14, 0.06, 0.38, 0.08],
      [0.12, -0.05, 0.44, 0.075],
      [0.02, 0.17, 0.26, 0.065],
    ]) {
      cyl(kr * 0.65, kr, kh, new THREE.MeshStandardMaterial({ color: '#14532d' }), kx, 0.08 + kh / 2, kz, 8);
    }
  } else if (type === 'golden_bridge') {
    const arc = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.036, 8, 24, Math.PI), gold);
    arc.position.set(0, 0.2, 0);
    arc.rotation.x = Math.PI / 6;
    g.add(arc);
    for (const sx of [-0.22, 0.22]) box(0.095, 0.2, 0.11, white, sx, 0.18, 0.04);
  } else if (type === 'cable_car') {
    const sea = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.04, 20), aqua);
    sea.position.y = 0.065;
    g.add(sea);
    cyl(0.028, 0.042, 0.46, white, -0.22, 0.28, 0, 8);
    cyl(0.028, 0.042, 0.46, white, 0.22, 0.28, 0, 8);
    box(0.48, 0.016, 0.016, new THREE.MeshBasicMaterial({ color: '#cbd5e1' }), 0, 0.49, 0);
    box(0.095, 0.078, 0.078, new THREE.MeshStandardMaterial({ color: '#ef4444' }), 0, 0.4, 0);
  } else if (type === 'bitexco_tower') {
    const tw = cyl(0.078, 0.128, 0.64, new THREE.MeshStandardMaterial({ color: '#38bdf8', metalness: 0.65, roughness: 0.2 }), 0, 0.38, 0, 12);
    tw.scale.set(1.2, 1, 0.8);
    cyl(0.078, 0.078, 0.022, white, 0.13, 0.56, 0, 12);
  } else if (type === 'eiffel_tower') {
    const iron = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.72, roughness: 0.34 });
    cyl(0.06, 0.22, 0.24, iron, 0, 0.2, 0, 4);
    cyl(0.032, 0.09, 0.28, iron, 0, 0.44, 0, 4);
    box(0.24, 0.032, 0.24, gold, 0, 0.31, 0);
    box(0.14, 0.026, 0.14, gold, 0, 0.46, 0);
    cyl(0.01, 0.024, 0.28, iron, 0, 0.71, 0, 6);
  } else if (type === 'colosseum') {
    const stone = new THREE.MeshStandardMaterial({ color: '#e7d5be', roughness: 0.75 });
    const inner = new THREE.MeshStandardMaterial({ color: '#9c8365', roughness: 0.85 });
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.29, 0.24, 24, 1, true), stone);
    wall.position.y = 0.2;
    g.add(wall);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.025, 8, 28), stone);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.32;
    g.add(rim);
    cyl(0.22, 0.22, 0.1, inner, 0, 0.13, 0, 20);
  } else if (type === 'torii_gate') {
    const verm = new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.45 });
    const dark = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.6 });
    cyl(0.028, 0.034, 0.44, verm, -0.17, 0.3, 0, 8);
    cyl(0.028, 0.034, 0.44, verm, 0.17, 0.3, 0, 8);
    box(0.46, 0.04, 0.055, verm, 0, 0.42, 0);
    box(0.56, 0.045, 0.075, verm, 0, 0.52, 0);
    box(0.6, 0.026, 0.09, dark, 0, 0.552, 0);
  } else if (type === 'clock_tower') {
    const warmStone = new THREE.MeshStandardMaterial({ color: '#d6c7a9', roughness: 0.68 });
    const roof = new THREE.MeshStandardMaterial({ color: '#334155', metalness: 0.4, roughness: 0.5 });
    box(0.18, 0.52, 0.18, warmStone, 0, 0.34, 0);
    box(0.21, 0.14, 0.21, gold, 0, 0.55, 0);
    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.24, 4), roof);
    spire.position.y = 0.74;
    spire.rotation.y = Math.PI / 4;
    g.add(spire);
    cyl(0.008, 0.015, 0.1, gold, 0, 0.89, 0, 6);
  } else if (type === 'obelisk') {
    const marble = new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.35, metalness: 0.12 });
    box(0.18, 0.06, 0.18, marble, 0, 0.11, 0);
    cyl(0.042, 0.078, 0.56, marble, 0, 0.42, 0, 4);
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.058, 0.12, 4), gold);
    tip.position.y = 0.76;
    tip.rotation.y = Math.PI / 4;
    g.add(tip);
  }
  return g;
}
