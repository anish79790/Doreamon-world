import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Compass,
  Eye,
  Menu,
  Pencil,
  Tag,
  Wrench,
} from 'lucide-react';
import {
  AppPhase,
  CameraMode,
  ControllerSettings,
  DEFAULT_SETTINGS,
  HudSnapshot,
  QualityPreset,
  TsukimidaiEngine,
} from './tsukimidai/main';
import { NobitaViewPreset } from './tsukimidai/nobitaHouse/nobitaHouseSystem';
import { InteriorEditorSnapshot } from './tsukimidai/nobitaHouse/interiorEditorTypes';
import { EditorSnapshot, MinimapLiveData } from './tsukimidai/editor/types';
import { MarqueeRect } from './tsukimidai/editor/editorController';
import { TsukimidaiMinimap } from './components/TsukimidaiMinimap';
import { CompassBar } from './components/CompassBar';
import { PubgTouchOverlay } from './components/PubgTouchOverlay';
import { SettingsModal } from './components/SettingsModal';
import { StartMenu } from './components/StartMenu';
import { PauseMenu } from './components/PauseMenu';
import { RotatePhoneOverlay } from './components/RotatePhoneOverlay';
import { MapEditorUI } from './components/MapEditorUI';
import { InteriorEditorUI } from './components/InteriorEditorUI';

const STORAGE_KEY = 'tsukimidai_controller_settings_v1';

function isQualityPreset(v: unknown): v is QualityPreset {
  return v === 'low' || v === 'medium' || v === 'high';
}

function loadSavedSettings(): ControllerSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<ControllerSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      quality: isQualityPreset(parsed.quality) ? parsed.quality : DEFAULT_SETTINGS.quality,
      masterVolume: Math.min(
        1,
        Math.max(0, typeof parsed.masterVolume === 'number' ? parsed.masterVolume : DEFAULT_SETTINGS.masterVolume)
      ),
      sensitivity: Math.min(2.5, Math.max(0.2, parsed.sensitivity ?? DEFAULT_SETTINGS.sensitivity)),
      fov: Math.min(95, Math.max(60, parsed.fov ?? DEFAULT_SETTINGS.fov)),
      joystickSize: Math.min(156, Math.max(96, parsed.joystickSize ?? DEFAULT_SETTINGS.joystickSize)),
      headBob: typeof parsed.headBob === 'boolean' ? parsed.headBob : DEFAULT_SETTINGS.headBob,
      invertY: typeof parsed.invertY === 'boolean' ? parsed.invertY : DEFAULT_SETTINGS.invertY,
      haptics: typeof parsed.haptics === 'boolean' ? parsed.haptics : DEFAULT_SETTINGS.haptics,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function detectPortraitPhone(): boolean {
  if (typeof window === 'undefined') return false;
  const isPortrait = window.innerHeight > window.innerWidth;
  if (!isPortrait) return false;
  const isTouchLike =
    window.matchMedia?.('(pointer: coarse)').matches ||
    'ontouchstart' in window ||
    window.innerWidth <= 700;
  return isTouchLike;
}

const INITIAL_HUD: HudSnapshot = {
  appPhase: 'startMenu',
  playTestingFromEditor: false,
  cameraMode: 'firstPerson',
  playerX: 21.8,
  playerY: 0,
  playerZ: -1.5,
  playerYaw: 0,
  compassDeg: 99,
  speed: 0,
  isSprinting: false,
  isWading: false,
  pointerLocked: false,
  showLabels: false,
  showMinimap: true,
  showRefOverlay: false,
  nearestLandmark: "Nobita's House",
  interactPrompt: null,
  interactToast: null,
  nobitaCutaway: false,
  nobitaNight: false,
  nobitaPreview: null,
  insideNobitaHouse: false,
  labels: [],
};

interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<TsukimidaiEngine | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const appPhaseRef = useRef<AppPhase>('startMenu');

  const [settings, setSettings] = useState<ControllerSettings>(loadSavedSettings);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [editorSnap, setEditorSnap] = useState<EditorSnapshot | null>(null);
  const [interiorEditorSnap, setInteriorEditorSnap] = useState<InteriorEditorSnapshot | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [minimapData, setMinimapData] = useState<MinimapLiveData | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [devMenuOpen, setDevMenuOpen] = useState(false);
  const [isPortraitMobile, setIsPortraitMobile] = useState<boolean>(detectPortraitPhone);

  appPhaseRef.current = hud.appPhase;

  const requestWakeLock = useCallback(async () => {
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (nav.wakeLock && typeof nav.wakeLock.request === 'function') {
        wakeLockRef.current = await nav.wakeLock.request('screen');
      }
    } catch {
      // Ignore if unsupported or denied
    }
  }, []);

  const enterFullscreenLandscape = useCallback(async () => {
    try {
      const rootEl = document.documentElement as HTMLElement & {
        requestFullscreen?: (opts?: { navigationUI?: 'hide' | 'show' | 'auto' }) => Promise<void>;
      };
      if (!document.fullscreenElement && typeof rootEl.requestFullscreen === 'function') {
        await rootEl.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
      }
    } catch {
      // Ignore fullscreen failure
    }

    try {
      const orient = screen.orientation as unknown as {
        lock?: (orientation: string) => Promise<void>;
      };
      if (orient && typeof orient.lock === 'function') {
        await orient.lock('landscape');
      }
    } catch {
      // Orientation lock not supported or requires fullscreen; portrait overlay handles fallback
    }

    await requestWakeLock();
  }, [requestWakeLock]);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const initial = loadSavedSettings();
    const engine = new TsukimidaiEngine(
      el,
      {
        onHudUpdate: (snap) => setHud(snap),
        onEditorUpdate: (snap) => setEditorSnap(snap),
        onInteriorEditorUpdate: (snap) => setInteriorEditorSnap(snap),
        onMarqueeUpdate: (rect) => setMarquee(rect),
        onMinimapUpdate: (data) => setMinimapData(data),
      },
      initial
    );
    engineRef.current = engine;

    return () => {
      engine.dispose();
      engineRef.current = null;
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, []);

  // Re-acquire WakeLock on visibilitychange if playing, and detect portrait orientation
  useEffect(() => {
    const handleOrientationCheck = () => {
      setIsPortraitMobile(detectPortraitPhone());
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && appPhaseRef.current === 'playing') {
        requestWakeLock();
      }
    };

    const blockGesture = (e: Event) => {
      e.preventDefault();
    };

    window.addEventListener('resize', handleOrientationCheck);
    window.addEventListener('orientationchange', handleOrientationCheck);
    document.addEventListener('visibilitychange', handleVisibility);
    document.addEventListener('gesturestart', blockGesture, { passive: false });
    document.addEventListener('gesturechange', blockGesture, { passive: false });
    document.addEventListener('gestureend', blockGesture, { passive: false });

    return () => {
      window.removeEventListener('resize', handleOrientationCheck);
      window.removeEventListener('orientationchange', handleOrientationCheck);
      document.removeEventListener('visibilitychange', handleVisibility);
      document.removeEventListener('gesturestart', blockGesture);
      document.removeEventListener('gesturechange', blockGesture);
      document.removeEventListener('gestureend', blockGesture);
    };
  }, [requestWakeLock]);

  // Portrait block active once user leaves Start Menu; pauses game and auto-resumes on landscape
  const isPortraitBlocked = hud.appPhase !== 'startMenu' && isPortraitMobile;

  useEffect(() => {
    engineRef.current?.setExternalPaused(isPortraitBlocked);
  }, [isPortraitBlocked]);

  // Collapse dev menu whenever leaving playing phase
  useEffect(() => {
    if (hud.appPhase !== 'playing') {
      setDevMenuOpen(false);
    }
  }, [hud.appPhase]);

  const handleSettingsChange = (partial: Partial<ControllerSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota / private browsing errors
      }
      engineRef.current?.updateSettings(next);
      return next;
    });
  };

  const handleStartClick = () => {
    setSettingsOpen(false);
    setDevMenuOpen(false);
    void enterFullscreenLandscape();
    engineRef.current?.startGame();
  };

  const handleOpenSettings = () => {
    engineRef.current?.releasePointerLock();
    setDevMenuOpen(false);
    setSettingsOpen(true);
  };

  const handleOpenEditor = () => {
    setSettingsOpen(false);
    setDevMenuOpen(false);
    engineRef.current?.enterEditMode();
  };

  const setMode = (mode: CameraMode) => {
    engineRef.current?.setCameraMode(mode);
  };

  const isPlaying = hud.appPhase === 'playing';
  const isPlayableView = hud.cameraMode === 'firstPerson' || hud.cameraMode === 'thirdPerson';

  return (
    <div
      style={{ touchAction: 'none', overscrollBehavior: 'none' }}
      className="relative w-screen h-[100dvh] overflow-hidden bg-[#eaf6ff] font-sans select-none"
    >
      {/* Dedicated Three.js WebGL Mount Container */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full" />

      {/* Debug 50% Opacity Reference Image Overlay over Iso Ref Camera (Toggle with Key O) */}
      {isPlaying && hud.showRefOverlay && hud.cameraMode === 'referenceIso' && (
        <img
          src="/assets/aistudio/1796639429992_eef0e1f6.png"
          alt="Tsukimidai Reference Overlay"
          className="pointer-events-none fixed inset-0 z-[8] w-full h-full object-contain opacity-50"
        />
      )}

      {/* START MENU (over slow orbiting camera of Tsukimidai) */}
      {hud.appPhase === 'startMenu' && (
        <StartMenu
          onStart={handleStartClick}
          onOpenSettings={handleOpenSettings}
          onOpenEditor={handleOpenEditor}
        />
      )}

      {/* IN-GAME HUD & CONTROLS (only active when playing) */}
      {isPlaying && (
        <>
          {/* PUBG-Style Multi-Touch Dynamic Joystick, Right Look Pad & Action Buttons */}
          <PubgTouchOverlay
            joystickSize={settings.joystickSize}
            cameraMode={hud.cameraMode}
            interactPrompt={hud.interactPrompt}
            onJoystickChange={(nx, ny, autoSprint) =>
              engineRef.current?.setJoystickInput(nx, ny, autoSprint)
            }
            onLookDelta={(dx, dy) => engineRef.current?.addTouchLookDelta(dx, dy)}
            onDesktopDragDelta={(dx, dy) => engineRef.current?.handleDesktopDragDelta(dx, dy)}
            onWheelDelta={(deltaY) => engineRef.current?.handleWheelDelta(deltaY)}
            onJump={() => engineRef.current?.triggerJump()}
            onInteract={() => engineRef.current?.triggerInteract()}
            onToggleFpTp={() => engineRef.current?.toggleFpTp()}
            onToggleMap={() => engineRef.current?.toggleMinimap()}
            onDesktopCanvasClick={() => {
              if (!settingsOpen && !devMenuOpen && !isPortraitBlocked) {
                engineRef.current?.requestPointerLock();
              }
            }}
          />

          {/* Subtle Center Reticle in FP / TP */}
          {isPlayableView && (
            <div className="pointer-events-none fixed inset-0 z-10 flex items-center justify-center">
              <div
                className={`w-1.5 h-1.5 rounded-full border border-[#2b2622] transition-transform ${
                  hud.interactPrompt ? 'bg-[#f2c844] scale-150' : 'bg-[#faf6ec]/85'
                }`}
              />
            </div>
          )}

          {/* Floating 3D-Projected Landmark Debug Labels (Toggle with L) */}
          {hud.showLabels && (
            <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
              {hud.labels.map((lbl) =>
                lbl.visible ? (
                  <div
                    key={lbl.id}
                    style={{
                      transform: `translate3d(${lbl.x}px, ${lbl.y}px, 0) translate(-50%, -100%)`,
                    }}
                    className="absolute top-0 left-0 flex items-center gap-1.5 px-2 py-0.5 bg-[#faf6ec] border-2 border-[#2b2622] rounded-md shadow-[2px_2px_0_#2b2622] whitespace-nowrap"
                  >
                    {lbl.keyNum > 0 && (
                      <span
                        style={{ backgroundColor: lbl.color }}
                        className="inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-extrabold text-white font-mono"
                      >
                        {lbl.keyNum}
                      </span>
                    )}
                    <span className="text-[11px] font-extrabold tracking-tight text-[#2b2622] uppercase">
                      {lbl.name}
                    </span>
                  </div>
                ) : null
              )}
            </div>
          )}

          {/* Top-Center On-Screen Compass + Contextual Interact Prompt / Toast */}
          <div
            style={{ top: 'max(10px, env(safe-area-inset-top))' }}
            className="pointer-events-none fixed left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-1.5"
          >
            <CompassBar
              headingDeg={hud.compassDeg}
              nearestLandmark={hud.nearestLandmark}
              isWading={hud.isWading}
            />

            {hud.interactToast && (
              <div className="max-w-[300px] sm:max-w-[380px] px-3 py-1.5 rounded-lg bg-[#faf6ec] border-2 border-[#2b2622] text-[#2b2622] text-xs font-bold text-center shadow-[3px_3px_0_#2b2622]">
                {hud.interactToast}
              </div>
            )}

            {!hud.interactToast && hud.interactPrompt && isPlayableView && (
              <div className="px-2.5 py-1 rounded-md bg-[#f2c844] border-2 border-[#2b2622] text-[#2b2622] text-[11px] font-black shadow-[2px_2px_0_#2b2622]">
                [E] {hud.interactPrompt}
              </div>
            )}
          </div>

          {/* Top-Left Collapsed HUD: ONE small Menu button + small Dev dropdown + optional Return to Editor */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              top: 'max(10px, env(safe-area-inset-top))',
              left: 'max(10px, env(safe-area-inset-left))',
            }}
            className="fixed z-20 flex flex-col items-start gap-1.5"
          >
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDevMenuOpen(false);
                  engineRef.current?.pauseGame();
                }}
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#faf6ec]/95 hover:bg-[#efe8d8] border-2 border-[#2b2622] text-[#2b2622] text-xs font-black shadow-[2px_2px_0_#2b2622] cursor-pointer active:translate-y-0.5"
                title="Pause Menu (Esc)"
                aria-label="Open Pause Menu"
              >
                <Menu className="w-4 h-4" />
                <span>Menu</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  engineRef.current?.releasePointerLock();
                  setDevMenuOpen((v) => !v);
                }}
                className={`flex items-center gap-1 px-2 py-1.5 rounded-lg border-2 border-[#2b2622] text-xs font-black shadow-[2px_2px_0_#2b2622] cursor-pointer active:translate-y-0.5 ${
                  devMenuOpen
                    ? 'bg-[#2b2622] text-[#f2c844]'
                    : 'bg-[#faf6ec]/92 hover:bg-[#efe8d8] text-[#2b2622]'
                }`}
                title="Dev & Camera Tools"
                aria-label="Toggle Dev Menu"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Dev</span>
                <ChevronDown className="w-3 h-3" />
              </button>

              {hud.insideNobitaHouse && (
                <button
                  type="button"
                  onClick={() => {
                    setDevMenuOpen(false);
                    engineRef.current?.enterInteriorEditMode();
                  }}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#f2c844] hover:bg-[#f7d35d] border-2 border-[#2b2622] text-[#2b2622] text-xs font-black shadow-[2px_2px_0_#2b2622] cursor-pointer active:translate-y-0.5"
                  title="Edit Furniture, Walls, Rooms & Stairs"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit Interior</span>
                </button>
              )}

              {hud.playTestingFromEditor && !hud.insideNobitaHouse && (
                <button
                  type="button"
                  onClick={() => engineRef.current?.returnToEditorFromPlayTest()}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#4a6fa5] hover:bg-[#587fb8] border-2 border-[#2b2622] text-white text-xs font-black shadow-[2px_2px_0_#2b2622] cursor-pointer active:translate-y-0.5"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Return to Editor</span>
                </button>
              )}
            </div>

            {/* Compact Dev Dropdown (Iso / Ref / Labels / Fly / FP-TP / Edit Map pencil) */}
            {devMenuOpen && (
              <div className="w-[184px] rounded-xl bg-[#faf6ec] border-2 border-[#2b2622] shadow-[3px_3px_0_#2b2622] p-1.5 flex flex-col gap-1 text-xs font-bold text-[#2b2622]">
                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleFpTp()}
                  className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-[#f2c844] hover:bg-[#f7d35d] border border-[#2b2622]/40 font-black cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <Eye className="w-3.5 h-3.5" />
                    {hud.cameraMode === 'firstPerson' ? 'First-Person' : 'Third-Person'}
                  </span>
                  <kbd className="font-mono text-[10px] opacity-70">V</kbd>
                </button>

                <button
                  type="button"
                  onClick={() => setMode(hud.cameraMode === 'freeFly' ? 'firstPerson' : 'freeFly')}
                  className={`flex items-center justify-between px-2 py-1.5 rounded-lg border border-[#2b2622]/25 cursor-pointer ${
                    hud.cameraMode === 'freeFly'
                      ? 'bg-[#5aa86e] text-white'
                      : 'bg-[#efe8d8] hover:bg-[#e5dbc5]'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Compass className="w-3.5 h-3.5" />
                    Fly Camera
                  </span>
                  <kbd className="font-mono text-[10px] opacity-70">F</kbd>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setMode(hud.cameraMode === 'referenceIso' ? 'firstPerson' : 'referenceIso')
                  }
                  className={`flex items-center justify-between px-2 py-1.5 rounded-lg border border-[#2b2622]/25 cursor-pointer ${
                    hud.cameraMode === 'referenceIso'
                      ? 'bg-[#4a6fa5] text-white'
                      : 'bg-[#efe8d8] hover:bg-[#e5dbc5]'
                  }`}
                >
                  <span>Iso Ref View</span>
                  <kbd className="font-mono text-[10px] opacity-70">R</kbd>
                </button>

                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleRefOverlay()}
                  className={`flex items-center justify-between px-2 py-1.5 rounded-lg border border-[#2b2622]/25 cursor-pointer ${
                    hud.showRefOverlay && hud.cameraMode === 'referenceIso'
                      ? 'bg-[#b85a2b] text-white'
                      : 'bg-[#efe8d8] hover:bg-[#e5dbc5]'
                  }`}
                >
                  <span>Ref 50% Overlay</span>
                  <kbd className="font-mono text-[10px] opacity-70">O</kbd>
                </button>

                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleLabels()}
                  className={`flex items-center justify-between px-2 py-1.5 rounded-lg border border-[#2b2622]/25 cursor-pointer ${
                    hud.showLabels
                      ? 'bg-[#d9552b] text-white'
                      : 'bg-[#efe8d8] hover:bg-[#e5dbc5]'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5" />
                    Labels
                  </span>
                  <kbd className="font-mono text-[10px] opacity-70">L</kbd>
                </button>

                <div className="my-0.5 border-t border-[#2b2622]/15" />
                <div className="px-1 text-[10px] font-black uppercase tracking-wider text-[#6e5c47]">
                  Nobita&apos;s House
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (hud.insideNobitaHouse) engineRef.current?.exitNobitaHouse();
                    else engineRef.current?.enterNobitaHouse();
                    setDevMenuOpen(false);
                  }}
                  className={`flex items-center justify-between px-2 py-1.5 rounded-lg border border-[#2b2622]/25 font-black cursor-pointer ${
                    hud.insideNobitaHouse
                      ? 'bg-[#c94a38] text-white'
                      : 'bg-[#5aa86e] text-white'
                  }`}
                >
                  <span>{hud.insideNobitaHouse ? 'Exit to Town' : 'Enter Interior'}</span>
                  <kbd className="font-mono text-[10px] opacity-80">E</kbd>
                </button>

                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleNobitaCutaway()}
                  className={`flex items-center justify-between px-2 py-1.5 rounded-lg border border-[#2b2622]/25 cursor-pointer ${
                    hud.nobitaCutaway
                      ? 'bg-[#d8604b] text-white'
                      : 'bg-[#efe8d8] hover:bg-[#e5dbc5]'
                  }`}
                >
                  <span>Cutaway View</span>
                  <kbd className="font-mono text-[10px] opacity-70">C</kbd>
                </button>

                <button
                  type="button"
                  onClick={() => engineRef.current?.toggleNobitaNight()}
                  className={`flex items-center justify-between px-2 py-1.5 rounded-lg border border-[#2b2622]/25 cursor-pointer ${
                    hud.nobitaNight
                      ? 'bg-[#3c4d73] text-[#ffe49e]'
                      : 'bg-[#efe8d8] hover:bg-[#e5dbc5]'
                  }`}
                >
                  <span>{hud.nobitaNight ? 'Night Glow: ON' : 'Daylight Mode'}</span>
                </button>

                <div className="grid grid-cols-2 gap-1 pt-0.5">
                  {(
                    [
                      ['ref1', 'REF1 Front'],
                      ['ref2', 'REF2 Corner'],
                      ['ref3', 'REF3 Cutaway'],
                      ['ref4', 'REF4 Nobita'],
                      ['ref5', 'REF5 Shelf'],
                      ['ref6', 'REF6 Living'],
                      ['ref7', 'REF7 Mama'],
                    ] as Array<[NobitaViewPreset, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => engineRef.current?.setNobitaPreview(id)}
                      className={`px-1.5 py-1 rounded-md border border-[#2b2622]/25 text-[10px] font-bold text-left truncate cursor-pointer ${
                        hud.nobitaPreview === id
                          ? 'bg-[#2b2622] text-[#f2c844]'
                          : 'bg-[#efe8d8] hover:bg-[#e5dbc5]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {hud.nobitaPreview && (
                    <button
                      type="button"
                      onClick={() => engineRef.current?.exitNobitaPreview()}
                      className="px-1.5 py-1 rounded-md bg-[#c94a38] text-white text-[10px] font-black cursor-pointer"
                    >
                      Exit View
                    </button>
                  )}
                </div>

                <div className="my-0.5 border-t border-[#2b2622]/15" />

                <button
                  type="button"
                  onClick={handleOpenEditor}
                  className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-[#4a6fa5] hover:bg-[#587fb8] text-white font-black cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <Pencil className="w-3.5 h-3.5" />
                    {hud.insideNobitaHouse ? 'Edit Interior' : 'Edit Map'}
                  </span>
                </button>
              </div>
            )}

            {/* Subtle Desktop Pointer-Lock Hint */}
            {!hud.pointerLocked && isPlayableView && !devMenuOpen && (
              <div className="hidden md:inline-flex items-center self-start px-2 py-0.5 rounded bg-[#2b2622]/72 text-[#faf6ec] text-[10px] font-semibold">
                Click view to lock mouse · WASD · Shift Sprint · Space Jump · V FP/TP · Esc Menu
              </div>
            )}
          </div>

          {/* Top-Right Compact Live Minimap (<= 24dvh; tap to enlarge modal & teleport) */}
          {hud.showMinimap && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                top: 'max(10px, env(safe-area-inset-top))',
                right: 'max(10px, env(safe-area-inset-right))',
              }}
              className="fixed z-20"
            >
              <TsukimidaiMinimap
                playerX={hud.playerX}
                playerZ={hud.playerZ}
                playerYaw={hud.playerYaw}
                liveData={minimapData}
                onTeleport={(wx, wz) => engineRef.current?.teleportToPosition(wx, wz)}
              />
            </div>
          )}
          {/* Floating Exit Preview Bar (only shown while inspecting a REF1-REF7 room camera) */}
          {hud.nobitaPreview && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              style={{ bottom: 'max(14px, env(safe-area-inset-bottom))' }}
              className="fixed left-1/2 -translate-x-1/2 z-30 flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#faf6ec] border-2 border-[#2b2622] shadow-[3px_3px_0_#2b2622] text-xs font-black text-[#2b2622]"
            >
              <span className="uppercase">{hud.nobitaPreview} Preview</span>
              <button
                type="button"
                onClick={() => engineRef.current?.exitNobitaPreview()}
                className="px-2.5 py-1 rounded-lg bg-[#d8604b] hover:bg-[#e56e59] text-white text-[11px] font-black cursor-pointer"
              >
                Exit Preview (Esc)
              </button>
            </div>
          )}
        </>
      )}

      {/* IN-GAME PAUSE MENU */}
      {hud.appPhase === 'paused' && (
        <PauseMenu
          insideNobitaHouse={hud.insideNobitaHouse}
          onResume={() => engineRef.current?.resumeGame()}
          onOpenSettings={handleOpenSettings}
          onOpenEditor={handleOpenEditor}
          onFastTravel={(keyNum) => {
            engineRef.current?.teleportToKey(keyNum);
            engineRef.current?.resumeGame();
          }}
          onBackToMainMenu={() => {
            setSettingsOpen(false);
            engineRef.current?.backToMainMenu();
          }}
        />
      )}

      {/* FULL MAP EDITOR MODE (OUTDOORS) */}
      {hud.appPhase === 'editing' && engineRef.current && editorSnap && (
        <MapEditorUI
          editor={engineRef.current.editor}
          snapshot={editorSnap}
          marquee={marquee}
          onPlayHere={() => engineRef.current?.playTestHereFromEditor()}
          onExitEditor={() => engineRef.current?.backToMainMenu()}
        />
      )}

      {/* FULL HOUSE INTERIOR EDITOR MODE (NOBITA'S HOUSE 1F + 2F + STAIRS) */}
      {hud.appPhase === 'editingInterior' && engineRef.current && interiorEditorSnap && (
        <InteriorEditorUI
          controller={engineRef.current.interiorEditor}
          snapshot={interiorEditorSnap}
          onPlayHere={() => engineRef.current?.exitInteriorEditMode()}
        />
      )}

      {/* SETTINGS MODAL (accessible from Start Menu and Pause Menu) */}
      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onChange={handleSettingsChange}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {/* PORTRAIT MOBILE OVERLAY (auto-pauses and auto-resumes when landscape returns) */}
      <RotatePhoneOverlay visible={isPortraitBlocked} />
    </div>
  );
}
