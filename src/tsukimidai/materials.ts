import * as THREE from 'three';
import { PALETTE } from './config';

/**
 * Procedural Canvas Textures + 3-Step Anime Toon Material System.
 * Zero external image/texture assets.
 */
export class MaterialLibrary {
  public readonly gradientMap: THREE.DataTexture;
  public readonly outlineMaterial: THREE.MeshBasicMaterial;
  private readonly textures: THREE.Texture[] = [];
  private readonly materials: Map<string, THREE.Material> = new Map();
  private readonly maxAnisotropy: number;

  constructor(maxAnisotropy = 4) {
    this.maxAnisotropy = Math.min(8, Math.max(1, maxAnisotropy));

    // Soft 3-step warm pastel toon gradient ramp (gentle shadow -> midtone -> sunlit)
    const colors = new Uint8Array([
      182, 178, 174, 255,
      226, 224, 220, 255,
      255, 255, 255, 255,
    ]);
    const grad = new THREE.DataTexture(colors, 3, 1, THREE.RGBAFormat);
    grad.minFilter = THREE.NearestFilter;
    grad.magFilter = THREE.NearestFilter;
    grad.generateMipmaps = false;
    grad.needsUpdate = true;
    this.gradientMap = grad;
    this.textures.push(grad);

    // Thin dark anime ink outline (inverted hull BackSide)
    this.outlineMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color(PALETTE.outline),
      side: THREE.BackSide,
    });
    this.materials.set('__outline', this.outlineMaterial);
  }

  private registerTex(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1): THREE.CanvasTexture {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = this.maxAnisotropy;
    tex.needsUpdate = true;
    this.textures.push(tex);
    return tex;
  }

  private getOrCreate(key: string, factory: () => THREE.Material): THREE.Material {
    let mat = this.materials.get(key);
    if (!mat) {
      mat = factory();
      this.materials.set(key, mat);
    }
    return mat;
  }

  /** Flat anime toon material */
  public toon(color: string, keySuffix = ''): THREE.MeshToonMaterial {
    const key = `toon:${color}:${keySuffix}`;
    return this.getOrCreate(key, () => new THREE.MeshToonMaterial({
      color: new THREE.Color(color),
      gradientMap: this.gradientMap,
    })) as THREE.MeshToonMaterial;
  }

  /** Double-sided toon material (for canopies, thin curtains, foliage planes) */
  public toonDouble(color: string): THREE.MeshToonMaterial {
    const key = `toonDouble:${color}`;
    return this.getOrCreate(key, () => new THREE.MeshToonMaterial({
      color: new THREE.Color(color),
      gradientMap: this.gradientMap,
      side: THREE.DoubleSide,
    })) as THREE.MeshToonMaterial;
  }

  /** Plaster wall material with subtle stucco & horizontal panel lines */
  public plasterWall(color: string): THREE.MeshToonMaterial {
    const key = `plaster:${color}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 256, 256);

      // Subtle warm/cool plaster mottling
      for (let i = 0; i < 420; i++) {
        const x = (i * 73) % 256;
        const y = (i * 137) % 256;
        const r = 2 + (i % 5);
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(60,45,30,0.045)';
        ctx.fillRect(x, y, r, r);
      }

      // Faint siding seams
      ctx.strokeStyle = 'rgba(70,58,46,0.08)';
      ctx.lineWidth = 1;
      for (let y = 32; y < 256; y += 32) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(256, y);
        ctx.stroke();
      }

      const tex = this.registerTex(c, 2, 2);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Roof tile stripes (Japanese kawara / ribbed tin roof look) */
  public roofTiles(color: string): THREE.MeshToonMaterial {
    const key = `roof:${color}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 256, 256);

      // Vertical rib channels
      for (let x = 0; x < 256; x += 16) {
        ctx.fillStyle = 'rgba(0,0,0,0.14)';
        ctx.fillRect(x, 0, 2, 256);
        ctx.fillStyle = 'rgba(255,255,255,0.10)';
        ctx.fillRect(x + 2, 0, 2, 256);
      }
      // Horizontal tile courses
      for (let y = 0; y < 256; y += 24) {
        ctx.fillStyle = 'rgba(0,0,0,0.12)';
        ctx.fillRect(0, y, 256, 2);
      }

      const tex = this.registerTex(c, 2, 2);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Dark Japanese cedar wood slats (Kaminari-san's House, traditional houses, sheds) */
  public woodSlats(baseColor: string = PALETTE.woodDark): THREE.MeshToonMaterial {
    const key = `woodSlats:${baseColor}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, 0, 256, 256);

      // Horizontal clapboard slats + vertical battens
      for (let y = 0; y < 256; y += 16) {
        ctx.fillStyle = y % 32 === 0 ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.04)';
        ctx.fillRect(0, y, 256, 16);
        ctx.fillStyle = 'rgba(20,12,6,0.28)';
        ctx.fillRect(0, y + 14, 256, 2);
      }
      for (let x = 0; x < 256; x += 64) {
        ctx.fillStyle = 'rgba(25,15,8,0.22)';
        ctx.fillRect(x, 0, 4, 256);
      }

      const tex = this.registerTex(c, 2, 2);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  public roofTile(color: string): THREE.MeshToonMaterial {
    return this.roofTiles(color);
  }

  public woodSiding(baseColor: string = PALETTE.woodDark): THREE.MeshToonMaterial {
    return this.woodSlats(baseColor);
  }

  /** Concrete block wall pattern */
  public concreteBlock(color: string = PALETTE.blockWall): THREE.MeshToonMaterial {
    const key = `blockWall:${color}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 256, 256);

      const rowH = 32;
      const colW = 64;
      ctx.strokeStyle = 'rgba(80,76,70,0.28)';
      ctx.lineWidth = 2;

      for (let row = 0; row < 8; row++) {
        const y = row * rowH;
        const offset = (row % 2) * (colW / 2);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(256, y);
        ctx.stroke();

        for (let x = -offset; x <= 256; x += colW) {
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x, y + rowH);
          ctx.stroke();

          // Subtle block shade variation
          const shade = ((row * 7 + x * 3) % 3) * 0.025;
          ctx.fillStyle = `rgba(60,55,48,${shade})`;
          ctx.fillRect(x + 2, y + 2, colW - 4, rowH - 4);
        }
      }

      const tex = this.registerTex(c, 3, 1.5);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Asphalt grain texture */
  public asphalt(): THREE.MeshToonMaterial {
    return this.getOrCreate('asphalt', () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = PALETTE.asphalt;
      ctx.fillRect(0, 0, 256, 256);

      for (let i = 0; i < 1400; i++) {
        const x = (i * 53 + (i >> 3) * 19) % 256;
        const y = (i * 97 + (i >> 2) * 31) % 256;
        ctx.fillStyle = i % 3 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(60,62,72,0.09)';
        ctx.fillRect(x, y, 2, 2);
      }

      const tex = this.registerTex(c, 8, 8);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Anime stylized window glass with diagonal sheen */
  public windowGlass(tint: string = PALETTE.windowGlass): THREE.MeshToonMaterial {
    const key = `glass:${tint}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 128;
      c.height = 128;
      const ctx = c.getContext('2d')!;
      const grad = ctx.createLinearGradient(0, 0, 128, 128);
      grad.addColorStop(0, '#b5d6ec');
      grad.addColorStop(0.55, tint);
      grad.addColorStop(1, '#6f97b8');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);

      // Diagonal cartoon window highlight stripes
      ctx.fillStyle = 'rgba(255,255,255,0.38)';
      ctx.beginPath();
      ctx.moveTo(18, 0);
      ctx.lineTo(44, 0);
      ctx.lineTo(0, 44);
      ctx.lineTo(0, 18);
      ctx.closePath();
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(58, 0);
      ctx.lineTo(72, 0);
      ctx.lineTo(0, 72);
      ctx.lineTo(0, 58);
      ctx.closePath();
      ctx.fill();

      const tex = this.registerTex(c, 1, 1);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Dirt & sparse grass texture (Empty Lot & Schoolyard) */
  public dirtGround(baseColor: string = PALETTE.dirt, sparseGrass = true): THREE.MeshToonMaterial {
    const key = `dirt:${baseColor}:${sparseGrass}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, 0, 256, 256);

      for (let i = 0; i < 650; i++) {
        const x = (i * 67) % 256;
        const y = (i * 113) % 256;
        const r = 1 + (i % 3);
        ctx.fillStyle = i % 2 === 0 ? 'rgba(120,85,40,0.09)' : 'rgba(255,244,210,0.10)';
        ctx.fillRect(x, y, r, r);
      }

      if (sparseGrass) {
        for (let i = 0; i < 24; i++) {
          const x = (i * 89 + 20) % 236 + 10;
          const y = (i * 53 + 17) % 236 + 10;
          ctx.fillStyle = 'rgba(125,192,88,0.45)';
          ctx.beginPath();
          ctx.arc(x, y, 6 + (i % 7), 0, Math.PI * 2);
          ctx.fill();
        }
      }

      const tex = this.registerTex(c, 3, 3);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Lush anime meadow grass texture */
  public grassGround(color: string = PALETTE.grass): THREE.MeshToonMaterial {
    const key = `grass:${color}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 256, 256);

      for (let i = 0; i < 360; i++) {
        const x = (i * 47) % 256;
        const y = (i * 83) % 256;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(65,135,55,0.16)' : 'rgba(195,240,120,0.16)';
        ctx.fillRect(x, y, 4, 2);
      }

      const tex = this.registerTex(c, 12, 12);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Animated-look stylized river/pond water */
  public water(): THREE.MeshToonMaterial {
    return this.getOrCreate('water', () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = PALETTE.water;
      ctx.fillRect(0, 0, 256, 256);

      ctx.strokeStyle = 'rgba(255,255,255,0.34)';
      ctx.lineWidth = 3;
      for (let i = 0; i < 16; i++) {
        const x = (i * 67) % 220;
        const y = (i * 31) % 244 + 6;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 18, y - 4, x + 36, y);
        ctx.stroke();
      }

      const tex = this.registerTex(c, 6, 2);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Striped shop awning material */
  public stripedAwning(colorA: string, colorB = '#faf6ee'): THREE.MeshToonMaterial {
    const key = `awning:${colorA}:${colorB}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 128;
      c.height = 128;
      const ctx = c.getContext('2d')!;
      for (let x = 0; x < 128; x += 16) {
        ctx.fillStyle = (x / 16) % 2 === 0 ? colorA : colorB;
        ctx.fillRect(x, 0, 16, 128);
      }
      const tex = this.registerTex(c, 2, 1);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Railway gravel ballast */
  public gravel(): THREE.MeshToonMaterial {
    return this.getOrCreate('gravel', () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#a89f93';
      ctx.fillRect(0, 0, 256, 256);

      for (let i = 0; i < 1800; i++) {
        const x = (i * 37 + (i >> 3) * 13) % 256;
        const y = (i * 71 + (i >> 2) * 29) % 256;
        ctx.fillStyle = i % 3 === 0 ? '#8c8378' : i % 3 === 1 ? '#c5bdb2' : '#736a60';
        ctx.fillRect(x, y, 3, 3);
      }

      const tex = this.registerTex(c, 2, 16);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Painted Japanese "止まれ" road stop sign decal */
  public tomareMarking(): THREE.MeshBasicMaterial {
    return this.getOrCreate('tomare', () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, 256, 256);

      // White stop bar
      ctx.fillStyle = '#f4f4f6';
      ctx.fillRect(16, 18, 224, 24);

      // Triangle + Kanji
      ctx.font = 'bold 46px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('止まれ', 128, 128);

      const tex = this.registerTex(c, 1, 1);
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      return new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
      });
    }) as THREE.MeshBasicMaterial;
  }

  /** School clock tower face */
  public clockFace(): THREE.MeshBasicMaterial {
    return this.getOrCreate('clockFace', () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#fdfaf2';
      ctx.beginPath();
      ctx.arc(128, 128, 120, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 10;
      ctx.strokeStyle = '#3b3530';
      ctx.stroke();

      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * Math.PI * 2;
        ctx.strokeStyle = '#2b2622';
        ctx.lineWidth = i % 3 === 0 ? 7 : 3;
        ctx.beginPath();
        ctx.moveTo(128 + Math.cos(ang) * 86, 128 + Math.sin(ang) * 86);
        ctx.lineTo(128 + Math.cos(ang) * 106, 128 + Math.sin(ang) * 106);
        ctx.stroke();
      }
      // 8:20 morning school time
      ctx.strokeStyle = '#2b2622';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(128, 128);
      ctx.lineTo(74, 152);
      ctx.stroke();
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(128, 128);
      ctx.lineTo(192, 162);
      ctx.stroke();

      const tex = this.registerTex(c, 1, 1);
      return new THREE.MeshBasicMaterial({ map: tex });
    }) as THREE.MeshBasicMaterial;
  }

  /** Custom signboard canvas texture (Goda Store, shops, station) */
  public signboard(text: string, bg: string, fg: string, border = '#3a2d24'): THREE.MeshToonMaterial {
    const key = `sign:${text}:${bg}:${fg}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 512;
      c.height = 128;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 512, 128);
      ctx.strokeStyle = border;
      ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, 502, 118);

      ctx.fillStyle = fg;
      ctx.font = 'bold 52px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 256, 66);

      const tex = this.registerTex(c, 1, 1);
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Vending machine front face (red or blue) */
  public vendingFront(bodyColor: string): THREE.MeshToonMaterial {
    const key = `vend:${bodyColor}`;
    return this.getOrCreate(key, () => {
      const c = document.createElement('canvas');
      c.width = 128;
      c.height = 256;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = bodyColor;
      ctx.fillRect(0, 0, 128, 256);

      // Display window
      ctx.fillStyle = '#eef4fa';
      ctx.fillRect(12, 16, 104, 116);
      const canColors = ['#e04b3b', '#3b9be0', '#48b863', '#f2bd3a', '#f07ea5'];
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 5; col++) {
          ctx.fillStyle = canColors[(row * 5 + col) % canColors.length];
          ctx.fillRect(18 + col * 19, 26 + row * 34, 12, 20);
        }
        ctx.fillStyle = '#333';
        ctx.fillRect(14, 50 + row * 34, 100, 4);
      }

      // Coin slot & pickup tray
      ctx.fillStyle = '#d6dce3';
      ctx.fillRect(88, 146, 26, 28);
      ctx.fillStyle = '#252930';
      ctx.fillRect(14, 192, 100, 44);

      const tex = this.registerTex(c, 1, 1);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  /** Yellow/black hazard stripe texture for railway crossing bars */
  public hazardStripe(): THREE.MeshToonMaterial {
    return this.getOrCreate('hazard', () => {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 64;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#f2cc38';
      ctx.fillRect(0, 0, 256, 64);
      ctx.fillStyle = '#262422';
      for (let x = -64; x < 320; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 24, 0);
        ctx.lineTo(x + 48, 64);
        ctx.lineTo(x + 24, 64);
        ctx.closePath();
        ctx.fill();
      }
      const tex = this.registerTex(c, 3, 1);
      return new THREE.MeshToonMaterial({
        map: tex,
        gradientMap: this.gradientMap,
      });
    }) as THREE.MeshToonMaterial;
  }

  public dispose(): void {
    for (const tex of this.textures) {
      tex.dispose();
    }
    for (const mat of this.materials.values()) {
      mat.dispose();
    }
    this.textures.length = 0;
    this.materials.clear();
  }
}
