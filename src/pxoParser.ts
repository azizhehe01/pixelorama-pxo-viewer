import { strFromU8, unzipSync } from 'fflate';

export interface PxoLayer {
  index: number;
  name: string;
  type: number;
  isGroup: boolean;
  visible: boolean;
  opacity: number;
  blendMode: string;
  parent: number;
}

export interface PxoTag {
  name: string;
  from: number; // 1-indexed inclusive
  to: number; // 1-indexed inclusive
  color: string; // CSS hex/rgba string
  rawColor: string;
}

export interface PxoCelData {
  layerIndex: number;
  opacity: number;
  zIndex: number;
  rgbaBase64: string;
}

export interface PxoFrame {
  index: number; // 0-indexed
  duration: number; // multiplier relative to fps
  cels: PxoCelData[];
}

export interface ParsedPxoDocument {
  pxoVersion: number;
  formatLabel?: string;
  width: number;
  height: number;
  fps: number;
  layers: PxoLayer[];
  frames: PxoFrame[];
  tags: PxoTag[];
  fileSizeBytes: number;
  nonEmptyCelCount: number;
  warnings: string[];
}

interface RawPxoLayer {
  name?: unknown;
  type?: unknown;
  visible?: unknown;
  opacity?: unknown;
  blend_mode?: unknown;
  parent?: unknown;
}

interface RawPxoCel {
  opacity?: unknown;
  z_index?: unknown;
  image_size?: unknown;
  offset?: unknown;
}

interface RawPxoFrame {
  duration?: unknown;
  cels?: unknown;
}

interface RawPxoTag {
  name?: unknown;
  from?: unknown;
  to?: unknown;
  color?: unknown;
}

interface RawPxoDataJson {
  pxo_version?: unknown;
  size_x?: unknown;
  size_y?: unknown;
  fps?: unknown;
  layers?: unknown;
  frames?: unknown;
  tags?: unknown;
}

const BLEND_MODE_MAP: Record<number, string> = {
  0: 'source-over',
  1: 'darken',
  2: 'multiply',
  3: 'color-burn',
  4: 'multiply',
  5: 'lighten',
  6: 'screen',
  7: 'color-dodge',
  8: 'lighter',
  9: 'overlay',
  10: 'soft-light',
  11: 'hard-light',
  12: 'difference',
  13: 'exclusion',
  14: 'hue',
  15: 'saturation',
  16: 'color',
  17: 'luminosity',
  18: 'destination-out',
};

function normalizeZipPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

function clamp01(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

function asPositiveInt(value: unknown, fieldName: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid or missing "${fieldName}" in data.json.`);
  }
  return Math.round(value);
}

/**
 * Converts Pixelorama RRGGBBAA hex color string (with or without leading '#')
 * into a CSS color string usable in modern browsers / Electron webviews.
 */
export function parseTagColor(raw: unknown): { css: string; raw: string } {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { css: '#4ec9b0', raw: '4ec9b0ff' };
  }
  const trimmed = raw.trim();
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;

  if (/^[0-9a-fA-F]{8}$/.test(hex)) {
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = +(parseInt(hex.slice(6, 8), 16) / 255).toFixed(3);
    return {
      css: `rgba(${r}, ${g}, ${b}, ${a})`,
      raw: hex.toUpperCase(),
    };
  }

  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    return {
      css: `#${hex.toLowerCase()}`,
      raw: `${hex.toUpperCase()}FF`,
    };
  }

  // Fallback for older Godot Color tuple format: "(r, g, b, a)"
  const tupleMatch = trimmed.match(
    /^\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/
  );
  if (tupleMatch) {
    const r = Math.round(clamp01(parseFloat(tupleMatch[1]), 0) * 255);
    const g = Math.round(clamp01(parseFloat(tupleMatch[2]), 0) * 255);
    const b = Math.round(clamp01(parseFloat(tupleMatch[3]), 0) * 255);
    const a = tupleMatch[4] !== undefined ? clamp01(parseFloat(tupleMatch[4]), 1) : 1;
    const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
    return {
      css: `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`,
      raw: `${toHex(r)}${toHex(g)}${toHex(b)}${toHex(Math.round(a * 255))}`,
    };
  }

  return { css: '#4ec9b0', raw: trimmed };
}

/**
 * Parses Godot Vector2i/Vector2 strings like "Vector2i(153, 24)" or "(4, 94)"
 * or plain { x, y } objects.
 */
function parseVector2(value: unknown): { x: number; y: number } | null {
  if (typeof value === 'string') {
    const match = value.match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
    if (match) {
      return {
        x: Math.round(parseFloat(match[1])),
        y: Math.round(parseFloat(match[2])),
      };
    }
  } else if (value && typeof value === 'object') {
    const obj = value as { x?: unknown; y?: unknown };
    if (typeof obj.x === 'number' && typeof obj.y === 'number') {
      return {
        x: Math.round(obj.x),
        y: Math.round(obj.y),
      };
    }
  }
  return null;
}

function blitCelToCanvas(
  src: Uint8Array,
  celW: number,
  celH: number,
  offsetX: number,
  offsetY: number,
  canvasW: number,
  canvasH: number
): Uint8Array {
  const out = new Uint8Array(canvasW * canvasH * 4);
  for (let y = 0; y < celH; y++) {
    const dstY = offsetY + y;
    if (dstY < 0 || dstY >= canvasH) continue;
    const srcRowStart = y * celW * 4;
    const copyStartX = Math.max(0, -offsetX);
    const copyEndX = Math.min(celW, canvasW - offsetX);
    if (copyEndX <= copyStartX) continue;
    const srcStart = srcRowStart + copyStartX * 4;
    const srcEnd = srcRowStart + copyEndX * 4;
    const dstStart = (dstY * canvasW + offsetX + copyStartX) * 4;
    out.set(src.subarray(srcStart, srcEnd), dstStart);
  }
  return out;
}

function uint8ToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

export function parsePxo(bytes: Uint8Array): ParsedPxoDocument {
  if (bytes.byteLength === 0) {
    throw new Error('The .pxo file is empty.');
  }

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to extract .pxo ZIP archive: ${detail}`);
  }

  const files = new Map<string, Uint8Array>();
  for (const [key, value] of Object.entries(unzipped)) {
    files.set(normalizeZipPath(key), value);
  }

  const dataJsonBytes = files.get('data.json');
  if (!dataJsonBytes) {
    throw new Error('Invalid .pxo archive: missing "data.json".');
  }

  let rawData: RawPxoDataJson;
  try {
    rawData = JSON.parse(strFromU8(dataJsonBytes)) as RawPxoDataJson;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse "data.json": ${detail}`);
  }

  const warnings: string[] = [];
  const pxoVersion = typeof rawData.pxo_version === 'number' ? rawData.pxo_version : 0;
  if (pxoVersion !== 8) {
    warnings.push(
      `This file uses pxo_version ${pxoVersion || 'unknown'}. Viewer is optimized for version 8 and rendering may differ.`
    );
  }

  const width = asPositiveInt(rawData.size_x, 'size_x');
  const height = asPositiveInt(rawData.size_y, 'size_y');
  const expectedByteLength = width * height * 4;

  const fps =
    typeof rawData.fps === 'number' && Number.isFinite(rawData.fps) && rawData.fps > 0
      ? rawData.fps
      : 6;

  const rawLayers = Array.isArray(rawData.layers) ? (rawData.layers as RawPxoLayer[]) : [];
  const layers: PxoLayer[] = rawLayers.map((layer, index) => {
    const type = typeof layer.type === 'number' ? layer.type : 0;
    const blendModeId = typeof layer.blend_mode === 'number' ? layer.blend_mode : 0;
    const parent = typeof layer.parent === 'number' ? layer.parent : -1;
    return {
      index,
      name: typeof layer.name === 'string' && layer.name.trim() ? layer.name : `Layer ${index + 1}`,
      type,
      isGroup: type === 1,
      visible: typeof layer.visible === 'boolean' ? layer.visible : true,
      opacity: clamp01(layer.opacity, 1),
      blendMode: BLEND_MODE_MAP[blendModeId] ?? 'source-over',
      parent: parent >= 0 && parent < rawLayers.length && parent !== index ? parent : -1,
    };
  });

  const rawFrames = Array.isArray(rawData.frames) ? (rawData.frames as RawPxoFrame[]) : [];
  if (rawFrames.length === 0) {
    throw new Error('Invalid .pxo archive: no frames defined in data.json.');
  }

  let nonEmptyCelCount = 0;
  const frames: PxoFrame[] = rawFrames.map((frame, frameIndex) => {
    const duration =
      typeof frame.duration === 'number' && Number.isFinite(frame.duration) && frame.duration > 0
        ? frame.duration
        : 1;
    const rawCels = Array.isArray(frame.cels) ? (frame.cels as RawPxoCel[]) : [];
    const cels: PxoCelData[] = [];

    for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
      const layer = layers[layerIndex];
      if (layer.isGroup) {
        continue;
      }

      const entryPath = `image_data/frames/${frameIndex + 1}/layer_${layerIndex + 1}`;
      const pixelBytes = files.get(entryPath);
      if (!pixelBytes || pixelBytes.byteLength === 0) {
        continue;
      }

      const rawCel = rawCels[layerIndex];
      const celSize = parseVector2(rawCel?.image_size);
      const celOffset = parseVector2(rawCel?.offset) ?? { x: 0, y: 0 };

      let finalBytes: Uint8Array;
      if (celSize && celSize.x > 0 && celSize.y > 0 && pixelBytes.byteLength === celSize.x * celSize.y * 4) {
        if (celSize.x === width && celSize.y === height && celOffset.x === 0 && celOffset.y === 0) {
          finalBytes = pixelBytes;
        } else {
          finalBytes = blitCelToCanvas(
            pixelBytes,
            celSize.x,
            celSize.y,
            celOffset.x,
            celOffset.y,
            width,
            height
          );
        }
      } else if (pixelBytes.byteLength === expectedByteLength) {
        // Buffer already matches full canvas even if image_size/offset metadata is smaller/stale
        finalBytes = pixelBytes;
      } else {
        warnings.push(
          `Skipped ${entryPath}: expected ${expectedByteLength} RGBA8 bytes` +
            (celSize ? ` (or cropped ${celSize.x}x${celSize.y} = ${celSize.x * celSize.y * 4} bytes)` : '') +
            `, got ${pixelBytes.byteLength}.`
        );
        continue;
      }

      const opacity = clamp01(rawCel?.opacity, 1);
      const zIndex = typeof rawCel?.z_index === 'number' && Number.isFinite(rawCel.z_index) ? rawCel.z_index : 0;

      cels.push({
        layerIndex,
        opacity,
        zIndex,
        rgbaBase64: uint8ToBase64(finalBytes),
      });
      nonEmptyCelCount++;
    }

    // Respect cel z_index ordering while preserving layer order for ties
    cels.sort((a, b) => a.zIndex - b.zIndex || a.layerIndex - b.layerIndex);

    return {
      index: frameIndex,
      duration,
      cels,
    };
  });

  const rawTags = Array.isArray(rawData.tags) ? (rawData.tags as RawPxoTag[]) : [];
  const tags: PxoTag[] = rawTags
    .map((tag, index) => {
      const from =
        typeof tag.from === 'number' && Number.isFinite(tag.from)
          ? Math.max(1, Math.min(frames.length, Math.round(tag.from)))
          : 1;
      const to =
        typeof tag.to === 'number' && Number.isFinite(tag.to)
          ? Math.max(from, Math.min(frames.length, Math.round(tag.to)))
          : from;
      const color = parseTagColor(tag.color);
      return {
        name: typeof tag.name === 'string' && tag.name.trim() ? tag.name : `Tag ${index + 1}`,
        from,
        to,
        color: color.css,
        rawColor: color.raw,
      };
    });

  return {
    pxoVersion,
    formatLabel: `PXO v${pxoVersion || '?'}`,
    width,
    height,
    fps,
    layers,
    frames,
    tags,
    fileSizeBytes: bytes.byteLength,
    nonEmptyCelCount,
    warnings,
  };
}
