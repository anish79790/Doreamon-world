import * as THREE from 'three';
import { ColliderBox } from '../config';
import { MaterialLibrary } from '../materials';
import { GeometryBatcher } from './geometryUtils';

/**
 * Adds a Japanese vending machine (red or blue) with illuminated drink display texture.
 */
export function addVendingMachine(
  batch: GeometryBatcher,
  mats: MaterialLibrary,
  x: number,
  z: number,
  rotY: number,
  color: 'red' | 'blue' = 'red',
  colliders?: ColliderBox[]
): void {
  const hex = color === 'red' ? '#d9453c' : '#427ec4';
  const bodyMat = mats.toon(hex, `vendBody_${color}`);
  const frontMat = mats.vendingFront(hex);

  const w = 1.05;
  const h = 1.85;
  const d = 0.72;
  batch.addBox(w, h, d, bodyMat, x, h * 0.5, z, 0, rotY, 0, true);
  const nx = Math.sin(rotY);
  const nz = Math.cos(rotY);
  batch.addBox(w - 0.06, h - 0.08, 0.04, frontMat, x + nx * (d * 0.5 + 0.01), h * 0.5, z + nz * (d * 0.5 + 0.01), 0, rotY, 0);

  if (colliders) {
    colliders.push({
      minX: x - 0.55,
      maxX: x + 0.55,
      minY: 0,
      maxY: h,
      minZ: z - 0.55,
      maxZ: z + 0.55,
    });
  }
}

/**
 * Adds a cartoon Japanese mamachari bicycle parked on a kickstand.
 */
export function addBicycle(
  batch: GeometryBatcher,
  mats: MaterialLibrary,
  x: number,
  z: number,
  rotY: number,
  frameColor = '#5587c4'
): void {
  const wheelMat = mats.toon('#33363b', 'bikeWheel');
  const frameMat = mats.toon(frameColor, `bikeFrame_${frameColor}`);
  const basketMat = mats.toon('#b0b6be', 'bikeBasket');
  const seatMat = mats.toon('#4a3525', 'bikeSeat');

  const fx = Math.sin(rotY);
  const fz = Math.cos(rotY);

  batch.addCylinder(0.32, 0.32, 0.07, 10, wheelMat, x + fx * 0.52, 0.32, z + fz * 0.52, 0, rotY, Math.PI / 2);
  batch.addCylinder(0.32, 0.32, 0.07, 10, wheelMat, x - fx * 0.52, 0.32, z - fz * 0.52, 0, rotY, Math.PI / 2);
  batch.addBox(0.06, 0.08, 1.02, frameMat, x, 0.55, z, 0, rotY, 0);
  batch.addBox(0.06, 0.62, 0.06, frameMat, x + fx * 0.44, 0.72, z + fz * 0.44, 0, rotY, 0);
  batch.addBox(0.56, 0.05, 0.05, basketMat, x + fx * 0.44, 1.0, z + fz * 0.44, 0, rotY, 0);
  batch.addBox(0.32, 0.24, 0.24, basketMat, x + fx * 0.58, 0.88, z + fz * 0.58, 0, rotY, 0);
  batch.addBox(0.18, 0.08, 0.24, seatMat, x - fx * 0.24, 0.84, z - fz * 0.24, 0, rotY, 0);
}

/**
 * Adds a classic Japanese red street postbox (yuubin posuto).
 */
export function addPostbox(
  batch: GeometryBatcher,
  mats: MaterialLibrary,
  x: number,
  z: number,
  rotY = 0
): void {
  const redMat = mats.toon('#d93b32', 'postboxRed');
  const darkMat = mats.toon('#2d2b2a', 'postSlot');
  batch.addCylinder(0.12, 0.14, 0.75, 8, redMat, x, 0.375, z);
  batch.addBox(0.46, 0.62, 0.42, redMat, x, 1.02, z, 0, rotY, 0, true);
  batch.addBox(0.52, 0.08, 0.48, redMat, x, 1.35, z, 0, rotY, 0);
  batch.addBox(0.28, 0.06, 0.05, darkMat, x + Math.sin(rotY) * 0.21, 1.15, z + Math.cos(rotY) * 0.21, 0, rotY, 0);
}

/**
 * Adds a Japanese neighborhood garbage collection station (blue bird-net over yellow bags).
 */
export function addGarbageStation(
  batch: GeometryBatcher,
  mats: MaterialLibrary,
  x: number,
  z: number,
  rotY = 0
): void {
  const bagMat = mats.toon('#efe6a8', 'trashBag');
  const netMat = mats.toon('#4789c7', 'trashNet');
  const signMat = mats.toon('#e8e4d8', 'trashSign');
  batch.addBox(1.2, 0.55, 0.85, netMat, x, 0.28, z, 0, rotY, 0, true);
  batch.addBox(0.45, 0.42, 0.45, bagMat, x - 0.25, 0.22, z, 0, rotY + 0.3, 0);
  batch.addBox(0.42, 0.38, 0.42, bagMat, x + 0.28, 0.2, z + 0.1, 0, rotY - 0.2, 0);
  batch.addBox(0.5, 0.35, 0.05, signMat, x, 0.85, z - 0.45, 0, rotY, 0);
}

/**
 * Adds a cartoon Japanese sedan or kei-car (e.g. Suneo's purple sedan 4.2x1.8x1.4m).
 */
export function addCartoonCar(
  batch: GeometryBatcher,
  mats: MaterialLibrary,
  x: number,
  z: number,
  rotY: number,
  bodyColor: string,
  isKei = false,
  colliders?: ColliderBox[]
): void {
  const len = isKei ? 3.2 : 4.2;
  const wid = isKei ? 1.55 : 1.8;
  const h = isKei ? 1.5 : 1.4;

  const paintMat = mats.toon(bodyColor, `car_${bodyColor}`);
  const glassMat = mats.windowGlass('#99c3e0');
  const tireMat = mats.toon('#2d3036', 'carTire');
  const hubMat = mats.toon('#d8dde3', 'carHub');
  const lampMat = mats.toon('#fff5c0', 'headlight');
  const tailMat = mats.toon('#e0483e', 'taillight');

  const fx = Math.sin(rotY);
  const fz = Math.cos(rotY);
  const rx = Math.cos(rotY);
  const rz = -Math.sin(rotY);

  batch.addBox(wid, 0.58, len, paintMat, x, 0.52, z, 0, rotY, 0, true);
  const cabLen = isKei ? len * 0.68 : len * 0.52;
  const cabOff = isKei ? -0.15 : -0.22;
  batch.addBox(wid - 0.18, h - 0.72, cabLen, paintMat, x + fx * cabOff, 0.82 + (h - 0.72) * 0.5, z + fz * cabOff, 0, rotY, 0, true);
  batch.addBox(wid - 0.14, (h - 0.78) * 0.74, cabLen - 0.14, glassMat, x + fx * cabOff, 0.82 + (h - 0.72) * 0.52, z + fz * cabOff, 0, rotY, 0);
  batch.addBox(wid - 0.24, (h - 0.78) * 0.74, cabLen + 0.04, glassMat, x + fx * cabOff, 0.82 + (h - 0.72) * 0.52, z + fz * cabOff, 0, rotY, 0);

  const wheelZ = len * 0.32;
  const wheelX = wid * 0.48;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const wx = x + rx * sx * wheelX + fx * sz * wheelZ;
      const wz = z + rz * sx * wheelX + fz * sz * wheelZ;
      batch.addCylinder(0.3, 0.3, 0.22, 10, tireMat, wx, 0.3, wz, 0, rotY, Math.PI / 2);
      batch.addCylinder(0.16, 0.16, 0.24, 8, hubMat, wx, 0.3, wz, 0, rotY, Math.PI / 2);
    }
  }

  for (const sx of [-1, 1]) {
    batch.addBox(0.3, 0.16, 0.06, lampMat, x + rx * sx * (wid * 0.34) + fx * (len * 0.5), 0.58, z + rz * sx * (wid * 0.34) + fz * (len * 0.5), 0, rotY, 0);
    batch.addBox(0.32, 0.16, 0.06, tailMat, x + rx * sx * (wid * 0.34) - fx * (len * 0.5), 0.58, z + rz * sx * (wid * 0.34) - fz * (len * 0.5), 0, rotY, 0);
  }

  if (colliders) {
    const cosR = Math.abs(Math.cos(rotY));
    const sinR = Math.abs(Math.sin(rotY));
    const hx = (wid * cosR + len * sinR) * 0.5;
    const hz = (wid * sinR + len * cosR) * 0.5;
    colliders.push({
      minX: x - hx,
      maxX: x + hx,
      minY: 0,
      maxY: h,
      minZ: z - hz,
      maxZ: z + hz,
    });
  }
}

/**
 * Adds a stone Japanese garden lantern (toro) for shrines and Suneo's koi garden.
 */
export function addStoneLantern(
  batch: GeometryBatcher,
  mats: MaterialLibrary,
  x: number,
  y: number,
  z: number,
  scale = 1.0
): void {
  const stoneMat = mats.toon('#b5b2a8', 'stoneLantern');
  const glowMat = mats.toon('#fff0b5', 'lanternGlow');
  batch.addBox(0.55 * scale, 0.2 * scale, 0.55 * scale, stoneMat, x, y + 0.1 * scale, z, 0, 0, 0, true);
  batch.addCylinder(0.14 * scale, 0.18 * scale, 0.72 * scale, 6, stoneMat, x, y + 0.56 * scale, z);
  batch.addBox(0.42 * scale, 0.38 * scale, 0.42 * scale, glowMat, x, y + 1.06 * scale, z);
  batch.addBox(0.48 * scale, 0.08 * scale, 0.48 * scale, stoneMat, x, y + 0.88 * scale, z);
  batch.addCylinder(0.1 * scale, 0.52 * scale, 0.3 * scale, 4, stoneMat, x, y + 1.38 * scale, z, 0, Math.PI / 4, 0, true);
}

