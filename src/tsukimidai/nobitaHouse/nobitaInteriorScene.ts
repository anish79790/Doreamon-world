import * as THREE from 'three';
import { ColliderBox } from '../config';
import { QualityPreset } from '../main';
import { NobitaInteractable, NobitaPreviewPose } from './nobitaHouseSystem';
import { NobitaTextureLibrary } from './textures';
import {
  cloneStairParams,
  cloneTransform,
  CustomInteriorObject,
  CustomInteriorSpawnKind,
  DEFAULT_STAIR_PARAMS,
  InteriorCategory,
  InteriorFloor,
  InteriorItemInfo,
  InteriorSavedLayout,
  InteriorTransform,
  loadSavedInteriorLayout,
  StairParams,
} from './interiorEditorTypes';

const W_MAIN = 9.0;
const W_WING = 11.2;
const D_MAIN = 11.4;

const Y_GENKAN = 0.0;
const Y_1F = 0.25;
const Y_CEIL_1F = 3.0; // Bottom of 1F ceiling slab (0.06m thick -> 2.97..3.03)
const Y_2F = 3.35; // Top of 2F floor slab (0.20m thick -> 3.15..3.35 -> 12cm clean air gap above 1F ceiling, ZERO Z-fighting!)
const Y_CEIL_2F = 6.15;

interface AnimatedDoor {
  id: string;
  label: string;
  kind: 'swing' | 'slideX' | 'slideZ';
  object: THREE.Object3D;
  closedValue: number;
  openValue: number;
  current: number;
  target: number;
  center: THREE.Vector3;
  autoRadius: number;
  colliderIdx?: number;
  promptOpen?: string;
  promptClose?: string;
  /** Optional parent editable record id so door center updates if moved */
  parentItemId?: string;
}

interface InteriorColliderEntry {
  box: ColliderBox;
  enabled: boolean;
}

interface EditableInteriorRecord {
  id: string;
  name: string;
  floor: InteriorFloor;
  category: InteriorCategory;
  isCustom: boolean;
  isStairs: boolean;
  group: THREE.Group;
  baseTransform: InteriorTransform;
  transform: InteriorTransform;
  localBox: THREE.Box3;
  baseSize: { w: number; h: number; d: number };
  hasCollider: boolean;
  colliderIdx: number;
  customKind?: CustomInteriorSpawnKind;
}

interface RoomLightAnchor {
  pos: THREE.Vector3;
  color: number;
  dayIntensity: number;
  nightIntensity: number;
  distance: number;
}

function addBox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  castShadow = false,
  receiveShadow = true
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = castShadow;
  m.receiveShadow = receiveShadow;
  parent.add(m);
  return m;
}

function addCyl(
  parent: THREE.Object3D,
  rt: number,
  rb: number,
  h: number,
  mat: THREE.Material,
  x: number,
  y: number,
  z: number,
  seg = 12
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat);
  m.position.set(x, y, z);
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

export class NobitaInteriorScene {
  public readonly scene = new THREE.Scene();
  private readonly root = new THREE.Group();
  private readonly ceil1Group = new THREE.Group();
  private readonly ceil2Group = new THREE.Group();
  private readonly cutawayWalls: THREE.Object3D[] = [];
  private readonly backdropGroup = new THREE.Group();

  private readonly tex: NobitaTextureLibrary;
  private quality: QualityPreset;
  private cutaway = false;
  private nightMode = false;
  private collidersDirty = true;

  private readonly colliders: InteriorColliderEntry[] = [];
  private readonly doors: AnimatedDoor[] = [];
  private readonly customInteractables: NobitaInteractable[] = [];
  private readonly roomLights: RoomLightAnchor[] = [];
  private readonly pointLights: THREE.PointLight[] = [];
  private readonly lampGlowMats: THREE.MeshStandardMaterial[] = [];
  private readonly skyClouds: THREE.Group[] = [];

  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private fillLight!: THREE.DirectionalLight;

  // Shared PBR glass materials (clear reflective sliding window glass + frosted bath glass)
  private clearGlassMat!: THREE.MeshPhysicalMaterial;
  private frostedGlassMat!: THREE.MeshStandardMaterial;

  // Interactive props
  private timeMachineDrawer: THREE.Group | null = null;
  private timeMachinePortal: THREE.Mesh | null = null;
  private timeMachineOpen = false;
  private timeMachineLerp = 0;
  private doraemonGroup: THREE.Group | null = null;

  // Editable interior registry & parametric staircase state
  private readonly editableItems = new Map<string, EditableInteriorRecord>();
  private readonly editableOrder: string[] = [];
  private stairParams: StairParams = cloneStairParams(DEFAULT_STAIR_PARAMS);
  private stairsGroup = new THREE.Group();
  private stairsColliderIdx = -1;
  private wallCounter = 0;
  private customCounter = 0;
  private editorFloorView: InteriorFloor | null = null;

  constructor(quality: QualityPreset = 'high', maxAniso = 4, nightMode = false) {
    this.quality = quality;
    this.tex = new NobitaTextureLibrary(quality, maxAniso);

    this.scene.background = new THREE.Color('#9ed0f5');
    this.scene.fog = new THREE.Fog('#c8e4f7', 26, 78);
    this.scene.add(this.root);
    this.scene.add(this.backdropGroup);
    this.root.add(this.ceil1Group);
    this.root.add(this.ceil2Group);
    this.root.add(this.stairsGroup);

    this.clearGlassMat = new THREE.MeshPhysicalMaterial({
      color: '#e8f6ff',
      roughness: 0.06,
      metalness: 0.08,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.frostedGlassMat = new THREE.MeshStandardMaterial({
      color: '#cfe4f2',
      roughness: 0.55,
      metalness: 0.05,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    this.setupLighting();
    this.buildOutdoorNeighborhoodBackdrop();
    this.build1FStructureAndWindows();
    this.build1FFurniture();
    this.buildStaircase();
    this.build2FStructureAndWindows();
    this.build2FNobitaRoomAndLanding();
    this.applySavedLayout(loadSavedInteriorLayout());
    this.applyShadowFlags();
    if (nightMode) this.setNightMode(true);
  }

  private setupLighting(): void {
    this.hemiLight = new THREE.HemisphereLight('#f2f8ff', '#d6c7ae', 1.28);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff5de', 1.12);
    this.sunLight.position.set(-14, 18, -10);
    this.sunLight.castShadow = this.quality !== 'low';
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.left = -16;
    this.sunLight.shadow.camera.right = 16;
    this.sunLight.shadow.camera.top = 16;
    this.sunLight.shadow.camera.bottom = -16;
    this.sunLight.shadow.bias = -0.0006;
    this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight);

    this.fillLight = new THREE.DirectionalLight('#d8ecff', 0.45);
    this.fillLight.position.set(14, 11, 14);
    this.scene.add(this.fillLight);

    for (let i = 0; i < 3; i++) {
      const pl = new THREE.PointLight('#ffe8be', 1.5, 9.5, 1.5);
      pl.castShadow = false;
      this.scene.add(pl);
      this.pointLights.push(pl);
    }
  }

  private tagGroupRecursive(obj: THREE.Object3D, itemId: string): void {
    obj.userData.interiorItemId = itemId;
    obj.traverse((child) => {
      child.userData.interiorItemId = itemId;
    });
  }

  private createEditableGroup(
    id: string,
    name: string,
    floor: InteriorFloor,
    category: InteriorCategory,
    x: number,
    y: number,
    z: number,
    rotY = 0,
    hasCollider = true,
    buildFn?: (g: THREE.Group) => void,
    isCustom = false,
    customKind?: CustomInteriorSpawnKind
  ): THREE.Group {
    const g = new THREE.Group();
    g.name = id;
    if (buildFn) buildFn(g);

    // Measure local bounding box at identity transform before placing in world
    g.position.set(0, 0, 0);
    g.rotation.set(0, 0, 0);
    g.scale.set(1, 1, 1);
    g.updateMatrixWorld(true);
    const localBox = new THREE.Box3().setFromObject(g);
    if (localBox.isEmpty()) {
      localBox.set(new THREE.Vector3(-0.25, 0, -0.25), new THREE.Vector3(0.25, 0.5, 0.25));
    }
    const sz = new THREE.Vector3();
    localBox.getSize(sz);

    g.position.set(x, y, z);
    g.rotation.y = rotY;
    this.root.add(g);
    this.tagGroupRecursive(g, id);

    const baseTransform: InteriorTransform = {
      x,
      y,
      z,
      rotY,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      visible: true,
    };

    let colliderIdx = -1;
    if (hasCollider) {
      colliderIdx = this.addCollider(0, 0, 0, 0, 0, 0);
    }

    const rec: EditableInteriorRecord = {
      id,
      name,
      floor,
      category,
      isCustom,
      isStairs: false,
      group: g,
      baseTransform: cloneTransform(baseTransform),
      transform: cloneTransform(baseTransform),
      localBox,
      baseSize: {
        w: Math.max(0.05, +sz.x.toFixed(3)),
        h: Math.max(0.05, +sz.y.toFixed(3)),
        d: Math.max(0.05, +sz.z.toFixed(3)),
      },
      hasCollider,
      colliderIdx,
      customKind,
    };

    this.editableItems.set(id, rec);
    if (!this.editableOrder.includes(id)) {
      this.editableOrder.push(id);
    }

    if (hasCollider) {
      this.syncItemCollider(rec);
    }
    return g;
  }

  private syncItemCollider(rec: EditableInteriorRecord): void {
    if (!rec.hasCollider || rec.colliderIdx < 0) return;
    const entry = this.colliders[rec.colliderIdx];
    if (!entry) return;
    if (!rec.transform.visible) {
      entry.enabled = false;
      this.collidersDirty = true;
      return;
    }
    rec.group.updateMatrixWorld(true);
    const wb = rec.localBox.clone().applyMatrix4(rec.group.matrixWorld);
    // Ensure furniture/objects block capsule height generously when standing on their floor
    const maxY = rec.category === 'furniture' ? Math.max(wb.max.y, wb.min.y + 1.6) : wb.max.y;
    entry.box = {
      minX: wb.min.x,
      maxX: wb.max.x,
      minY: wb.min.y,
      maxY,
      minZ: wb.min.z,
      maxZ: wb.max.z,
    };
    entry.enabled = true;
    this.collidersDirty = true;
  }

  private addCollider(
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number
  ): number {
    this.colliders.push({
      box: {
        minX: Math.min(minX, maxX),
        maxX: Math.max(minX, maxX),
        minY: Math.min(minY, maxY),
        maxY: Math.max(minY, maxY),
        minZ: Math.min(minZ, maxZ),
        maxZ: Math.max(minZ, maxZ),
      },
      enabled: true,
    });
    return this.colliders.length - 1;
  }

  private addWallX(
    x1: number,
    x2: number,
    z: number,
    y0: number,
    y1: number,
    mat: THREE.Material,
    thickness = 0.14,
    addCol = true,
    isCutaway = false,
    wallLabel?: string
  ): THREE.Group {
    const w = Math.abs(x2 - x1);
    const h = y1 - y0;
    const floor: InteriorFloor = y0 >= 2.5 ? '2F' : '1F';
    this.wallCounter++;
    const id = `wall_${floor.toLowerCase()}_x_${this.wallCounter}`;
    const label = wallLabel ?? `${floor} Wall #${this.wallCounter}`;
    const g = this.createEditableGroup(
      id,
      label,
      floor,
      'walls',
      (x1 + x2) * 0.5,
      y0,
      z,
      0,
      addCol,
      (grp) => {
        addBox(grp, w, h, thickness, mat, 0, h * 0.5, 0);
      }
    );
    if (isCutaway) this.cutawayWalls.push(g);
    return g;
  }

  private addWallZ(
    x: number,
    z1: number,
    z2: number,
    y0: number,
    y1: number,
    mat: THREE.Material,
    thickness = 0.14,
    addCol = true,
    isCutaway = false,
    wallLabel?: string
  ): THREE.Group {
    const d = Math.abs(z2 - z1);
    const h = y1 - y0;
    const floor: InteriorFloor = y0 >= 2.5 ? '2F' : '1F';
    this.wallCounter++;
    const id = `wall_${floor.toLowerCase()}_z_${this.wallCounter}`;
    const label = wallLabel ?? `${floor} Wall #${this.wallCounter}`;
    const g = this.createEditableGroup(
      id,
      label,
      floor,
      'walls',
      x,
      y0,
      (z1 + z2) * 0.5,
      0,
      addCol,
      (grp) => {
        addBox(grp, thickness, h, d, mat, 0, h * 0.5, 0);
      }
    );
    if (isCutaway) this.cutawayWalls.push(g);
    return g;
  }

  /**
   * Builds a REAL recessed Japanese dual-track sliding window (引き違い窓) with:
   * - True open wall aperture (walls split cleanly left, right, below, above — you literally see the 3D neighborhood outside!)
   * - Deep interior wooden sill + casing
   * - Brushed aluminum outer frame with recessed dual tracks
   * - Two overlapping sliding glass sash panels + center crescent lock latch
   * - Optional interactive sliding sash (`[E] Slide Window`) & pleated fabric curtains on a curtain rod!
   */
  private addRealisticSlidingWindow(opts: {
    axis: 'x' | 'z'; // 'x' = wall along X (window at fixed z), 'z' = wall along Z (window at fixed x)
    fixedCoord: number;
    spanStart: number;
    spanEnd: number;
    wallStart: number;
    wallEnd: number;
    floorY: number;
    ceilY: number;
    sillY: number;
    headY: number;
    wallMat: THREE.Material;
    id: string;
    label: string;
    interactive?: boolean;
    frosted?: boolean;
    curtainColor?: string;
    curtainSide?: 1 | -1; // interior direction along normal (+1 or -1)
    isCutaway?: boolean;
  }): void {
    const {
      axis,
      fixedCoord,
      spanStart,
      spanEnd,
      wallStart,
      wallEnd,
      floorY,
      ceilY,
      sillY,
      headY,
      wallMat,
      id,
      label,
      interactive = true,
      frosted = false,
      curtainColor,
      curtainSide = 1,
      isCutaway = false,
    } = opts;

    const winW = spanEnd - spanStart;
    const winH = headY - sillY;
    const winMid = (spanStart + spanEnd) * 0.5;
    const winMidY = (sillY + headY) * 0.5;

    const floorTag: InteriorFloor = floorY >= 2.5 ? '2F' : '1F';
    // 1. Split wall around the true window hole (each wall segment is individually editable!)
    if (axis === 'x') {
      if (spanStart > wallStart + 0.02) this.addWallX(wallStart, spanStart, fixedCoord, floorY, ceilY, wallMat, 0.16, true, isCutaway, `${label} Wall L`);
      if (wallEnd > spanEnd + 0.02) this.addWallX(spanEnd, wallEnd, fixedCoord, floorY, ceilY, wallMat, 0.16, true, isCutaway, `${label} Wall R`);
      if (sillY > floorY + 0.02) this.addWallX(spanStart, spanEnd, fixedCoord, floorY, sillY, wallMat, 0.16, true, isCutaway, `${label} Lower Wall`);
      if (ceilY > headY + 0.02) this.addWallX(spanStart, spanEnd, fixedCoord, headY, ceilY, wallMat, 0.16, false, isCutaway, `${label} Top Wall`);
    } else {
      if (spanStart > wallStart + 0.02) this.addWallZ(fixedCoord, wallStart, spanStart, floorY, ceilY, wallMat, 0.16, true, isCutaway, `${label} Wall L`);
      if (wallEnd > spanEnd + 0.02) this.addWallZ(fixedCoord, spanEnd, wallEnd, floorY, ceilY, wallMat, 0.16, true, isCutaway, `${label} Wall R`);
      if (sillY > floorY + 0.02) this.addWallZ(fixedCoord, spanStart, spanEnd, floorY, sillY, wallMat, 0.16, true, isCutaway, `${label} Lower Wall`);
      if (ceilY > headY + 0.02) this.addWallZ(fixedCoord, spanStart, spanEnd, headY, ceilY, wallMat, 0.16, false, isCutaway, `${label} Top Wall`);
    }

    // 2. Window group positioned at center of opening — registered as an editable item!
    const wx = axis === 'x' ? winMid : fixedCoord;
    const wz = axis === 'x' ? fixedCoord : winMid;
    const wRotY = axis === 'x' ? (curtainSide > 0 ? 0 : Math.PI) : curtainSide > 0 ? Math.PI / 2 : -Math.PI / 2;

    const woodTrim = this.tex.solid('#8d6442', 0.68);
    const alumOuter = this.tex.solid('#9aa6b2', 0.28, 0.72);
    const alumSash = this.tex.solid('#adb8c4', 0.25, 0.76);
    const trackDark = this.tex.solid('#4b5560', 0.42, 0.6);
    const glassMat = frosted ? this.frostedGlassMat : this.clearGlassMat;

    const closedX = winW * 0.242;
    const openX = -winW * 0.215;
    let slidingSashRef: THREE.Group | null = null;

    const wg = this.createEditableGroup(
      id,
      label,
      floorTag,
      'doors_windows',
      wx,
      winMidY,
      wz,
      wRotY,
      true,
      (grp) => {
        // Deep interior wooden casing & prominent wooden window sill (0.22m deep!)
        addBox(grp, winW + 0.14, 0.05, 0.24, woodTrim, 0, -winH * 0.5 - 0.02, 0.03);
        addBox(grp, winW + 0.12, 0.05, 0.2, woodTrim, 0, winH * 0.5 + 0.02, 0.01);
        addBox(grp, 0.05, winH + 0.04, 0.2, woodTrim, -winW * 0.5 - 0.02, 0, 0.01);
        addBox(grp, 0.05, winH + 0.04, 0.2, woodTrim, winW * 0.5 + 0.02, 0, 0.01);

        // Brushed aluminum outer frame & recessed dual sliding tracks
        addBox(grp, winW, 0.045, 0.12, alumOuter, 0, -winH * 0.5 + 0.022, 0);
        addBox(grp, winW, 0.045, 0.12, alumOuter, 0, winH * 0.5 - 0.022, 0);
        addBox(grp, 0.045, winH, 0.12, alumOuter, -winW * 0.5 + 0.022, 0, 0);
        addBox(grp, 0.045, winH, 0.12, alumOuter, winW * 0.5 - 0.022, 0, 0);
        addBox(grp, winW - 0.08, 0.012, 0.022, trackDark, 0, -winH * 0.5 + 0.046, -0.022);
        addBox(grp, winW - 0.08, 0.012, 0.022, trackDark, 0, -winH * 0.5 + 0.046, 0.022);

        const sashW = winW * 0.505;
        const sashH = winH - 0.08;
        const buildSash = (zOffset: number, withLatch: boolean): THREE.Group => {
          const sg = new THREE.Group();
          sg.position.z = zOffset;
          const bar = 0.036;
          addBox(sg, sashW, bar, 0.028, alumSash, 0, sashH * 0.5 - bar * 0.5, 0);
          addBox(sg, sashW, bar, 0.028, alumSash, 0, -sashH * 0.5 + bar * 0.5, 0);
          addBox(sg, bar, sashH, 0.028, alumSash, -sashW * 0.5 + bar * 0.5, 0, 0);
          addBox(sg, bar, sashH, 0.028, alumSash, sashW * 0.5 - bar * 0.5, 0, 0);
          if (winH > 1.0) {
            addBox(sg, sashW - bar * 2, 0.024, 0.02, alumSash, 0, winH * 0.04, 0);
          }
          const pane = new THREE.Mesh(new THREE.PlaneGeometry(sashW - bar * 1.8, sashH - bar * 1.8), glassMat);
          pane.renderOrder = 4;
          sg.add(pane);
          if (withLatch) {
            addBox(sg, 0.024, 0.085, 0.026, this.tex.solid('#d9e0e6', 0.2, 0.85), -sashW * 0.5 + 0.02, 0.02, 0.024);
          }
          return sg;
        };

        const fixedSash = buildSash(-0.022, false);
        fixedSash.position.x = -winW * 0.242;
        grp.add(fixedSash);

        const slidingSash = buildSash(0.022, true);
        slidingSash.position.x = closedX;
        grp.add(slidingSash);
        slidingSashRef = slidingSash;

        if (curtainColor) {
          const rodMat = this.tex.solid('#634832', 0.55, 0.2);
          const rodLen = winW + 0.42;
          const rodY = winH * 0.5 + 0.12;
          const rod = addCyl(grp, 0.016, 0.016, rodLen, rodMat, 0, rodY, 0.13, 10);
          rod.rotation.z = Math.PI / 2;
          addBox(grp, 0.04, 0.04, 0.12, rodMat, -rodLen * 0.48, rodY, 0.08);
          addBox(grp, 0.04, 0.04, 0.12, rodMat, rodLen * 0.48, rodY, 0.08);

          const cMat = this.tex.solid(curtainColor, 0.88);
          const cDark = this.tex.solid(new THREE.Color(curtainColor).multiplyScalar(0.84).getStyle(), 0.9);
          const cH = Math.min(winH + 0.28, headY - floorY - 0.15);
          const cY = rodY - cH * 0.5 - 0.02;
          const foldCount = 4;
          for (const side of [-1, 1]) {
            const baseX = side * (winW * 0.5 + 0.02);
            for (let fi = 0; fi < foldCount; fi++) {
              const fx = baseX - side * (fi * 0.085);
              const fz = 0.125 + (fi % 2 === 0 ? 0.028 : -0.012);
              addBox(grp, 0.095, cH, 0.045, fi % 2 === 0 ? cMat : cDark, fx, cY, fz);
            }
            addBox(grp, 0.34, 0.045, 0.09, this.tex.solid('#f0e7cf', 0.85), baseX - side * 0.12, cY - cH * 0.16, 0.135);
          }
        }
      }
    );
    if (isCutaway) this.cutawayWalls.push(wg);

    if (interactive && slidingSashRef) {
      const worldCenter = new THREE.Vector3();
      if (axis === 'x') worldCenter.set(winMid, winMidY, fixedCoord + curtainSide * 0.5);
      else worldCenter.set(fixedCoord + curtainSide * 0.5, winMidY, winMid);

      this.doors.push({
        id,
        label,
        kind: 'slideX',
        object: slidingSashRef,
        closedValue: closedX,
        openValue: openX,
        current: 0,
        target: 0,
        center: worldCenter,
        autoRadius: 0,
        promptOpen: `Slide Open ${label}`,
        promptClose: `Slide Shut ${label}`,
        parentItemId: id,
      });
    }
  }

  /**
   * 360° Sunlit Tsukimidai Neighborhood Exterior visible right through EVERY sliding window!
   * Gives genuine depth: green garden, wooden Engawa + hydrangeas, concrete block fence,
   * cherry-blossom & leafy green trees, neighboring Japanese gabled roofs, utility poles & drifting clouds.
   */
  private buildOutdoorNeighborhoodBackdrop(): void {
    const bg = this.backdropGroup;
    const grassMat = this.tex.solid('#7cb860', 0.92);
    const roadMat = this.tex.solid('#c8c9ce', 0.88);
    const concreteMat = this.tex.solid('#c8c4b8', 0.9);
    const fenceMat = this.tex.getMaterial('concreteBlockDiamond', 16, 1.3);
    const fenceCapMat = this.tex.solid('#b8c2ce', 0.85);
    const trunkMat = this.tex.solid('#6d4d34', 0.86);
    const leafA = this.tex.solid('#4b9651', 0.82);
    const leafB = this.tex.solid('#64b060', 0.82);
    const sakuraA = this.tex.solid('#f7bfd0', 0.8);
    const sakuraB = this.tex.solid('#fce0ea', 0.8);

    // Wide surrounding lawn & neighborhood ground plane strictly below house foundation (-0.08)
    addBox(bg, 72, 0.1, 72, grassMat, 5.5, -0.12, 5.5, false, true);
    // Front neighborhood street outside z = -4.6
    addBox(bg, 72, 0.06, 5.4, roadMat, 5.5, -0.06, -7.2, false, true);
    // Concrete entrance path from front door (x=7.1, z=0) to gate
    addBox(bg, 1.8, 0.05, 4.6, concreteMat, 7.1, -0.04, -2.3, false, true);

    // Concrete block yard perimeter walls surrounding the garden
    const addFence = (x: number, z: number, w: number, d: number) => {
      addBox(bg, w, 1.35, d, fenceMat, x, 0.62, z, false, true);
      addBox(bg, w + 0.06, 0.07, d + 0.06, fenceCapMat, x, 1.32, z, false, false);
    };
    addFence(1.6, -4.4, 9.2, 0.22); // front-left wall
    addFence(11.4, -4.4, 5.6, 0.22); // front-right wall
    addFence(-3.0, 5.6, 0.22, 20.0); // left garden wall
    addFence(14.2, 5.6, 0.22, 20.0); // right wall
    addFence(5.6, 15.6, 17.2, 0.22); // backyard wall

    // Wooden Engawa veranda outside Tatami Living Room (x = -1.2 .. 0.0, z = 3.8 .. 8.3)
    addBox(bg, 1.25, 0.1, 4.7, this.tex.getMaterial('woodFloor', 4.7, 1.25), -0.62, 0.2, 6.05, false, true);
    for (const ez of [4.1, 5.4, 6.7, 8.0]) {
      addBox(bg, 0.09, 0.24, 0.09, this.tex.solid('#7c5534', 0.72), -1.12, 0.06, ez);
    }
    // Garden stepping stone & colorful hydrangeas outside Engawa
    addBox(bg, 0.56, 0.12, 1.25, this.tex.solid('#b5bcc4', 0.88), -1.55, 0.0, 6.05);
    const hydBlue = this.tex.solid('#7c9ce0', 0.78);
    const hydPink = this.tex.solid('#e08db8', 0.78);
    for (let i = 0; i < 6; i++) {
      const hz = 3.6 + i * 0.95;
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 1), leafA);
      b.position.set(-2.25, 0.34, hz);
      bg.add(b);
      const fl = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 8), i % 2 === 0 ? hydBlue : hydPink);
      fl.position.set(-2.05, 0.62, hz);
      bg.add(fl);
    }

    // Backyard orange-roofed storage shed (exact match to Screenshot 3 top-left!) + clothesline
    addBox(bg, 2.2, 2.0, 1.5, this.tex.solid('#dfd7c5', 0.85), 0.1, 0.95, 13.8);
    const shedRoof = addBox(bg, 2.45, 0.1, 1.75, this.tex.solid('#d9664c', 0.65), 0.1, 2.02, 13.8);
    shedRoof.rotation.x = 0.14;
    // Clothesline poles in backyard
    addCyl(bg, 0.04, 0.04, 2.0, this.tex.solid('#9ca4ac', 0.5, 0.5), 3.4, 0.95, 13.6, 8);
    addCyl(bg, 0.04, 0.04, 2.0, this.tex.solid('#9ca4ac', 0.5, 0.5), 6.8, 0.95, 13.6, 8);
    addBox(bg, 3.45, 0.025, 0.025, this.tex.solid('#d0d6dc', 0.4, 0.6), 5.1, 1.82, 13.6);
    addBox(bg, 0.55, 0.7, 0.04, this.tex.solid('#f7f4ea', 0.85), 4.4, 1.44, 13.6);
    addBox(bg, 0.55, 0.66, 0.04, this.tex.solid('#8ec2ea', 0.85), 5.5, 1.46, 13.6);

    // Lower coral-red roofs visible directly below 2F windows (super authentic 2F window depth!)
    const coralRoof = this.tex.getMaterial('coralRoof', 4, 2.5, { doubleSide: true });
    const frontAwningRoof = addBox(bg, 6.2, 0.12, 2.4, coralRoof, 2.8, 3.22, 1.0);
    frontAwningRoof.rotation.x = 0.22;
    const eastWingRoof = addBox(bg, 2.8, 0.12, 6.2, coralRoof, 10.1, 3.12, 5.4);
    eastWingRoof.rotation.z = -0.22;
    const backKitchenRoof = addBox(bg, 9.2, 0.12, 3.6, coralRoof, 4.8, 3.24, 9.8);
    backKitchenRoof.rotation.x = -0.18;

    // Trees (including a lush Sakura Cherry-Blossom tree visible right through Nobita's 2F front window, matching Screenshot 4!)
    const addTree = (tx: number, tz: number, h: number, r: number, sakura = false) => {
      addCyl(bg, 0.14, 0.24, h * 0.58, trunkMat, tx, h * 0.29 - 0.08, tz, 8);
      const m1 = sakura ? sakuraA : leafA;
      const m2 = sakura ? sakuraB : leafB;
      for (const [ox, oy, oz, rr, alt] of [
        [0, h * 0.72, 0, r, false],
        [r * 0.52, h * 0.66, r * 0.25, r * 0.72, true],
        [-r * 0.52, h * 0.68, -r * 0.2, r * 0.7, true],
        [0.1, h * 0.94, -0.1, r * 0.68, true],
      ] as Array<[number, number, number, number, boolean]>) {
        const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(rr, 1), alt ? m2 : m1);
        puff.position.set(tx + ox, oy, tz + oz);
        bg.add(puff);
      }
    };
    addTree(1.2, -3.2, 6.0, 1.65, true); // Sakura blossoms right outside Nobita's front desk window!
    addTree(-2.2, -1.8, 5.8, 1.5, false);
    addTree(-2.6, 9.5, 6.2, 1.6, false);
    addTree(11.6, -2.6, 5.2, 1.35, false);
    addTree(12.2, 12.8, 6.0, 1.55, false);
    addTree(-5.2, 5.2, 6.6, 1.85, false);
    addTree(5.2, 16.5, 6.4, 1.7, true);

    // Neighboring Japanese Houses across the street, left, right & behind (visible from ALL 1F & 2F windows!)
    const addNeighborHouse = (hx: number, hz: number, w: number, h: number, d: number, roofHex: string, wallHex: string) => {
      const g = new THREE.Group();
      g.position.set(hx, -0.08, hz);
      addBox(g, w, h, d, this.tex.solid(wallHex, 0.88), 0, h * 0.5, 0);
      const rMat = this.tex.solid(roofHex, 0.7);
      const slopeL = addBox(g, w * 0.62, 0.14, d + 0.5, rMat, -w * 0.25, h + 0.72, 0);
      slopeL.rotation.z = 0.44;
      const slopeR = addBox(g, w * 0.62, 0.14, d + 0.5, rMat, w * 0.25, h + 0.72, 0);
      slopeR.rotation.z = -0.44;
      // Simple exterior neighbor windows
      const winGlass = this.tex.solid('#8fb9d6', 0.3, 0.1);
      for (const wy of [h * 0.32, h * 0.72]) {
        addBox(g, 1.4, 0.9, d + 0.08, winGlass, -w * 0.22, wy, 0);
        addBox(g, 1.4, 0.9, d + 0.08, winGlass, w * 0.22, wy, 0);
      }
      bg.add(g);
    };
    addNeighborHouse(1.8, -14.5, 8.6, 5.8, 7.2, '#6983a0', '#f3ebdc');
    addNeighborHouse(12.6, -14.8, 8.2, 5.4, 7.0, '#789882', '#efe7d6');
    addNeighborHouse(-10.5, -13.5, 7.8, 5.2, 6.8, '#bd7e66', '#f2ece0');
    addNeighborHouse(-11.5, 4.8, 8.2, 5.6, 7.6, '#5c6673', '#ede5d5');
    addNeighborHouse(21.5, 5.4, 8.6, 5.8, 7.6, '#758fa8', '#f1eadc');
    addNeighborHouse(3.5, 22.8, 9.2, 5.6, 7.4, '#b88668', '#f0e9da');
    addNeighborHouse(15.2, 22.5, 8.0, 5.2, 7.0, '#6e947e', '#ede6d6');

    // Neighborhood utility poles & power lines in front street
    const poleMat = this.tex.solid('#9ca3ad', 0.85);
    const wireMat = this.tex.solid('#3a4048', 0.5);
    for (const px of [-3.5, 11.2]) {
      addCyl(bg, 0.11, 0.14, 8.2, poleMat, px, 4.0, -5.0, 8);
      addBox(bg, 1.35, 0.08, 0.08, poleMat, px, 7.3, -5.0);
    }
    addBox(bg, 14.8, 0.02, 0.02, wireMat, 3.85, 7.34, -5.0);
    addBox(bg, 14.8, 0.02, 0.02, wireMat, 3.85, 7.04, -5.0);

    // Soft anime cumulus clouds drifting high in the blue sky outside windows
    const cloudMat = this.tex.solid('#ffffff', 0.95);
    for (const [cx, cy, cz, sc] of [
      [-6, 13.5, -24, 1.3],
      [14, 15.0, -26, 1.5],
      [-22, 13.0, 6, 1.25],
      [26, 14.5, 8, 1.3],
      [5, 14.0, 28, 1.4],
    ] as Array<[number, number, number, number]>) {
      const cg = new THREE.Group();
      cg.position.set(cx, cy, cz);
      for (const [ox, oy, oz, r] of [
        [0, 0, 0, 2.2],
        [2.0, -0.2, 0.2, 1.65],
        [-2.0, -0.3, -0.1, 1.6],
        [0.6, 0.8, -0.2, 1.5],
      ] as Array<[number, number, number, number]>) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(r * sc, 10, 8), cloudMat);
        puff.scale.set(1.25, 0.62, 0.95);
        puff.position.set(ox * sc, oy * sc, oz * sc);
        cg.add(puff);
      }
      bg.add(cg);
      this.skyClouds.push(cg);
    }
  }

  private build1FStructureAndWindows(): void {
    const cream = (w: number, h: number) => this.tex.getMaterial('plasterCream', w, h);
    const mint = (w: number, h: number) => this.tex.getMaterial('plasterMint', w, h);
    const sage = (w: number, h: number) => this.tex.getMaterial('plasterSage', w, h);
    const woodPost = this.tex.solid('#7c5638', 0.72);
    const doorWood = this.tex.solid('#c87646', 0.56);
    const doorDark = this.tex.solid('#8f4c34', 0.58);

    // === 1F FLOORS (single non-overlapping editable slab per room -> ZERO Z-fighting!) ===
    this.createEditableGroup('floor_1f_genkan', '1F Genkan Tile Floor', '1F', 'floors', 7.1, 0, 1.2, 0, false, (g) => {
      addBox(g, 3.8, 0.16, 2.4, this.tex.getMaterial('genkanTile', 3.8, 2.4), 0, -0.08, 0, false, true);
      addBox(g, 3.8, 0.25, 0.12, this.tex.solid('#7c5534', 0.65), 0, 0.125, 1.2, false, true);
    });
    this.createEditableGroup('floor_1f_seating', '1F Seating Wood Floor', '1F', 'floors', 2.6, 0, 1.9, 0, false, (g) => {
      addBox(g, 5.2, 0.25, 3.8, this.tex.getMaterial('woodFloor', 5.2, 3.8), 0, Y_1F * 0.5, 0, false, true);
    });
    this.createEditableGroup('floor_1f_living', '1F Tatami Living Floor', '1F', 'floors', 2.6, 0, 6.0, 0, false, (g) => {
      addBox(g, 5.2, 0.25, 4.4, this.tex.getMaterial('tatami', 5.2, 4.4), 0, Y_1F * 0.5, 0, false, true);
    });
    this.createEditableGroup('floor_1f_hallway', '1F Hallway Wood Floor', '1F', 'floors', 7.1, 0, 5.3, 0, false, (g) => {
      addBox(g, 3.8, 0.25, 5.8, this.tex.getMaterial('woodFloor', 3.8, 5.8), 0, Y_1F * 0.5, 0, false, true);
    });
    this.createEditableGroup('floor_1f_kitchen', '1F Kitchen Tile Floor', '1F', 'floors', 4.8, 0, 9.8, 0, false, (g) => {
      addBox(g, 8.4, 0.25, 3.2, this.tex.getMaterial('genkanTile', 8.4, 3.2), 0, Y_1F * 0.5, 0, false, true);
    });
    this.createEditableGroup('floor_1f_toilet', '1F Toilet Floor', '1F', 'floors', 10.1, 0, 3.45, 0, false, (g) => {
      addBox(g, 2.2, 0.25, 1.7, this.tex.solid('#e7e3d6', 0.8), 0, Y_1F * 0.5, 0, false, true);
    });
    this.createEditableGroup('floor_1f_bath', '1F Bath Tile Floor', '1F', 'floors', 10.1, 0, 5.35, 0, false, (g) => {
      addBox(g, 2.2, 0.25, 2.1, this.tex.getMaterial('genkanTile', 2.2, 2.1), 0, Y_1F * 0.5, 0, false, true);
    });
    this.createEditableGroup('floor_1f_wash', '1F Washroom Floor', '1F', 'floors', 10.1, 0, 7.3, 0, false, (g) => {
      addBox(g, 2.2, 0.25, 1.8, this.tex.solid('#d7e6e0', 0.78), 0, Y_1F * 0.5, 0, false, true);
    });

    // === 1F EXTERIOR WALLS + REALISTIC SLIDING WINDOWS ===
    // Front wall (z = 0.0): Seating Room window (x 1.3..3.9) + Genkan front Exit Door (x 6.4..7.8)
    this.addRealisticSlidingWindow({
      axis: 'x',
      fixedCoord: 0.0,
      spanStart: 1.3,
      spanEnd: 3.9,
      wallStart: 0.0,
      wallEnd: 5.2,
      floorY: Y_1F,
      ceilY: Y_CEIL_1F,
      sillY: Y_1F + 0.85,
      headY: Y_1F + 2.15,
      wallMat: mint(5.2, 2.75),
      id: 'win_1f_seating',
      label: 'Seating Room Window',
      curtainColor: '#d9c69e',
      curtainSide: 1,
      isCutaway: true,
    });
    // Genkan Front Wall around Exit Door (x 5.2..9.0)
    this.addWallX(5.2, 6.35, 0.0, 0.0, Y_CEIL_1F, cream(1.2, 3.0), 0.16, true, true);
    this.addWallX(7.85, 9.0, 0.0, 0.0, Y_CEIL_1F, cream(1.2, 3.0), 0.16, true, true);
    this.addWallX(6.35, 7.85, 0.0, 2.25, Y_CEIL_1F, cream(1.5, 0.75), 0.16, false, true);
    // Solid front door + glass window + blue frosted sidelight (GTA Exit Trigger — Editable!)
    this.createEditableGroup('front_exit_door', 'Front Entrance Door', '1F', 'doors_windows', 7.1, 0, 0.0, 0, true, (g) => {
      addBox(g, 1.54, 2.28, 0.12, doorDark, 0, 1.14, 0, false, true);
      addBox(g, 0.96, 2.08, 0.07, doorWood, -0.24, 1.04, 0.05);
      addBox(g, 0.44, 0.48, 0.04, this.clearGlassMat, -0.24, 1.52, 0.07);
      addBox(g, 0.04, 0.16, 0.08, this.tex.solid('#d4b158', 0.25, 0.8), 0.12, 1.0, 0.09);
      addBox(g, 0.44, 2.04, 0.05, this.frostedGlassMat, 0.48, 1.04, 0.04);
    });
    this.customInteractables.push({
      id: 'nobita_exit_door',
      prompt: 'Exit to Tsukimidai',
      message: "Leaving Nobita's House...",
      worldPos: new THREE.Vector3(7.1, 1.0, 0.5),
      radius: 2.3,
      action: 'exitHouse',
    });

    // Left Exterior Wall (x = 0.0): Seating Room solid + Tatami Living WIDE SLIDING GLASS PATIO DOORS to Engawa!
    this.addWallZ(0.0, 0.0, 3.8, Y_1F, Y_CEIL_1F, mint(3.8, 2.75), 0.16, true, true);
    this.addRealisticSlidingWindow({
      axis: 'z',
      fixedCoord: 0.0,
      spanStart: 4.55,
      spanEnd: 7.45,
      wallStart: 3.8,
      wallEnd: 8.2,
      floorY: Y_1F,
      ceilY: Y_CEIL_1F,
      sillY: Y_1F + 0.08,
      headY: Y_1F + 2.15,
      wallMat: cream(4.4, 2.75),
      id: 'win_1f_engawa',
      label: 'Engawa Sliding Glass Doors',
      curtainColor: '#5ea39d',
      curtainSide: 1,
      isCutaway: true,
    });
    // Step-in from x=0 to Kitchen left wall x=0.6 at z=8.2
    this.addWallX(0.0, 0.6, 8.2, Y_1F, Y_CEIL_1F, cream(0.6, 2.75), 0.16, true);
    this.addWallZ(0.6, 8.2, D_MAIN, Y_1F, Y_CEIL_1F, cream(3.2, 2.75), 0.16, true);

    // Back Exterior Wall (z = 11.4): Kitchen wide realistic sliding window overlooking backyard & storage shed!
    this.addRealisticSlidingWindow({
      axis: 'x',
      fixedCoord: D_MAIN,
      spanStart: 2.2,
      spanEnd: 5.2,
      wallStart: 0.6,
      wallEnd: W_MAIN,
      floorY: Y_1F,
      ceilY: Y_CEIL_1F,
      sillY: Y_1F + 0.95,
      headY: Y_1F + 2.12,
      wallMat: cream(8.4, 2.75),
      id: 'win_1f_kitchen',
      label: 'Kitchen Backyard Window',
      curtainColor: '#f2dfba',
      curtainSide: -1,
    });

    // Right Exterior Walls: Genkan east wall (x=9.0, z=0..2.6), Kitchen east wall (x=9.0, z=8.2..11.4),
    // and Right Wing outer wall (x=11.2, z=2.6..8.2) with 3 frosted sliding windows (Toilet / Bath / Wash)!
    this.addWallZ(W_MAIN, 0.0, 2.6, 0.0, Y_CEIL_1F, cream(2.6, 3.0), 0.16, true);
    this.addWallZ(W_MAIN, 8.2, D_MAIN, Y_1F, Y_CEIL_1F, cream(3.2, 2.75), 0.16, true);
    this.addWallX(W_MAIN, W_WING, 2.6, Y_1F, Y_CEIL_1F, cream(2.2, 2.75), 0.16, true);
    this.addWallX(W_MAIN, W_WING, 8.2, Y_1F, Y_CEIL_1F, cream(2.2, 2.75), 0.16, true);
    this.addRealisticSlidingWindow({
      axis: 'z',
      fixedCoord: W_WING,
      spanStart: 3.1,
      spanEnd: 3.85,
      wallStart: 2.6,
      wallEnd: 4.3,
      floorY: Y_1F,
      ceilY: Y_CEIL_1F,
      sillY: Y_1F + 1.25,
      headY: Y_1F + 2.05,
      wallMat: cream(1.7, 2.75),
      id: 'win_1f_toilet',
      label: 'Toilet Window',
      frosted: true,
      curtainSide: -1,
    });
    this.addRealisticSlidingWindow({
      axis: 'z',
      fixedCoord: W_WING,
      spanStart: 4.85,
      spanEnd: 5.9,
      wallStart: 4.3,
      wallEnd: 6.4,
      floorY: Y_1F,
      ceilY: Y_CEIL_1F,
      sillY: Y_1F + 1.15,
      headY: Y_1F + 2.05,
      wallMat: sage(2.1, 2.75),
      id: 'win_1f_bath',
      label: 'Bathroom Window',
      frosted: true,
      curtainSide: -1,
    });
    this.addRealisticSlidingWindow({
      axis: 'z',
      fixedCoord: W_WING,
      spanStart: 6.9,
      spanEnd: 7.75,
      wallStart: 6.4,
      wallEnd: 8.2,
      floorY: Y_1F,
      ceilY: Y_CEIL_1F,
      sillY: Y_1F + 1.15,
      headY: Y_1F + 2.05,
      wallMat: mint(1.8, 2.75),
      id: 'win_1f_wash',
      label: 'Washroom Window',
      frosted: true,
      curtainSide: -1,
    });

    // === 1F INTERIOR PARTITIONS & ANIMATED DOORS ===
    // Wall between Seating Room (z 0..3.8) and Tatami Living (z 3.8..8.2) — wide open sliding doorway at x 2.0..3.4!
    this.addWallX(0.0, 2.0, 3.8, Y_1F, Y_CEIL_1F, cream(2.0, 2.75), 0.14, true);
    this.addWallX(3.4, 5.2, 3.8, Y_1F, Y_CEIL_1F, cream(1.8, 2.75), 0.14, true);
    this.addWallX(2.0, 3.4, 3.8, Y_1F + 2.1, Y_CEIL_1F, cream(1.4, 0.65), 0.14, false);
    this.addSlidingFusuma('door_seating_living', 'Living Room Fusuma', 'x', 2.7, 3.8, Y_1F, 1.38, 2.06, 1.15, 'fusumaNobita');

    // Wall between Left Rooms (x 0..5.2) and Genkan/Hallway (x 5.2..9.0)
    // Seating Room door at z 2.55..3.55; Living Room fusuma at z 4.2..5.5 (under/beside staircase? No, staircase starts at z=3.2 and rises toward z=7.6, so at z=7.2..8.1 head height under top of stairs is clear, OR access Living Room from z=2.55..3.55 via Seating AND directly from Hallway/Kitchen at z=7.8..8.2!).
    // Wait: make a super comfortable direct walkway from Hallway into Seating (z 2.5..3.5) AND from Hallway/Kitchen into Tatami Living (z 8.2, x 2.8..4.8)!
    this.addWallZ(5.2, 0.0, 2.45, 0.0, Y_CEIL_1F, mint(2.45, 3.0), 0.14, true);
    this.addWallZ(5.2, 2.45, 3.5, Y_1F + 2.1, Y_CEIL_1F, mint(1.05, 0.65), 0.14, false);
    this.addWallZ(5.2, 3.5, 8.2, Y_1F, Y_CEIL_1F, cream(4.7, 2.75), 0.14, true);
    this.addSwingDoor('door_seating_hall', 'Seating Room Door', 5.2, 2.48, Y_1F, 1.0, 2.05, 'z', -Math.PI * 0.54, doorWood);

    // Wall between Tatami Living (z 3.8..8.2) and Kitchen (z 8.2..11.4) — wide open 1.6m passage at x 3.2..4.8!
    this.addWallX(0.6, 3.2, 8.2, Y_1F, Y_CEIL_1F, cream(2.6, 2.75), 0.14, true);
    this.addWallX(3.2, 4.8, 8.2, Y_1F + 2.15, Y_CEIL_1F, cream(1.6, 0.6), 0.14, false);
    this.addWallX(4.8, 5.2, 8.2, Y_1F, Y_CEIL_1F, cream(0.4, 2.75), 0.14, true);

    // Wall between Hallway (x 5.2..9.0) and Right Wing (Toilet / Bath / Wash, x 9.0..11.2)
    // Toilet door at z 3.0..3.85; Bath door at z 4.9..5.8; Washroom opening at z 6.8..7.8
    this.addWallZ(W_MAIN, 2.6, 3.0, Y_1F, Y_CEIL_1F, cream(0.4, 2.75), 0.14, true);
    this.addWallZ(W_MAIN, 3.0, 3.85, Y_1F + 2.08, Y_CEIL_1F, cream(0.85, 0.67), 0.14, false);
    this.addWallZ(W_MAIN, 3.85, 4.9, Y_1F, Y_CEIL_1F, cream(1.05, 2.75), 0.14, true);
    this.addWallZ(W_MAIN, 4.9, 5.8, Y_1F + 2.08, Y_CEIL_1F, cream(0.9, 0.67), 0.14, false);
    this.addWallZ(W_MAIN, 5.8, 6.8, Y_1F, Y_CEIL_1F, cream(1.0, 2.75), 0.14, true);
    this.addWallZ(W_MAIN, 6.8, 7.8, Y_1F + 2.08, Y_CEIL_1F, cream(1.0, 0.67), 0.14, false);
    this.addWallZ(W_MAIN, 7.8, 8.2, Y_1F, Y_CEIL_1F, cream(0.4, 2.75), 0.14, true);
    // Dividers between Toilet / Bath / Wash
    this.addWallX(W_MAIN, W_WING, 4.3, Y_1F, Y_CEIL_1F, cream(2.2, 2.75), 0.12, true);
    this.addWallX(W_MAIN, W_WING, 6.4, Y_1F, Y_CEIL_1F, cream(2.2, 2.75), 0.12, true);

    this.addSwingDoor('door_toilet', 'Toilet Door', W_MAIN, 3.02, Y_1F, 0.8, 2.02, 'z', Math.PI * 0.52, this.tex.solid('#d7c29f', 0.65));
    this.addSlidingFusuma('door_bath', 'Bathroom Sliding Door', 'z', W_MAIN, 5.35, Y_1F, 0.88, 2.02, 0.8, 'fusumaCreamYellow');

    // Decorative timber posts (hashira) & nageshi trim in Tatami Living Room
    for (const [px, pz] of [
      [0.1, 3.9],
      [0.1, 8.1],
      [5.1, 3.9],
      [5.1, 8.1],
    ]) {
      addBox(this.root, 0.11, Y_CEIL_1F - Y_1F, 0.11, woodPost, px, (Y_1F + Y_CEIL_1F) * 0.5, pz);
    }

    // === 1F CEILINGS (strictly at y = 3.00, 0.06m thick -> 2.97..3.03, WITH STAIRWELL HOLE!) ===
    const ceilWood = (w: number, d: number) => this.tex.getMaterial('ceilingWood', w, d);
    const ceilWhite = this.tex.solid('#f5f1e6', 0.9);
    // Left half ceiling (Seating + Living, x 0..5.2, z 0..8.2)
    addBox(this.ceil1Group, 5.2, 0.06, 8.2, ceilWood(5.2, 8.2), 2.6, Y_CEIL_1F, 4.1, false, false);
    // Genkan ceiling (x 5.2..9.0, z 0..3.15 — stops cleanly BEFORE stairwell z=3.2!)
    addBox(this.ceil1Group, 3.8, 0.06, 3.15, ceilWood(3.8, 3.15), 7.1, Y_CEIL_1F, 1.575, false, false);
    // East Hallway ceiling BESIDE stairwell (x 6.85..9.0, z 3.15..8.2 — leaves x 5.2..6.85, z 3.15..7.7 completely OPEN!)
    addBox(this.ceil1Group, 2.15, 0.06, 5.05, ceilWood(2.15, 5.05), 7.925, Y_CEIL_1F, 5.675, false, false);
    // Small ceiling cap behind top of stairs (x 5.2..6.85, z 7.7..8.2)
    addBox(this.ceil1Group, 1.65, 0.06, 0.5, ceilWood(1.65, 0.5), 6.025, Y_CEIL_1F, 7.95, false, false);
    // Kitchen ceiling (x 0.6..9.0, z 8.2..11.4)
    addBox(this.ceil1Group, 8.4, 0.06, 3.2, ceilWhite, 4.8, Y_CEIL_1F, 9.8, false, false);
    // Right Wing ceiling (x 9.0..11.2, z 2.6..8.2)
    addBox(this.ceil1Group, 2.2, 0.06, 5.6, ceilWhite, 10.1, Y_CEIL_1F, 5.4, false, false);
  }

  private addSwingDoor(
    id: string,
    label: string,
    x: number,
    z: number,
    floorY: number,
    width: number,
    height: number,
    axis: 'x' | 'z',
    openAngle: number,
    mat: THREE.Material
  ): void {
    const floorTag: InteriorFloor = floorY >= 2.5 ? '2F' : '1F';
    let pivotRef!: THREE.Group;
    this.createEditableGroup(id, label, floorTag, 'doors_windows', x, floorY, z, 0, false, (grp) => {
      const pivot = new THREE.Group();
      grp.add(pivot);
      pivotRef = pivot;
      if (axis === 'z') {
        addBox(pivot, 0.05, height, width, mat, 0, height * 0.5, width * 0.5);
        addBox(pivot, 0.1, 0.05, 0.05, this.tex.solid('#d4b158', 0.3, 0.8), 0, 0.96, width - 0.12);
      } else {
        addBox(pivot, width, height, 0.05, mat, width * 0.5, height * 0.5, 0);
        addBox(pivot, 0.05, 0.05, 0.1, this.tex.solid('#d4b158', 0.3, 0.8), width - 0.12, 0.96, 0);
      }
    });

    const colIdx =
      axis === 'z'
        ? this.addCollider(x - 0.06, x + 0.06, floorY, floorY + height, z, z + width)
        : this.addCollider(x, x + width, floorY, floorY + height, z - 0.06, z + 0.06);

    const center =
      axis === 'z'
        ? new THREE.Vector3(x, floorY + 1.0, z + width * 0.5)
        : new THREE.Vector3(x + width * 0.5, floorY + 1.0, z);

    this.doors.push({
      id,
      label,
      kind: 'swing',
      object: pivotRef,
      closedValue: 0,
      openValue: openAngle,
      current: 0,
      target: 0,
      center,
      autoRadius: 1.9,
      colliderIdx: colIdx,
      parentItemId: id,
    });
  }

  private addSlidingFusuma(
    id: string,
    label: string,
    axis: 'x' | 'z',
    x: number,
    z: number,
    floorY: number,
    width: number,
    height: number,
    slideDist: number,
    texKey: 'fusumaNobita' | 'fusumaOrange' | 'fusumaCreamYellow'
  ): void {
    const mat = this.tex.getMaterial(texKey, width, height);
    const floorTag: InteriorFloor = floorY >= 2.5 ? '2F' : '1F';
    let panelRef!: THREE.Group;
    this.createEditableGroup(id, label, floorTag, 'doors_windows', x, floorY + height * 0.5, z, 0, false, (grp) => {
      const panel = new THREE.Group();
      grp.add(panel);
      panelRef = panel;
      if (axis === 'x') {
        addBox(panel, width, height, 0.045, mat, 0, 0, 0);
      } else {
        addBox(panel, 0.045, height, width, mat, 0, 0, 0);
      }
    });

    const colIdx =
      axis === 'x'
        ? this.addCollider(x - width * 0.5, x + width * 0.5, floorY, floorY + height, z - 0.06, z + 0.06)
        : this.addCollider(x - 0.06, x + 0.06, floorY, floorY + height, z - width * 0.5, z + width * 0.5);

    this.doors.push({
      id,
      label,
      kind: axis === 'x' ? 'slideX' : 'slideZ',
      object: panelRef,
      closedValue: 0,
      openValue: slideDist,
      current: 0,
      target: 0,
      center: new THREE.Vector3(x, floorY + 1.0, z),
      autoRadius: 2.0,
      colliderIdx: colIdx,
      parentItemId: id,
    });
  }

  private addCeilingLamp(
    x: number,
    ceilY: number,
    z: number,
    shadeColor: string,
    dayI: number,
    nightI: number,
    lampId?: string,
    lampName?: string
  ): void {
    const cordMat = this.tex.solid('#52463a', 0.7);
    const shadeMat = this.tex.solid(shadeColor, 0.55);
    const bulbMat = this.tex.solid('#fff8e6', 0.25, 0, { emissive: '#ffdf9a', emissiveIntensity: 0.7 });
    this.lampGlowMats.push(bulbMat);
    const floorTag: InteriorFloor = ceilY > 4.0 ? '2F' : '1F';
    const id = lampId ?? `lamp_${floorTag.toLowerCase()}_${Math.round(x * 10)}_${Math.round(z * 10)}`;
    const name = lampName ?? `${floorTag} Ceiling Lamp`;
    this.createEditableGroup(id, name, floorTag, 'props', x, ceilY, z, 0, false, (grp) => {
      addCyl(grp, 0.012, 0.012, 0.34, cordMat, 0, -0.19, 0, 6);
      addCyl(grp, 0.16, 0.32, 0.16, shadeMat, 0, -0.38, 0, 14);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), bulbMat);
      bulb.position.set(0, -0.43, 0);
      grp.add(bulb);
    });

    this.roomLights.push({
      pos: new THREE.Vector3(x, ceilY - 0.65, z),
      color: 0xffe9c2,
      dayIntensity: dayI,
      nightIntensity: nightI,
      distance: 9.5,
    });
  }

  private build1FFurniture(): void {
    const darkWood = this.tex.solid('#6d4630', 0.56);
    const warmWood = this.tex.solid('#b88958', 0.62);
    const lightPine = this.tex.solid('#dcb988', 0.65);
    const peachFabric = this.tex.solid('#e7a896', 0.85);
    const purpleZabuton = this.tex.solid('#6e5c94', 0.88);
    const greenChair = this.tex.solid('#68ae64', 0.82);
    const ceramicWhite = this.tex.solid('#f4f4f0', 0.35);
    const chrome = this.tex.solid('#cfd6de', 0.2, 0.88);

    // --- 1. GENKAN ENTRY (x 5.2..9.0, z 0.0..2.4) ---
    this.createEditableGroup('genkan_shoe_cabinet', 'Genkan Shoe Cabinet', '1F', 'furniture', 8.65, 0, 1.35, 0, true, (g) => {
      addBox(g, 0.44, 0.96, 1.28, darkWood, 0, 0.48, 0);
      addCyl(g, 0.07, 0.1, 0.24, this.tex.solid('#6fa0c4', 0.35), 0, 1.08, -0.1);
    });
    this.createEditableGroup('genkan_painting', 'Genkan Painting', '1F', 'props', 8.9, 1.72, 1.35, 0, false, (g) => {
      addBox(g, 0.04, 0.56, 0.74, darkWood, 0, 0, 0);
      addBox(g, 0.05, 0.46, 0.64, this.tex.solid('#a4cde0', 0.7), -0.02, 0, 0);
    });
    this.createEditableGroup('genkan_umbrellas', 'Umbrella Stand', '1F', 'props', 8.6, 0, 0.4, 0, false, (g) => {
      addCyl(g, 0.13, 0.11, 0.52, this.tex.solid('#5d7ea6', 0.45), 0, 0.26, 0);
      addCyl(g, 0.015, 0.015, 0.72, this.tex.solid('#d95b5b', 0.5), -0.02, 0.52, -0.02, 6);
      addCyl(g, 0.015, 0.015, 0.72, this.tex.solid('#f0c84b', 0.5), 0.03, 0.54, 0.02, 6);
    });
    this.createEditableGroup('genkan_mat', 'Welcome Mat', '1F', 'props', 7.1, Y_1F, 2.85, 0, false, (g) => {
      addBox(g, 0.92, 0.025, 0.55, this.tex.solid('#e59aa8', 0.9), 0, 0.015, 0, false, true);
    });
    this.addCeilingLamp(7.1, Y_CEIL_1F, 1.3, '#f5ecd8', 1.1, 2.2, 'lamp_genkan', 'Genkan Ceiling Lamp');

    // --- 2. WESTERN PARLOR / SEATING ROOM (x 0.0..5.2, z 0.0..3.8) ---
    this.createEditableGroup('seating_rug', 'Seating Room Rug', '1F', 'props', 2.5, Y_1F, 1.85, 0, false, (g) => {
      addBox(g, 2.8, 0.014, 2.1, this.tex.solid('#e9cc7a', 0.9), 0, 0.008, 0, false, true);
      addBox(g, 2.55, 0.012, 1.85, this.tex.solid('#d9886c', 0.9), 0, 0.024, 0, false, true);
    });
    this.createEditableGroup('seating_coffee_table', 'Seating Coffee Table', '1F', 'furniture', 2.5, Y_1F, 1.85, 0, true, (g) => {
      addBox(g, 1.25, 0.06, 0.72, warmWood, 0, 0.42, 0);
      for (const [lx, lz] of [[-0.52, -0.28], [0.52, -0.28], [-0.52, 0.28], [0.52, 0.28]]) {
        addBox(g, 0.06, 0.4, 0.06, warmWood, lx, 0.2, lz);
      }
    });
    this.createEditableGroup('seating_sofa', 'Seating Plush Sofa', '1F', 'furniture', 2.5, Y_1F, 2.85, 0, true, (g) => {
      addBox(g, 1.75, 0.36, 0.74, peachFabric, 0, 0.22, 0);
      addBox(g, 1.75, 0.56, 0.18, peachFabric, 0, 0.62, 0.29);
      addBox(g, 0.16, 0.48, 0.74, warmWood, -0.82, 0.34, 0);
      addBox(g, 0.16, 0.48, 0.74, warmWood, 0.82, 0.34, 0);
    });
    ([1.95, 3.05] as const).forEach((ax, idx) => {
      this.createEditableGroup(`seating_armchair_${idx + 1}`, `Seating Armchair ${idx + 1}`, '1F', 'furniture', ax, Y_1F, 0.88, 0, true, (g) => {
        addBox(g, 0.76, 0.34, 0.68, peachFabric, 0, 0.21, 0);
        addBox(g, 0.76, 0.52, 0.16, peachFabric, 0, 0.58, -0.28);
        addBox(g, 0.12, 0.44, 0.68, warmWood, -0.34, 0.32, 0);
        addBox(g, 0.12, 0.44, 0.68, warmWood, 0.34, 0.32, 0);
      });
    });
    this.createEditableGroup('seating_bookshelf', 'Parlor Bookshelf & Stereo', '1F', 'furniture', 0.32, Y_1F, 1.9, 0, true, (g) => {
      addBox(g, 0.44, 1.32, 1.9, darkWood, 0, 0.66, 0);
      const bookColors = ['#d65b4c', '#4c7fb8', '#5ba066', '#e3b548', '#9c66a6', '#e28452'];
      const parlorBooks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.2, 0.24, 0.055), new THREE.MeshStandardMaterial({ roughness: 0.75 }), 36);
      const dummy = new THREE.Object3D();
      const cTmp = new THREE.Color();
      for (let bi = 0; bi < 36; bi++) {
        const shelf = Math.floor(bi / 18);
        const col = bi % 18;
        dummy.position.set(0.08, 0.38 + shelf * 0.44, -0.82 + col * 0.095);
        dummy.scale.set(1, 0.85 + (bi % 3) * 0.1, 1);
        dummy.updateMatrix();
        parlorBooks.setMatrixAt(bi, dummy.matrix);
        cTmp.set(bookColors[bi % bookColors.length]);
        parlorBooks.setColorAt(bi, cTmp);
      }
      parlorBooks.computeBoundingSphere();
      g.add(parlorBooks);
      addBox(g, 0.32, 0.22, 0.52, this.tex.solid('#7c8b9c', 0.4, 0.5), 0.02, 1.43, -0.55);
      addBox(g, 0.24, 0.26, 0.22, this.tex.solid('#505963', 0.6), 0.02, 1.45, -0.05);
    });
    this.createEditableGroup('seating_sideboard', 'Parlor Sideboard & Lamp', '1F', 'furniture', 4.82, Y_1F, 1.25, 0, true, (g) => {
      addBox(g, 0.46, 0.86, 1.35, darkWood, 0, 0.43, 0);
      addCyl(g, 0.14, 0.18, 0.22, this.tex.solid('#629d6d', 0.5), 0, 1.15, -0.3);
      addBox(g, 0.16, 0.22, 0.24, this.tex.solid('#6387b0', 0.4), 0, 0.97, 0.17);
    });
    this.createEditableGroup('seating_plant', 'Parlor Potted Plant', '1F', 'props', 0.55, Y_1F, 0.55, 0, false, (g) => {
      addCyl(g, 0.2, 0.15, 0.34, this.tex.solid('#ba6b47', 0.78), 0, 0.17, 0);
      const plantTop = new THREE.Mesh(new THREE.IcosahedronGeometry(0.36, 1), this.tex.solid('#4b9652', 0.82));
      plantTop.position.set(0, 0.64, 0);
      g.add(plantTop);
    });
    this.addCeilingLamp(2.55, Y_CEIL_1F, 1.9, '#f2e4c4', 1.3, 2.4, 'lamp_seating', 'Seating Ceiling Lamp');

    // --- 3. 8-JO TATAMI LIVING / DINING ROOM (x 0.0..5.2, z 3.8..8.2) ---
    this.createEditableGroup('living_chabudai', 'Living Chabudai Table', '1F', 'furniture', 2.55, Y_1F, 5.95, 0, true, (g) => {
      addBox(g, 1.35, 0.06, 1.0, this.tex.solid('#d98476', 0.55), 0, 0.36, 0);
      for (const [lx, lz] of [[-0.56, -0.4], [0.56, -0.4], [-0.56, 0.4], [0.56, 0.4]]) {
        addBox(g, 0.06, 0.34, 0.06, warmWood, lx, 0.17, lz);
      }
      addCyl(g, 0.08, 0.1, 0.12, this.tex.solid('#c87654', 0.45), -0.2, 0.45, -0.1);
      addCyl(g, 0.04, 0.035, 0.07, ceramicWhite, 0.1, 0.43, -0.2);
      addCyl(g, 0.04, 0.035, 0.07, ceramicWhite, 0.23, 0.43, 0);
      addCyl(g, 0.13, 0.12, 0.025, ceramicWhite, -0.03, 0.41, 0.17);
      addCyl(g, 0.06, 0.06, 0.04, this.tex.solid('#a65c2e', 0.72), -0.03, 0.44, 0.17);
    });
    (
      [
        ['living_zabuton_1', 'Living Zabuton N', 2.55, 5.05],
        ['living_zabuton_2', 'Living Zabuton S', 2.55, 6.85],
        ['living_zabuton_3', 'Living Zabuton W', 1.45, 5.95],
        ['living_zabuton_4', 'Living Zabuton E', 3.65, 5.95],
      ] as Array<[string, string, number, number]>
    ).forEach(([zid, zname, zx, zz]) => {
      this.createEditableGroup(zid, zname, '1F', 'props', zx, Y_1F, zz, 0, false, (g) => {
        addBox(g, 0.56, 0.07, 0.56, purpleZabuton, 0, 0.045, 0);
      });
    });
    this.createEditableGroup('living_tv', 'Retro CRT Television', '1F', 'furniture', 0.85, Y_1F, 4.55, Math.PI * 0.25, true, (g) => {
      addBox(g, 0.86, 0.48, 0.52, darkWood, 0, 0.24, 0);
      addBox(g, 0.76, 0.58, 0.46, this.tex.solid('#4b525a', 0.45), 0, 0.78, 0);
      addBox(g, 0.56, 0.42, 0.04, this.tex.solid('#7da0b5', 0.18, 0.15, { emissive: '#38586e', emissiveIntensity: 0.35 }), -0.05, 0.79, 0.22);
      const antL = addCyl(g, 0.008, 0.008, 0.42, chrome, -0.1, 1.24, 0, 6);
      antL.rotation.z = 0.42;
      const antR = addCyl(g, 0.008, 0.008, 0.42, chrome, 0.1, 1.24, 0, 6);
      antR.rotation.z = -0.42;
    });
    this.createEditableGroup('living_sideboard', 'Living Sideboard', '1F', 'furniture', 4.82, Y_1F, 5.95, 0, true, (g) => {
      addBox(g, 0.46, 0.88, 1.55, darkWood, 0, 0.44, 0);
    });
    this.createEditableGroup('living_clock', 'Living Wall Clock', '1F', 'props', 5.08, Y_1F + 1.92, 5.95, 0, false, (g) => {
      addCyl(g, 0.2, 0.2, 0.05, this.tex.solid('#f7f3e8', 0.5), 0, 0, 0).rotation.z = Math.PI / 2;
    });
    this.addCeilingLamp(2.55, Y_CEIL_1F, 5.95, '#f2e8c8', 1.4, 2.5, 'lamp_living', 'Living Ceiling Lamp');

    // --- 4. BACK KITCHEN & DINING (x 0.6..9.0, z 8.2..11.4) ---
    this.createEditableGroup('kitchen_dining_table', 'Kitchen Dining Table', '1F', 'furniture', 4.6, Y_1F, 9.45, 0, true, (g) => {
      addBox(g, 1.55, 0.06, 0.96, lightPine, 0, 0.74, 0);
      for (const [lx, lz] of [[-0.68, -0.4], [0.68, -0.4], [-0.68, 0.4], [0.68, 0.4]]) {
        addBox(g, 0.06, 0.72, 0.06, warmWood, lx, 0.36, lz);
      }
    });
    (
      [
        [4.2, 8.82, 0],
        [5.0, 8.82, 0],
        [4.2, 10.08, Math.PI],
        [5.0, 10.08, Math.PI],
      ] as Array<[number, number, number]>
    ).forEach(([cx, cz, ry], idx) => {
      this.createEditableGroup(`kitchen_chair_${idx + 1}`, `Dining Chair ${idx + 1}`, '1F', 'furniture', cx, Y_1F, cz, ry, false, (ch) => {
        addBox(ch, 0.44, 0.05, 0.44, greenChair, 0, 0.44, 0);
        addBox(ch, 0.44, 0.42, 0.06, greenChair, 0, 0.67, -0.19);
        for (const [lx, lz] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) {
          addBox(ch, 0.04, 0.43, 0.04, warmWood, lx, 0.215, lz);
        }
      });
    });
    this.createEditableGroup('kitchen_counter', 'Kitchen Counter, Sink & Stove', '1F', 'furniture', 4.0, Y_1F, 10.98, 0, true, (g) => {
      addBox(g, 6.4, 0.84, 0.66, this.tex.solid('#e9e2ce', 0.65), 0, 0.42, 0);
      addBox(g, 6.44, 0.05, 0.68, this.tex.solid('#d2d8de', 0.28, 0.72), 0, 0.86, 0);
      addBox(g, 0.88, 0.06, 0.46, this.tex.solid('#96a2ad', 0.25, 0.8), -0.3, 0.87, 0);
      addCyl(g, 0.02, 0.02, 0.28, chrome, -0.3, 1.02, 0.2, 8);
      addBox(g, 0.76, 0.07, 0.48, this.tex.solid('#4b5158', 0.4, 0.6), -2.15, 0.91, 0);
      addCyl(g, 0.13, 0.12, 0.15, this.tex.solid('#d9664c', 0.35, 0.2), -2.35, 1.02, 0);
    });
    this.createEditableGroup('kitchen_cupboards', 'Kitchen Upper Cupboards', '1F', 'furniture', 6.25, Y_1F + 1.82, 11.1, 0, false, (g) => {
      addBox(g, 1.9, 0.65, 0.38, lightPine, 0, 0.325, 0);
    });
    this.createEditableGroup('kitchen_fridge', 'Kitchen Refrigerator', '1F', 'furniture', 8.46, Y_1F, 10.72, 0, true, (g) => {
      addBox(g, 0.76, 1.78, 0.76, this.tex.solid('#f0f4f5', 0.32, 0.12), 0, 0.89, 0);
      addBox(g, 0.04, 0.48, 0.04, chrome, -0.39, 1.24, -0.2);
    });
    this.createEditableGroup('kitchen_pantry', 'Kitchen Pantry & Microwave', '1F', 'furniture', 8.56, Y_1F, 9.25, 0, true, (g) => {
      addBox(g, 0.56, 1.32, 1.25, lightPine, 0, 0.66, 0);
      addBox(g, 0.36, 0.28, 0.48, ceramicWhite, -0.02, 1.46, 0);
    });
    this.addCeilingLamp(4.6, Y_CEIL_1F, 9.6, '#ffffff', 1.35, 2.4, 'lamp_kitchen', 'Kitchen Ceiling Lamp');

    // --- 5. RIGHT WING: TOILET + OFURO BATH + WASH/LAUNDRY ---
    this.createEditableGroup('wing_toilet', 'Toilet Fixture', '1F', 'furniture', 10.55, Y_1F, 3.45, 0, true, (g) => {
      addBox(g, 0.42, 0.42, 0.5, ceramicWhite, -0.1, 0.21, 0);
      addBox(g, 0.22, 0.52, 0.44, ceramicWhite, 0.23, 0.54, 0);
    });
    this.createEditableGroup('wing_ofuro_tub', 'Ofuro Japanese Bathtub', '1F', 'furniture', 10.48, Y_1F, 5.45, 0, true, (g) => {
      addBox(g, 1.05, 0.62, 1.12, ceramicWhite, 0, 0.31, 0);
      addBox(g, 0.86, 0.04, 0.94, this.tex.solid('#74cbe8', 0.15, 0.1, { transparent: true, opacity: 0.82 }), 0, 0.56, 0);
    });
    this.createEditableGroup('wing_bath_stool', 'Bath Stool & Bucket', '1F', 'props', 9.6, Y_1F, 4.78, 0, false, (g) => {
      addCyl(g, 0.14, 0.16, 0.24, this.tex.solid('#7cb4e2', 0.4), 0, 0.12, 0);
    });
    this.createEditableGroup('wing_washing_machine', 'Washing Machine', '1F', 'furniture', 10.65, Y_1F, 7.65, 0, true, (g) => {
      addBox(g, 0.64, 0.88, 0.64, ceramicWhite, 0, 0.44, 0);
    });
    this.createEditableGroup('wing_vanity', 'Washroom Vanity & Mirror', '1F', 'furniture', 10.65, Y_1F, 6.82, 0, true, (g) => {
      addBox(g, 0.64, 0.82, 0.72, ceramicWhite, 0, 0.41, 0);
      addBox(g, 0.04, 0.62, 0.56, this.tex.solid('#bcd8e8', 0.12, 0.85), 0.4, 1.48, 0);
    });
  }

  private getStairDirAngle(dir: StairParams['direction']): number {
    switch (dir) {
      case '+z':
        return 0;
      case '-z':
        return Math.PI;
      case '+x':
        return Math.PI / 2;
      case '-x':
        return -Math.PI / 2;
    }
  }

  private buildStaircase(): void {
    this.stairsColliderIdx = this.addCollider(0, 0, 0, 0, 0, 0);
    this.stairsGroup.name = 'stairs_main';
    const baseT: InteriorTransform = {
      x: this.stairParams.x,
      y: this.stairParams.bottomY,
      z: this.stairParams.z,
      rotY: this.getStairDirAngle(this.stairParams.direction),
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      visible: true,
    };
    const rec: EditableInteriorRecord = {
      id: 'stairs_main',
      name: 'Main Staircase (1F → 2F)',
      floor: 'All',
      category: 'stairs',
      isCustom: false,
      isStairs: true,
      group: this.stairsGroup,
      baseTransform: cloneTransform(baseT),
      transform: cloneTransform(baseT),
      localBox: new THREE.Box3(),
      baseSize: { w: this.stairParams.width, h: this.stairParams.topY - this.stairParams.bottomY, d: this.stairParams.length },
      hasCollider: false,
      colliderIdx: this.stairsColliderIdx,
    };
    this.editableItems.set('stairs_main', rec);
    if (!this.editableOrder.includes('stairs_main')) {
      this.editableOrder.push('stairs_main');
    }
    this.rebuildStaircase();
  }

  private rebuildStaircase(): void {
    // Dispose old stair geometries cleanly
    while (this.stairsGroup.children.length > 0) {
      const child = this.stairsGroup.children[0];
      this.stairsGroup.remove(child);
      child.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
    }

    const sp = this.stairParams;
    const stepMat = this.tex.solid('#a67549', 0.62);
    const riserMat = this.tex.solid('#7d5332', 0.72);
    const railMat = this.tex.solid('#634128', 0.58);

    const steps = Math.max(6, Math.min(26, Math.round(sp.steps)));
    const totalRise = Math.max(0.4, sp.topY - sp.bottomY);
    const totalRun = Math.max(1.6, sp.length);
    const stairW = Math.max(0.6, sp.width);
    const stepRise = totalRise / steps;
    const stepRun = totalRun / steps;

    // Build in local space centered at (0, 0, 0) where -totalRun/2 is bottom and +totalRun/2 is top
    for (let i = 0; i < steps; i++) {
      const topY = (i + 1) * stepRise;
      const cz = -totalRun * 0.5 + (i + 0.5) * stepRun;
      addBox(this.stairsGroup, stairW, 0.055, stepRun + 0.03, stepMat, 0, topY - 0.028, cz, false, true);
      addBox(this.stairsGroup, stairW, stepRise, 0.035, riserMat, 0, topY - stepRise * 0.5, cz - stepRun * 0.5, false, true);
    }

    const stairLen = Math.hypot(totalRun, totalRise);
    const stairAng = Math.atan2(totalRise, totalRun);
    const midY = totalRise * 0.5;
    const railX = stairW * 0.5 + 0.02;

    const stringer = addBox(this.stairsGroup, 0.09, 0.34, stairLen + 0.15, riserMat, railX, midY - 0.16, 0);
    stringer.rotation.x = -stairAng;
    const rail = addBox(this.stairsGroup, 0.07, 0.07, stairLen + 0.15, railMat, railX, midY + 0.88, 0);
    rail.rotation.x = -stairAng;
    for (let p = 0; p <= 5; p++) {
      const t = p / 5;
      const py = t * totalRise;
      const pz = -totalRun * 0.5 + t * totalRun;
      addBox(this.stairsGroup, 0.05, 0.96, 0.05, railMat, railX, py + 0.44, pz);
    }

    this.stairsGroup.position.set(sp.x, sp.bottomY, sp.z);
    this.stairsGroup.rotation.set(0, this.getStairDirAngle(sp.direction), 0);
    this.stairsGroup.scale.set(1, 1, 1);
    this.stairsGroup.visible = sp.visible;
    this.tagGroupRecursive(this.stairsGroup, 'stairs_main');

    // Sync EditableInteriorRecord metadata so UI reflects real stair dimensions
    const rec = this.editableItems.get('stairs_main');
    if (rec) {
      rec.transform = {
        x: sp.x,
        y: sp.bottomY,
        z: sp.z,
        rotY: this.getStairDirAngle(sp.direction),
        scaleX: +(sp.width / DEFAULT_STAIR_PARAMS.width).toFixed(3),
        scaleY: +((sp.topY - sp.bottomY) / (DEFAULT_STAIR_PARAMS.topY - DEFAULT_STAIR_PARAMS.bottomY)).toFixed(3),
        scaleZ: +(sp.length / DEFAULT_STAIR_PARAMS.length).toFixed(3),
        visible: sp.visible,
      };
      rec.baseSize = {
        w: DEFAULT_STAIR_PARAMS.width,
        h: DEFAULT_STAIR_PARAMS.topY - DEFAULT_STAIR_PARAMS.bottomY,
        d: DEFAULT_STAIR_PARAMS.length,
      };
      rec.localBox.set(
        new THREE.Vector3(-stairW * 0.5 - 0.08, 0, -totalRun * 0.5),
        new THREE.Vector3(stairW * 0.5 + 0.1, totalRise + 0.96, totalRun * 0.5)
      );
    }

    // Update live side handrail collider in world space
    if (this.stairsColliderIdx >= 0 && this.colliders[this.stairsColliderIdx]) {
      const entry = this.colliders[this.stairsColliderIdx];
      if (!sp.visible) {
        entry.enabled = false;
      } else {
        this.stairsGroup.updateMatrixWorld(true);
        const railLocalBox = new THREE.Box3(
          new THREE.Vector3(stairW * 0.5 - 0.02, 0, -totalRun * 0.5 + 0.15),
          new THREE.Vector3(stairW * 0.5 + 0.12, totalRise + 1.1, totalRun * 0.5 - 0.15)
        );
        const railWorld = railLocalBox.applyMatrix4(this.stairsGroup.matrixWorld);
        entry.box = {
          minX: railWorld.min.x,
          maxX: railWorld.max.x,
          minY: railWorld.min.y,
          maxY: railWorld.max.y,
          minZ: railWorld.min.z,
          maxZ: railWorld.max.z,
        };
        entry.enabled = true;
      }
      this.collidersDirty = true;
    }
  }

  private build2FStructureAndWindows(): void {
    const cream = (w: number, h: number) => this.tex.getMaterial('plasterCream', w, h);
    const woodPost = this.tex.solid('#755033', 0.7);
    const nageshiMat = this.tex.solid('#855c3c', 0.68);
    const doorPinkOrange = this.tex.solid('#e08a66', 0.6);

    // === 2F FLOORS (TOP AT Y_2F = 3.350, THICKNESS 0.20m -> 3.15..3.35, 12cm ABOVE 1F CEILING -> ZERO Z-FIGHTING!) ===
    this.createEditableGroup('floor_2f_nobita', "2F Nobita's Tatami Floor", '2F', 'floors', 2.7, Y_2F - 0.2, 5.5, 0, false, (g) => {
      addBox(g, 5.0, 0.2, 6.6, this.tex.getMaterial('tatami', 5.0, 6.6), 0, 0.1, 0, false, true);
    });
    this.createEditableGroup('floor_2f_landing_s', '2F Landing Floor (South)', '2F', 'floors', 6.4, Y_2F - 0.2, 8.225, 0, false, (g) => {
      addBox(g, 2.4, 0.2, 1.15, this.tex.getMaterial('woodFloor', 2.4, 1.15), 0, 0.1, 0, false, true);
    });
    this.createEditableGroup('floor_2f_landing_e', '2F Landing Floor (East)', '2F', 'floors', 7.225, Y_2F - 0.2, 4.925, 0, false, (g) => {
      addBox(g, 0.75, 0.2, 5.45, this.tex.getMaterial('woodFloor', 0.75, 5.45), 0, 0.1, 0, false, true);
    });
    this.createEditableGroup('floor_2f_landing_n', '2F Landing Floor (North)', '2F', 'floors', 6.025, Y_2F - 0.2, 2.675, 0, false, (g) => {
      addBox(g, 1.65, 0.2, 0.95, this.tex.getMaterial('woodFloor', 1.65, 0.95), 0, 0.1, 0, false, true);
    });

    // Safety wooden balustrades around open 2F stairwell — individually editable!
    const railMat = this.tex.solid('#6d492d', 0.62);
    this.createEditableGroup('stair_rail_north', '2F Stair Guardrail (North)', '2F', 'stairs', 6.02, Y_2F, 3.15, 0, true, (g) => {
      addBox(g, 1.65, 0.06, 0.07, railMat, 0, 0.92, 0);
      for (let rx = -0.67; rx <= 0.73; rx += 0.28) {
        addBox(g, 0.04, 0.92, 0.04, railMat, rx, 0.46, 0);
      }
    });
    this.createEditableGroup('stair_rail_east', '2F Stair Guardrail (East)', '2F', 'stairs', 6.85, Y_2F, 5.375, 0, false, (g) => {
      addBox(g, 0.07, 0.06, 4.45, railMat, 0, 0.92, 0);
      for (let rz = -2.075; rz <= 2.125; rz += 0.35) {
        addBox(g, 0.04, 0.92, 0.04, railMat, 0, 0.46, rz);
      }
    });

    // === 2F EXTERIOR WALLS + REALISTIC INTERACTIVE SLIDING WINDOWS ===
    this.addRealisticSlidingWindow({
      axis: 'x',
      fixedCoord: 2.2,
      spanStart: 1.5,
      spanEnd: 3.7,
      wallStart: 0.2,
      wallEnd: 7.6,
      floorY: Y_2F,
      ceilY: Y_CEIL_2F,
      sillY: Y_2F + 0.84,
      headY: Y_2F + 2.18,
      wallMat: cream(7.4, 2.8),
      id: 'win_2f_nobita_front',
      label: "Nobita's Desk Window",
      curtainColor: '#5fa05e',
      curtainSide: 1,
      isCutaway: true,
    });

    this.addRealisticSlidingWindow({
      axis: 'z',
      fixedCoord: 0.2,
      spanStart: 3.1,
      spanEnd: 4.8,
      wallStart: 2.2,
      wallEnd: 8.8,
      floorY: Y_2F,
      ceilY: Y_CEIL_2F,
      sillY: Y_2F + 0.86,
      headY: Y_2F + 2.16,
      wallMat: cream(6.6, 2.8),
      id: 'win_2f_nobita_side',
      label: "Nobita's Side Window",
      curtainColor: '#5fa05e',
      curtainSide: 1,
      isCutaway: true,
    });

    this.addWallX(0.2, 7.6, 8.8, Y_2F, Y_CEIL_2F, cream(7.4, 2.8), 0.16, true, false, '2F Back Exterior Wall');

    this.addRealisticSlidingWindow({
      axis: 'z',
      fixedCoord: 7.6,
      spanStart: 4.4,
      spanEnd: 6.1,
      wallStart: 2.2,
      wallEnd: 8.8,
      floorY: Y_2F,
      ceilY: Y_CEIL_2F,
      sillY: Y_2F + 0.92,
      headY: Y_2F + 2.1,
      wallMat: cream(6.6, 2.8),
      id: 'win_2f_landing',
      label: '2F Hallway Window',
      curtainSide: -1,
    });

    // Partition between Nobita's Room and 2F Landing
    this.addWallZ(5.2, 2.2, 7.65, Y_2F, Y_CEIL_2F, cream(5.45, 2.8), 0.14, true, false, '2F Nobita-Landing Wall');
    this.addWallZ(5.2, 7.65, 8.62, Y_2F + 2.1, Y_CEIL_2F, cream(0.97, 0.7), 0.14, false, false, '2F Nobita Door Header');
    this.addWallZ(5.2, 8.62, 8.8, Y_2F, Y_CEIL_2F, cream(0.18, 2.8), 0.14, true, false, '2F Nobita Back Pillar');
    this.addSwingDoor('door_nobita_room', "Nobita's Room Door", 5.2, 7.68, Y_2F, 0.92, 2.06, 'z', -Math.PI * 0.56, doorPinkOrange);

    // Traditional wooden trim posts & nageshi beams inside Nobita's Room (grouped cleanly so editable/hideable!)
    this.createEditableGroup('nobita_room_trim', "2F Nobita's Room Timber Trim", '2F', 'walls', 2.7, Y_2F, 5.5, 0, false, (g) => {
      for (const [px, pz] of [
        [0.3, 2.3],
        [0.3, 5.2],
        [0.3, 8.7],
        [5.1, 2.3],
        [5.1, 5.4],
        [5.1, 8.7],
      ]) {
        addBox(g, 0.11, Y_CEIL_2F - Y_2F, 0.11, woodPost, px - 2.7, (Y_CEIL_2F - Y_2F) * 0.5, pz - 5.5);
      }
      addBox(g, 4.9, 0.09, 0.06, nageshiMat, 0, 2.22, -3.2);
      addBox(g, 4.9, 0.09, 0.06, nageshiMat, 0, 2.22, 3.2);
      addBox(g, 0.06, 0.09, 6.45, nageshiMat, -2.4, 2.22, 0);
      addBox(g, 0.06, 0.09, 6.45, nageshiMat, 2.4, 2.22, 0);
    });

    // === 2F CEILING (strictly at y = Y_CEIL_2F = 6.15) ===
    addBox(this.ceil2Group, 7.4, 0.08, 6.6, this.tex.getMaterial('ceilingWood', 7.4, 6.6), 3.9, Y_CEIL_2F, 5.5, false, false);
    for (let bx = 1.0; bx <= 4.4; bx += 1.1) {
      addBox(this.ceil2Group, 0.08, 0.08, 6.4, woodPost, bx, Y_CEIL_2F - 0.05, 5.5, false, false);
    }
  }

  private build2FNobitaRoomAndLanding(): void {
    const oak = this.tex.solid('#cca472', 0.62);
    const deskWood = this.tex.solid('#dbb684', 0.6);
    const darkWood = this.tex.solid('#6e4a2f', 0.62);
    const pinkCab = this.tex.solid('#dc8484', 0.65);
    const greenSeat = this.tex.solid('#4b8c52', 0.78);
    const chrome = this.tex.solid('#cfd6de', 0.22, 0.85);
    const bluePlastic = this.tex.solid('#5695c4', 0.48);

    // --- 1. NOBITA'S ICONIC STUDY DESK + INTERACTIVE TIME MACHINE DRAWER ---
    const deskX = 2.6;
    const deskZ = 2.7;
    this.createEditableGroup('nobita_desk', "Nobita's Study Desk (Time Machine)", '2F', 'furniture', deskX, Y_2F, deskZ, 0, true, (deskG) => {
      addBox(deskG, 1.56, 0.06, 0.78, deskWood, 0, 0.75, 0);
      addBox(deskG, 0.06, 0.74, 0.72, oak, -0.73, 0.37, 0);
      addBox(deskG, 0.44, 0.74, 0.72, oak, 0.54, 0.37, 0);
      for (let di = 0; di < 3; di++) {
        addBox(deskG, 0.38, 0.19, 0.04, deskWood, 0.54, 0.16 + di * 0.23, 0.36);
        addBox(deskG, 0.12, 0.03, 0.04, darkWood, 0.54, 0.16 + di * 0.23, 0.39);
      }
      const tmDrawer = new THREE.Group();
      tmDrawer.position.set(-0.2, 0.64, 0.04);
      addBox(tmDrawer, 0.82, 0.13, 0.64, deskWood, 0, 0, 0);
      addBox(tmDrawer, 0.14, 0.03, 0.04, darkWood, 0, 0, 0.34);
      const portalMesh = new THREE.Mesh(
        new THREE.CircleGeometry(0.28, 24),
        new THREE.MeshBasicMaterial({ color: '#9c74ff', side: THREE.DoubleSide })
      );
      portalMesh.rotation.x = -Math.PI / 2;
      portalMesh.position.set(0, 0.072, 0.04);
      portalMesh.visible = false;
      tmDrawer.add(portalMesh);
      deskG.add(tmDrawer);
      this.timeMachineDrawer = tmDrawer;
      this.timeMachinePortal = portalMesh;

      addBox(deskG, 0.18, 0.035, 0.14, bluePlastic, -0.56, 0.795, -0.2);
      addCyl(deskG, 0.015, 0.015, 0.34, bluePlastic, -0.58, 0.96, -0.22, 8);
      addBox(deskG, 0.26, 0.05, 0.1, bluePlastic, -0.52, 1.12, -0.18);
      addCyl(deskG, 0.045, 0.04, 0.11, this.tex.solid('#e08a66', 0.6), -0.2, 0.835, -0.22, 8);
      const deskBooks = ['#d95848', '#4d82ba', '#61a86b', '#e6bd4e', '#9c68a6', '#e08452'];
      for (let bi = 0; bi < 6; bi++) {
        addBox(deskG, 0.045, 0.22 + (bi % 2) * 0.03, 0.16, this.tex.solid(deskBooks[bi], 0.72), 0.18 + bi * 0.052, 0.89, -0.22);
      }
      addBox(deskG, 0.28, 0.02, 0.22, this.tex.solid('#f8f5ec', 0.85), -0.05, 0.79, 0.08);
    });

    this.customInteractables.push({
      id: 'nobita_time_machine',
      prompt: 'Open Time Machine Drawer',
      message: 'WHOA! The Time Machine vortex is spinning inside Nobita’s desk drawer!',
      worldPos: new THREE.Vector3(deskX, Y_2F + 0.8, deskZ + 0.65),
      radius: 2.2,
      action: 'custom',
      onTrigger: () => {
        this.timeMachineOpen = !this.timeMachineOpen;
        return this.timeMachineOpen
          ? 'Time Machine Drawer opened — ready to jump to the 22nd century!'
          : 'Closed the Time Machine Drawer.';
      },
    });

    this.createEditableGroup('nobita_trash_bin', "Nobita's Trash Bin", '2F', 'props', deskX + 1.0, Y_2F, deskZ + 0.08, 0, false, (g) => {
      addCyl(g, 0.15, 0.12, 0.34, this.tex.solid('#529aa8', 0.55), 0, 0.17, 0);
    });

    this.createEditableGroup('nobita_chair', "Nobita's Green Swivel Chair", '2F', 'furniture', deskX - 0.1, Y_2F, deskZ + 0.76, 0.22, false, (chG) => {
      addCyl(chG, 0.24, 0.26, 0.05, chrome, 0, 0.05, 0, 10);
      addCyl(chG, 0.03, 0.03, 0.38, chrome, 0, 0.25, 0, 8);
      addBox(chG, 0.46, 0.08, 0.44, greenSeat, 0, 0.46, 0);
      addBox(chG, 0.42, 0.38, 0.07, greenSeat, 0, 0.74, 0.2);
      addBox(chG, 0.06, 0.26, 0.04, chrome, 0, 0.58, 0.2);
    });

    this.createEditableGroup('nobita_calendar', 'Wall Calendar', '2F', 'props', 4.04, Y_2F + 1.56, 2.3, 0, false, (g) => {
      addBox(g, 0.46, 0.62, 0.02, this.tex.solid('#faf7ee', 0.85), 0, 0, 0);
      addBox(g, 0.42, 0.14, 0.024, this.tex.solid('#e06858', 0.8), 0, 0.22, 0.01);
    });

    // --- 2. DORAEMON'S ICONIC OSHIIRE SLIDING CLOSET ---
    const oshX = 4.7;
    const oshZ0 = 2.45;
    const oshZ1 = 5.15;
    const oshMidZ = (oshZ0 + oshZ1) * 0.5;
    const oshW = oshZ1 - oshZ0;
    const oshDoorW = (oshW - 0.1) * 0.51;
    const oshDoorH = 2.16;
    const fusumaMat = this.tex.getMaterial('fusumaNobita', oshDoorW, oshDoorH);
    const oshClosedLocalZ = -oshW * 0.5 + oshDoorW * 0.5 + 0.04;
    const oshOpenLocalZ = oshW * 0.5 - oshDoorW * 0.5 - 0.08;
    let oshSlideDoorRef!: THREE.Group;

    this.createEditableGroup('nobita_oshiire', "Doraemon's Oshiire Closet", '2F', 'furniture', oshX, Y_2F, oshMidZ, 0, true, (g) => {
      addBox(g, 0.86, 2.28, 0.08, oak, 0, 1.14, -oshW * 0.5);
      addBox(g, 0.86, 2.28, 0.08, oak, 0, 1.14, oshW * 0.5);
      addBox(g, 0.86, 0.08, oshW, oak, 0, 2.24, 0);
      addBox(g, 0.82, 0.06, oshW - 0.1, oak, 0, 0.96, 0);
      addBox(g, 0.64, 0.82, 0.72, this.tex.solid('#7cb4df', 0.5), 0.04, 0.41, -oshW * 0.5 + 0.55);
      addBox(g, 0.56, 0.42, 0.54, this.tex.solid('#c89c68', 0.85), 0.06, 0.21, -oshW * 0.5 + 1.35);
      addBox(g, 0.5, 0.36, 0.48, this.tex.solid('#bd8f5b', 0.85), 0.06, 0.6, -oshW * 0.5 + 1.35);
      addBox(g, 0.74, 0.12, 1.55, this.tex.solid('#e4e8ee', 0.9), 0.02, 1.05, -oshW * 0.5 + 0.92);
      addBox(g, 0.68, 0.1, 0.92, this.tex.solid('#8ec0e8', 0.88), 0.02, 1.15, -oshW * 0.5 + 1.12);
      addBox(g, 0.32, 0.11, 0.46, this.tex.solid('#f7e8a4', 0.88), 0.04, 1.14, -oshW * 0.5 + 0.42);

      const dora = new THREE.Group();
      dora.position.set(-0.04, 1.24, -oshW * 0.5 + 0.88);
      const doraBlue = this.tex.solid('#2694d9', 0.45);
      const doraWhite = this.tex.solid('#ffffff', 0.5);
      const doraRed = this.tex.solid('#df3b3b', 0.45);
      const doraHead = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 12), doraBlue);
      doraHead.position.set(0, 0.08, -0.18);
      dora.add(doraHead);
      const doraFace = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), doraWhite);
      doraFace.position.set(-0.08, 0.06, -0.2);
      dora.add(doraFace);
      const doraNose = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), doraRed);
      doraNose.position.set(-0.24, 0.1, -0.22);
      dora.add(doraNose);
      const doraBody = new THREE.Mesh(new THREE.SphereGeometry(0.24, 14, 12), doraBlue);
      doraBody.scale.set(0.95, 0.85, 1.2);
      doraBody.position.set(0, 0.04, 0.14);
      dora.add(doraBody);
      const doraCollar = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.028, 8, 16), doraRed);
      doraCollar.position.set(0, 0.06, -0.02);
      dora.add(doraCollar);
      const doraBell = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), this.tex.solid('#f5cc3b', 0.25, 0.7));
      doraBell.position.set(-0.16, 0.04, -0.02);
      dora.add(doraBell);
      g.add(dora);
      this.doraemonGroup = dora;

      addBox(g, 0.045, oshDoorH, oshDoorW, fusumaMat, -0.4, oshDoorH * 0.5 + 0.02, oshW * 0.5 - oshDoorW * 0.5 - 0.04);
      const oshSlideDoor = new THREE.Group();
      oshSlideDoor.position.set(-0.45, oshDoorH * 0.5 + 0.02, oshOpenLocalZ);
      addBox(oshSlideDoor, 0.045, oshDoorH, oshDoorW, fusumaMat, 0, 0, 0);
      g.add(oshSlideDoor);
      oshSlideDoorRef = oshSlideDoor;
    });

    this.doors.push({
      id: 'nobita_oshiire',
      label: "Doraemon's Oshiire Closet",
      kind: 'slideZ',
      object: oshSlideDoorRef,
      closedValue: oshClosedLocalZ,
      openValue: oshOpenLocalZ,
      current: 1,
      target: 1,
      center: new THREE.Vector3(4.0, Y_2F + 1.1, oshMidZ),
      autoRadius: 0,
      promptOpen: "Open Doraemon's Oshiire Closet",
      promptClose: "Close Doraemon's Oshiire Closet",
      parentItemId: 'nobita_oshiire',
    });

    // --- 3. LEFT WALL: PINK CABINET + TALL 4-TIER BOOKSHELF + CHALKBOARD ---
    this.createEditableGroup('nobita_pink_cabinet', "Nobita's Pink Cabinet", '2F', 'furniture', 0.52, Y_2F, 2.68, 0, true, (g) => {
      addBox(g, 0.46, 0.78, 0.76, pinkCab, 0, 0.39, 0);
      addBox(g, 0.04, 0.24, 0.66, this.tex.solid('#e79d9d', 0.65), 0.23, 0.58, 0);
      addBox(g, 0.04, 0.28, 0.66, this.tex.solid('#e79d9d', 0.65), 0.23, 0.24, 0);
      addCyl(g, 0.02, 0.08, 0.28, this.tex.solid('#e05248', 0.45), 0, 0.92, -0.1, 10);
    });

    this.createEditableGroup('nobita_bookshelf', "Nobita's Tall Manga Bookshelf", '2F', 'furniture', 0.52, Y_2F, 6.5, 0, true, (g) => {
      addBox(g, 0.48, 1.95, 2.2, oak, 0, 0.975, 0);
      addBox(g, 0.44, 0.42, 2.12, darkWood, 0.02, 0.24, 0);
      for (const sy of [0.55, 0.98, 1.42, 1.88]) {
        addBox(g, 0.46, 0.045, 2.14, darkWood, 0.01, sy, 0);
      }
      const mangaColors = ['#e05d4e', '#4d82ba', '#5ea668', '#f0c446', '#9d69ab', '#e88b50', '#5eb0c2', '#f2e8cf'];
      const mangaInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.22, 0.28, 0.055), new THREE.MeshStandardMaterial({ roughness: 0.76 }), 66);
      const mDummy = new THREE.Object3D();
      const mCol = new THREE.Color();
      for (let mi = 0; mi < 66; mi++) {
        const shelf = Math.floor(mi / 22);
        const idx = mi % 22;
        mDummy.position.set(0.06, 0.72 + shelf * 0.44, -0.98 + idx * 0.09);
        mDummy.scale.set(1, 0.82 + (mi % 4) * 0.09, 1);
        mDummy.updateMatrix();
        mangaInst.setMatrixAt(mi, mDummy.matrix);
        mCol.set(mangaColors[(mi * 3 + shelf) % mangaColors.length]);
        mangaInst.setColorAt(mi, mCol);
      }
      mangaInst.computeBoundingSphere();
      g.add(mangaInst);
      const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 1), this.tex.solid('#f4f4f0', 0.55));
      ball.position.set(0, 2.11, -0.62);
      g.add(ball);
      addCyl(g, 0.08, 0.04, 0.24, this.tex.solid('#ecc44b', 0.24, 0.82), 0, 2.08, -0.08, 10);
      addBox(g, 0.14, 0.2, 0.34, this.tex.solid('#4b5563', 0.45), 0, 2.06, 0.55);
    });

    this.createEditableGroup('nobita_chalkboard', 'Wall Chalkboard', '2F', 'props', 0.3, Y_2F + 1.56, 2.75, 0, false, (g) => {
      addBox(g, 0.04, 0.52, 0.68, oak, 0, 0, 0);
      addBox(g, 0.05, 0.44, 0.6, this.tex.solid('#2f4438', 0.9), 0.01, 0, 0);
    });

    // --- 4. CENTER ROOM PROPS ---
    this.createEditableGroup('nobita_zabuton', "Nobita's Blue Zabuton", '2F', 'props', 3.45, Y_2F, 4.95, 0, false, (g) => {
      addBox(g, 0.64, 0.08, 0.64, this.tex.solid('#8ec4e6', 0.88), 0, 0.045, 0);
    });
    this.createEditableGroup('nobita_manga_props', 'Manga Stack', '2F', 'props', 3.05, Y_2F, 4.9, 0, false, (g) => {
      addBox(g, 0.26, 0.04, 0.19, this.tex.solid('#f0954b', 0.8), -0.1, 0.025, 0.25);
      addBox(g, 0.24, 0.04, 0.18, this.tex.solid('#f0c8d0', 0.8), 0.07, 0.065, -0.25);
      addBox(g, 0.24, 0.04, 0.18, this.tex.solid('#82b8e0', 0.8), 0.07, 0.025, -0.25);
    });
    this.createEditableGroup('nobita_pink_ball', 'Pink Play Ball', '2F', 'props', 1.65, Y_2F, 4.35, 0, false, (g) => {
      const pinkBall = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), this.tex.solid('#ee8ab0', 0.45));
      pinkBall.position.set(0, 0.14, 0);
      g.add(pinkBall);
    });
    this.createEditableGroup('nobita_baseball_bat', 'Baseball Bat', '2F', 'props', 1.0, Y_2F, 5.05, 0, false, (g) => {
      const bat = addCyl(g, 0.022, 0.036, 0.84, this.tex.solid('#c89c64', 0.6), 0, 0.4, 0, 8);
      bat.rotation.z = 0.28;
    });
    this.createEditableGroup('nobita_back_chest', 'Wooden Chest & Rotary Phone', '2F', 'furniture', 2.8, Y_2F, 8.44, 0, true, (g) => {
      addBox(g, 0.95, 0.68, 0.46, darkWood, 0, 0.34, 0);
      addBox(g, 0.22, 0.14, 0.2, this.tex.solid('#d94b45', 0.35), 0, 0.75, -0.02);
    });
    this.addCeilingLamp(2.7, Y_CEIL_2F, 4.9, '#6298c4', 1.45, 2.6, 'lamp_nobita', "Nobita's Pendant Lamp");

    // --- 5. 2F LANDING DECOR ---
    this.createEditableGroup('landing_chest', '2F Landing Chest', '2F', 'furniture', 6.95, Y_2F, 8.5, 0, true, (g) => {
      addBox(g, 0.72, 0.76, 0.38, darkWood, 0, 0.38, 0);
    });
    this.createEditableGroup('landing_painting', '2F Landing Painting', '2F', 'props', 6.45, Y_2F + 1.65, 8.68, 0, false, (g) => {
      addBox(g, 0.78, 0.54, 0.04, darkWood, 0, 0, 0);
      addBox(g, 0.68, 0.44, 0.05, this.tex.solid('#9dc8e4', 0.75), 0, 0, -0.02);
    });
    this.addCeilingLamp(6.4, Y_CEIL_2F, 7.6, '#f5ecd8', 1.1, 2.0, 'lamp_landing', '2F Landing Lamp');
  }

  /**
   * Dynamic continuous floor & parametric staircase height function (supports edited stairs in all 4 directions!)
   */
  public getFloorHeight(x: number, currentY: number, z: number): number {
    const sp = this.stairParams;
    if (sp.visible) {
      const dx = x - sp.x;
      const dz = z - sp.z;
      let along = 0;
      let across = 0;
      if (sp.direction === '+z') {
        along = dz;
        across = dx;
      } else if (sp.direction === '-z') {
        along = -dz;
        across = -dx;
      } else if (sp.direction === '+x') {
        along = dx;
        across = -dz;
      } else {
        along = -dx;
        across = dz;
      }
      const halfW = sp.width * 0.5 + 0.14;
      const halfL = sp.length * 0.5 + 0.15;
      if (Math.abs(across) <= halfW && Math.abs(along) <= halfL) {
        const t = THREE.MathUtils.clamp((along + sp.length * 0.5) / Math.max(0.2, sp.length), 0, 1);
        return sp.bottomY + t * (sp.topY - sp.bottomY);
      }
    }

    const midFloorY = (sp.bottomY + sp.topY) * 0.5 + 0.15;
    if (currentY >= midFloorY) {
      return sp.topY;
    }

    // Smooth Genkan step ramp (x 5.2..9.0, z 2.15..2.55 -> smooth 0.00 to 0.25)
    if (x >= 5.15 && x <= 9.05 && z <= 2.55) {
      if (z <= 2.15) return Y_GENKAN;
      const t = THREE.MathUtils.clamp((z - 2.15) / 0.4, 0, 1);
      return Y_GENKAN + t * (Y_1F - Y_GENKAN);
    }

    return Y_1F;
  }

  // ==========================================================================
  // COMPLETE INTERIOR EDITOR API (MOVE / ROTATE / RESIZE / STAIRS / SPAWN / SAVE)
  // ==========================================================================
  public getEditableItems(): InteriorItemInfo[] {
    const out: InteriorItemInfo[] = [];
    for (const id of this.editableOrder) {
      const rec = this.editableItems.get(id);
      if (!rec) continue;
      out.push({
        id: rec.id,
        name: rec.name,
        floor: rec.floor,
        category: rec.category,
        isCustom: rec.isCustom,
        isStairs: rec.isStairs,
        transform: cloneTransform(rec.transform),
        baseSize: { ...rec.baseSize },
      });
    }
    return out;
  }

  public getEditableItem(id: string): InteriorItemInfo | null {
    const rec = this.editableItems.get(id);
    if (!rec) return null;
    return {
      id: rec.id,
      name: rec.name,
      floor: rec.floor,
      category: rec.category,
      isCustom: rec.isCustom,
      isStairs: rec.isStairs,
      transform: cloneTransform(rec.transform),
      baseSize: { ...rec.baseSize },
    };
  }

  public getEditableObject3D(id: string): THREE.Object3D | null {
    return this.editableItems.get(id)?.group ?? null;
  }

  public getEditableRoots(): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const id of this.editableOrder) {
      const rec = this.editableItems.get(id);
      if (rec && rec.group.visible) out.push(rec.group);
    }
    return out;
  }

  public getStairParams(): StairParams {
    return cloneStairParams(this.stairParams);
  }

  public setStairParams(partial: Partial<StairParams>): void {
    const next: StairParams = {
      ...this.stairParams,
      ...partial,
    };
    next.width = THREE.MathUtils.clamp(next.width, 0.65, 3.0);
    next.length = THREE.MathUtils.clamp(next.length, 1.8, 6.4);
    next.steps = Math.round(THREE.MathUtils.clamp(next.steps, 6, 26));
    next.bottomY = THREE.MathUtils.clamp(next.bottomY, -0.2, 1.5);
    next.topY = THREE.MathUtils.clamp(next.topY, next.bottomY + 1.0, 5.2);
    this.stairParams = next;
    this.rebuildStaircase();
    this.applyEditorFloorVisibility();
  }

  public setItemTransform(id: string, partial: Partial<InteriorTransform>): void {
    const rec = this.editableItems.get(id);
    if (!rec) return;

    if (rec.isStairs) {
      const nextStair: Partial<StairParams> = {};
      if (partial.x !== undefined) nextStair.x = partial.x;
      if (partial.z !== undefined) nextStair.z = partial.z;
      if (partial.y !== undefined) {
        const rise = this.stairParams.topY - this.stairParams.bottomY;
        nextStair.bottomY = partial.y;
        nextStair.topY = partial.y + rise;
      }
      if (partial.scaleX !== undefined) {
        nextStair.width = THREE.MathUtils.clamp(DEFAULT_STAIR_PARAMS.width * partial.scaleX, 0.65, 3.0);
      }
      if (partial.scaleZ !== undefined) {
        nextStair.length = THREE.MathUtils.clamp(DEFAULT_STAIR_PARAMS.length * partial.scaleZ, 1.8, 6.4);
      }
      if (partial.scaleY !== undefined) {
        const baseRise = DEFAULT_STAIR_PARAMS.topY - DEFAULT_STAIR_PARAMS.bottomY;
        nextStair.topY = this.stairParams.bottomY + THREE.MathUtils.clamp(baseRise * partial.scaleY, 1.0, 4.6);
      }
      if (partial.rotY !== undefined) {
        const norm = (((partial.rotY % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2));
        const q = Math.round(norm / (Math.PI / 2)) % 4;
        nextStair.direction = q === 0 ? '+z' : q === 1 ? '+x' : q === 2 ? '-z' : '-x';
      }
      if (partial.visible !== undefined) nextStair.visible = partial.visible;
      this.setStairParams(nextStair);
      return;
    }

    const t = rec.transform;
    if (partial.x !== undefined) t.x = partial.x;
    if (partial.y !== undefined) t.y = partial.y;
    if (partial.z !== undefined) t.z = partial.z;
    if (partial.rotY !== undefined) t.rotY = partial.rotY;
    if (partial.scaleX !== undefined) t.scaleX = THREE.MathUtils.clamp(partial.scaleX, 0.15, 6.0);
    if (partial.scaleY !== undefined) t.scaleY = THREE.MathUtils.clamp(partial.scaleY, 0.15, 6.0);
    if (partial.scaleZ !== undefined) t.scaleZ = THREE.MathUtils.clamp(partial.scaleZ, 0.15, 6.0);
    if (partial.visible !== undefined) t.visible = partial.visible;

    rec.group.position.set(t.x, t.y, t.z);
    rec.group.rotation.y = t.rotY;
    rec.group.scale.set(t.scaleX, t.scaleY, t.scaleZ);
    rec.group.visible = t.visible;
    this.syncItemCollider(rec);

    // Keep linked interactables & doors aligned if moved!
    if (id === 'nobita_desk') {
      const tm = this.customInteractables.find((c) => c.id === 'nobita_time_machine');
      if (tm) tm.worldPos.set(t.x, t.y + 0.8, t.z + 0.65);
    } else if (id === 'front_exit_door') {
      const ex = this.customInteractables.find((c) => c.id === 'nobita_exit_door');
      if (ex) ex.worldPos.set(t.x, t.y + 1.0, t.z + 0.5);
    }
    for (const d of this.doors) {
      if (d.parentItemId === id) {
        d.center.set(t.x, t.y + 1.0, t.z);
      }
    }
    this.applyEditorFloorVisibility();
  }

  public resetItem(id: string): void {
    const rec = this.editableItems.get(id);
    if (!rec) return;
    if (rec.isStairs) {
      this.setStairParams(cloneStairParams(DEFAULT_STAIR_PARAMS));
      return;
    }
    this.setItemTransform(id, cloneTransform(rec.baseTransform));
  }

  public spawnCustomItem(
    kind: CustomInteriorSpawnKind,
    floor: InteriorFloor,
    x: number,
    z: number,
    explicitId?: string,
    explicitName?: string,
    explicitTransform?: InteriorTransform
  ): InteriorItemInfo {
    this.customCounter++;
    const id = explicitId ?? `custom_${kind}_${this.customCounter}_${Date.now().toString(36).slice(-3)}`;
    const yBase = floor === '2F' ? Y_2F : Y_1F;
    const tx = explicitTransform?.x ?? x;
    const ty = explicitTransform?.y ?? yBase;
    const tz = explicitTransform?.z ?? z;
    const rotY = explicitTransform?.rotY ?? 0;

    const creamWall = this.tex.getMaterial('plasterCream', 2.0, 2.75);
    const mintWall = this.tex.getMaterial('plasterMint', 2.0, 2.75);
    const warmWood = this.tex.solid('#b88958', 0.62);
    const darkWood = this.tex.solid('#6d4630', 0.56);
    const lightPine = this.tex.solid('#dcb988', 0.65);

    let category: InteriorCategory = 'furniture';
    let defaultName = 'Custom Item';
    let hasCol = true;
    let buildFn: (g: THREE.Group) => void;

    switch (kind) {
      case 'wall_cream':
        category = 'walls';
        defaultName = 'Custom Cream Wall';
        buildFn = (g) => addBox(g, 2.0, 2.75, 0.14, creamWall, 0, 1.375, 0);
        break;
      case 'wall_mint':
        category = 'walls';
        defaultName = 'Custom Mint Wall';
        buildFn = (g) => addBox(g, 2.0, 2.75, 0.14, mintWall, 0, 1.375, 0);
        break;
      case 'wall_wood':
        category = 'walls';
        defaultName = 'Custom Wood Partition';
        buildFn = (g) => addBox(g, 1.8, 2.75, 0.12, warmWood, 0, 1.375, 0);
        break;
      case 'floor_tatami':
        category = 'floors';
        defaultName = 'Custom Tatami Slab';
        hasCol = false;
        buildFn = (g) => addBox(g, 2.0, 0.2, 2.0, this.tex.getMaterial('tatami', 2.0, 2.0), 0, -0.1, 0, false, true);
        break;
      case 'floor_wood':
        category = 'floors';
        defaultName = 'Custom Wood Floor';
        hasCol = false;
        buildFn = (g) => addBox(g, 2.0, 0.2, 2.0, this.tex.getMaterial('woodFloor', 2.0, 2.0), 0, -0.1, 0, false, true);
        break;
      case 'floor_tile':
        category = 'floors';
        defaultName = 'Custom Tile Floor';
        hasCol = false;
        buildFn = (g) => addBox(g, 2.0, 0.2, 2.0, this.tex.getMaterial('genkanTile', 2.0, 2.0), 0, -0.1, 0, false, true);
        break;
      case 'table_low':
        category = 'furniture';
        defaultName = 'Chabudai Table';
        buildFn = (g) => {
          addBox(g, 1.25, 0.06, 0.9, this.tex.solid('#d98476', 0.55), 0, 0.36, 0);
          for (const [lx, lz] of [[-0.5, -0.35], [0.5, -0.35], [-0.5, 0.35], [0.5, 0.35]]) {
            addBox(g, 0.06, 0.34, 0.06, warmWood, lx, 0.17, lz);
          }
        };
        break;
      case 'table_dining':
        category = 'furniture';
        defaultName = 'Dining Table';
        buildFn = (g) => {
          addBox(g, 1.45, 0.06, 0.9, lightPine, 0, 0.74, 0);
          for (const [lx, lz] of [[-0.62, -0.36], [0.62, -0.36], [-0.62, 0.36], [0.62, 0.36]]) {
            addBox(g, 0.06, 0.72, 0.06, warmWood, lx, 0.36, lz);
          }
        };
        break;
      case 'chair_green':
        category = 'furniture';
        defaultName = 'Green Chair';
        hasCol = false;
        buildFn = (g) => {
          const greenChair = this.tex.solid('#68ae64', 0.82);
          addBox(g, 0.44, 0.05, 0.44, greenChair, 0, 0.44, 0);
          addBox(g, 0.44, 0.42, 0.06, greenChair, 0, 0.67, -0.19);
          for (const [lx, lz] of [[-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18], [0.18, 0.18]]) {
            addBox(g, 0.04, 0.43, 0.04, warmWood, lx, 0.215, lz);
          }
        };
        break;
      case 'sofa':
        category = 'furniture';
        defaultName = 'Plush Sofa';
        buildFn = (g) => {
          const peach = this.tex.solid('#e7a896', 0.85);
          addBox(g, 1.65, 0.36, 0.74, peach, 0, 0.22, 0);
          addBox(g, 1.65, 0.56, 0.18, peach, 0, 0.62, 0.29);
          addBox(g, 0.16, 0.48, 0.74, warmWood, -0.78, 0.34, 0);
          addBox(g, 0.16, 0.48, 0.74, warmWood, 0.78, 0.34, 0);
        };
        break;
      case 'bookshelf':
        category = 'furniture';
        defaultName = 'Tall Bookshelf';
        buildFn = (g) => {
          addBox(g, 0.46, 1.85, 1.5, this.tex.solid('#cca472', 0.62), 0, 0.925, 0);
          for (const sy of [0.45, 0.9, 1.35, 1.78]) {
            addBox(g, 0.48, 0.04, 1.44, darkWood, 0, sy, 0);
          }
        };
        break;
      case 'cabinet_pink':
        category = 'furniture';
        defaultName = 'Pink Cabinet';
        buildFn = (g) => {
          addBox(g, 0.48, 0.8, 0.78, this.tex.solid('#dc8484', 0.65), 0, 0.4, 0);
          addBox(g, 0.04, 0.26, 0.68, this.tex.solid('#e79d9d', 0.65), 0.24, 0.58, 0);
          addBox(g, 0.04, 0.26, 0.68, this.tex.solid('#e79d9d', 0.65), 0.24, 0.24, 0);
        };
        break;
      case 'zabuton':
        category = 'props';
        defaultName = 'Zabuton Cushion';
        hasCol = false;
        buildFn = (g) => addBox(g, 0.62, 0.08, 0.62, this.tex.solid('#8ec4e6', 0.88), 0, 0.045, 0);
        break;
      case 'plant':
        category = 'props';
        defaultName = 'Potted Plant';
        hasCol = false;
        buildFn = (g) => {
          addCyl(g, 0.2, 0.15, 0.34, this.tex.solid('#ba6b47', 0.78), 0, 0.17, 0);
          const top = new THREE.Mesh(new THREE.IcosahedronGeometry(0.35, 1), this.tex.solid('#4b9652', 0.82));
          top.position.set(0, 0.62, 0);
          g.add(top);
        };
        break;
      case 'lamp':
        category = 'props';
        defaultName = 'Ceiling Lamp';
        hasCol = false;
        buildFn = (g) => {
          addCyl(g, 0.012, 0.012, 0.34, this.tex.solid('#52463a', 0.7), 0, -0.19, 0, 6);
          addCyl(g, 0.16, 0.32, 0.16, this.tex.solid('#f2e4c4', 0.55), 0, -0.38, 0, 14);
        };
        break;
    }

    const finalY = kind === 'lamp' && !explicitTransform ? (floor === '2F' ? Y_CEIL_2F : Y_CEIL_1F) : ty;
    this.createEditableGroup(id, explicitName ?? defaultName, floor, category, tx, finalY, tz, rotY, hasCol, buildFn, true, kind);

    if (explicitTransform) {
      this.setItemTransform(id, explicitTransform);
    }
    this.applyEditorFloorVisibility();
    return this.getEditableItem(id)!;
  }

  public duplicateItem(id: string): InteriorItemInfo | null {
    const rec = this.editableItems.get(id);
    if (!rec || rec.isStairs) return null;
    if (rec.isCustom && rec.customKind) {
      const nextT = cloneTransform(rec.transform);
      nextT.x += 0.55;
      return this.spawnCustomItem(rec.customKind, rec.floor, nextT.x, nextT.z, undefined, `${rec.name} Copy`, nextT);
    }
    // Map built-in item to closest custom spawnable kind or clone its visual mesh group directly!
    const fallbackKind: CustomInteriorSpawnKind =
      rec.category === 'walls'
        ? 'wall_cream'
        : rec.category === 'floors'
          ? 'floor_tatami'
          : rec.category === 'props'
            ? 'zabuton'
            : 'table_low';
    const nextT = cloneTransform(rec.transform);
    nextT.x += 0.55;
    return this.spawnCustomItem(fallbackKind, rec.floor, nextT.x, nextT.z, undefined, `${rec.name} Copy`, nextT);
  }

  public deleteOrHideItem(id: string): boolean {
    const rec = this.editableItems.get(id);
    if (!rec) return false;
    if (rec.isCustom) {
      this.root.remove(rec.group);
      rec.group.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      if (rec.colliderIdx >= 0 && this.colliders[rec.colliderIdx]) {
        this.colliders[rec.colliderIdx].enabled = false;
        this.collidersDirty = true;
      }
      this.editableItems.delete(id);
      const idx = this.editableOrder.indexOf(id);
      if (idx >= 0) this.editableOrder.splice(idx, 1);
      return true;
    }
    // Built-in items toggle hidden cleanly (can always be restored from item list or Reset!)
    this.setItemTransform(id, { visible: false });
    return true;
  }

  public setEditorFloorView(view: InteriorFloor | null): void {
    this.editorFloorView = view;
    this.applyEditorFloorVisibility();
  }

  private applyEditorFloorVisibility(): void {
    if (this.editorFloorView === null) {
      // Gameplay mode: respect cutaway flag & each item's own saved visibility
      this.ceil1Group.visible = !this.cutaway;
      this.ceil2Group.visible = !this.cutaway;
      for (const rec of this.editableItems.values()) {
        rec.group.visible = rec.transform.visible;
      }
      if (this.cutaway) {
        for (const w of this.cutawayWalls) w.visible = false;
      }
      return;
    }

    // Interior Editor mode: peel away ceilings & non-active floors for crystal-clear editing!
    if (this.editorFloorView === '1F') {
      this.ceil1Group.visible = false;
      this.ceil2Group.visible = false;
      for (const rec of this.editableItems.values()) {
        rec.group.visible = rec.transform.visible && rec.floor !== '2F';
      }
    } else if (this.editorFloorView === '2F') {
      this.ceil1Group.visible = false;
      this.ceil2Group.visible = false;
      for (const rec of this.editableItems.values()) {
        rec.group.visible = rec.transform.visible;
      }
    } else {
      // 'All' — show both floors cleanly without top roof ceiling blocking view
      this.ceil1Group.visible = false;
      this.ceil2Group.visible = false;
      for (const rec of this.editableItems.values()) {
        rec.group.visible = rec.transform.visible;
      }
    }
  }

  public exportLayout(): InteriorSavedLayout {
    const overrides: Record<string, InteriorTransform> = {};
    const customItems: CustomInteriorObject[] = [];
    for (const id of this.editableOrder) {
      const rec = this.editableItems.get(id);
      if (!rec || rec.isStairs) continue;
      if (rec.isCustom && rec.customKind) {
        customItems.push({
          id: rec.id,
          name: rec.name,
          kind: rec.customKind,
          floor: rec.floor,
          category: rec.category,
          transform: cloneTransform(rec.transform),
        });
      } else {
        const b = rec.baseTransform;
        const t = rec.transform;
        const changed =
          Math.abs(t.x - b.x) > 0.001 ||
          Math.abs(t.y - b.y) > 0.001 ||
          Math.abs(t.z - b.z) > 0.001 ||
          Math.abs(t.rotY - b.rotY) > 0.001 ||
          Math.abs(t.scaleX - b.scaleX) > 0.001 ||
          Math.abs(t.scaleY - b.scaleY) > 0.001 ||
          Math.abs(t.scaleZ - b.scaleZ) > 0.001 ||
          t.visible !== b.visible;
        if (changed) {
          overrides[id] = cloneTransform(t);
        }
      }
    }
    return {
      version: 1,
      overrides,
      stairs: cloneStairParams(this.stairParams),
      customItems,
    };
  }

  public applySavedLayout(layout: InteriorSavedLayout): void {
    // 1. Remove any existing custom items
    const existingCustom = Array.from(this.editableItems.values())
      .filter((r) => r.isCustom)
      .map((r) => r.id);
    for (const cid of existingCustom) {
      this.deleteOrHideItem(cid);
    }

    // 2. Reset all built-in items to base transform first
    for (const rec of this.editableItems.values()) {
      if (!rec.isCustom && !rec.isStairs) {
        this.setItemTransform(rec.id, cloneTransform(rec.baseTransform));
      }
    }

    // 3. Apply saved stairs
    this.setStairParams(layout.stairs ?? DEFAULT_STAIR_PARAMS);

    // 4. Apply built-in overrides
    if (layout.overrides) {
      for (const [id, t] of Object.entries(layout.overrides)) {
        if (this.editableItems.has(id)) {
          this.setItemTransform(id, t);
        }
      }
    }

    // 5. Recreate custom items
    if (Array.isArray(layout.customItems)) {
      for (const c of layout.customItems) {
        this.spawnCustomItem(c.kind, c.floor, c.transform.x, c.transform.z, c.id, c.name, c.transform);
      }
    }
    this.applyEditorFloorVisibility();
  }

  public resetAllToDefault(): void {
    this.applySavedLayout({
      version: 1,
      overrides: {},
      stairs: cloneStairParams(DEFAULT_STAIR_PARAMS),
      customItems: [],
    });
  }

  public getSpawnPos(): { x: number; y: number; z: number; yaw: number } {
    return { x: 7.1, y: Y_GENKAN, z: 1.05, yaw: Math.PI };
  }

  public getColliders(): ColliderBox[] {
    const out: ColliderBox[] = [];
    for (let i = 0; i < this.colliders.length; i++) {
      if (this.colliders[i].enabled) out.push(this.colliders[i].box);
    }
    return out;
  }

  public consumeCollidersDirty(): boolean {
    const d = this.collidersDirty;
    this.collidersDirty = false;
    return d;
  }

  public setQuality(quality: QualityPreset): void {
    if (this.quality === quality) return;
    this.quality = quality;
    this.applyShadowFlags();
  }

  private applyShadowFlags(): void {
    const shadowsOn = this.quality !== 'low';
    this.sunLight.castShadow = shadowsOn;
  }

  public setCutaway(enabled: boolean): void {
    this.cutaway = enabled;
    this.applyEditorFloorVisibility();
  }

  public isCutaway(): boolean {
    return this.cutaway;
  }

  public setNightMode(night: boolean): void {
    this.nightMode = night;
    this.scene.background = new THREE.Color(night ? '#1c2a42' : '#9ed0f5');
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.set(night ? '#1c2a42' : '#c8e4f7');
    }
    this.hemiLight.intensity = night ? 0.55 : 1.28;
    this.sunLight.intensity = night ? 0.25 : 1.12;
    this.fillLight.intensity = night ? 0.22 : 0.45;
    for (const m of this.lampGlowMats) {
      m.emissiveIntensity = night ? 1.55 : 0.7;
    }
  }

  public isNightMode(): boolean {
    return this.nightMode;
  }

  public findNearestInteractable(playerPos: THREE.Vector3): NobitaInteractable | null {
    let best: NobitaInteractable | null = null;
    let bestDist = Infinity;

    for (const item of this.customInteractables) {
      const hDist = Math.hypot(playerPos.x - item.worldPos.x, playerPos.z - item.worldPos.z);
      const vDist = Math.abs(playerPos.y + 0.8 - item.worldPos.y);
      if (hDist <= item.radius && vDist <= 1.8 && hDist < bestDist) {
        bestDist = hDist;
        best = item;
      }
    }

    for (const d of this.doors) {
      const hDist = Math.hypot(playerPos.x - d.center.x, playerPos.z - d.center.z);
      const vDist = Math.abs(playerPos.y + 0.8 - d.center.y);
      const reach = d.autoRadius === 0 ? 2.4 : 2.1;
      if (hDist <= reach && vDist <= 1.8 && hDist < bestDist) {
        bestDist = hDist;
        const isOpen = d.target > 0.5;
        best = {
          id: d.id,
          prompt: isOpen ? (d.promptClose ?? `Close ${d.label}`) : (d.promptOpen ?? `Open ${d.label}`),
          message: '',
          worldPos: d.center,
          radius: reach,
          action: 'custom',
          onTrigger: () => {
            d.target = d.target < 0.5 ? 1 : 0;
            return `${d.target > 0.5 ? 'Opened' : 'Closed'} ${d.label}.`;
          },
        };
      }
    }

    return best;
  }

  public update(dt: number, elapsed: number, focusPos: THREE.Vector3): void {
    const doorSpeed = 1 / 0.28;
    for (let i = 0; i < this.doors.length; i++) {
      const d = this.doors[i];
      if (d.autoRadius > 0) {
        const hDist = Math.hypot(focusPos.x - d.center.x, focusPos.z - d.center.z);
        const vDist = Math.abs(focusPos.y + 0.8 - d.center.y);
        if (hDist <= d.autoRadius && vDist <= 1.8) d.target = 1;
        else if (hDist > d.autoRadius + 1.3 && d.target === 1) d.target = 0;
      }
      if (Math.abs(d.current - d.target) > 0.001) {
        const step = doorSpeed * dt;
        d.current = d.current < d.target ? Math.min(d.target, d.current + step) : Math.max(d.target, d.current - step);
        const eased = d.current * d.current * (3 - 2 * d.current);
        const val = THREE.MathUtils.lerp(d.closedValue, d.openValue, eased);
        if (d.kind === 'swing') d.object.rotation.y = val;
        else if (d.kind === 'slideX') d.object.position.x = val;
        else d.object.position.z = val;

        if (d.colliderIdx !== undefined) {
          const shouldCollide = d.current < 0.45;
          if (this.colliders[d.colliderIdx].enabled !== shouldCollide) {
            this.colliders[d.colliderIdx].enabled = shouldCollide;
            this.collidersDirty = true;
          }
        }
      }
    }

    // Time Machine drawer & swirling portal
    if (this.timeMachineDrawer && this.timeMachinePortal) {
      const tmTarget = this.timeMachineOpen ? 1 : 0;
      if (Math.abs(this.timeMachineLerp - tmTarget) > 0.001) {
        this.timeMachineLerp = THREE.MathUtils.lerp(this.timeMachineLerp, tmTarget, Math.min(1, dt * 8));
        this.timeMachineDrawer.position.z = 0.04 + this.timeMachineLerp * 0.34;
        this.timeMachinePortal.visible = this.timeMachineLerp > 0.15;
      }
      if (this.timeMachinePortal.visible) this.timeMachinePortal.rotation.z = elapsed * 2.8;
    }

    // Subtle sleeping Doraemon breathing
    if (this.doraemonGroup) {
      this.doraemonGroup.scale.set(1, 1 + Math.sin(elapsed * 2.2) * 0.025, 1);
    }

    // Gentle cloud drift outside the windows
    for (let i = 0; i < this.skyClouds.length; i++) {
      this.skyClouds[i].position.x += dt * 0.18;
      if (this.skyClouds[i].position.x > 34) this.skyClouds[i].position.x = -34;
    }

    // Assign max 3 real PointLights to the 3 nearest rooms
    const ranked = this.roomLights
      .map((a) => ({ a, d2: a.pos.distanceToSquared(focusPos) }))
      .sort((p, q) => p.d2 - q.d2);

    for (let i = 0; i < this.pointLights.length; i++) {
      const pl = this.pointLights[i];
      if (i < ranked.length) {
        const anchor = ranked[i].a;
        pl.position.copy(anchor.pos);
        pl.color.setHex(anchor.color);
        pl.distance = anchor.distance;
        pl.intensity = this.nightMode ? anchor.nightIntensity : anchor.dayIntensity;
      } else {
        pl.intensity = 0;
      }
    }
  }

  public getInteriorPreviewPose(preset: 'ref3' | 'ref4' | 'ref5' | 'ref6' | 'ref7'): NobitaPreviewPose {
    switch (preset) {
      case 'ref3':
        return {
          id: 'ref3',
          label: 'REF3 · Cutaway Dollhouse',
          position: new THREE.Vector3(-8.5, 13.5, -7.5),
          lookAt: new THREE.Vector3(5.2, 2.2, 5.4),
          fov: 40,
          isInterior: true,
          requiresCutaway: true,
        };
      case 'ref4':
        return {
          id: 'ref4',
          label: "REF4 · Nobita's Room (Desk & Window)",
          position: new THREE.Vector3(2.8, Y_2F + 1.45, 6.9),
          lookAt: new THREE.Vector3(2.6, Y_2F + 1.25, 2.2),
          fov: 56,
          isInterior: true,
          requiresCutaway: false,
        };
      case 'ref5':
        return {
          id: 'ref5',
          label: "REF5 · Nobita's Room (Oshiire & Bookshelf)",
          position: new THREE.Vector3(2.4, Y_2F + 1.45, 3.3),
          lookAt: new THREE.Vector3(2.8, Y_2F + 1.15, 6.8),
          fov: 56,
          isInterior: true,
          requiresCutaway: false,
        };
      case 'ref6':
        return {
          id: 'ref6',
          label: 'REF6 · 1F Tatami Living & Engawa',
          position: new THREE.Vector3(4.2, Y_1F + 1.4, 4.4),
          lookAt: new THREE.Vector3(1.4, Y_1F + 0.9, 6.1),
          fov: 56,
          isInterior: true,
          requiresCutaway: false,
        };
      case 'ref7':
        return {
          id: 'ref7',
          label: 'REF7 · 1F Western Parlor & Kitchen',
          position: new THREE.Vector3(4.3, Y_1F + 1.4, 3.1),
          lookAt: new THREE.Vector3(1.8, Y_1F + 0.9, 1.4),
          fov: 56,
          isInterior: true,
          requiresCutaway: false,
        };
    }
  }

  public dispose(): void {
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
    this.clearGlassMat.dispose();
    this.frostedGlassMat.dispose();
    this.tex.dispose();
  }
}
