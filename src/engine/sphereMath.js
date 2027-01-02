import * as THREE from 'three';

export function llToUnit(lon, lat) {
  const phi = ((lon + 180) * Math.PI) / 180;
  const theta = ((90 - lat) * Math.PI) / 180;
  return new THREE.Vector3(
    -Math.sin(theta) * Math.cos(phi),
    Math.cos(theta),
    Math.sin(theta) * Math.sin(phi)
  );
}

export function llToVec(lon, lat, r) {
  return llToUnit(lon, lat).multiplyScalar(r);
}

export function slerpUnit(u0, u1, t) {
  const dot = Math.max(-1, Math.min(1, u0.dot(u1)));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return u0.clone().lerp(u1, t).normalize();
  if (Math.PI - omega < 1e-4) {
    const ref = Math.abs(u0.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const axis = new THREE.Vector3().crossVectors(u0, ref).normalize();
    return u0.clone().applyAxisAngle(axis, t * omega).normalize();
  }
  const s = Math.sin(omega);
  return u0
    .clone()
    .multiplyScalar(Math.sin((1 - t) * omega) / s)
    .add(u1.clone().multiplyScalar(Math.sin(t * omega) / s))
    .normalize();
}

export function orientOnSphere(obj, pos, fwdHint) {
  const up = pos.clone().normalize();
  const fwd = fwdHint.clone().sub(up.clone().multiplyScalar(fwdHint.dot(up)));
  if (fwd.lengthSq() < 1e-9) return;
  fwd.normalize();
  const right = new THREE.Vector3().crossVectors(up, fwd).normalize();
  obj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, fwd));
}

export function placeUprightOnGlobe(obj, lon, lat, r, yawDeg = 0) {
  const p = llToVec(lon, lat, r);
  obj.position.copy(p);
  obj.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), p.clone().normalize());
  if (yawDeg) obj.rotateY((yawDeg * Math.PI) / 180);
}
