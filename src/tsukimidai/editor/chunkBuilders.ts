import * as THREE from 'three';
import {
  ColliderBox,
  INTERSECTIONS,
  LANDMARKS,
  PALETTE,
  SHOP_AWNING_COLORS,
} from '../config';
import { MaterialLibrary } from '../materials';
import {
  GeometryBatcher,
  createGableRoofGeometry,
} from '../builders/geometryUtils';
import { buildHouse } from '../builders/house';
import { addCompoundPerimeter } from '../builders/wall';
import {
  addBicycle,
  addCartoonCar,
  addGarbageStation,
  addPostbox,
  addStoneLantern,
  addVendingMachine,
} from '../builders/props';
import {
  MapObject,
  MinimapLiveData,
  WallObjectParams,
} from './types';
import { NobitaHouseSystem } from '../nobitaHouse/nobitaHouseSystem';
import type { QualityPreset } from '../main';

export interface KoiFishAnim {
  mesh: THREE.Object3D;
  cx: number;
  cz: number;
  rx: number;
  rz: number;
  speed: number;
  phase: number;
}

export interface BuiltEntityResult {
  group: THREE.Group;
  localColliders: ColliderBox[];
  koiFish?: KoiFishAnim[];
  kaminariWindow?: THREE.Mesh;
  nobitaHouse?: NobitaHouseSystem;
}

/**
 * Disposes only BufferGeometries inside a rebuilt chunk so shared MaterialLibrary
 * materials stay valid and GPU memory never leaks across edits.
 */
export function disposeChunkGeometries(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.InstancedMesh ||
      obj instanceof THREE.LineSegments
    ) {
      obj.geometry.dispose();
    }
  });
}

/**
 * Transforms an array of local-space AABB colliders by an object's world position,
 * rotationY, scale, and mirror state into world-space AABB colliders.
 */
export function transformLocalColliders(
  localColliders: ColliderBox[],
  obj: MapObject
): ColliderBox[] {
  const sx = (obj.mirrored ? -1 : 1) * obj.scaleX;
  const sy = obj.scaleY;
  const sz = obj.scaleZ;
  const cosR = Math.cos(obj.rotY);
  const sinR = Math.sin(obj.rotY);

  const out: ColliderBox[] = [];
  for (let i = 0; i < localColliders.length; i++) {
    const b = localColliders[i];
    const xs = [b.minX * sx, b.maxX * sx];
    const zs = [b.minZ * sz, b.maxZ * sz];
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let xi = 0; xi < 2; xi++) {
      for (let zi = 0; zi < 2; zi++) {
        const lx = xs[xi];
        const lz = zs[zi];
        const wx = obj.x + lx * cosR + lz * sinR;
        const wz = obj.z - lx * sinR + lz * cosR;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }
    }
    const y0 = obj.y + b.minY * sy;
    const y1 = obj.y + b.maxY * sy;
    out.push({
      minX,
      maxX,
      minY: Math.min(y0, y1),
      maxY: Math.max(y0, y1),
      minZ,
      maxZ,
    });
  }
  return out;
}

/**
 * Helper to apply MapObject transform (position, rotationY, scale + mirror) to a THREE.Group.
 */
export function applyObjectTransform(group: THREE.Object3D, obj: MapObject): void {
  group.position.set(obj.x, obj.y, obj.z);
  group.rotation.set(0, obj.rotY, 0);
  group.scale.set(
    obj.mirrored ? -obj.scaleX : obj.scaleX,
    obj.scaleY,
    obj.scaleZ
  );
  group.updateMatrixWorld(true);
}

/**
 * Adds a wall sub-span with tight AABB colliders (subdivided along diagonal segments
 * so angled walls never create oversized invisible blocking boxes!).
 */
function pushSegmentColliders(
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  minY: number,
  maxY: number,
  thickness: number,
  colliders: ColliderBox[]
): void {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  if (len < 0.15) return;
  const pad = thickness * 0.5 + 0.14;

  // Axis-aligned fast path (matches original wall collider 1:1)
  if (Math.abs(dx) < 0.15 || Math.abs(dz) < 0.15) {
    colliders.push({
      minX: Math.min(x1, x2) - pad,
      maxX: Math.max(x1, x2) + pad,
      minY,
      maxY,
      minZ: Math.min(z1, z2) - pad,
      maxZ: Math.max(z1, z2) + pad,
    });
    return;
  }

  // Diagonal wall: tile tight 1.1m boxes along the span so player can walk cleanly beside it
  const steps = Math.max(2, Math.ceil(len / 1.1));
  for (let i = 0; i < steps; i++) {
    const t0 = i / steps;
    const t1 = (i + 1) / steps;
    const ax = x1 + dx * t0;
    const az = z1 + dz * t0;
    const bx = x1 + dx * t1;
    const bz = z1 + dz * t1;
    colliders.push({
      minX: Math.min(ax, bx) - pad,
      maxX: Math.max(ax, bx) + pad,
      minY,
      maxY,
      minZ: Math.min(az, bz) - pad,
      maxZ: Math.max(az, bz) + pad,
    });
  }
}

/**
 * Renders a single solid wall sub-span into a GeometryBatcher supporting all 5 styles:
 * concrete block, stone, wooden fence, trimmed hedge, and iron fence.
 */
function addEditableWallSpan(
  batch: GeometryBatcher,
  mats: MaterialLibrary,
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  baseY: number,
  params: WallObjectParams,
  colliders: ColliderBox[]
): void {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  if (len < 0.2) return;

  const cx = (x1 + x2) * 0.5;
  const cz = (z1 + z2) * 0.5;
  const rotY = -Math.atan2(dz, dx);
  const h = Math.max(0.35, params.height);
  const th = Math.max(0.08, params.thickness);
  const style = params.wallStyle;
  const wallColor = params.wallColor ?? PALETTE.blockWall;

  if (style === 'block') {
    const blockMat = mats.concreteBlock(wallColor);
    const capMat = mats.toon(PALETTE.blockCap, 'wallCap');
    const bodyH = params.hasCap ? Math.max(0.25, h - 0.08) : h;
    batch.addBox(len, bodyH, th, blockMat, cx, baseY + bodyH * 0.5, cz, 0, rotY, 0, true);
    if (params.hasCap) {
      batch.addBox(len + 0.08, 0.1, th + 0.08, capMat, cx, baseY + h - 0.03, cz, 0, rotY, 0, true);
    }
    const pillarCount = Math.floor(len / 4.2);
    for (let i = 1; i < pillarCount; i++) {
      const t = i / pillarCount;
      batch.addBox(0.28, h + 0.06, th + 0.1, capMat, x1 + dx * t, baseY + (h + 0.06) * 0.5, z1 + dz * t, 0, rotY, 0);
    }
  } else if (style === 'stone') {
    const stoneMat = mats.concreteBlock('#a69f93');
    const capMat = mats.toon('#827c72', 'stoneCap');
    const bodyH = params.hasCap ? Math.max(0.25, h - 0.1) : h;
    batch.addBox(len, bodyH, th + 0.08, stoneMat, cx, baseY + bodyH * 0.5, cz, 0, rotY, 0, true);
    if (params.hasCap) {
      batch.addBox(len + 0.12, 0.12, th + 0.16, capMat, cx, baseY + h - 0.04, cz, 0, rotY, 0, true);
    }
    const pillarCount = Math.max(2, Math.floor(len / 3.4) + 1);
    for (let i = 0; i < pillarCount; i++) {
      const t = i / (pillarCount - 1);
      batch.addBox(0.32, h + 0.08, th + 0.14, capMat, x1 + dx * t, baseY + (h + 0.08) * 0.5, z1 + dz * t, 0, rotY, 0);
    }
  } else if (style === 'wood') {
    const woodMat = mats.woodSlats(PALETTE.woodMid);
    const postMat = mats.toon(PALETTE.woodDark, 'fencePost');
    const curbH = Math.min(0.28, h * 0.35);
    batch.addBox(len, curbH, th, mats.toon(PALETTE.blockCap), cx, baseY + curbH * 0.5, cz, 0, rotY, 0);
    batch.addBox(len, Math.max(0.2, h - curbH), 0.09, woodMat, cx, baseY + curbH + (h - curbH) * 0.5, cz, 0, rotY, 0, true);
    if (params.hasCap) {
      batch.addBox(len + 0.04, 0.07, 0.14, postMat, cx, baseY + h, cz, 0, rotY, 0);
    }
    const posts = Math.max(2, Math.floor(len / 2.2) + 1);
    for (let i = 0; i < posts; i++) {
      const t = i / (posts - 1);
      batch.addBox(0.12, h + 0.04, 0.13, postMat, x1 + dx * t, baseY + (h + 0.04) * 0.5, z1 + dz * t, 0, rotY, 0);
    }
  } else if (style === 'hedge') {
    const curbH = Math.min(0.24, h * 0.3);
    batch.addBox(len, curbH, Math.max(0.34, th + 0.12), mats.toon(PALETTE.blockCap), cx, baseY + curbH * 0.5, cz, 0, rotY, 0);
    batch.addBox(len, Math.max(0.25, h - curbH + 0.04), Math.max(0.52, th + 0.3), mats.toon(PALETTE.treeGreenA, 'hedge'), cx, baseY + curbH + (h - curbH) * 0.5, cz, 0, rotY, 0, true);
  } else {
    // Iron fence on low concrete plinth
    const ironMat = mats.toon('#2f353d', 'ironFence');
    const plinthH = Math.min(0.32, h * 0.3);
    batch.addBox(len, plinthH, th + 0.04, mats.toon(PALETTE.blockCap), cx, baseY + plinthH * 0.5, cz, 0, rotY, 0, true);
    // Top & bottom iron rails
    batch.addBox(len, 0.06, 0.06, ironMat, cx, baseY + h - 0.05, cz, 0, rotY, 0);
    batch.addBox(len, 0.06, 0.06, ironMat, cx, baseY + plinthH + 0.1, cz, 0, rotY, 0);
    // Vertical iron pickets
    const bars = Math.max(3, Math.floor(len / 0.28));
    const barH = Math.max(0.2, h - plinthH);
    for (let i = 0; i <= bars; i++) {
      const t = i / bars;
      batch.addBox(0.045, barH, 0.045, ironMat, x1 + dx * t, baseY + plinthH + barH * 0.5, z1 + dz * t, 0, rotY, 0);
    }
    if (params.hasCap) {
      batch.addBox(0.22, h + 0.12, 0.22, mats.toon('#7d7870'), x1, baseY + (h + 0.12) * 0.5, z1, 0, rotY, 0);
      batch.addBox(0.22, h + 0.12, 0.22, mats.toon('#7d7870'), x2, baseY + (h + 0.12) * 0.5, z2, 0, rotY, 0);
    }
  }

  pushSegmentColliders(x1, z1, x2, z2, baseY, baseY + h, style === 'hedge' ? Math.max(0.45, th) : th, colliders);
}

/**
 * Builds the entire standalone/drawn walls chunk + exact colliders (broken at gates & doors!).
 */
export function buildWallsChunk(
  objects: MapObject[],
  mats: MaterialLibrary
): { group: THREE.Group; collidersById: Map<string, ColliderBox[]> } {
  const batch = new GeometryBatcher();
  const collidersById = new Map<string, ColliderBox[]>();

  for (const obj of objects) {
    if (obj.kind !== 'wall' || !obj.wall) continue;
    const w = obj.wall;
    const wallCols: ColliderBox[] = [];
    const dx = w.x2 - w.x1;
    const dz = w.z2 - w.z1;
    const totalLen = Math.hypot(dx, dz);
    if (totalLen < 0.2) {
      collidersById.set(obj.id, wallCols);
      continue;
    }
    const ux = dx / totalLen;
    const uz = dz / totalLen;
    const rotY = -Math.atan2(dz, dx);

    const openings = [...(w.openings || [])].sort((a, b) => a.offset - b.offset);
    let cursor = 0;
    const scaledParams: WallObjectParams = {
      ...w,
      height: w.height * obj.scaleY,
      thickness: w.thickness * obj.scaleZ,
    };

    for (const op of openings) {
      const start = Math.max(cursor + 0.1, Math.min(totalLen - 0.3, op.offset - op.width * 0.5));
      const end = Math.max(start + 0.3, Math.min(totalLen - 0.1, op.offset + op.width * 0.5));
      if (start - cursor > 0.2) {
        addEditableWallSpan(
          batch,
          mats,
          w.x1 + ux * cursor,
          w.z1 + uz * cursor,
          w.x1 + ux * start,
          w.z1 + uz * start,
          obj.y,
          scaledParams,
          wallCols
        );
      }

      // Render gate pillars or doorway frame at the opening (walkable!)
      const p1x = w.x1 + ux * start;
      const p1z = w.z1 + uz * start;
      const p2x = w.x1 + ux * end;
      const p2z = w.z1 + uz * end;
      const pH = scaledParams.height + (op.type === 'gate' ? 0.22 : 0.08);
      const pillarMat = mats.toon(op.type === 'gate' ? PALETTE.blockCap : PALETTE.woodDark, 'openingPillar');
      const pSize = op.type === 'gate' ? 0.32 : 0.18;
      batch.addBox(pSize, pH, pSize, pillarMat, p1x, obj.y + pH * 0.5, p1z, 0, rotY, 0, true);
      batch.addBox(pSize, pH, pSize, pillarMat, p2x, obj.y + pH * 0.5, p2z, 0, rotY, 0, true);

      if (op.type === 'gate') {
        // Gate cap tops & subtle open swinging iron leaf folded inward so passage stays open
        batch.addBox(pSize + 0.08, 0.09, pSize + 0.08, mats.toon('#7d7870'), p1x, obj.y + pH + 0.04, p1z, 0, rotY, 0);
        batch.addBox(pSize + 0.08, 0.09, pSize + 0.08, mats.toon('#7d7870'), p2x, obj.y + pH + 0.04, p2z, 0, rotY, 0);
      } else {
        // Doorway overhead lintel beam (if wall is tall enough)
        if (scaledParams.height >= 1.9) {
          const midX = (p1x + p2x) * 0.5;
          const midZ = (p1z + p2z) * 0.5;
          batch.addBox(end - start + 0.18, 0.16, pSize + 0.06, pillarMat, midX, obj.y + pH - 0.06, midZ, 0, rotY, 0, true);
        }
      }
      cursor = end;
    }

    if (totalLen - cursor > 0.2) {
      addEditableWallSpan(
        batch,
        mats,
        w.x1 + ux * cursor,
        w.z1 + uz * cursor,
        w.x2,
        w.z2,
        obj.y,
        scaledParams,
        wallCols
      );
    }

    collidersById.set(obj.id, wallCols);
  }

  return { group: batch.build(mats, true, true), collidersById };
}

/**
 * Builds the entire instanced Vegetation chunk (trees, bushes, flowers) with
 * identical visuals to VegetationRegistry plus support for cone trees & scaling.
 */
export function buildVegetationChunk(
  objects: MapObject[],
  mats: MaterialLibrary
): THREE.Group {
  interface InstT {
    x: number;
    y: number;
    z: number;
    sx: number;
    sy: number;
    sz: number;
    ry: number;
  }

  const trunks: InstT[] = [];
  const roundA: InstT[] = [];
  const roundB: InstT[] = [];
  const coneTrees: InstT[] = [];
  const pineCones: InstT[] = [];
  const cherryBlossoms: InstT[] = [];
  const bushes: InstT[] = [];
  const flowersPink: InstT[] = [];
  const flowersYellow: InstT[] = [];
  const flowersRed: InstT[] = [];

  for (const obj of objects) {
    if (obj.kind !== 'tree' || !obj.tree) continue;
    const { subtype, baseScale } = obj.tree;
    const sx = baseScale * obj.scaleX;
    const sy = baseScale * obj.scaleY;
    const sz = baseScale * obj.scaleZ;
    const sAvg = (sx + sz) * 0.5;
    const { x, y, z, rotY } = obj;

    if (subtype === 'bush') {
      bushes.push({
        x,
        y: y + 0.42 * sy,
        z,
        sx: 0.75 * sx,
        sy: 0.52 * sy,
        sz: 0.75 * sz,
        ry: rotY || ((x * 1.7 + z * 2.3) % 6.28),
      });
      continue;
    }

    if (subtype === 'flower_pink' || subtype === 'flower_yellow' || subtype === 'flower_red') {
      const item: InstT = {
        x,
        y: y + 0.22 * sy,
        z,
        sx: 0.32 * sx,
        sy: 0.26 * sy,
        sz: 0.32 * sz,
        ry: rotY || ((x * 3.1 + z * 1.9) % 6.28),
      };
      if (subtype === 'flower_pink') flowersPink.push(item);
      else if (subtype === 'flower_yellow') flowersYellow.push(item);
      else flowersRed.push(item);
      continue;
    }

    // Tree trunk
    trunks.push({
      x,
      y: y + 1.05 * sy,
      z,
      sx: 0.24 * sx,
      sy: 2.1 * sy,
      sz: 0.24 * sz,
      ry: rotY,
    });

    if (subtype === 'round') {
      roundA.push({ x, y: y + 2.65 * sy, z, sx: 1.55 * sx, sy: 1.38 * sy, sz: 1.55 * sz, ry: rotY });
      const c1 = Math.cos(rotY);
      const s1 = Math.sin(rotY);
      roundB.push({
        x: x + c1 * 0.72 * sAvg,
        y: y + 2.35 * sy,
        z: z + s1 * 0.72 * sAvg,
        sx: 1.05 * sx,
        sy: 0.96 * sy,
        sz: 1.05 * sz,
        ry: rotY + 1.1,
      });
      roundB.push({
        x: x - c1 * 0.65 * sAvg,
        y: y + 2.45 * sy,
        z: z - s1 * 0.55 * sAvg,
        sx: 1.0 * sx,
        sy: 0.92 * sy,
        sz: 1.0 * sz,
        ry: rotY + 2.3,
      });
    } else if (subtype === 'cone') {
      coneTrees.push({ x, y: y + 2.85 * sy, z, sx: 1.15 * sx, sy: 3.1 * sy, sz: 1.15 * sz, ry: rotY });
    } else if (subtype === 'pine') {
      pineCones.push({ x, y: y + 2.15 * sy, z, sx: 1.35 * sx, sy: 1.75 * sy, sz: 1.35 * sz, ry: rotY });
      pineCones.push({ x, y: y + 3.1 * sy, z, sx: 1.05 * sx, sy: 1.55 * sy, sz: 1.05 * sz, ry: rotY + 0.5 });
      pineCones.push({ x, y: y + 3.95 * sy, z, sx: 0.72 * sx, sy: 1.2 * sy, sz: 0.72 * sz, ry: rotY + 1.0 });
    } else {
      // Cherry blossom
      cherryBlossoms.push({ x, y: y + 2.65 * sy, z, sx: 1.65 * sx, sy: 1.35 * sy, sz: 1.65 * sz, ry: rotY });
      cherryBlossoms.push({
        x: x + 0.75 * sAvg,
        y: y + 2.35 * sy,
        z: z + 0.45 * sAvg,
        sx: 1.15 * sx,
        sy: 1.0 * sy,
        sz: 1.15 * sz,
        ry: rotY,
      });
      cherryBlossoms.push({
        x: x - 0.72 * sAvg,
        y: y + 2.4 * sy,
        z: z - 0.35 * sAvg,
        sx: 1.1 * sx,
        sy: 0.95 * sy,
        sz: 1.1 * sz,
        ry: rotY,
      });
    }
  }

  const group = new THREE.Group();
  const dummy = new THREE.Object3D();

  const emitInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    items: InstT[],
    castShadow: boolean,
    withOutline = false
  ) => {
    if (items.length === 0) {
      geo.dispose();
      return;
    }
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.ry, 0);
      dummy.scale.set(it.sx, it.sy, it.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);

    if (withOutline) {
      const outMesh = new THREE.InstancedMesh(geo, mats.outlineMaterial, items.length);
      outMesh.castShadow = false;
      outMesh.receiveShadow = false;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.ry, 0);
        dummy.scale.set(it.sx * 1.045, it.sy * 1.045, it.sz * 1.045);
        dummy.updateMatrix();
        outMesh.setMatrixAt(i, dummy.matrix);
      }
      outMesh.instanceMatrix.needsUpdate = true;
      outMesh.computeBoundingSphere();
      group.add(outMesh);
    }
  };

  const trunkGeo = new THREE.CylinderGeometry(0.75, 1.0, 1.0, 7);
  const sphereGeo = new THREE.IcosahedronGeometry(1.0, 1);
  const coneGeo = new THREE.ConeGeometry(1.0, 1.0, 7);
  const flowerGeo = new THREE.DodecahedronGeometry(1.0, 0);

  emitInstanced(trunkGeo, mats.toon('#7d5738', 'treeTrunk'), trunks, true, false);
  emitInstanced(sphereGeo, mats.toon(PALETTE.treeGreenA, 'foliageA'), roundA, true, true);
  emitInstanced(sphereGeo.clone(), mats.toon(PALETTE.treeGreenB, 'foliageB'), roundB, true, true);
  emitInstanced(coneGeo.clone(), mats.toon('#4d8a4b', 'coneFoliage'), coneTrees, true, true);
  emitInstanced(coneGeo, mats.toon(PALETTE.treeGreenDeep, 'pineFoliage'), pineCones, true, true);
  emitInstanced(sphereGeo.clone(), mats.toon(PALETTE.cherryPink, 'cherryFoliage'), cherryBlossoms, true, true);
  emitInstanced(sphereGeo.clone(), mats.toon('#569e49', 'bushFoliage'), bushes, true, true);
  emitInstanced(flowerGeo, mats.toon('#f285a8', 'flowerPink'), flowersPink, false, false);
  emitInstanced(flowerGeo.clone(), mats.toon('#f5d04c', 'flowerYellow'), flowersYellow, false, false);
  emitInstanced(flowerGeo.clone(), mats.toon('#e45555', 'flowerRed'), flowersRed, false, false);

  return group;
}

/**
 * Builds all utility poles and sagging catenary power cables connecting poles in each chain.
 */
export function buildPolesChunk(
  objects: MapObject[],
  mats: MaterialLibrary
): { group: THREE.Group; collidersById: Map<string, ColliderBox[]> } {
  const group = new THREE.Group();
  const batch = new GeometryBatcher();
  const collidersById = new Map<string, ColliderBox[]>();

  const poleMat = mats.toon('#b4b2ac', 'utilityPole');
  const armMat = mats.toon('#6e747c', 'poleArm');
  const insMat = mats.toon('#f2f4f7', 'insulator');
  const transMat = mats.toon('#8c939b', 'transformer');
  const lampMat = mats.toon('#fff3c4', 'streetLamp');
  const wireMat = new THREE.LineBasicMaterial({
    color: 0x383430,
    transparent: true,
    opacity: 0.72,
  });

  const wirePositions: number[] = [];
  const addCatenary = (
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    sag = 0.55
  ) => {
    const segs = 10;
    for (let i = 0; i < segs; i++) {
      const t0 = i / segs;
      const t1 = (i + 1) / segs;
      wirePositions.push(
        ax + (bx - ax) * t0,
        ay + (by - ay) * t0 - Math.sin(t0 * Math.PI) * sag,
        az + (bz - az) * t0,
        ax + (bx - ax) * t1,
        ay + (by - ay) * t1 - Math.sin(t1 * Math.PI) * sag,
        az + (bz - az) * t1
      );
    }
  };

  // Group poles by chainId for wire connections
  const chains = new Map<string, MapObject[]>();
  const poles = objects.filter((o) => o.kind === 'pole' && o.pole);
  for (const p of poles) {
    const cid = p.pole!.chainId;
    if (cid !== 'custom') {
      let arr = chains.get(cid);
      if (!arr) {
        arr = [];
        chains.set(cid, arr);
      }
      arr.push(p);
    }
  }
  for (const arr of chains.values()) {
    arr.sort((a, b) => a.pole!.chainIndex - b.pole!.chainIndex);
  }

  for (const obj of poles) {
    const px = obj.x;
    const py = obj.y;
    const pz = obj.z;
    const dirAngle = obj.rotY;
    const poleH = 8.4 * obj.scaleY;
    const perpX = -Math.cos(dirAngle);
    const perpZ = Math.sin(dirAngle);

    batch.addCylinder(0.11 * obj.scaleX, 0.17 * obj.scaleX, poleH, 8, poleMat, px, py + poleH * 0.5, pz, 0, 0, 0, true);
    batch.addCylinder(0.165 * obj.scaleX, 0.172 * obj.scaleX, 0.9 * obj.scaleY, 8, mats.hazardStripe(), px, py + 1.3 * obj.scaleY, pz);

    batch.addBox(1.55 * obj.scaleX, 0.08, 0.09, armMat, px, py + poleH - 0.55, pz, 0, dirAngle, 0);
    batch.addBox(1.35 * obj.scaleX, 0.08, 0.09, armMat, px, py + poleH - 1.35, pz, 0, dirAngle, 0);

    for (const off of [-0.62, 0, 0.62]) {
      batch.addCylinder(
        0.05,
        0.06,
        0.16,
        6,
        insMat,
        px + perpX * off * obj.scaleX,
        py + poleH - 0.45,
        pz + perpZ * off * obj.scaleX
      );
    }

    if (obj.pole!.hasTransformer) {
      batch.addCylinder(
        0.26,
        0.26,
        0.72,
        10,
        transMat,
        px + perpX * 0.34,
        py + poleH - 2.1,
        pz + perpZ * 0.34,
        0,
        0,
        0,
        true
      );
    }
    if (obj.pole!.hasLamp) {
      batch.addBox(0.95, 0.06, 0.06, armMat, px - perpX * 0.45, py + 5.6 * obj.scaleY, pz - perpZ * 0.45, 0, dirAngle, 0);
      batch.addBox(0.36, 0.12, 0.16, lampMat, px - perpX * 0.88, py + 5.56 * obj.scaleY, pz - perpZ * 0.88, 0, dirAngle, 0);
    }

    const r = 0.25 * Math.max(obj.scaleX, obj.scaleZ);
    collidersById.set(obj.id, [
      { minX: px - r, maxX: px + r, minY: py, maxY: py + poleH, minZ: pz - r, maxZ: pz + r },
    ]);
  }

  for (const arr of chains.values()) {
    for (let i = 0; i < arr.length - 1; i++) {
      const a = arr[i];
      const b = arr[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len > 48 || len < 0.5) continue;
      const perpX = -dz / len;
      const perpZ = dx / len;
      const ha = a.y + 8.4 * a.scaleY;
      const hb = b.y + 8.4 * b.scaleY;
      for (const off of [-0.58, 0.58]) {
        addCatenary(
          a.x + perpX * off,
          ha - 0.44,
          a.z + perpZ * off,
          b.x + perpX * off,
          hb - 0.44,
          b.z + perpZ * off,
          0.55
        );
      }
      addCatenary(a.x, ha - 1.32, a.z, b.x, hb - 1.32, b.z, 0.65);
    }
  }

  group.add(batch.build(mats, true, true));
  if (wirePositions.length > 0) {
    const wireGeo = new THREE.BufferGeometry();
    wireGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePositions, 3));
    const lines = new THREE.LineSegments(wireGeo, wireMat);
    lines.frustumCulled = false;
    group.add(lines);
  }

  return { group, collidersById };
}

/**
 * Builds all editable street props chunk (vending machines, postboxes, mailboxes,
 * garbage stations, bicycles, cars, signs, lamps, lanterns, pipes, planks, crates, benches, rocks).
 */
export function buildPropsChunk(
  objects: MapObject[],
  mats: MaterialLibrary
): { group: THREE.Group; collidersById: Map<string, ColliderBox[]> } {
  const root = new THREE.Group();
  const collidersById = new Map<string, ColliderBox[]>();

  for (const obj of objects) {
    if (obj.kind !== 'prop' || !obj.prop) continue;
    const batch = new GeometryBatcher();
    const localCols: ColliderBox[] = [];
    const { subtype, color } = obj.prop;

    if (subtype === 'vending_red' || subtype === 'vending_blue') {
      addVendingMachine(batch, mats, 0, 0, 0, subtype === 'vending_red' ? 'red' : 'blue', localCols);
    } else if (subtype === 'postbox') {
      addPostbox(batch, mats, 0, 0, 0);
      localCols.push({ minX: -0.28, maxX: 0.28, minY: 0, maxY: 1.4, minZ: -0.28, maxZ: 0.28 });
    } else if (subtype === 'mailbox') {
      batch.addCylinder(0.05, 0.06, 1.0, 6, mats.toon('#7d7870'), 0, 0.5, 0);
      batch.addBox(0.28, 0.36, 0.22, mats.toon(color || '#cf4638', 'mailbox'), 0, 1.12, 0, 0, 0, 0, true);
      localCols.push({ minX: -0.2, maxX: 0.2, minY: 0, maxY: 1.3, minZ: -0.2, maxZ: 0.2 });
    } else if (subtype === 'garbage') {
      addGarbageStation(batch, mats, 0, 0, 0);
      localCols.push({ minX: -0.62, maxX: 0.62, minY: 0, maxY: 0.65, minZ: -0.45, maxZ: 0.45 });
    } else if (subtype === 'bicycle') {
      addBicycle(batch, mats, 0, 0, 0, color || '#5587c4');
    } else if (subtype === 'car_sedan' || subtype === 'car_kei') {
      addCartoonCar(
        batch,
        mats,
        0,
        0,
        0,
        color || (subtype === 'car_kei' ? '#e6d08a' : '#8fb2cf'),
        subtype === 'car_kei',
        localCols
      );
    } else if (subtype === 'sign') {
      const poleMat = mats.toon('#969ca3', 'signPole');
      batch.addCylinder(0.04, 0.04, 2.2, 6, poleMat, 0, 1.1, 0);
      batch.addCylinder(0.28, 0.28, 0.06, 12, mats.toon('#6a99c4'), 0, 2.15, 0, Math.PI / 2, 0, 0, true);
      batch.addBox(0.32, 0.42, 0.06, mats.toon('#f5f3ec'), 0, 1.45, 0);
      localCols.push({ minX: -0.2, maxX: 0.2, minY: 0, maxY: 2.3, minZ: -0.2, maxZ: 0.2 });
    } else if (subtype === 'lamp') {
      const poleMat = mats.toon('#6e747c', 'lampPole');
      batch.addCylinder(0.06, 0.09, 4.2, 8, poleMat, 0, 2.1, 0, 0, 0, 0, true);
      batch.addBox(0.75, 0.07, 0.07, poleMat, 0, 4.15, 0.34);
      batch.addBox(0.34, 0.16, 0.28, mats.toon('#fff3c4', 'streetLamp'), 0, 4.06, 0.68, 0, 0, 0, true);
      localCols.push({ minX: -0.18, maxX: 0.18, minY: 0, maxY: 4.2, minZ: -0.18, maxZ: 0.18 });
    } else if (subtype === 'lantern') {
      addStoneLantern(batch, mats, 0, 0, 0, 1.0);
      localCols.push({ minX: -0.32, maxX: 0.32, minY: 0, maxY: 1.5, minZ: -0.32, maxZ: 0.32 });
    } else if (subtype === 'pipes') {
      const pipeOuterR = 0.6;
      const pipeInnerR = 0.48;
      const pipeLen = 2.2;
      const pipeMat = mats.toon('#cfc8bc', 'concretePipe');
      const pipeDarkMat = mats.toon('#918b80', 'concretePipeInner');
      const pipeShape = new THREE.Shape();
      pipeShape.absarc(0, 0, pipeOuterR, 0, Math.PI * 2, false);
      const pipeHole = new THREE.Path();
      pipeHole.absarc(0, 0, pipeInnerR, 0, Math.PI * 2, true);
      pipeShape.holes.push(pipeHole);
      const makePipe = (py: number, pz: number) => {
        const geo = new THREE.ExtrudeGeometry(pipeShape, { depth: pipeLen, bevelEnabled: false, curveSegments: 16 });
        geo.rotateY(Math.PI / 2);
        geo.translate(-pipeLen * 0.5, 0, 0);
        batch.add(geo, pipeMat, 0, py, pz, 0, 0, 0, true);
        batch.addCylinder(pipeInnerR - 0.01, pipeInnerR - 0.01, pipeLen - 0.08, 14, pipeDarkMat, 0, py, pz, 0, 0, Math.PI / 2);
      };
      makePipe(pipeOuterR, -0.64);
      makePipe(pipeOuterR, 0.64);
      makePipe(pipeOuterR + 1.04, 0);
      localCols.push({ minX: -1.2, maxX: 1.2, minY: 0, maxY: 2.3, minZ: -1.3, maxZ: 1.3 });
    } else if (subtype === 'planks') {
      const plankMat = mats.woodSlats('#be9360');
      for (let i = 0; i < 4; i++) {
        batch.addBox(2.6, 0.11, 0.3, plankMat, 0, 0.08 + i * 0.12, (i % 2) * 0.18, 0, 0.12 - i * 0.03, 0, true);
      }
    } else if (subtype === 'crate') {
      batch.addBox(0.9, 0.55, 0.68, mats.woodSlats('#b3844e'), 0, 0.28, 0, 0, 0, 0, true);
      batch.addBox(0.76, 0.22, 0.54, mats.toon('#e05a3e', 'produce_0'), 0, 0.6, 0);
      localCols.push({ minX: -0.45, maxX: 0.45, minY: 0, maxY: 0.68, minZ: -0.35, maxZ: 0.35 });
    } else if (subtype === 'bench') {
      const woodMat = mats.woodSlats('#a87a4c');
      const ironMat = mats.toon('#3d424a', 'benchIron');
      batch.addBox(1.8, 0.1, 0.52, woodMat, 0, 0.48, 0, 0, 0, 0, true);
      batch.addBox(1.8, 0.36, 0.09, woodMat, 0, 0.78, -0.22, -0.15, 0, 0, true);
      batch.addBox(0.1, 0.48, 0.46, ironMat, -0.72, 0.24, 0);
      batch.addBox(0.1, 0.48, 0.46, ironMat, 0.72, 0.24, 0);
      localCols.push({ minX: -0.92, maxX: 0.92, minY: 0, maxY: 0.9, minZ: -0.32, maxZ: 0.32 });
    } else if (subtype === 'rock') {
      batch.add(new THREE.DodecahedronGeometry(0.65, 0), mats.toon('#9e9b94', 'pondRock'), 0, 0.42, 0, 0, 0, 0, true);
      localCols.push({ minX: -0.58, maxX: 0.58, minY: 0, maxY: 0.85, minZ: -0.58, maxZ: 0.58 });
    }

    const g = batch.build(mats, true, true);
    applyObjectTransform(g, obj);
    root.add(g);
    collidersById.set(obj.id, transformLocalColliders(localCols, obj));
  }

  return { group: root, collidersById };
}

/**
 * Builds the editable roads chunk using the exact road segments in layout + intersection decals/mirrors.
 */
export function buildRoadsChunk(objects: MapObject[], mats: MaterialLibrary): THREE.Group {
  const group = new THREE.Group();
  const batch = new GeometryBatcher();

  const asphaltMat = mats.asphalt();
  const curbMat = mats.toon(PALETTE.curb, 'curb');
  const whiteLineMat = mats.toon('#f3f4f6', 'roadWhite');
  const manholeMat = mats.toon('#6c7078', 'manhole');
  const poleMat = mats.toon('#8a9099', 'mirrorPole');
  const orangeHoodMat = mats.toon('#e87830', 'mirrorHood');
  const mirrorFaceMat = mats.toon('#d8ebf7', 'mirrorGlass');

  for (const obj of objects) {
    if (obj.kind !== 'road' || !obj.road) continue;
    const seg = obj.road;
    const isX = seg.axis === 'x';
    const len = seg.length * (isX ? obj.scaleX : obj.scaleZ);
    const width = seg.width * (isX ? obj.scaleZ : obj.scaleX);
    const w = isX ? len : width;
    const d = isX ? width : len;
    const roadY = isX ? 0.035 : 0.03;

    // If rotated custom angle, use a child group; otherwise batch cleanly for zero draw-call bloat
    if (Math.abs(obj.rotY) > 0.01) {
      const subBatch = new GeometryBatcher();
      subBatch.addBox(w, 0.04, d, asphaltMat, 0, roadY, 0);
      if (seg.hasEdgeLines) {
        const edgeOffset = width * 0.5 - 0.24;
        if (isX) {
          subBatch.addBox(len, 0.015, 0.12, whiteLineMat, 0, roadY + 0.022, -edgeOffset);
          subBatch.addBox(len, 0.015, 0.12, whiteLineMat, 0, roadY + 0.022, edgeOffset);
        } else {
          subBatch.addBox(0.12, 0.015, len, whiteLineMat, -edgeOffset, roadY + 0.022, 0);
          subBatch.addBox(0.12, 0.015, len, whiteLineMat, edgeOffset, roadY + 0.022, 0);
        }
      }
      const g = subBatch.build(mats, false, true);
      g.position.set(obj.x, obj.y, obj.z);
      g.rotation.y = obj.rotY;
      group.add(g);
      continue;
    }

    batch.addBox(w, 0.04, d, asphaltMat, obj.x, roadY, obj.z);

    if (seg.hasEdgeLines) {
      const edgeOffset = width * 0.5 - 0.24;
      if (isX) {
        batch.addBox(len, 0.015, 0.12, whiteLineMat, obj.x, roadY + 0.022, obj.z - edgeOffset);
        batch.addBox(len, 0.015, 0.12, whiteLineMat, obj.x, roadY + 0.022, obj.z + edgeOffset);
      } else {
        batch.addBox(0.12, 0.015, len, whiteLineMat, obj.x - edgeOffset, roadY + 0.022, obj.z);
        batch.addBox(0.12, 0.015, len, whiteLineMat, obj.x + edgeOffset, roadY + 0.022, obj.z);
      }
    }

    const curbOff = width * 0.5 + 0.09;
    const emitBrokenCurb = (sideSign: -1 | 1) => {
      const start = (isX ? obj.x : obj.z) - len * 0.5;
      const end = (isX ? obj.x : obj.z) + len * 0.5;
      const fixedCoord = (isX ? obj.z : obj.x) + sideSign * curbOff;
      const gaps: Array<[number, number]> = [];
      for (const inter of INTERSECTIONS) {
        const perpDist = isX ? Math.abs(inter.z - obj.z) : Math.abs(inter.x - obj.x);
        if (perpDist < width * 0.7) {
          const along = isX ? inter.x : inter.z;
          gaps.push([along - 4.0, along + 4.0]);
        }
      }
      if (isX && Math.abs(obj.z - (-11.0)) < 1.2) {
        gaps.push([-48.0, -38.5]);
      }
      if (isX && obj.id === 'road_mid_x' && sideSign === -1) {
        gaps.push([-8.2, 8.2]);
      }
      gaps.sort((a, b) => a[0] - b[0]);

      let cursor = start;
      for (const [ga, gb] of gaps) {
        if (ga > cursor + 0.4) {
          const pieceLen = Math.min(ga, end) - cursor;
          if (pieceLen > 0.3) {
            const mid = cursor + pieceLen * 0.5;
            if (isX) batch.addBox(pieceLen, 0.12, 0.16, curbMat, mid, 0.06, fixedCoord);
            else batch.addBox(0.16, 0.12, pieceLen, curbMat, fixedCoord, 0.06, mid);
          }
        }
        cursor = Math.max(cursor, gb);
      }
      if (end > cursor + 0.3) {
        const pieceLen = end - cursor;
        const mid = cursor + pieceLen * 0.5;
        if (isX) batch.addBox(pieceLen, 0.12, 0.16, curbMat, mid, 0.06, fixedCoord);
        else batch.addBox(0.16, 0.12, pieceLen, curbMat, fixedCoord, 0.06, mid);
      }
    };

    if (seg.curbNeg) emitBrokenCurb(-1);
    if (seg.curbPos) emitBrokenCurb(1);

    const count = Math.floor(len / 28);
    for (let i = 0; i < count; i++) {
      const along = -len * 0.42 + i * 28;
      const mx = isX ? obj.x + along : obj.x + 0.4;
      const mz = isX ? obj.z + 0.35 : obj.z + along;
      batch.addCylinder(0.36, 0.36, 0.025, 12, manholeMat, mx, roadY + 0.024, mz);
    }
  }

  // Intersection details
  const tomareMat = mats.tomareMarking();
  const tomareGeo = new THREE.PlaneGeometry(1.7, 2.2);
  for (const inter of INTERSECTIONS) {
    if (inter.stopDirs) {
      for (const dir of inter.stopDirs) {
        const decal = new THREE.Mesh(tomareGeo, tomareMat);
        decal.rotation.x = -Math.PI / 2;
        if (dir === 'pz') {
          decal.position.set(inter.x + 0.55, 0.07, inter.z + 3.4);
        } else if (dir === 'nz') {
          decal.position.set(inter.x - 0.55, 0.07, inter.z - 3.4);
          decal.rotation.z = Math.PI;
        } else if (dir === 'px') {
          decal.position.set(inter.x + 3.4, 0.07, inter.z - 0.55);
          decal.rotation.z = Math.PI / 2;
        } else {
          decal.position.set(inter.x - 3.4, 0.07, inter.z + 0.55);
          decal.rotation.z = -Math.PI / 2;
        }
        group.add(decal);
      }
    }
    if (inter.mirrorCorner) {
      const [mx, mz] = inter.mirrorCorner;
      const aimAngle = Math.atan2(inter.x - mx, inter.z - mz);
      batch.addCylinder(0.045, 0.055, 3.2, 8, poleMat, mx, 1.6, mz);
      batch.addCylinder(0.4, 0.4, 0.08, 12, orangeHoodMat, mx, 3.05, mz, Math.PI / 2, aimAngle, 0, true);
      batch.addCylinder(0.32, 0.32, 0.04, 12, mirrorFaceMat, mx + Math.sin(aimAngle) * 0.05, 3.05, mz + Math.cos(aimAngle) * 0.05, Math.PI / 2, aimAngle, 0);
    }
  }

  group.add(batch.build(mats, false, true));
  return group;
}

/**
 * Builds an individual editable Building / Landmark entity group in LOCAL space
 * (centered around its anchor) so moving/rotating/scaling/mirroring needs zero rebuild!
 */
export function buildSingleEntityObject(
  obj: MapObject,
  mats: MaterialLibrary,
  quality: QualityPreset = 'high'
): BuiltEntityResult {
  const localColliders: ColliderBox[] = [];

  // Generic / Custom House
  if (obj.kind === 'house' && obj.house) {
    const g = buildHouse(
      {
        ...obj.house,
        x: 0,
        z: 0,
        rotationY: 0,
      },
      mats,
      localColliders
    );
    // Tag compound wall mesh child (child 1 if compound exists) for walls layer toggling
    if (obj.house.compound && g.children.length >= 2) {
      g.children[1].userData.subLayer = 'walls';
    }
    g.userData.objectId = obj.id;
    applyObjectTransform(g, obj);
    return { group: g, localColliders };
  }

  // Landmarks & Hero Buildings
  const subtype = obj.landmark?.subtype;
  const group = new THREE.Group();
  group.userData.objectId = obj.id;

  if (subtype === 'emptyLot') {
    const lot = LANDMARKS.emptyLot;
    const hd = lot.innerD * 0.5;
    const batch = new GeometryBatcher();
    batch.addBox(lot.innerW + 0.4, 0.05, lot.innerD + 1.2, mats.dirtGround(PALETTE.dirt, true), 0, 0.025, 0.4);
    batch.addBox(lot.innerW - 0.8, 0.025, 2.2, mats.dirtGround(PALETTE.dirt, false), 0, 0.036, hd + 1.1);
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'emptyLotPipes') {
    const batch = new GeometryBatcher();
    const pipeOuterR = 0.6;
    const pipeInnerR = 0.48;
    const pipeLen = 2.2;
    const pipeMat = mats.toon('#cfc8bc', 'concretePipe');
    const pipeDarkMat = mats.toon('#918b80', 'concretePipeInner');
    const pipeShape = new THREE.Shape();
    pipeShape.absarc(0, 0, pipeOuterR, 0, Math.PI * 2, false);
    const pipeHole = new THREE.Path();
    pipeHole.absarc(0, 0, pipeInnerR, 0, Math.PI * 2, true);
    pipeShape.holes.push(pipeHole);
    const makeHollowPipe = (py: number, pz: number) => {
      const geo = new THREE.ExtrudeGeometry(pipeShape, { depth: pipeLen, bevelEnabled: false, curveSegments: 16 });
      geo.rotateY(Math.PI / 2);
      geo.translate(-pipeLen * 0.5, 0, 0);
      batch.add(geo, pipeMat, 0, py, pz, 0, 0, 0, true);
      batch.addCylinder(pipeInnerR - 0.01, pipeInnerR - 0.01, pipeLen - 0.08, 14, pipeDarkMat, 0, py, pz, 0, 0, Math.PI / 2);
    };
    makeHollowPipe(pipeOuterR, -0.64);
    makeHollowPipe(pipeOuterR, 0.64);
    makeHollowPipe(pipeOuterR + 1.04, 0);
    localColliders.push({ minX: -1.2, maxX: 1.2, minY: 0, maxY: 2.3, minZ: -1.3, maxZ: 1.3 });
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'emptyLotPlanks') {
    const batch = new GeometryBatcher();
    const plankMat = mats.woodSlats('#be9360');
    for (let i = 0; i < 4; i++) {
      batch.addBox(2.6, 0.11, 0.3, plankMat, 0, 0.08 + i * 0.12, (i % 2) * 0.18, 0, 0.12 - i * 0.03, 0, true);
    }
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'kaminari') {
    const kam = LANDMARKS.kaminari;
    const hw = LANDMARKS.emptyLot.innerW * 0.5;
    const kamHouse = buildHouse(
      {
        x: 0,
        z: 0,
        width: kam.width,
        depth: kam.depth,
        floors: 2,
        roofType: 'irimoya',
        roofColor: PALETTE.kaminariRoof,
        wallColor: PALETTE.woodDark,
        wallStyle: 'wood',
        trimColor: '#5c4330',
        rotationY: 0,
        hasBalcony: false,
        hasVerandaRoof: true,
        skipFrontWindowOnNegX: true,
        seed: 1002,
      },
      mats,
      localColliders
    );
    group.add(kamHouse);

    // Kaminari's yard grass pad
    const kxMin = hw + 0.2 - kam.x;
    const kxMax = kam.compoundW * 0.5;
    const padBatch = new GeometryBatcher();
    padBatch.addBox(kxMax - kxMin, 0.05, kam.compoundD, mats.grassGround('#95cb71'), (kxMin + kxMax) * 0.5, 0.025, -kam.z);
    group.add(padBatch.build(mats, false, true));

    // Breakable window mesh
    const winFrameGeo = new THREE.BoxGeometry(0.14, 1.4, 1.56);
    const kaminariWindow = new THREE.Mesh(winFrameGeo, mats.windowGlass('#a9cde3'));
    kaminariWindow.name = 'kaminariWindow';
    kaminariWindow.position.set(-kam.width * 0.5 - 0.04, 2.05, 0.5);
    kaminariWindow.castShadow = true;
    const latticeMat = mats.toon('#5a422f', 'kaminariLattice');
    for (const dz of [-0.48, 0, 0.48]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.4, 0.05), latticeMat);
      bar.position.set(0, 0, dz);
      kaminariWindow.add(bar);
    }
    for (const dy of [-0.38, 0, 0.38]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 1.56), latticeMat);
      bar.position.set(0, dy, 0);
      kaminariWindow.add(bar);
    }
    group.add(kaminariWindow);
    applyObjectTransform(group, obj);
    return { group, localColliders, kaminariWindow };
  } else if (subtype === 'nobita') {
    const nobitaHouse = new NobitaHouseSystem(quality);
    group.add(nobitaHouse.root);
    applyObjectTransform(group, obj);
    return { group, localColliders: [], nobitaHouse };
  } else if (subtype === 'nobitaShed') {
    const batch = new GeometryBatcher();
    batch.addBox(2.8, 2.1, 2.2, mats.plasterWall('#f0e7d6'), 0, 1.05, 0, 0, 0, 0, true);
    batch.add(createGableRoofGeometry(3.2, 0.78, 2.6), mats.roofTiles(PALETTE.nobitaRoof), 0, 2.08, 0, 0, 0, 0, true);
    batch.addBox(1.0, 1.85, 0.08, mats.woodSlats('#8f6a4b'), -0.3, 0.92, 1.11);
    localColliders.push({ minX: -1.45, maxX: 1.45, minY: 0, maxY: 2.8, minZ: -1.15, maxZ: 1.15 });
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'suneo') {
    const sun = LANDMARKS.suneo;
    const h = buildHouse(
      {
        x: 0,
        z: 0,
        width: sun.width,
        depth: sun.depth,
        floors: 2,
        roofType: 'hip',
        roofColor: PALETTE.suneoRoof,
        wallColor: '#ebe0cc',
        trimColor: '#6d4e37',
        rotationY: 0,
        hasBalcony: true,
        hasChimney: true,
        hasVerandaRoof: true,
        compound: {
          w: sun.compoundW,
          d: sun.compoundD,
          offsetX: -0.6,
          offsetZ: 3.4,
          wallHeight: 1.5,
          gateSide: 'nx',
          gateOffset: 4.2,
          gateWidth: 3.6,
          style: 'block',
          ironGate: true,
          yardGround: 'grass',
        },
        seed: 2004,
      },
      mats,
      localColliders
    );
    if (h.children.length >= 2) h.children[1].userData.subLayer = 'walls';
    group.add(h);
    const wingBatch = new GeometryBatcher();
    wingBatch.addBox(5.2, 6.2, 2.4, mats.plasterWall('#f0e6d5'), 4.8, 3.3, sun.depth * 0.5 + 0.6, 0, 0, 0, true);
    wingBatch.add(createGableRoofGeometry(5.9, 1.9, 3.6), mats.roofTiles(PALETTE.suneoRoof), 4.8, 6.35, sun.depth * 0.5 + 0.5, 0, Math.PI / 2, 0, true);
    group.add(wingBatch.build(mats, true, true));
  } else if (subtype === 'suneoGarage') {
    const batch = new GeometryBatcher();
    batch.addBox(4.8, 2.7, 5.5, mats.plasterWall('#efe6d7'), 0, 1.35, -2.8, 0, 0, 0, true);
    batch.addBox(5.2, 0.25, 5.9, mats.roofTiles(PALETTE.suneoRoof), 0, 2.8, -2.8, 0, 0, 0, true);
    batch.addBox(3.6, 2.2, 0.12, mats.toon('#a7aeb5'), 0, 1.1, -0.04);
    localColliders.push({ minX: -2.4, maxX: 2.4, minY: 0, maxY: 2.9, minZ: -5.6, maxZ: 0 });
    addCartoonCar(batch, mats, 0.2, 3.8, -Math.PI / 2, '#9a74b0', false, localColliders);
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'suneoPond') {
    const batch = new GeometryBatcher();
    const pondRimMat = mats.toon('#9e9b94', 'pondRock');
    const pondGeo = new THREE.CylinderGeometry(3.0, 2.8, 0.14, 18);
    pondGeo.scale(1.0, 1.0, 0.62);
    batch.add(pondGeo, mats.water(), 0, 0.09, 0);
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const rx = Math.cos(ang) * 3.05;
      const rz = Math.sin(ang) * 1.92;
      const rockSize = 0.34 + (i % 3) * 0.14;
      batch.add(new THREE.DodecahedronGeometry(rockSize, 0), pondRimMat, rx, 0.22, rz, 0, ang, 0, true);
    }
    addStoneLantern(batch, mats, -3.6, 0.04, -1.2, 0.95);
    addStoneLantern(batch, mats, 3.5, 0.04, -1.5, 0.9);
    addStoneLantern(batch, mats, 3.2, 0.04, 1.8, 0.85);
    group.add(batch.build(mats, true, true));

    const koiFish: KoiFishAnim[] = [];
    const koiColors = ['#f06828', '#faf8f2', '#e84e2a', '#f2a43a', '#f5f2eb'];
    const koiBodyGeo = new THREE.ConeGeometry(0.1, 0.42, 6);
    koiBodyGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < koiColors.length; i++) {
      const fish = new THREE.Mesh(koiBodyGeo, mats.toon(koiColors[i], `koi_${i}`));
      fish.position.set(0, 0.19, 0);
      group.add(fish);
      koiFish.push({
        mesh: fish,
        cx: i % 2 === 0 ? -0.4 : 0.4,
        cz: ((i % 3) - 1) * 0.25,
        rx: 1.3 + (i % 3) * 0.35,
        rz: 0.75 + (i % 2) * 0.3,
        speed: 0.55 + i * 0.14,
        phase: i * 1.35,
      });
    }
    applyObjectTransform(group, obj);
    return { group, localColliders, koiFish };
  } else if (subtype === 'shizuka') {
    const shi = LANDMARKS.shizuka;
    const h = buildHouse(
      {
        x: 0,
        z: 0,
        width: shi.width,
        depth: shi.depth,
        floors: 2,
        roofType: 'gable',
        roofColor: PALETTE.shizukaRoof,
        wallColor: PALETTE.plasterLight,
        trimColor: '#6d5846',
        rotationY: 0,
        hasBalcony: true,
        compound: {
          w: shi.compoundW,
          d: shi.compoundD,
          offsetX: 0,
          offsetZ: 1.4,
          wallHeight: 1.0,
          gateSide: 'pz',
          gateOffset: -1.6,
          gateWidth: 2.3,
          style: 'wood',
          yardGround: 'grass',
        },
        seed: 2005,
      },
      mats,
      localColliders
    );
    if (h.children.length >= 2) h.children[1].userData.subLayer = 'walls';
    group.add(h);
  } else if (subtype === 'shizukaFlowers') {
    const batch = new GeometryBatcher();
    batch.addBox(5.4, 0.18, 1.4, mats.toon('#997859', 'flowerBorder'), 0, 0.1, 0);
    batch.addBox(5.1, 0.2, 1.1, mats.dirtGround('#7d5e43', false), 0, 0.11, 0);
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'shizukaNeighborDark') {
    const sDark = LANDMARKS.shizukaNeighborDark;
    const h = buildHouse(
      {
        x: 0,
        z: 0,
        width: sDark.width,
        depth: sDark.depth,
        floors: 2,
        roofType: 'irimoya',
        roofColor: '#5c626b',
        wallColor: '#7c5e46',
        wallStyle: 'wood',
        trimColor: '#5c4432',
        rotationY: 0,
        hasBalcony: false,
        compound: {
          w: sDark.compoundW,
          d: sDark.compoundD,
          wallHeight: 1.05,
          gateSide: 'pz',
          gateWidth: 2.3,
          style: 'wood',
          yardGround: 'dirt',
        },
        seed: 2055,
      },
      mats,
      localColliders
    );
    if (h.children.length >= 2) h.children[1].userData.subLayer = 'walls';
    group.add(h);
  } else if (subtype === 'gian') {
    const gian = LANDMARKS.gian;
    group.add(
      buildHouse(
        {
          x: 0,
          z: 0,
          width: gian.width,
          depth: gian.depth,
          floors: 2,
          roofType: 'gable',
          roofColor: PALETTE.gianRoof,
          wallColor: '#856042',
          wallStyle: 'wood',
          trimColor: '#523925',
          rotationY: 0,
          hasBalcony: false,
          seed: 2006,
        },
        mats,
        localColliders
      )
    );
    const batch = new GeometryBatcher();
    const storeFrontZ = gian.depth * 0.5;
    batch.addBox(gian.width + 1.6, 0.06, 4.6, mats.toon('#d8d5ce', 'storeForecourt'), 0, 0.03, storeFrontZ + 1.8);
    batch.addBox(gian.width - 0.6, 0.12, 1.85, mats.stripedAwning('#d4793a', '#faf4e6'), 0, 2.75, storeFrontZ + 0.85, 0.28, 0, 0, true);
    batch.addBox(6.8, 1.15, 0.16, mats.signboard('剛田商店  GODA STORE', '#f2e1bc', '#3e2716'), 0, 3.65, storeFrontZ + 0.12, 0, 0, 0, true);
    batch.addBox(7.2, 2.1, 0.14, mats.windowGlass('#9ec2db'), -1.2, 1.45, storeFrontZ + 0.06);
    const crateMat = mats.woodSlats('#b3844e');
    const vegColors = ['#e05a3e', '#65ad4b', '#f0c43e', '#d97834'];
    for (let i = 0; i < 5; i++) {
      const cx = -4.6 + i * 1.15;
      const cz = storeFrontZ + 0.95;
      batch.addBox(0.9, 0.55, 0.68, crateMat, cx, 0.3, cz, 0, (i % 2) * 0.08, 0, true);
      batch.addBox(0.76, 0.22, 0.54, mats.toon(vegColors[i % vegColors.length], `produce_${i}`), cx, 0.62, cz);
    }
    batch.addBox(0.85, 0.52, 0.65, crateMat, -5.6, 0.28, storeFrontZ + 0.8, 0, 0.15, 0, true);
    batch.addBox(0.85, 0.52, 0.65, crateMat, -5.55, 0.8, storeFrontZ + 0.78, 0, -0.1, 0, true);
    addVendingMachine(batch, mats, 5.4, storeFrontZ + 0.65, 0, 'red', localColliders);
    addBicycle(batch, mats, 3.6, storeFrontZ + 1.5, -0.6, '#d95748');
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'dekisugi') {
    const dek = LANDMARKS.dekisugi;
    const h = buildHouse(
      {
        x: 0,
        z: 0,
        width: dek.width,
        depth: dek.depth,
        floors: 2,
        roofType: 'flat',
        roofColor: PALETTE.dekisugiRoof,
        wallColor: PALETTE.plasterWhite,
        trimColor: '#4e5b6e',
        rotationY: 0,
        hasBalcony: true,
        hasSkylight: true,
        compound: {
          w: dek.compoundW,
          d: dek.compoundD,
          wallHeight: 1.0,
          gateSide: 'nz',
          gateOffset: 1.8,
          gateWidth: 2.5,
          style: 'hedge',
          yardGround: 'grass',
        },
        seed: 2007,
      },
      mats,
      localColliders
    );
    if (h.children.length >= 2) h.children[1].userData.subLayer = 'walls';
    group.add(h);
    const batch = new GeometryBatcher();
    addBicycle(batch, mats, -5.2, dek.compoundD * 0.5 + 0.65, Math.PI / 2, '#698fb8');
    addBicycle(batch, mats, -3.2, dek.compoundD * 0.5 + 0.65, Math.PI / 2, '#e6eaee');
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'school') {
    const sch = LANDMARKS.school;
    const batch = new GeometryBatcher();
    const schoolWallMat = mats.plasterWall(PALETTE.schoolWall);
    const schoolTrimMat = mats.toon('#b4b0a8', 'schoolTrim');
    const glassMat = mats.windowGlass('#8ab4d6');
    const frameMat = mats.toon('#f0f2f4', 'schoolWinFrame');
    const metalMat = mats.toon('#6c7580', 'schoolMetal');
    const trackMat = mats.toon('#f5f3ec', 'trackLine');

    batch.addBox(sch.compoundW, 0.08, sch.compoundD, mats.dirtGround(PALETTE.sand, false), 0, 0.04, 0);
    batch.addBox(20.0, 0.02, 0.14, trackMat, -1.5, 0.09, 1.8);
    batch.addBox(20.0, 0.02, 0.14, trackMat, -1.5, 0.09, 9.8);
    batch.addBox(0.14, 0.02, 8.0, trackMat, -11.5, 0.09, 5.8);
    batch.addBox(0.14, 0.02, 8.0, trackMat, 8.5, 0.09, 5.8);

    const wallBatch = new GeometryBatcher();
    addCompoundPerimeter(wallBatch, mats, {
      cx: 0,
      cz: 0,
      w: sch.compoundW,
      d: sch.compoundD,
      height: 1.8,
      gateSide: 'pz',
      gateOffset: sch.gateX - sch.x,
      gateWidth: 4.4,
      style: 'block',
      ironGate: false,
      addMailbox: false,
      colliders: localColliders,
    });
    const wallMeshGroup = wallBatch.build(mats, true, true);
    wallMeshGroup.userData.subLayer = 'walls';
    group.add(wallMeshGroup);

    const bW = sch.buildingW;
    const bD = sch.buildingD;
    const bH = sch.buildingH;
    const bZ = -sch.compoundD * 0.5 + bD * 0.5 + 1.4;
    batch.addBox(bW + 0.3, 0.5, bD + 0.3, schoolTrimMat, 0, 0.25, bZ, 0, 0, 0, true);
    batch.addBox(bW, bH, bD, schoolWallMat, 0, 0.5 + bH * 0.5, bZ, 0, 0, 0, true);
    const roofY = 0.5 + bH;
    batch.addBox(bW + 0.2, 0.16, bD + 0.2, mats.toon('#bdb9b2'), 0, roofY + 0.08, bZ);
    batch.addBox(bW + 0.3, 0.72, 0.28, schoolWallMat, 0, roofY + 0.42, bZ + bD * 0.5, 0, 0, 0, true);
    batch.addBox(bW + 0.3, 0.72, 0.28, schoolWallMat, 0, roofY + 0.42, bZ - bD * 0.5, 0, 0, 0, true);
    batch.addBox(0.28, 0.72, bD + 0.3, schoolWallMat, -bW * 0.5, roofY + 0.42, bZ, 0, 0, 0, true);
    batch.addBox(0.28, 0.72, bD + 0.3, schoolWallMat, bW * 0.5, roofY + 0.42, bZ, 0, 0, 0, true);
    for (let f = 1; f <= 2; f++) {
      batch.addBox(bW + 0.24, 0.22, bD + 0.24, schoolTrimMat, 0, 0.5 + f * 3.3, bZ);
    }
    const towerW = 6.0;
    const towerD = 6.2;
    const towerH = bH + 3.5;
    const towerZ = bZ + bD * 0.5 - towerD * 0.5 + 0.9;
    batch.addBox(towerW, towerH, towerD, schoolWallMat, 0, 0.5 + towerH * 0.5, towerZ, 0, 0, 0, true);
    batch.addBox(towerW + 0.35, 0.34, towerD + 0.35, schoolTrimMat, 0, 0.5 + towerH + 0.14, towerZ, 0, 0, 0, true);

    const clockMesh = new THREE.Mesh(new THREE.CircleGeometry(1.15, 24), mats.clockFace());
    clockMesh.position.set(0, 0.5 + towerH - 1.65, towerZ + towerD * 0.5 + 0.08);
    group.add(clockMesh);

    batch.addBox(4.8, 0.22, 2.2, schoolTrimMat, 0, 3.1, towerZ + towerD * 0.5 + 1.0, 0, 0, 0, true);
    batch.addBox(0.24, 3.0, 0.24, schoolTrimMat, -2.1, 1.5, towerZ + towerD * 0.5 + 1.9);
    batch.addBox(0.24, 3.0, 0.24, schoolTrimMat, 2.1, 1.5, towerZ + towerD * 0.5 + 1.9);
    batch.addBox(3.4, 2.5, 0.14, glassMat, 0, 1.6, towerZ + towerD * 0.5 + 0.05);

    for (let floor = 0; floor < 3; floor++) {
      const wy = 2.15 + floor * 3.3;
      for (const side of [-1, 1]) {
        const wingX = side * (towerW * 0.5 + (bW - towerW) * 0.25);
        const wingW = (bW - towerW) * 0.5 - 1.2;
        batch.addBox(wingW, 1.7, 0.12, glassMat, wingX, wy, bZ + bD * 0.5 + 0.04);
        batch.addBox(wingW + 0.2, 0.12, 0.24, frameMat, wingX, wy - 0.88, bZ + bD * 0.5 + 0.08);
        batch.addBox(wingW + 0.2, 0.12, 0.24, frameMat, wingX, wy + 0.88, bZ + bD * 0.5 + 0.08);
        for (let d = 0; d <= 6; d++) {
          const dx = wingX - wingW * 0.5 + (d / 6) * wingW;
          batch.addBox(0.1, 1.75, 0.16, frameMat, dx, wy, bZ + bD * 0.5 + 0.06);
        }
        batch.addBox(wingW, 1.65, 0.12, glassMat, wingX, wy, bZ - bD * 0.5 - 0.04);
      }
      if (floor >= 1) {
        batch.addBox(2.8, 1.6, 0.12, glassMat, 0, wy, towerZ + towerD * 0.5 + 0.05);
      }
    }
    localColliders.push({
      minX: -bW * 0.5,
      maxX: bW * 0.5,
      minY: 0,
      maxY: roofY + 3.5,
      minZ: bZ - bD * 0.5,
      maxZ: bZ + bD * 0.5 + 1.2,
    });

    // Schoolyard equipment
    const barX = 15.6;
    const barZ = 3.6;
    for (let i = 0; i < 3; i++) {
      const h = 1.15 + i * 0.35;
      batch.addCylinder(0.04, 0.04, h, 6, metalMat, barX, h * 0.5, barZ - 2.4 + i * 1.8);
      if (i < 2) batch.addCylinder(0.03, 0.03, 1.8, 6, metalMat, barX, h - 0.04, barZ - 1.5 + i * 1.8, Math.PI / 2, 0, 0);
    }
    batch.addCylinder(0.04, 0.04, 1.85, 6, metalMat, barX, 0.92, barZ + 3.0);
    batch.addCylinder(0.03, 0.03, 1.8, 6, metalMat, barX, 1.8, barZ + 2.1, Math.PI / 2, 0, 0);

    const swX = 15.8;
    const swZ = 9.4;
    batch.addCylinder(0.05, 0.05, 3.2, 6, mats.toon('#6c95b8'), swX - 1.6, 1.55, swZ - 0.7, 0.22, 0, 0);
    batch.addCylinder(0.05, 0.05, 3.2, 6, mats.toon('#6c95b8'), swX - 1.6, 1.55, swZ + 0.7, -0.22, 0, 0);
    batch.addCylinder(0.05, 0.05, 3.2, 6, mats.toon('#6c95b8'), swX + 1.6, 1.55, swZ - 0.7, 0.22, 0, 0);
    batch.addCylinder(0.05, 0.05, 3.2, 6, mats.toon('#6c95b8'), swX + 1.6, 1.55, swZ + 0.7, -0.22, 0, 0);
    batch.addCylinder(0.05, 0.05, 3.4, 6, mats.toon('#6c95b8'), swX, 3.05, swZ, 0, 0, Math.PI / 2);
    for (const ox of [-0.65, 0.65]) {
      batch.addBox(0.45, 0.06, 0.25, mats.toon('#d28d58'), swX + ox, 0.65, swZ);
      batch.addBox(0.03, 2.35, 0.03, metalMat, swX + ox - 0.18, 1.85, swZ);
      batch.addBox(0.03, 2.35, 0.03, metalMat, swX + ox + 0.18, 1.85, swZ);
    }

    batch.addCylinder(0.05, 0.08, 8.2, 8, mats.toon('#e8ebef'), -12.2, 4.1, 2.2);
    batch.addBox(1.5, 0.9, 0.05, mats.toon('#f7f7f7'), -11.45, 7.6, 2.2);
    batch.addCylinder(0.24, 0.24, 0.07, 12, mats.toon('#cf554c'), -11.45, 7.6, 2.2, Math.PI / 2, 0, 0);

    batch.addBox(3.6, 2.5, 2.6, mats.woodSlats('#a38362'), -17.8, 1.25, 7.4, 0, 0, 0, true);
    batch.addBox(4.0, 0.18, 3.0, mats.roofTiles('#758a9c'), -17.8, 2.58, 7.4, 0.14, 0, 0, true);

    group.add(batch.build(mats, true, true));
  } else if (subtype === 'urayamaShrine') {
    const batch = new GeometryBatcher();
    batch.addBox(7.2, 2.4, 6.6, mats.toon('#b5afa4', 'shrineBase'), 0, -1.0, 0, 0, 0, 0, true);
    batch.addBox(4.0, 2.6, 3.0, mats.woodSlats('#855636'), -0.6, 1.5, -0.8, 0, 0, 0, true);
    batch.add(createGableRoofGeometry(5.0, 1.65, 4.0), mats.roofTiles(PALETTE.shrineRoof), -0.6, 2.75, -0.8, 0, 0, 0, true);
    batch.addBox(1.4, 0.75, 0.65, mats.toon('#5d3c23'), -0.1, 0.58, 0.9, 0, 0, 0, true);
    localColliders.push({ minX: -2.6, maxX: 1.5, minY: 0, maxY: 4.4, minZ: -2.3, maxZ: 0.9 });
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'urayamaTorii') {
    const batch = new GeometryBatcher();
    const toriiMat = mats.toon(PALETTE.toriiRed, 'toriiRed');
    batch.addCylinder(0.16, 0.2, 3.5, 8, toriiMat, -1.35, 1.75, 0, 0, 0, 0, true);
    batch.addCylinder(0.16, 0.2, 3.5, 8, toriiMat, 1.35, 1.75, 0, 0, 0, 0, true);
    batch.addBox(4.2, 0.28, 0.34, toriiMat, 0, 3.55, 0, 0, 0, 0, true);
    batch.addBox(4.5, 0.14, 0.42, mats.toon('#2e2a28'), 0, 3.74, 0);
    batch.addBox(3.4, 0.2, 0.22, toriiMat, 0, 2.85, 0, 0, 0, 0, true);
    batch.addBox(0.36, 0.55, 0.28, mats.toon('#2d2926'), 0, 3.18, 0);
    addStoneLantern(batch, mats, -2.3, 0, 0, 1.0);
    addStoneLantern(batch, mats, 2.3, 0, 0, 1.0);
    localColliders.push({ minX: -1.6, maxX: -1.1, minY: 0, maxY: 3.6, minZ: -0.25, maxZ: 0.25 });
    localColliders.push({ minX: 1.1, maxX: 1.6, minY: 0, maxY: 3.6, minZ: -0.25, maxZ: 0.25 });
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'urayamaSouthBridge' || subtype === 'urayamaEastBridge') {
    const batch = new GeometryBatcher();
    const woodDeck = mats.woodSlats('#a87a4c');
    const woodRail = mats.toon('#7d5533', 'bridgeRail');
    const segs = 7;
    const span = 5.8;
    const width = 2.8;
    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs - 0.5;
      const localZ = t * span;
      const archY = 0.25 + Math.cos(t * Math.PI) * 0.72;
      const slope = -Math.sin(t * Math.PI) * 0.35;
      batch.addBox(width, 0.18, span / segs + 0.08, woodDeck, 0, archY, localZ, slope, 0, 0, true);
      for (const side of [-1, 1]) {
        const rx = side * (width * 0.46);
        batch.addBox(0.12, 0.9, 0.12, woodRail, rx, archY + 0.45, localZ);
        batch.addBox(0.12, 0.1, span / segs + 0.12, woodRail, rx, archY + 0.88, localZ, slope, 0, 0);
      }
    }
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'station') {
    const rail = LANDMARKS.railway;
    const batch = new GeometryBatcher();
    batch.addBox(4.0, 1.05, rail.platformLen, mats.toon('#d2d0ca', 'platform'), -1.1, 0.525, 0, 0, 0, 0, true);
    batch.addBox(0.32, 0.04, rail.platformLen - 0.6, mats.toon('#f0c83b'), -2.75, 1.06, 0);
    batch.addBox(4.3, 0.22, rail.platformLen - 2.0, mats.roofTiles(PALETTE.stationCanopy), -1.0, 3.85, 0, 0, 0, 0.08, true);
    for (let dz = -10; dz <= 10; dz += 5) {
      batch.addCylinder(0.11, 0.11, 2.8, 8, mats.toon('#5d6875'), -0.8, 2.4, dz);
    }
    batch.addBox(2.2, 0.5, 0.55, mats.toon('#5a82a8'), -0.6, 1.3, -4.0);
    batch.addBox(2.2, 0.5, 0.55, mats.toon('#5a82a8'), -0.6, 1.3, 4.0);
    batch.addBox(2.8, 0.85, 0.12, mats.signboard('月見台  TSUKIMIDAI', '#f5f7fa', '#274463', '#4276ad'), -0.8, 2.95, 0, 0, Math.PI / 2, 0, true);
    batch.addBox(4.6, 3.6, 8.0, mats.plasterWall('#efefe9'), 2.6, 1.8, 0, 0, 0, 0, true);
    batch.addBox(5.2, 0.35, 8.6, mats.roofTiles(PALETTE.stationCanopy), 2.6, 3.72, 0, 0, 0, 0, true);
    batch.addBox(0.14, 2.2, 3.8, mats.windowGlass('#8fb6d4'), 4.92, 1.35, 0);
    batch.addBox(0.14, 0.9, 4.4, mats.signboard('TSUKIMIDAI STA.', '#3e6d9c', '#ffffff'), 4.94, 3.0, 0, 0, Math.PI / 2, 0);
    localColliders.push({
      minX: -3.1,
      maxX: 5.0,
      minY: 0,
      maxY: 4.0,
      minZ: -rail.platformLen * 0.5,
      maxZ: rail.platformLen * 0.5,
    });
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'baseball') {
    const batch = new GeometryBatcher();
    batch.addBox(17.5, 0.08, 17.5, mats.dirtGround(PALETTE.sand, false), 0, 0.03, 4.5, 0, Math.PI / 4, 0);
    batch.addCylinder(1.3, 1.7, 0.22, 12, mats.dirtGround(PALETTE.sand, false), 0, 0.1, 4.5);
    const baseMat = mats.toon('#fafafa', 'basePlate');
    batch.addBox(0.68, 0.08, 0.68, baseMat, 0, 0.09, -6.0, 0, Math.PI / 4, 0);
    batch.addBox(0.68, 0.08, 0.68, baseMat, 10.2, 0.09, 4.2);
    batch.addBox(0.68, 0.08, 0.68, baseMat, 0, 0.09, 14.4);
    batch.addBox(0.68, 0.08, 0.68, baseMat, -10.2, 0.09, 4.2);
    batch.addBox(0.18, 0.04, 26.0, baseMat, 9.2, 0.08, 3.2, 0, Math.PI / 4, 0);
    batch.addBox(0.18, 0.04, 26.0, baseMat, -9.2, 0.08, 3.2, 0, -Math.PI / 4, 0);
    const backstopMat = mats.toon('#8a939c', 'backstop');
    for (let i = -3; i <= 3; i++) {
      batch.addCylinder(0.06, 0.06, 4.0, 6, backstopMat, i * 1.55, 2.0, -8.4 + Math.abs(i) * 0.44);
    }
    batch.addBox(9.4, 0.1, 0.1, backstopMat, 0, 3.95, -8.1);
    batch.addBox(9.4, 3.3, 0.06, mats.toonDouble('#a5b2bc'), 0, 2.0, -8.1);
    localColliders.push({ minX: -4.8, maxX: 4.8, minY: 0, maxY: 4.0, minZ: -8.5, maxZ: -7.9 });
    group.add(batch.build(mats, true, true));
  } else if (subtype === 'shop' && obj.landmark?.shopParams) {
    const sp = obj.landmark.shopParams;
    const batch = new GeometryBatcher();
    const wallMat = mats.plasterWall(sp.wallColor);
    const roofMat = mats.roofTiles(sp.roofColor);
    const sw = sp.width;
    const sd = sp.depth;
    const sh = sp.height;
    batch.addBox(sw - 0.16, sh, sd, wallMat, 0, sh * 0.5, 0, 0, 0, 0, true);
    batch.addBox(sw, 0.45, sd + 0.3, roofMat, 0, sh + 0.18, 0, -0.06, 0, 0, true);
    batch.addBox(sw - 0.25, 0.95, 0.16, mats.signboard(sp.shopName, '#faf4e6', '#3d332a', sp.awningColor), 0, sh - 0.65, -sd * 0.5 - 0.08, 0, Math.PI, 0, true);
    batch.addBox(sw - 0.3, 0.12, 1.4, mats.stripedAwning(sp.awningColor), 0, 2.8, -sd * 0.5 - 0.62, -0.28, 0, 0, true);
    batch.addBox(sw - 0.9, 2.05, 0.12, mats.windowGlass('#a3c6de'), 0, 1.3, -sd * 0.5 - 0.05);
    batch.addBox(sw * 0.55, 1.2, 0.12, mats.windowGlass('#9ec0d8'), 0, 4.35, -sd * 0.5 - 0.05);
    batch.addBox(sw * 0.5, 1.15, 0.12, mats.windowGlass('#9ec0d8'), 0, 4.35, sd * 0.5 + 0.05);
    if (sp.hasVending) {
      addVendingMachine(batch, mats, sw * 0.36, -sd * 0.5 - 0.48, Math.PI, sp.hasVending);
    }
    if (sp.hasBicycle) {
      addBicycle(batch, mats, -sw * 0.22, -sd * 0.5 - 1.2, 1.35, sp.awningColor);
    }
    if (sp.hasCrate) {
      batch.addBox(0.8, 0.5, 0.58, mats.woodSlats('#be9360'), -sw * 0.3, 0.25, -sd * 0.5 - 0.48, 0, 0.1, 0);
    }
    localColliders.push({ minX: -sw * 0.5, maxX: sw * 0.5, minY: 0, maxY: sh, minZ: -sd * 0.5, maxZ: sd * 0.5 });
    group.add(batch.build(mats, true, true));
  }

  applyObjectTransform(group, obj);
  return { group, localColliders };
}

/**
 * Computes an accurate world-space bounding box for ANY MapObject for fast
 * raycasting selection, marquee drag-box selection, and yellow selection outline.
 */
export function computeObjectWorldBox(
  obj: MapObject,
  entityGroup?: THREE.Object3D
): THREE.Box3 {
  if (entityGroup) {
    entityGroup.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(entityGroup);
    if (!b.isEmpty()) return b;
  }

  if (obj.kind === 'wall' && obj.wall) {
    const w = obj.wall;
    const pad = Math.max(0.25, w.thickness * 0.6 * obj.scaleZ);
    return new THREE.Box3(
      new THREE.Vector3(Math.min(w.x1, w.x2) - pad, obj.y, Math.min(w.z1, w.z2) - pad),
      new THREE.Vector3(Math.max(w.x1, w.x2) + pad, obj.y + w.height * obj.scaleY, Math.max(w.z1, w.z2) + pad)
    );
  }

  if (obj.kind === 'tree' && obj.tree) {
    const s = obj.tree.baseScale;
    const sx = s * obj.scaleX;
    const sy = s * obj.scaleY;
    const sz = s * obj.scaleZ;
    if (obj.tree.subtype === 'bush') {
      return new THREE.Box3(
        new THREE.Vector3(obj.x - 0.8 * sx, obj.y, obj.z - 0.8 * sz),
        new THREE.Vector3(obj.x + 0.8 * sx, obj.y + 1.0 * sy, obj.z + 0.8 * sz)
      );
    }
    if (obj.tree.subtype.startsWith('flower')) {
      return new THREE.Box3(
        new THREE.Vector3(obj.x - 0.45 * sx, obj.y, obj.z - 0.45 * sz),
        new THREE.Vector3(obj.x + 0.45 * sx, obj.y + 0.6 * sy, obj.z + 0.45 * sz)
      );
    }
    const r = 1.65 * Math.max(sx, sz);
    const h = obj.tree.subtype === 'pine' || obj.tree.subtype === 'cone' ? 4.6 * sy : 4.2 * sy;
    return new THREE.Box3(
      new THREE.Vector3(obj.x - r, obj.y, obj.z - r),
      new THREE.Vector3(obj.x + r, obj.y + h, obj.z + r)
    );
  }

  if (obj.kind === 'pole') {
    return new THREE.Box3(
      new THREE.Vector3(obj.x - 0.65 * obj.scaleX, obj.y, obj.z - 0.65 * obj.scaleZ),
      new THREE.Vector3(obj.x + 0.65 * obj.scaleX, obj.y + 8.6 * obj.scaleY, obj.z + 0.65 * obj.scaleZ)
    );
  }

  if (obj.kind === 'road' && obj.road) {
    const isX = obj.road.axis === 'x';
    const hw = (isX ? obj.road.length * obj.scaleX : obj.road.width * obj.scaleX) * 0.5;
    const hd = (isX ? obj.road.width * obj.scaleZ : obj.road.length * obj.scaleZ) * 0.5;
    return new THREE.Box3(
      new THREE.Vector3(obj.x - hw, obj.y, obj.z - hd),
      new THREE.Vector3(obj.x + hw, obj.y + 0.3, obj.z + hd)
    );
  }

  if (obj.kind === 'prop' && obj.prop) {
    const st = obj.prop.subtype;
    let hx = 0.7;
    let hy = 1.5;
    let hz = 0.7;
    if (st === 'car_sedan') { hx = 2.1; hy = 1.5; hz = 2.1; }
    else if (st === 'car_kei') { hx = 1.7; hy = 1.6; hz = 1.7; }
    else if (st === 'vending_red' || st === 'vending_blue') { hx = 0.6; hy = 1.9; hz = 0.6; }
    else if (st === 'pipes') { hx = 1.3; hy = 2.3; hz = 1.3; }
    else if (st === 'planks') { hx = 1.4; hy = 0.65; hz = 0.6; }
    else if (st === 'lamp') { hx = 0.5; hy = 4.3; hz = 0.8; }
    else if (st === 'sign') { hx = 0.4; hy = 2.4; hz = 0.4; }
    else if (st === 'bench') { hx = 1.0; hy = 1.0; hz = 0.5; }
    return new THREE.Box3(
      new THREE.Vector3(obj.x - hx * obj.scaleX, obj.y, obj.z - hz * obj.scaleZ),
      new THREE.Vector3(obj.x + hx * obj.scaleX, obj.y + hy * obj.scaleY, obj.z + hz * obj.scaleZ)
    );
  }

  return new THREE.Box3(
    new THREE.Vector3(obj.x - 1, obj.y, obj.z - 1),
    new THREE.Vector3(obj.x + 1, obj.y + 2, obj.z + 1)
  );
}

/**
 * Extracts live minimap geometry (buildings, walls, roads) from the active layout
 * so every map edit updates the minimap instantaneously!
 */
export function buildMinimapLiveData(objects: MapObject[], version: number): MinimapLiveData {
  const buildings: MinimapLiveData['buildings'] = [];
  const walls: MinimapLiveData['walls'] = [];
  const roads: MinimapLiveData['roads'] = [];

  for (const obj of objects) {
    if (obj.kind === 'house' && obj.house) {
      const cosR = Math.abs(Math.cos(obj.rotY));
      const sinR = Math.abs(Math.sin(obj.rotY));
      const bw = obj.house.width * obj.scaleX;
      const bd = obj.house.depth * obj.scaleZ;
      buildings.push({
        id: obj.id,
        x: obj.x,
        z: obj.z,
        w: bw * cosR + bd * sinR,
        d: bw * sinR + bd * cosR,
        color: obj.house.roofColor,
        kind: 'house',
      });
    } else if (obj.kind === 'landmark' && obj.landmark) {
      const st = obj.landmark.subtype;
      if (st === 'shop' && obj.landmark.shopParams) {
        const sp = obj.landmark.shopParams;
        buildings.push({
          id: obj.id,
          x: obj.x,
          z: obj.z,
          w: sp.width * obj.scaleX,
          d: sp.depth * obj.scaleZ,
          color: sp.roofColor,
          kind: 'shop',
        });
      } else if (st === 'nobita') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.nobita.width * obj.scaleX, d: LANDMARKS.nobita.depth * obj.scaleZ, color: PALETTE.nobitaRoof, kind: 'landmark' });
      } else if (st === 'kaminari') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.kaminari.width * obj.scaleX, d: LANDMARKS.kaminari.depth * obj.scaleZ, color: PALETTE.kaminariRoof, kind: 'landmark' });
      } else if (st === 'shizuka') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.shizuka.width * obj.scaleX, d: LANDMARKS.shizuka.depth * obj.scaleZ, color: PALETTE.shizukaRoof, kind: 'landmark' });
      } else if (st === 'shizukaNeighborDark') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.shizukaNeighborDark.width * obj.scaleX, d: LANDMARKS.shizukaNeighborDark.depth * obj.scaleZ, color: '#5c626b', kind: 'house' });
      } else if (st === 'suneo') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.suneo.width * obj.scaleX, d: LANDMARKS.suneo.depth * obj.scaleZ, color: PALETTE.suneoRoof, kind: 'landmark' });
      } else if (st === 'gian') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.gian.width * obj.scaleX, d: LANDMARKS.gian.depth * obj.scaleZ, color: PALETTE.gianRoof, kind: 'landmark' });
      } else if (st === 'dekisugi') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.dekisugi.width * obj.scaleX, d: LANDMARKS.dekisugi.depth * obj.scaleZ, color: PALETTE.dekisugiRoof, kind: 'landmark' });
      } else if (st === 'school') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.school.compoundW * obj.scaleX, d: LANDMARKS.school.compoundD * obj.scaleZ, color: '#e0c58f', kind: 'landmark' });
      } else if (st === 'station') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: 6.5 * obj.scaleX, d: LANDMARKS.railway.platformLen * obj.scaleZ, color: PALETTE.stationCanopy, kind: 'landmark' });
      } else if (st === 'emptyLot') {
        buildings.push({ id: obj.id, x: obj.x, z: obj.z, w: LANDMARKS.emptyLot.innerW * obj.scaleX, d: LANDMARKS.emptyLot.innerD * obj.scaleZ, color: PALETTE.dirt, kind: 'landmark' });
      }
    } else if (obj.kind === 'wall' && obj.wall) {
      walls.push({
        id: obj.id,
        x1: obj.wall.x1,
        z1: obj.wall.z1,
        x2: obj.wall.x2,
        z2: obj.wall.z2,
        style: obj.wall.wallStyle,
      });
    } else if (obj.kind === 'road' && obj.road) {
      const isX = obj.road.axis === 'x';
      roads.push({
        id: obj.id,
        x: obj.x,
        z: obj.z,
        w: isX ? obj.road.length * obj.scaleX : obj.road.width * obj.scaleX,
        d: isX ? obj.road.width * obj.scaleZ : obj.road.length * obj.scaleZ,
      });
    }
  }

  return { buildings, walls, roads, version };
}

export { SHOP_AWNING_COLORS };
