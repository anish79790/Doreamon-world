import * as THREE from 'three';
import {
  LANDMARK_LABELS,
  LANDMARKS,
  PALETTE,
  REFERENCE_CAMERA,
} from './config';
import { MaterialLibrary } from './materials';
import { buildTsukimidaiWorld } from './world';
import { SpatialHashGrid, isInShallowRiverWade } from './collision';
import {
  EditorSnapshot,
  MinimapLiveData,
} from './editor/types';
import { loadSavedLayout } from './editor/defaultLayout';
import { MapEditorController, MarqueeRect } from './editor/editorController';
import { soundFx } from './editor/sound';
import { NobitaViewPreset } from './nobitaHouse/nobitaHouseSystem';
import { NobitaInteriorScene } from './nobitaHouse/nobitaInteriorScene';
import { InteriorEditorSnapshot } from './nobitaHouse/interiorEditorTypes';
import { InteriorEditorController } from './nobitaHouse/interiorEditorController';

export type CameraMode = 'firstPerson' | 'thirdPerson' | 'freeFly' | 'referenceIso' | 'nobitaPreview';
export type QualityPreset = 'low' | 'medium' | 'high';
export type AppPhase = 'startMenu' | 'playing' | 'paused' | 'editing' | 'editingInterior';

export interface ControllerSettings {
  quality: QualityPreset;
  sensitivity: number; // 0.2 .. 2.5 (default 1.0)
  fov: number; // 60 .. 95 (default 75)
  masterVolume: number; // 0 .. 1 (default 0.7)
  invertY: boolean;
  joystickSize: number; // 96 .. 156 px (default 120)
  headBob: boolean;
  haptics: boolean;
}

export const DEFAULT_SETTINGS: ControllerSettings = {
  quality: 'high',
  sensitivity: 1.0,
  fov: 75,
  masterVolume: 0.7,
  invertY: false,
  joystickSize: 120,
  headBob: true,
  haptics: true,
};

export interface ProjectedLabel {
  id: string;
  keyNum: number;
  name: string;
  jpName: string;
  color: string;
  x: number;
  y: number;
  visible: boolean;
}

export interface HudSnapshot {
  appPhase: AppPhase;
  playTestingFromEditor: boolean;
  cameraMode: CameraMode;
  playerX: number;
  playerY: number;
  playerZ: number;
  playerYaw: number;
  compassDeg: number; // 0 = North (-Z), 90 = East (+X), 180 = South (+Z), 270 = West (-X)
  speed: number;
  isSprinting: boolean;
  isWading: boolean;
  pointerLocked: boolean;
  showLabels: boolean;
  showMinimap: boolean;
  showRefOverlay: boolean;
  nearestLandmark: string;
  interactPrompt: string | null;
  interactToast: string | null;
  nobitaCutaway: boolean;
  nobitaNight: boolean;
  nobitaPreview: NobitaViewPreset | null;
  insideNobitaHouse: boolean;
  labels: ProjectedLabel[];
}

interface InteractableSpot {
  id: string;
  x: number;
  z: number;
  radius: number;
  prompt: string;
  message: string;
}

const INTERACTABLES: InteractableSpot[] = [
  {
    id: 'empty_pipes',
    x: -3.8,
    z: -3.2,
    radius: 4.0,
    prompt: 'Inspect Concrete Pipes',
    message: 'The three Empty Lot pipes! Careful — Gian might hold a recital here soon.',
  },
  {
    id: 'kaminari_window',
    x: 9.0,
    z: -0.3,
    radius: 3.6,
    prompt: "Check Kaminari's Window",
    message: "Kaminari-san's prized window is intact... better not play baseball nearby!",
  },
  {
    id: 'goda_store',
    x: 29.8,
    z: 31.2,
    radius: 4.4,
    prompt: 'Browse Goda Store',
    message: 'Fresh produce crates outside Goda Store! Gian is supposed to be watching the shop.',
  },
  {
    id: 'suneo_pond',
    x: 62.3,
    z: 18.0,
    radius: 5.0,
    prompt: 'Watch Koi Pond',
    message: "Suneo's fancy garden koi are swimming lazily around the stone lanterns.",
  },
  {
    id: 'shizuka_garden',
    x: -0.5,
    z: -15.5,
    radius: 4.0,
    prompt: "Admire Shizuka's Flowers",
    message: "Shizuka's roses and cherry blossoms smell wonderful in the morning breeze.",
  },
  {
    id: 'urayama_shrine',
    x: -5.4,
    z: -41.0,
    radius: 5.0,
    prompt: 'Pray at Urayama Shrine',
    message: 'You clap twice at Urayama Shrine — Tsukimidai stretches out far below!',
  },
  {
    id: 'school_gate',
    x: 49.5,
    z: -14.5,
    radius: 4.2,
    prompt: 'Check School Gate',
    message: "Tsukimidai Elementary School — clock tower says 8:20, don't be late!",
  },
  {
    id: 'vending_goda',
    x: 35.2,
    z: 31.2,
    radius: 3.0,
    prompt: 'Use Vending Machine',
    message: 'Clunk! You grab a chilled melon soda from the red vending machine.',
  },
  {
    id: 'station',
    x: -31.5,
    z: -28.0,
    radius: 4.6,
    prompt: 'Check Train Schedule',
    message: 'Tsukimidai Station — Local Tokyo commuter trains arrive every few seconds.',
  },
];

// Physics & Camera constants (exact unchanged spec)
const CAPSULE_RADIUS = 0.35;
const CAPSULE_HEIGHT = 1.3;
const STEP_UP_HEIGHT = 0.3;
const FP_EYE_HEIGHT = 1.45;
const FP_BOB_AMP = 0.03;

const WALK_SPEED = 3.0;
const SPRINT_SPEED = 6.2;
const ACCEL = 28.0;
const DECEL = 36.0;
const AIR_CONTROL = 0.4;
const GRAVITY = 22.0;
const JUMP_SPEED = 6.5;
const SPRINT_FOV_KICK = 6.0;

const TP_DESIRED_DIST = 4.5;
const TP_SHOULDER_OFFSET = 0.6;
const TP_TARGET_HEIGHT = 1.35;

const FP_PITCH_LIMIT = THREE.MathUtils.degToRad(80);
const TP_PITCH_MIN = THREE.MathUtils.degToRad(-62);
const TP_PITCH_MAX = THREE.MathUtils.degToRad(32);

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    const isSoft = /SwiftShader|llvmpipe|Software|ANGLE.*Direct3D.*WARP/i.test(rendererStr);
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return isSoft;
  } catch {
    return false;
  }
}

function buildCartoonCharacter(mats: MaterialLibrary): {
  root: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  leftArm: THREE.Mesh;
  rightArm: THREE.Mesh;
} {
  const root = new THREE.Group();

  const skinMat = mats.toon('#ffd8b5', 'charSkin');
  const hairMat = mats.toon('#262220', 'charHair');
  const shirtMat = mats.toon('#f2c844', 'charShirt');
  const collarMat = mats.toon('#ffffff', 'charCollar');
  const shortsMat = mats.toon('#3b5578', 'charShorts');
  const shoeMat = mats.toon('#5d94d4', 'charShoe');

  const addOutlined = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number
  ) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    const out = new THREE.Mesh(geo, mats.outlineMaterial);
    out.scale.setScalar(1.06);
    mesh.add(out);
    parent.add(mesh);
    return mesh;
  };

  const legGeo = new THREE.BoxGeometry(0.14, 0.42, 0.16);
  const leftLeg = addOutlined(legGeo, skinMat, root, -0.11, 0.24, 0);
  const rightLeg = addOutlined(legGeo, skinMat, root, 0.11, 0.24, 0);

  const shoeGeo = new THREE.BoxGeometry(0.16, 0.12, 0.24);
  const shoeL = new THREE.Mesh(shoeGeo, shoeMat);
  shoeL.position.set(0, -0.18, 0.04);
  leftLeg.add(shoeL);
  const shoeR = new THREE.Mesh(shoeGeo, shoeMat);
  shoeR.position.set(0, -0.18, 0.04);
  rightLeg.add(shoeR);

  addOutlined(new THREE.BoxGeometry(0.38, 0.22, 0.24), shortsMat, root, 0, 0.5, 0);
  addOutlined(new THREE.BoxGeometry(0.4, 0.36, 0.25), shirtMat, root, 0, 0.76, 0);
  addOutlined(new THREE.BoxGeometry(0.28, 0.07, 0.26), collarMat, root, 0, 0.94, 0);

  const armGeo = new THREE.BoxGeometry(0.11, 0.34, 0.12);
  const leftArm = addOutlined(armGeo, shirtMat, root, -0.26, 0.76, 0);
  const rightArm = addOutlined(armGeo, shirtMat, root, 0.26, 0.76, 0);

  const head = addOutlined(new THREE.SphereGeometry(0.22, 14, 12), skinMat, root, 0, 1.14, 0);
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.228, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  );
  hair.position.set(0, 0.02, -0.02);
  head.add(hair);

  const eyeGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.03, 10);
  eyeGeo.rotateX(Math.PI / 2);
  const eyeMat = mats.toon('#ffffff', 'charEye');
  const pupilMat = mats.toon('#222222', 'charPupil');
  for (const sx of [-0.075, 0.075]) {
    const e = new THREE.Mesh(eyeGeo, eyeMat);
    e.position.set(sx, 0, 0.205);
    head.add(e);
    const p = new THREE.Mesh(new THREE.SphereGeometry(0.024, 6, 6), pupilMat);
    p.position.set(sx, 0, 0.222);
    head.add(p);
  }

  return { root, leftLeg, rightLeg, leftArm, rightArm };
}

export class TsukimidaiEngine {
  private readonly container: HTMLElement;
  private readonly onHudUpdate: (snap: HudSnapshot) => void;
  private readonly onEditorUpdate: (snap: EditorSnapshot) => void;
  private readonly onInteriorEditorUpdate?: (snap: InteriorEditorSnapshot) => void;
  private readonly onMarqueeUpdate: (rect: MarqueeRect | null) => void;
  private readonly onMinimapUpdate: (data: MinimapLiveData) => void;
  private readonly isSoftwareGl: boolean;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly perspCam: THREE.PerspectiveCamera;
  private readonly orthoCam: THREE.OrthographicCamera;
  private readonly mats: MaterialLibrary;
  private readonly world: ReturnType<typeof buildTsukimidaiWorld>;
  private grid: SpatialHashGrid;
  private readonly character: ReturnType<typeof buildCartoonCharacter>;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sunLight: THREE.DirectionalLight;
  public readonly editor: MapEditorController;
  public readonly interiorEditor: InteriorEditorController;

  // App Phase & Pause state
  private appPhase: AppPhase = 'startMenu';
  private playTestingFromEditor = false;
  private externalPaused = false; // e.g., portrait rotate-phone overlay
  private orbitAngle = 0.65;

  // Settings & Mode state
  private settings: ControllerSettings = { ...DEFAULT_SETTINGS };
  private cameraMode: CameraMode = 'firstPerson';
  private lastPlayMode: 'firstPerson' | 'thirdPerson' = 'firstPerson';
  private showLabels = false;
  private showMinimap = true;
  private showRefOverlay = false;
  private nobitaPreview: NobitaViewPreset | null = null;
  private previewSpawnedTempInterior = false;
  private activeInterior: NobitaInteriorScene | null = null;
  private interiorGrid: SpatialHashGrid | null = null;
  private loopRunning = false;
  private disposed = false;
  private rafId = 0;
  private lastTime = performance.now();
  private elapsed = 0;
  private hudTimer = 0;

  // Velocity-based character physics state
  private playerPos = new THREE.Vector3(21.8, 0, -1.5);
  private velX = 0;
  private velY = 0;
  private velZ = 0;
  private playerYaw = Math.PI * 0.15;
  private grounded = true;
  private walkCycle = 0;
  private bobPhase = 0;
  private bobBlend = 0;
  private isSprinting = false;
  private isWading = false;

  // Unified look orientation
  private lookYaw = -Math.PI * 0.55;
  private lookPitch = -0.04;
  private touchYawVel = 0;
  private touchPitchVel = 0;

  // Third-person smooth camera state
  private tpCurrentDist = TP_DESIRED_DIST;
  private currentFov = DEFAULT_SETTINGS.fov;

  // Free fly state
  private flyPos = new THREE.Vector3(-25, 22, 26);

  // Reference Isometric pan/zoom state
  private isoTarget = new THREE.Vector3(...REFERENCE_CAMERA.lookAt);
  private isoFrustum = REFERENCE_CAMERA.frustumSize;

  // Desktop input + Pointer Lock state
  private readonly keys = new Set<string>();
  private pointerLocked = false;
  private mouseDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;

  // Mobile dynamic joystick input
  private joyX = 0;
  private joyY = 0;
  private joyAutoSprint = false;

  // Interact feedback toast
  private interactToast: string | null = null;
  private interactToastTimer = 0;

  // Reusable scratch vectors
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpWishDir = new THREE.Vector3();
  private readonly tmpPivot = new THREE.Vector3();
  private readonly tmpShoulder = new THREE.Vector3();
  private readonly tmpRayDir = new THREE.Vector3();
  private readonly tmpCamDesired = new THREE.Vector3();
  private readonly tmpLookTarget = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();

  private pendingSync: WebGLSync | null = null;

  constructor(
    container: HTMLElement,
    callbacks: {
      onHudUpdate: (snap: HudSnapshot) => void;
      onEditorUpdate: (snap: EditorSnapshot) => void;
      onInteriorEditorUpdate?: (snap: InteriorEditorSnapshot) => void;
      onMarqueeUpdate: (rect: MarqueeRect | null) => void;
      onMinimapUpdate: (data: MinimapLiveData) => void;
    },
    initialSettings?: Partial<ControllerSettings>
  ) {
    this.container = container;
    this.onHudUpdate = callbacks.onHudUpdate;
    this.onEditorUpdate = callbacks.onEditorUpdate;
    this.onInteriorEditorUpdate = callbacks.onInteriorEditorUpdate;
    this.onMarqueeUpdate = callbacks.onMarqueeUpdate;
    this.onMinimapUpdate = callbacks.onMinimapUpdate;
    if (initialSettings) {
      this.settings = { ...DEFAULT_SETTINGS, ...initialSettings };
      this.currentFov = this.settings.fov;
    }
    soundFx.setVolume(this.settings.masterVolume);
    this.isSoftwareGl = detectSoftwareWebGL();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    // Scene + warm vertical morning haze fog (unchanged)
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(PALETTE.skyBottom);
    this.scene.fog = new THREE.Fog(PALETTE.fog, 140, 360);

    this.perspCam = new THREE.PerspectiveCamera(this.settings.fov, width / height, 0.05, 560);
    const aspect = width / height;
    this.orthoCam = new THREE.OrthographicCamera(
      (-this.isoFrustum * aspect) / 2,
      (this.isoFrustum * aspect) / 2,
      this.isoFrustum / 2,
      -this.isoFrustum / 2,
      -260,
      680
    );
    this.updateOrthoCamera();

    // Lighting (exact unchanged visuals)
    this.hemiLight = new THREE.HemisphereLight(0xdaf0ff, 0xe8dcc8, 1.08);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(PALETTE.sun, 1.92);
    this.sunLight.position.set(84, 102, -52);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 310;
    const d = 112;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Apply user-selected Quality Preset (never auto-downgraded!)
    this.applyQualityPreset(this.settings.quality);

    // Materials, Unified Registry World (loads saved layout from localStorage if present)
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.mats = new MaterialLibrary(maxAniso);
    const savedLayout = loadSavedLayout();
    this.world = buildTsukimidaiWorld(this.mats, savedLayout ?? undefined, this.settings.quality);
    this.scene.add(this.world.root);
    this.grid = new SpatialHashGrid(this.world.getAllColliders(), 6.0);

    // Character mesh
    this.character = buildCartoonCharacter(this.mats);
    this.character.root.position.copy(this.playerPos);
    this.character.root.rotation.y = this.playerYaw;
    this.character.root.visible = false;
    this.scene.add(this.character.root);

    // Map Editor Controller
    this.editor = new MapEditorController({
      scene: this.scene,
      perspCam: this.perspCam,
      orthoCam: this.orthoCam,
      domElement: this.renderer.domElement,
      world: this.world,
      onCollidersChanged: () => {
        this.grid = new SpatialHashGrid(this.world.getAllColliders(), 6.0);
        this.onMinimapUpdate(this.world.getMinimapData());
      },
      onSnapshot: this.onEditorUpdate,
      onMarquee: this.onMarqueeUpdate,
    });

    // Interior Editor Controller (Nobita's House 1F + 2F + Parametric Stairs)
    this.interiorEditor = new InteriorEditorController({
      domElement: this.renderer.domElement,
      onSnapshot: (snap) => {
        this.onInteriorEditorUpdate?.(snap);
      },
    });

    this.onMinimapUpdate(this.world.getMinimapData());
    this.onEditorUpdate(this.editor.getSnapshot());
    this.onInteriorEditorUpdate?.(this.interiorEditor.getSnapshot());
    this.bindEvents();
    this.emitHud();
    // Do NOT run the 3D render loop on the static Start Menu -> 0% GPU/CPU heat!
  }

  private startRenderLoop(): void {
    if (this.loopRunning || this.disposed) return;
    this.loopRunning = true;
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private stopRenderLoop(): void {
    if (!this.loopRunning) return;
    this.loopRunning = false;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  /**
   * Applies explicit user-chosen quality preset (Low / Medium / High).
   * High matches the original snapshot 1:1. Never auto-adjusted.
   */
  private applyQualityPreset(quality: QualityPreset): void {
    const dpr = window.devicePixelRatio || 1;
    if (quality === 'high') {
      this.renderer.setPixelRatio(Math.min(dpr, this.isSoftwareGl ? 1 : 2));
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.sunLight.castShadow = !this.isSoftwareGl;
      this.sunLight.shadow.mapSize.set(2048, 2048);
      this.perspCam.far = 560;
      this.scene.fog = new THREE.Fog(PALETTE.fog, 140, 360);
    } else if (quality === 'medium') {
      this.renderer.setPixelRatio(Math.min(dpr, this.isSoftwareGl ? 1 : 1.5));
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.sunLight.castShadow = !this.isSoftwareGl;
      this.sunLight.shadow.mapSize.set(1024, 1024);
      this.perspCam.far = 380;
      this.scene.fog = new THREE.Fog(PALETTE.fog, 115, 290);
    } else {
      this.renderer.setPixelRatio(1);
      this.renderer.shadowMap.enabled = false;
      this.sunLight.castShadow = false;
      this.perspCam.far = 260;
      this.scene.fog = new THREE.Fog(PALETTE.fog, 90, 220);
    }
    if (this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }
    this.perspCam.updateProjectionMatrix();
    if (this.world) {
      this.world.setQuality(quality);
    }
    if (this.activeInterior) {
      this.activeInterior.setQuality(quality);
    }
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
  }

  // ==========================================================================
  // APP PHASE CONTROLS (START MENU, PAUSE, RESUME, EDIT MODE, PLAY-TEST)
  // ==========================================================================
  public startGame(): void {
    soundFx.playClick();
    if (this.editor.isActive()) this.editor.exit();
    if (this.interiorEditor.isActive()) this.interiorEditor.exit();
    this.appPhase = 'playing';
    this.playTestingFromEditor = false;
    this.keys.clear();
    this.joyX = 0;
    this.joyY = 0;
    this.joyAutoSprint = false;
    this.character.root.visible = this.cameraMode !== 'firstPerson';
    this.startRenderLoop();
    this.emitHud();
  }

  public pauseGame(): void {
    if (this.appPhase !== 'playing') return;
    soundFx.playClick();
    this.releasePointerLock();
    this.keys.clear();
    this.joyX = 0;
    this.joyY = 0;
    this.joyAutoSprint = false;
    this.appPhase = 'paused';
    this.emitHud();
  }

  public resumeGame(): void {
    if (this.appPhase !== 'paused') return;
    soundFx.playClick();
    this.appPhase = 'playing';
    this.lastTime = performance.now();
    this.startRenderLoop();
    this.emitHud();
  }

  public backToMainMenu(): void {
    soundFx.playClick();
    this.releasePointerLock();
    if (this.editor.isActive()) this.editor.exit();
    if (this.interiorEditor.isActive()) this.interiorEditor.exit();
    if (this.activeInterior) this.exitNobitaHouse(true);
    this.keys.clear();
    this.joyX = 0;
    this.joyY = 0;
    this.playTestingFromEditor = false;
    this.appPhase = 'startMenu';
    this.character.root.visible = false;
    this.stopRenderLoop();
    this.emitHud();
  }

  public enterEditMode(): void {
    if (this.activeInterior && !this.previewSpawnedTempInterior) {
      this.enterInteriorEditMode();
      return;
    }
    soundFx.playClick();
    this.releasePointerLock();
    if (this.activeInterior) this.exitNobitaHouse(true);
    this.keys.clear();
    this.joyX = 0;
    this.joyY = 0;
    this.playTestingFromEditor = false;
    this.appPhase = 'editing';
    this.character.root.visible = false;
    this.editor.enter(this.playerPos.x, this.playerPos.z);
    this.startRenderLoop();
    this.emitHud();
  }

  public enterInteriorEditMode(): void {
    soundFx.playClick();
    this.releasePointerLock();
    if (!this.activeInterior || this.previewSpawnedTempInterior) {
      this.enterNobitaHouse();
    }
    if (!this.activeInterior) return;
    this.nobitaPreview = null;
    this.keys.clear();
    this.joyX = 0;
    this.joyY = 0;
    this.joyAutoSprint = false;
    this.appPhase = 'editingInterior';
    this.character.root.visible = false;
    const startFloor = this.playerPos.y >= 1.95 ? '2F' : '1F';
    this.interiorEditor.enter(this.activeInterior, startFloor);
    this.startRenderLoop();
    this.emitHud();
  }

  public exitInteriorEditMode(): void {
    soundFx.playPlace();
    if (this.interiorEditor.isActive()) {
      this.interiorEditor.exit();
    }
    if (this.activeInterior) {
      this.interiorGrid = new SpatialHashGrid(this.activeInterior.getColliders(), 4.0);
      this.playerPos.y = this.activeInterior.getFloorHeight(
        this.playerPos.x,
        this.playerPos.y,
        this.playerPos.z
      );
      this.velX = 0;
      this.velY = 0;
      this.velZ = 0;
      this.grounded = true;
    }
    this.appPhase = 'playing';
    this.lastTime = performance.now();
    this.character.root.visible = this.cameraMode !== 'firstPerson';
    this.startRenderLoop();
    this.emitHud();
  }

  public playTestHereFromEditor(): void {
    soundFx.playPlace();
    const pos = this.editor.getPlayHerePosition();
    this.editor.exit();
    this.appPhase = 'playing';
    this.playTestingFromEditor = true;
    this.teleportToPosition(pos.x, pos.z, pos.yaw);
    this.character.root.visible = this.cameraMode !== 'firstPerson';
    this.startRenderLoop();
    this.emitHud();
  }

  public returnToEditorFromPlayTest(): void {
    this.enterEditMode();
  }

  public setExternalPaused(paused: boolean): void {
    this.externalPaused = paused;
    if (paused) {
      this.releasePointerLock();
      this.keys.clear();
      this.joyX = 0;
      this.joyY = 0;
    } else {
      this.lastTime = performance.now();
    }
  }

  public getActiveCamera(): THREE.Camera {
    if (this.appPhase === 'editing') return this.editor.getActiveCamera();
    if (this.appPhase === 'editingInterior') return this.interiorEditor.getActiveCamera();
    if (this.appPhase === 'startMenu') return this.perspCam;
    return this.cameraMode === 'referenceIso' ? this.orthoCam : this.perspCam;
  }

  private triggerHaptic(ms = 12): void {
    if (this.settings.haptics && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(ms);
      } catch {
        // Ignore on unsupported browsers
      }
    }
  }

  public updateSettings(partial: Partial<ControllerSettings>): void {
    const prevQuality = this.settings.quality;
    this.settings = { ...this.settings, ...partial };
    soundFx.setVolume(this.settings.masterVolume);
    if (partial.quality && partial.quality !== prevQuality) {
      this.applyQualityPreset(partial.quality);
    }
    this.emitHud();
  }

  public requestPointerLock(): void {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    if (this.cameraMode === 'referenceIso') return;
    try {
      const el = this.renderer.domElement;
      if (document.pointerLockElement !== el && typeof el.requestPointerLock === 'function') {
        const res = el.requestPointerLock() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      }
    } catch {
      // Fallback drag-look
    }
  }

  public releasePointerLock(): void {
    try {
      if (document.pointerLockElement && typeof document.exitPointerLock === 'function') {
        document.exitPointerLock();
      }
    } catch {
      // Ignore
    }
  }

  private updateOrthoCamera(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const aspect = w / h;
    this.orthoCam.left = (-this.isoFrustum * aspect) / 2;
    this.orthoCam.right = (this.isoFrustum * aspect) / 2;
    this.orthoCam.top = this.isoFrustum / 2;
    this.orthoCam.bottom = -this.isoFrustum / 2;
    this.orthoCam.updateProjectionMatrix();

    this.orthoCam.position.set(
      this.isoTarget.x + (REFERENCE_CAMERA.position[0] - REFERENCE_CAMERA.lookAt[0]),
      this.isoTarget.y + (REFERENCE_CAMERA.position[1] - REFERENCE_CAMERA.lookAt[1]),
      this.isoTarget.z + (REFERENCE_CAMERA.position[2] - REFERENCE_CAMERA.lookAt[2])
    );
    this.orthoCam.lookAt(this.isoTarget);
  }

  public setCameraMode(mode: CameraMode): void {
    if (this.cameraMode === mode) return;
    if (mode === 'firstPerson' || mode === 'thirdPerson') {
      this.lastPlayMode = mode;
    }
    if (mode === 'freeFly') {
      this.flyPos.copy(this.perspCam.position);
    } else if (mode === 'referenceIso') {
      this.releasePointerLock();
      this.isoTarget.set(...REFERENCE_CAMERA.lookAt);
      this.isoFrustum = REFERENCE_CAMERA.frustumSize;
      this.updateOrthoCamera();
    }

    if (mode !== 'nobitaPreview') {
      if (this.previewSpawnedTempInterior && this.activeInterior) {
        this.activeInterior.dispose();
        this.activeInterior = null;
        this.interiorGrid = null;
      }
      this.previewSpawnedTempInterior = false;
      this.nobitaPreview = null;
    }

    this.cameraMode = mode;
    this.character.root.visible =
      this.appPhase === 'playing' && mode !== 'firstPerson' && mode !== 'nobitaPreview';

    if (mode === 'thirdPerson') {
      this.lookPitch = THREE.MathUtils.clamp(this.lookPitch, TP_PITCH_MIN, TP_PITCH_MAX);
      this.tpCurrentDist = TP_DESIRED_DIST;
    } else if (mode === 'firstPerson') {
      this.lookPitch = THREE.MathUtils.clamp(this.lookPitch, -FP_PITCH_LIMIT, FP_PITCH_LIMIT);
    }

    this.triggerHaptic(10);
    this.emitHud();
  }

  // ==========================================================================
  // GTA-STYLE ISOLATED NOBITA HOUSE INTERIOR ENTER / EXIT
  // ==========================================================================
  public enterNobitaHouse(): void {
    if (this.activeInterior && !this.previewSpawnedTempInterior) return;
    if (this.activeInterior && this.previewSpawnedTempInterior) {
      this.activeInterior.dispose();
      this.activeInterior = null;
      this.previewSpawnedTempInterior = false;
    }
    const nh = this.world.getNobitaHouse();
    const night = nh ? nh.isNightMode() : false;
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.activeInterior = new NobitaInteriorScene(this.settings.quality, maxAniso, night);
    this.interiorGrid = new SpatialHashGrid(this.activeInterior.getColliders(), 4.0);

    // Move player character into isolated interior scene (outdoor scene stops rendering completely!)
    this.scene.remove(this.character.root);
    this.activeInterior.scene.add(this.character.root);

    const sp = this.activeInterior.getSpawnPos();
    this.playerPos.set(sp.x, sp.y, sp.z);
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.grounded = true;
    this.playerYaw = sp.yaw;
    this.lookYaw = Math.PI; // looking straight into the house (+Z)
    this.lookPitch = -0.02;
    this.character.root.position.copy(this.playerPos);
    this.character.root.rotation.y = this.playerYaw;
    this.nobitaPreview = null;
    if (this.cameraMode !== 'firstPerson' && this.cameraMode !== 'thirdPerson') {
      this.cameraMode = this.lastPlayMode;
    }
    this.character.root.visible = this.cameraMode !== 'firstPerson';
    this.interactToast = "Entered Nobita's House! Walk upstairs for Nobita's Room & Doraemon.";
    this.interactToastTimer = 3.2;
    soundFx.playInteract();
    this.emitHud();
  }

  public exitNobitaHouse(silent = false): void {
    if (!this.activeInterior) return;
    this.activeInterior.scene.remove(this.character.root);
    this.scene.add(this.character.root);
    // Immediately free all interior GPU memory!
    this.activeInterior.dispose();
    this.activeInterior = null;
    this.interiorGrid = null;
    this.previewSpawnedTempInterior = false;
    this.nobitaPreview = null;

    const nh = this.world.getNobitaHouse();
    const out = nh ? nh.getSpawnOutsideDoorPos() : { x: 26.2, z: 3.8, yaw: -Math.PI / 2 };
    this.playerPos.set(out.x, this.world.getGroundHeight(out.x, out.z), out.z);
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.grounded = true;
    this.playerYaw = out.yaw;
    this.lookYaw = out.yaw + Math.PI;
    this.lookPitch = -0.04;
    this.character.root.position.copy(this.playerPos);
    this.character.root.rotation.y = this.playerYaw;
    if (this.cameraMode === 'nobitaPreview') {
      this.cameraMode = this.lastPlayMode;
    }
    this.character.root.visible = this.appPhase === 'playing' && this.cameraMode !== 'firstPerson';
    if (!silent) {
      this.interactToast = 'Stepped back outside into Tsukimidai.';
      this.interactToastTimer = 2.5;
      soundFx.playInteract();
    }
    this.emitHud();
  }

  public toggleNobitaCutaway(): void {
    if (!this.activeInterior) {
      this.setNobitaPreview('ref3');
      return;
    }
    const next = !this.activeInterior.isCutaway();
    this.activeInterior.setCutaway(next);
    this.interactToast = next
      ? "Nobita's House Cutaway View ON (Press C to restore walls & ceilings)"
      : "Nobita's House Cutaway View OFF";
    this.interactToastTimer = 2.4;
    this.emitHud();
  }

  public toggleNobitaNight(): void {
    const nh = this.world.getNobitaHouse();
    const next = nh ? !nh.isNightMode() : !(this.activeInterior?.isNightMode() ?? false);
    nh?.setNightMode(next);
    this.activeInterior?.setNightMode(next);
    this.interactToast = next ? 'House Night Lighting ON (Warm indoor glow)' : 'House Daylight Lighting ON';
    this.interactToastTimer = 2.4;
    this.emitHud();
  }

  public setNobitaPreview(preset: NobitaViewPreset | null): void {
    if (!preset) {
      this.exitNobitaPreview();
      return;
    }
    this.releasePointerLock();
    const isExt = preset === 'ref1' || preset === 'ref2';

    if (isExt) {
      const nh = this.world.getNobitaHouse();
      if (!nh) return;
      const pose = nh.getExteriorPreviewPose(preset);
      this.nobitaPreview = preset;
      this.cameraMode = 'nobitaPreview';
      this.character.root.visible = false;
      this.perspCam.fov = pose.fov;
      this.perspCam.updateProjectionMatrix();
      this.perspCam.position.copy(pose.position);
      this.perspCam.lookAt(pose.lookAt);
      this.interactToast = `${pose.label} — Press Esc or Exit Preview to resume`;
      this.interactToastTimer = 3.2;
      this.emitHud();
      return;
    }

    // Interior REF3-REF7 preview: spin up isolated interior if not already inside
    if (!this.activeInterior) {
      const nh = this.world.getNobitaHouse();
      const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
      this.activeInterior = new NobitaInteriorScene(
        this.settings.quality,
        maxAniso,
        nh ? nh.isNightMode() : false
      );
      this.previewSpawnedTempInterior = true;
    }
    this.activeInterior.setCutaway(preset === 'ref3');
    const pose = this.activeInterior.getInteriorPreviewPose(preset);
    this.nobitaPreview = preset;
    this.cameraMode = 'nobitaPreview';
    this.character.root.visible = false;
    this.perspCam.fov = pose.fov;
    this.perspCam.updateProjectionMatrix();
    this.perspCam.position.copy(pose.position);
    this.perspCam.lookAt(pose.lookAt);
    this.interactToast = `${pose.label} — Press Esc or Exit Preview to resume`;
    this.interactToastTimer = 3.2;
    this.emitHud();
  }

  public exitNobitaPreview(): void {
    if (this.nobitaPreview === null && this.cameraMode !== 'nobitaPreview') return;
    if (this.activeInterior) {
      if (this.previewSpawnedTempInterior) {
        this.activeInterior.dispose();
        this.activeInterior = null;
        this.interiorGrid = null;
        this.previewSpawnedTempInterior = false;
      } else if (this.nobitaPreview === 'ref3') {
        this.activeInterior.setCutaway(false);
      }
    }
    this.nobitaPreview = null;
    this.perspCam.fov = this.settings.fov;
    this.perspCam.updateProjectionMatrix();
    this.setCameraMode(this.lastPlayMode);
  }

  public toggleFpTp(): void {
    if (this.cameraMode === 'firstPerson') {
      this.setCameraMode('thirdPerson');
    } else {
      this.setCameraMode('firstPerson');
    }
  }

  public toggleLabels(): void {
    this.showLabels = !this.showLabels;
    this.emitHud();
  }

  public toggleMinimap(): void {
    this.showMinimap = !this.showMinimap;
    this.emitHud();
  }

  public toggleRefOverlay(): void {
    this.showRefOverlay = !this.showRefOverlay;
    if (this.showRefOverlay && this.cameraMode !== 'referenceIso') {
      this.setCameraMode('referenceIso');
      return;
    }
    this.emitHud();
  }

  public teleportToKey(keyNum: number): void {
    const lm = LANDMARK_LABELS.find((l) => l.keyNum === keyNum);
    if (!lm) return;
    this.teleportToPosition(lm.teleportPos[0], lm.teleportPos[2], lm.teleportYaw);
  }

  public teleportToPosition(x: number, z: number, yaw = 0): void {
    if (this.activeInterior) {
      this.exitNobitaHouse(true);
    }
    const gy = this.world.getGroundHeight(x, z);
    this.playerPos.set(x, Math.max(gy, -0.9), z);
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.grounded = true;
    this.playerYaw = yaw;
    this.lookYaw = yaw + Math.PI;
    this.lookPitch = -0.05;
    this.character.root.position.copy(this.playerPos);
    this.character.root.rotation.y = this.playerYaw;
    if (this.cameraMode === 'referenceIso' || this.cameraMode === 'freeFly' || this.cameraMode === 'nobitaPreview') {
      this.setCameraMode(this.lastPlayMode);
    } else {
      this.emitHud();
    }
  }

  // Mobile PUBG Multi-Touch API
  public setJoystickInput(nx: number, ny: number, autoSprint: boolean): void {
    if (this.appPhase !== 'playing' || this.externalPaused) {
      this.joyX = 0;
      this.joyY = 0;
      this.joyAutoSprint = false;
      return;
    }
    this.joyX = nx;
    this.joyY = ny;
    this.joyAutoSprint = autoSprint;
  }

  public addTouchLookDelta(dxPx: number, dyPx: number): void {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    if (this.cameraMode === 'referenceIso') {
      const scale = this.isoFrustum / Math.max(400, this.container.clientHeight);
      this.isoTarget.x -= (dxPx * 0.68 - dyPx * 0.68) * scale;
      this.isoTarget.z -= (dxPx * 0.68 + dyPx * 0.68) * scale;
      this.isoTarget.x = THREE.MathUtils.clamp(this.isoTarget.x, -45, 55);
      this.isoTarget.z = THREE.MathUtils.clamp(this.isoTarget.z, -55, 55);
      this.updateOrthoCamera();
      return;
    }

    const sens = 0.0042 * this.settings.sensitivity;
    const ySign = this.settings.invertY ? 1 : -1;
    const dYaw = -dxPx * sens;
    const dPitch = dyPx * sens * ySign;

    this.applyLookDelta(dYaw * 0.68, dPitch * 0.68);
    this.touchYawVel = THREE.MathUtils.clamp(this.touchYawVel * 0.45 + dYaw * 16.0, -9.5, 9.5);
    this.touchPitchVel = THREE.MathUtils.clamp(this.touchPitchVel * 0.45 + dPitch * 16.0, -7.5, 7.5);
  }

  public handleDesktopDragDelta(dxPx: number, dyPx: number): void {
    if (this.appPhase !== 'playing' || this.externalPaused || this.pointerLocked) return;
    if (this.cameraMode === 'referenceIso') {
      const scale = this.isoFrustum / Math.max(400, this.container.clientHeight);
      this.isoTarget.x -= (dxPx * 0.68 - dyPx * 0.68) * scale;
      this.isoTarget.z -= (dxPx * 0.68 + dyPx * 0.68) * scale;
      this.isoTarget.x = THREE.MathUtils.clamp(this.isoTarget.x, -45, 55);
      this.isoTarget.z = THREE.MathUtils.clamp(this.isoTarget.z, -55, 55);
      this.updateOrthoCamera();
      return;
    }
    const sens = 0.003 * this.settings.sensitivity;
    const ySign = this.settings.invertY ? 1 : -1;
    this.applyLookDelta(-dxPx * sens, dyPx * sens * ySign);
  }

  public handleWheelDelta(deltaY: number): void {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    if (this.cameraMode === 'referenceIso') {
      this.isoFrustum = THREE.MathUtils.clamp(this.isoFrustum + deltaY * 0.06, 36, 155);
      this.updateOrthoCamera();
    }
  }

  private applyLookDelta(dYaw: number, dPitch: number): void {
    this.lookYaw += dYaw;
    if (this.lookYaw > Math.PI * 2) this.lookYaw -= Math.PI * 2;
    if (this.lookYaw < -Math.PI * 2) this.lookYaw += Math.PI * 2;

    if (this.cameraMode === 'thirdPerson') {
      this.lookPitch = THREE.MathUtils.clamp(this.lookPitch + dPitch, TP_PITCH_MIN, TP_PITCH_MAX);
    } else {
      this.lookPitch = THREE.MathUtils.clamp(this.lookPitch + dPitch, -FP_PITCH_LIMIT, FP_PITCH_LIMIT);
    }
  }

  public triggerJump(): void {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    if ((this.cameraMode === 'firstPerson' || this.cameraMode === 'thirdPerson') && this.grounded) {
      this.velY = JUMP_SPEED;
      this.grounded = false;
      soundFx.playJump();
      this.triggerHaptic(14);
    }
  }

  private findNearestInteractable(): {
    prompt: string;
    message: string;
    action?: 'enterHouse' | 'exitHouse' | 'custom';
    onTrigger?: () => string;
  } | null {
    // Inside isolated Nobita interior scene: only check interior interactables (Exit door, Time Machine, Doraemon, doors)
    if (this.activeInterior && !this.previewSpawnedTempInterior) {
      return this.activeInterior.findNearestInteractable(this.playerPos);
    }

    // Outdoors: check Nobita front door Enter trigger first
    const nh = this.world.getNobitaHouse();
    if (nh) {
      const houseSpot = nh.findNearestInteractable(this.playerPos);
      if (houseSpot) return houseSpot;
    }

    let best: InteractableSpot | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < INTERACTABLES.length; i++) {
      const sp = INTERACTABLES[i];
      const d = Math.hypot(this.playerPos.x - sp.x, this.playerPos.z - sp.z);
      if (d <= sp.radius && d < bestDist) {
        bestDist = d;
        best = sp;
      }
    }
    return best;
  }

  public triggerInteract(): void {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    const spot = this.findNearestInteractable();
    if (spot?.action === 'enterHouse') {
      this.enterNobitaHouse();
      return;
    }
    if (spot?.action === 'exitHouse') {
      this.exitNobitaHouse();
      return;
    }
    soundFx.playInteract();
    if (spot) {
      this.interactToast = spot.onTrigger ? spot.onTrigger() : spot.message;
      this.interactToastTimer = 4.2;
      this.triggerHaptic(18);
      this.emitHud();
    } else {
      this.interactToast = this.activeInterior
        ? "Inside Nobita's House — walk up to the desk, Doraemon, or front door to interact!"
        : `Exploring ${this.computeNearestLandmark()} — walk closer to landmarks to interact!`;
      this.interactToastTimer = 2.6;
      this.triggerHaptic(8);
      this.emitHud();
    }
  }

  private updateStartMenuOrbit(dt: number): void {
    this.orbitAngle += dt * 0.085;
    const cx = 14.0;
    const cz = -4.0;
    const radius = 58.0;
    const height = 28.0 + Math.sin(this.orbitAngle * 1.3) * 3.5;
    this.perspCam.position.set(
      cx + Math.cos(this.orbitAngle) * radius,
      height,
      cz + Math.sin(this.orbitAngle) * radius
    );
    this.perspCam.lookAt(cx, 3.0, cz);
    if (Math.abs(this.perspCam.fov - 55) > 0.1) {
      this.perspCam.fov = 55;
      this.perspCam.updateProjectionMatrix();
    }
  }

  private updatePlayerAndCamera(dt: number): void {
    if (Math.abs(this.touchYawVel) > 0.001 || Math.abs(this.touchPitchVel) > 0.001) {
      this.applyLookDelta(this.touchYawVel * dt, this.touchPitchVel * dt);
      const decay = Math.exp(-15.5 * dt);
      this.touchYawVel *= decay;
      this.touchPitchVel *= decay;
    }

    let inForward = 0;
    let inRight = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inForward += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inForward -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inRight += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inRight -= 1;

    inForward -= this.joyY;
    inRight += this.joyX;

    const rawMag = Math.hypot(inForward, inRight);
    const analogScale = Math.min(1.0, rawMag);

    const keySprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const wantSprint = (keySprint || this.joyAutoSprint) && rawMag > 0.15;

    this.tmpForward.set(-Math.sin(this.lookYaw), 0, -Math.cos(this.lookYaw));
    this.tmpRight.set(Math.cos(this.lookYaw), 0, -Math.sin(this.lookYaw));

    this.tmpWishDir.set(0, 0, 0);
    if (rawMag > 0.01) {
      this.tmpWishDir.addScaledVector(this.tmpForward, inForward / rawMag);
      this.tmpWishDir.addScaledVector(this.tmpRight, inRight / rawMag);
    }

    const inInterior = !!(this.activeInterior && !this.previewSpawnedTempInterior && this.interiorGrid);
    const activeGrid = inInterior ? this.interiorGrid! : this.grid;

    this.isWading = inInterior ? false : isInShallowRiverWade(this.playerPos.x, this.playerPos.z);
    const wadeMult = this.isWading ? 0.65 : 1.0;

    const maxSpeed = (wantSprint ? SPRINT_SPEED : WALK_SPEED) * analogScale * wadeMult;
    const targetVx = this.tmpWishDir.x * maxSpeed;
    const targetVz = this.tmpWishDir.z * maxSpeed;

    const controlMult = this.grounded ? 1.0 : AIR_CONTROL;
    const accelRate = (rawMag > 0.01 ? ACCEL : DECEL) * controlMult;

    const dvx = targetVx - this.velX;
    const dvz = targetVz - this.velZ;
    const dvMag = Math.hypot(dvx, dvz);
    const maxDeltaV = accelRate * dt;
    if (dvMag <= maxDeltaV || dvMag < 1e-5) {
      this.velX = targetVx;
      this.velZ = targetVz;
    } else {
      this.velX += (dvx / dvMag) * maxDeltaV;
      this.velZ += (dvz / dvMag) * maxDeltaV;
    }

    if (this.keys.has('Space') && this.grounded) {
      this.velY = JUMP_SPEED;
      this.grounded = false;
      soundFx.playJump();
    }

    const prevX = this.playerPos.x;
    const prevZ = this.playerPos.z;
    const nextX = prevX + this.velX * dt;
    const nextZ = prevZ + this.velZ * dt;

    // Inside interior: stepUp = 0 because analytical getFloorHeight handles stairs & genkan smoothly with ZERO jitter!
    const resolved = activeGrid.resolveCapsule(
      nextX,
      this.playerPos.y,
      nextZ,
      CAPSULE_RADIUS,
      CAPSULE_HEIGHT,
      inInterior ? 0.0 : STEP_UP_HEIGHT,
      prevX,
      prevZ,
      inInterior
    );

    if (dt > 0.0001) {
      const actualVx = (resolved.x - prevX) / dt;
      const actualVz = (resolved.z - prevZ) / dt;
      if (resolved.hitWall) {
        this.velX = actualVx;
        this.velZ = actualVz;
      }
    }
    this.playerPos.x = resolved.x;
    this.playerPos.z = resolved.z;

    if (inInterior && this.activeInterior) {
      const floorY = this.activeInterior.getFloorHeight(this.playerPos.x, this.playerPos.y, this.playerPos.z);
      if (this.grounded && this.velY <= 0) {
        // Silky-smooth floor & staircase ramp tracking (ZERO camera shaking / earthquake!)
        this.playerPos.y = floorY;
        this.velY = 0;
      } else {
        this.velY -= GRAVITY * dt;
        this.playerPos.y += this.velY * dt;
        if (this.playerPos.y <= floorY) {
          this.playerPos.y = floorY;
          this.velY = 0;
          this.grounded = true;
        }
      }
    } else {
      this.velY -= GRAVITY * dt;
      this.playerPos.y += this.velY * dt;

      const terrainY = this.world.getGroundHeight(this.playerPos.x, this.playerPos.z);
      const floorY = Math.max(terrainY, resolved.stepY);

      if (this.playerPos.y <= floorY + 0.01 && this.velY <= 0) {
        this.playerPos.y = floorY;
        this.velY = 0;
        this.grounded = true;
      } else if (this.playerPos.y > floorY + 0.14) {
        this.grounded = false;
      }
    }

    const horizSpeed = Math.hypot(this.velX, this.velZ);
    this.isSprinting = wantSprint && horizSpeed > 3.6;

    if (horizSpeed > 0.25) {
      const targetCharYaw = Math.atan2(this.velX, this.velZ);
      let diff = targetCharYaw - this.playerYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.playerYaw += diff * Math.min(1, dt * 14);

      this.walkCycle += dt * (horizSpeed * 2.35);
      const swing = Math.sin(this.walkCycle) * Math.min(0.68, horizSpeed * 0.12);
      this.character.leftLeg.rotation.x = swing;
      this.character.rightLeg.rotation.x = -swing;
      this.character.leftArm.rotation.x = -swing * 0.85;
      this.character.rightArm.rotation.x = swing * 0.85;
    } else {
      const relax = Math.exp(-12 * dt);
      this.character.leftLeg.rotation.x *= relax;
      this.character.rightLeg.rotation.x *= relax;
      this.character.leftArm.rotation.x *= relax;
      this.character.rightArm.rotation.x *= relax;
    }

    this.character.root.position.copy(this.playerPos);
    this.character.root.rotation.y = this.playerYaw;

    const targetFov = this.settings.fov + (this.isSprinting ? SPRINT_FOV_KICK : 0);
    if (Math.abs(this.currentFov - targetFov) > 0.02 || Math.abs(this.perspCam.fov - this.currentFov) > 0.05) {
      this.currentFov = THREE.MathUtils.lerp(this.currentFov, targetFov, Math.min(1, dt * 10));
      this.perspCam.fov = this.currentFov;
      this.perspCam.updateProjectionMatrix();
    }

    const cosP = Math.cos(this.lookPitch);
    const sinP = Math.sin(this.lookPitch);
    this.tmpRayDir.set(-Math.sin(this.lookYaw) * cosP, sinP, -Math.cos(this.lookYaw) * cosP);

    if (this.cameraMode === 'firstPerson') {
      const shouldBob = this.settings.headBob && this.grounded && horizSpeed > 0.3;
      this.bobBlend = THREE.MathUtils.lerp(this.bobBlend, shouldBob ? Math.min(1, horizSpeed / WALK_SPEED) : 0, Math.min(1, dt * 10));
      if (shouldBob) {
        this.bobPhase += dt * (this.isSprinting ? 13.5 : 9.2);
      }
      const bobY = Math.sin(this.bobPhase) * FP_BOB_AMP * this.bobBlend;
      const bobX = Math.cos(this.bobPhase * 0.5) * (FP_BOB_AMP * 0.4) * this.bobBlend;

      this.perspCam.position.set(
        this.playerPos.x + this.tmpRight.x * bobX,
        this.playerPos.y + FP_EYE_HEIGHT + bobY,
        this.playerPos.z + this.tmpRight.z * bobX
      );
      this.tmpLookTarget.copy(this.perspCam.position).add(this.tmpRayDir);
      this.perspCam.lookAt(this.tmpLookTarget);
    } else {
      const tpGrid = this.activeInterior && !this.previewSpawnedTempInterior && this.interiorGrid ? this.interiorGrid : this.grid;
      this.tmpPivot.set(this.playerPos.x, this.playerPos.y + TP_TARGET_HEIGHT, this.playerPos.z);
      const shoulderHit = tpGrid.raycast(this.tmpPivot, this.tmpRight, TP_SHOULDER_OFFSET + 0.15);
      const safeShoulder = Math.max(0, Math.min(TP_SHOULDER_OFFSET, shoulderHit - 0.15));
      this.tmpShoulder.copy(this.tmpPivot).addScaledVector(this.tmpRight, safeShoulder);

      this.tmpCamDesired.copy(this.tmpRayDir).multiplyScalar(-1);
      const maxTpDist = this.activeInterior ? 2.6 : TP_DESIRED_DIST;
      const wallHit = tpGrid.raycast(this.tmpShoulder, this.tmpCamDesired, maxTpDist);
      let safeDist = Math.max(0.65, Math.min(maxTpDist, wallHit - 0.22));

      const testCamX = this.tmpShoulder.x + this.tmpCamDesired.x * safeDist;
      const testCamY = this.tmpShoulder.y + this.tmpCamDesired.y * safeDist;
      const testCamZ = this.tmpShoulder.z + this.tmpCamDesired.z * safeDist;
      const camGround =
        (this.activeInterior
          ? this.activeInterior.getFloorHeight(testCamX, this.playerPos.y, testCamZ)
          : this.world.getGroundHeight(testCamX, testCamZ)) + 0.35;
      if (testCamY < camGround && this.tmpCamDesired.y < -0.05) {
        const clampedT = (camGround - this.tmpShoulder.y) / this.tmpCamDesired.y;
        safeDist = Math.max(0.65, Math.min(safeDist, clampedT));
      }

      const lerpRate = safeDist < this.tpCurrentDist ? 22.0 : 8.5;
      this.tpCurrentDist = THREE.MathUtils.lerp(this.tpCurrentDist, safeDist, Math.min(1, dt * lerpRate));

      this.perspCam.position
        .copy(this.tmpShoulder)
        .addScaledVector(this.tmpCamDesired, this.tpCurrentDist);

      this.tmpLookTarget.copy(this.tmpShoulder).addScaledVector(this.tmpRayDir, 24.0);
      this.perspCam.lookAt(this.tmpLookTarget);
    }
  }

  private updateFreeFly(dt: number): void {
    if (Math.abs(this.touchYawVel) > 0.001 || Math.abs(this.touchPitchVel) > 0.001) {
      this.applyLookDelta(this.touchYawVel * dt, this.touchPitchVel * dt);
      const decay = Math.exp(-15.5 * dt);
      this.touchYawVel *= decay;
      this.touchPitchVel *= decay;
    }

    const boost = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.joyAutoSprint ? 2.4 : 1.0;
    const speed = 22 * boost;

    let inF = -this.joyY;
    let inR = this.joyX;
    let inU = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inF += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inF -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inR += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inR -= 1;
    if (this.keys.has('Space') || this.keys.has('KeyE')) inU += 1;
    if (this.keys.has('KeyQ') || this.keys.has('KeyC')) inU -= 1;

    const cosP = Math.cos(this.lookPitch);
    this.tmpForward.set(-Math.sin(this.lookYaw) * cosP, Math.sin(this.lookPitch), -Math.cos(this.lookYaw) * cosP);
    this.tmpRight.set(Math.cos(this.lookYaw), 0, -Math.sin(this.lookYaw));

    this.flyPos.addScaledVector(this.tmpForward, inF * speed * dt);
    this.flyPos.addScaledVector(this.tmpRight, inR * speed * dt);
    this.flyPos.y = Math.max(1.2, this.flyPos.y + inU * speed * dt);

    this.perspCam.position.copy(this.flyPos);
    this.tmpLookTarget.copy(this.flyPos).add(this.tmpForward);
    this.perspCam.lookAt(this.tmpLookTarget);
  }

  private computeNearestLandmark(): string {
    let bestName = 'Tsukimidai';
    let bestDist = Infinity;
    for (let i = 0; i < LANDMARK_LABELS.length; i++) {
      const lm = LANDMARK_LABELS[i];
      const d = Math.hypot(this.playerPos.x - lm.pos[0], this.playerPos.z - lm.pos[2]);
      if (d < bestDist) {
        bestDist = d;
        bestName = lm.name;
      }
    }
    return bestName;
  }

  private getCompassDegrees(): number {
    let deg = ((-this.lookYaw * 180) / Math.PI) % 360;
    if (deg < 0) deg += 360;
    return deg;
  }

  private emitHud(): void {
    const cam = this.getActiveCamera();
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    const labels: ProjectedLabel[] = [];

    if (this.showLabels && this.appPhase === 'playing') {
      for (let i = 0; i < LANDMARK_LABELS.length; i++) {
        const lm = LANDMARK_LABELS[i];
        this.tmpProj.set(lm.pos[0], lm.pos[1], lm.pos[2]).project(cam);
        const visible =
          this.tmpProj.z >= -1 &&
          this.tmpProj.z <= 1 &&
          this.tmpProj.x >= -1.05 &&
          this.tmpProj.x <= 1.05 &&
          this.tmpProj.y >= -1.05 &&
          this.tmpProj.y <= 1.05;
        labels.push({
          id: lm.id,
          keyNum: lm.keyNum,
          name: lm.name,
          jpName: lm.jpName,
          color: lm.color,
          x: (this.tmpProj.x * 0.5 + 0.5) * w,
          y: (-this.tmpProj.y * 0.5 + 0.5) * h,
          visible,
        });
      }
    }

    const nearSpot = this.findNearestInteractable();
    const nh = this.world.getNobitaHouse();
    const isInside = !!(this.activeInterior && !this.previewSpawnedTempInterior);
    this.onHudUpdate({
      appPhase: this.appPhase,
      playTestingFromEditor: this.playTestingFromEditor,
      cameraMode: this.cameraMode,
      playerX: this.playerPos.x,
      playerY: this.playerPos.y,
      playerZ: this.playerPos.z,
      playerYaw: this.cameraMode === 'firstPerson' ? this.lookYaw + Math.PI : this.playerYaw,
      compassDeg: this.getCompassDegrees(),
      speed: Math.hypot(this.velX, this.velZ),
      isSprinting: this.isSprinting,
      isWading: this.isWading,
      pointerLocked: this.pointerLocked,
      showLabels: this.showLabels,
      showMinimap: this.showMinimap && !isInside,
      showRefOverlay: this.showRefOverlay,
      nearestLandmark: isInside
        ? this.playerPos.y >= 2.2
          ? "Nobita's House (2F)"
          : "Nobita's House (1F)"
        : this.computeNearestLandmark(),
      interactPrompt: nearSpot ? nearSpot.prompt : null,
      interactToast: this.interactToast,
      nobitaCutaway: this.activeInterior ? this.activeInterior.isCutaway() : false,
      nobitaNight: this.activeInterior ? this.activeInterior.isNightMode() : nh ? nh.isNightMode() : false,
      nobitaPreview: this.nobitaPreview,
      insideNobitaHouse: isInside,
      labels,
    });
  }

  private readonly loop = (now: number): void => {
    if (this.disposed || !this.loopRunning) return;
    this.rafId = requestAnimationFrame(this.loop);

    if (this.isSoftwareGl && this.pendingSync) {
      const gl2 = this.renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl2.clientWaitSync === 'function') {
        const status = gl2.clientWaitSync(this.pendingSync, 0, 0);
        if (status === gl2.TIMEOUT_EXPIRED) {
          return;
        }
        gl2.deleteSync(this.pendingSync);
        this.pendingSync = null;
      }
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;

    // Never render 3D when on static Start Menu (0% GPU/CPU usage)
    if (this.appPhase === 'startMenu') {
      this.stopRenderLoop();
      return;
    }

    const isSimulationPaused = this.appPhase === 'paused' || this.externalPaused;

    // Determine which scene is active (GTA-style isolated interior vs outdoor town!)
    const showingInterior =
      this.activeInterior !== null &&
      !(this.cameraMode === 'nobitaPreview' && (this.nobitaPreview === 'ref1' || this.nobitaPreview === 'ref2'));

    if (!isSimulationPaused) {
      this.elapsed += dt;

      if (this.appPhase === 'editing') {
        if (Math.abs(this.perspCam.fov - 55) > 0.1) {
          this.perspCam.fov = 55;
          this.perspCam.updateProjectionMatrix();
        }
        this.editor.update(dt);
        this.world.update(dt, this.elapsed);
      } else if (this.appPhase === 'editingInterior') {
        this.interiorEditor.update(dt);
      } else {
        if (this.interactToastTimer > 0) {
          this.interactToastTimer -= dt;
          if (this.interactToastTimer <= 0) {
            this.interactToast = null;
          }
        }

        if (this.cameraMode === 'firstPerson' || this.cameraMode === 'thirdPerson') {
          this.updatePlayerAndCamera(dt);
        } else if (this.cameraMode === 'freeFly') {
          this.updateFreeFly(dt);
        } else if (this.cameraMode === 'nobitaPreview' && this.nobitaPreview) {
          if (this.nobitaPreview === 'ref1' || this.nobitaPreview === 'ref2') {
            const nh = this.world.getNobitaHouse();
            if (nh) {
              const pose = nh.getExteriorPreviewPose(this.nobitaPreview);
              this.perspCam.position.copy(pose.position);
              this.perspCam.lookAt(pose.lookAt);
            }
          } else if (this.activeInterior) {
            const pose = this.activeInterior.getInteriorPreviewPose(this.nobitaPreview);
            this.perspCam.position.copy(pose.position);
            this.perspCam.lookAt(pose.lookAt);
          }
        } else {
          const panSpeed = 35 * dt;
          let px = 0;
          let pz = 0;
          if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) { px += 0.7; pz -= 0.7; }
          if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) { px -= 0.7; pz += 0.7; }
          if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) { px += 0.7; pz += 0.7; }
          if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) { px -= 0.7; pz -= 0.7; }
          if (px !== 0 || pz !== 0) {
            this.isoTarget.x = THREE.MathUtils.clamp(this.isoTarget.x + px * panSpeed, -45, 55);
            this.isoTarget.z = THREE.MathUtils.clamp(this.isoTarget.z + pz * panSpeed, -55, 55);
            this.updateOrthoCamera();
          }
        }

        if (showingInterior && this.activeInterior) {
          const focusPos = this.cameraMode === 'nobitaPreview' ? this.perspCam.position : this.playerPos;
          this.activeInterior.update(dt, this.elapsed, focusPos);
          if (this.activeInterior.consumeCollidersDirty() && !this.previewSpawnedTempInterior) {
            this.interiorGrid = new SpatialHashGrid(this.activeInterior.getColliders(), 4.0);
          }
        } else {
          this.world.update(dt, this.elapsed, this.playerPos);
          const nh = this.world.getNobitaHouse();
          if (nh) {
            if (nh.consumeCollidersDirty()) {
              this.grid = new SpatialHashGrid(this.world.getAllColliders(), 6.0);
            }
            const night = nh.isNightMode();
            this.sunLight.intensity = night ? 0.45 : 1.92;
            this.hemiLight.intensity = night ? 0.55 : 1.08;
            this.hemiLight.color.setHex(night ? 0x6b82b5 : 0xdaf0ff);
          }
        }
      }
    }

    const activeScene = showingInterior && this.activeInterior ? this.activeInterior.scene : this.scene;
    this.renderer.render(activeScene, this.getActiveCamera());

    if (this.isSoftwareGl) {
      const gl2 = this.renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl2.fenceSync === 'function') {
        this.pendingSync = gl2.fenceSync(gl2.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl2.flush();
      }
    }

    if (this.appPhase === 'playing' && !isSimulationPaused) {
      this.hudTimer += dt;
      if (this.hudTimer >= 0.04) {
        this.hudTimer = 0;
        this.emitHud();
      }
    }
  };

  // ==========================================================================
  // DESKTOP POINTER-LOCK & KEYBOARD HANDLERS
  // ==========================================================================
  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

    if (e.code === 'Escape' && !e.repeat) {
      if (this.appPhase === 'playing') {
        if (this.nobitaPreview !== null) {
          this.exitNobitaPreview();
          return;
        }
        this.pauseGame();
        return;
      }
      if (this.appPhase === 'paused') {
        this.resumeGame();
        return;
      }
      if (this.appPhase === 'editing') {
        const snap = this.editor.getSnapshot();
        if (snap.tool !== 'select') {
          this.editor.finishWallChain();
          this.editor.setTool('select');
        } else {
          this.editor.clearSelection();
        }
        return;
      }
      if (this.appPhase === 'editingInterior') {
        if (this.interiorEditor.getSnapshot().selectedId) {
          this.interiorEditor.clearSelection();
        } else {
          this.exitInteriorEditMode();
        }
        return;
      }
    }

    if (this.appPhase === 'editing') {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.repeat) {
        e.preventDefault();
        if (e.shiftKey) this.editor.redo();
        else this.editor.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY' && !e.repeat) {
        e.preventDefault();
        this.editor.redo();
      }
      return;
    }

    if (this.appPhase === 'editingInterior') {
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.repeat) {
        e.preventDefault();
        if (e.shiftKey) this.interiorEditor.redo();
        else this.interiorEditor.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY' && !e.repeat) {
        e.preventDefault();
        this.interiorEditor.redo();
      }
      return;
    }

    if (this.appPhase !== 'playing' || this.externalPaused) return;
    this.keys.add(e.code);
    if (e.repeat) return;

    if (e.code === 'KeyV') {
      this.toggleFpTp();
    } else if (e.code === 'KeyE' && this.cameraMode !== 'freeFly') {
      this.triggerInteract();
    } else if (e.code === 'KeyC' && this.cameraMode !== 'freeFly') {
      this.toggleNobitaCutaway();
    } else if (e.code === 'KeyF') {
      this.setCameraMode(this.cameraMode === 'freeFly' ? this.lastPlayMode : 'freeFly');
    } else if (e.code === 'KeyR') {
      this.setCameraMode(this.cameraMode === 'referenceIso' ? this.lastPlayMode : 'referenceIso');
    } else if (e.code === 'KeyL') {
      this.toggleLabels();
    } else if (e.code === 'KeyM') {
      this.toggleMinimap();
    } else if (e.code === 'KeyO') {
      this.toggleRefOverlay();
    } else if (e.code.startsWith('Digit')) {
      const num = parseInt(e.code.replace('Digit', ''), 10);
      if (num >= 1 && num <= 9) {
        this.teleportToKey(num);
      }
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private readonly handlePointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.renderer.domElement;
    this.emitHud();
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    if (e.button !== 0) return;
    if (this.cameraMode !== 'referenceIso' && !this.pointerLocked) {
      this.requestPointerLock();
    }
    this.mouseDragging = true;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    const sens = 0.0022 * this.settings.sensitivity;
    const ySign = this.settings.invertY ? 1 : -1;

    if (this.pointerLocked) {
      const dx = THREE.MathUtils.clamp(e.movementX || 0, -140, 140);
      const dy = THREE.MathUtils.clamp(e.movementY || 0, -140, 140);
      this.applyLookDelta(-dx * sens, dy * sens * ySign);
      return;
    }

    if (!this.mouseDragging) return;
    const dx = e.clientX - this.lastMouseX;
    const dy = e.clientY - this.lastMouseY;
    this.lastMouseX = e.clientX;
    this.lastMouseY = e.clientY;

    if (this.cameraMode === 'referenceIso') {
      const scale = this.isoFrustum / Math.max(400, this.container.clientHeight);
      this.isoTarget.x -= (dx * 0.68 - dy * 0.68) * scale;
      this.isoTarget.z -= (dx * 0.68 + dy * 0.68) * scale;
      this.isoTarget.x = THREE.MathUtils.clamp(this.isoTarget.x, -45, 55);
      this.isoTarget.z = THREE.MathUtils.clamp(this.isoTarget.z, -55, 55);
      this.updateOrthoCamera();
    } else {
      this.applyLookDelta(-dx * sens * 1.4, dy * sens * 1.4 * ySign);
    }
  };

  private readonly handleMouseUp = (): void => {
    this.mouseDragging = false;
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (this.appPhase !== 'playing' || this.externalPaused) return;
    e.preventDefault();
    if (this.cameraMode === 'referenceIso') {
      this.isoFrustum = THREE.MathUtils.clamp(this.isoFrustum + e.deltaY * 0.06, 36, 155);
      this.updateOrthoCamera();
    }
  };

  private readonly handleResize = (): void => {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.perspCam.aspect = w / h;
    this.perspCam.updateProjectionMatrix();
    this.updateOrthoCamera();
    if (this.editor.isActive()) this.editor.updateCamera();
    if (this.interiorEditor.isActive()) this.interiorEditor.updateCameraAspect();
    this.renderer.setSize(w, h);
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('orientationchange', this.handleResize);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('mousemove', this.handleMouseMove);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    this.renderer.domElement.addEventListener('mousedown', this.handleMouseDown);
    this.renderer.domElement.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  public dispose(): void {
    this.disposed = true;
    this.stopRenderLoop();
    this.releasePointerLock();
    this.interiorEditor.dispose();
    if (this.activeInterior) {
      this.activeInterior.dispose();
      this.activeInterior = null;
    }
    this.editor.dispose();

    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('orientationchange', this.handleResize);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('mousemove', this.handleMouseMove);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    this.renderer.domElement.removeEventListener('mousedown', this.handleMouseDown);
    this.renderer.domElement.removeEventListener('wheel', this.handleWheel);

    if (this.pendingSync) {
      const gl2 = this.renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl2.deleteSync === 'function') {
        gl2.deleteSync(this.pendingSync);
      }
      this.pendingSync = null;
    }

    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) m.dispose();
        } else if (obj.material) {
          obj.material.dispose();
        }
      }
    });
    this.mats.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

export { LANDMARKS };
