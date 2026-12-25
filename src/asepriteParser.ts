import { unzlibSync } from 'fflate';
import { ParsedPxoDocument, PxoCelData, PxoFrame, PxoLayer, PxoTag } from './pxoParser';

const ASE_FILE_MAGIC = 0xa5e0;
const ASE_FRAME_MAGIC = 0xf1fa;

const CHUNK_OLD_PALETTE_4 = 0x0004;
const CHUNK_OLD_PALETTE_11 = 0x0011;
const CHUNK_LAYER = 0x2004;
const CHUNK_CEL = 0x2005;
const CHUNK_TAGS = 0x2018;
const CHUNK_PALETTE = 0x2019;

const ASE_BLEND_MODE_MAP: Record<number, string> = {
  0: 'source-over', // Normal
  1: 'multiply', // Multiply
  2: 'screen', // Screen
  3: 'overlay', // Overlay
  4: 'darken', // Darken
  5: 'lighten', // Lighten
  6: 'color-dodge', // Color Dodge
  7: 'color-burn', // Color Burn
  8: 'hard-light', // Hard Light
  9: 'soft-light', // Soft Light
  10: 'difference', // Difference
  11: 'exclusion', // Exclusion
  12: 'hue', // Hue
  13: 'saturation', // Saturation
  14: 'color', // Color
  15: 'luminosity', // Luminosity
  16: 'lighter', // Addition
  17: 'source-over', // Subtract (no native Canvas 2D composite op)
  18: 'source-over', // Divide (no native Canvas 2D composite op)
};

class BinaryReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length(): number {
    return this.bytes.byteLength;
  }

  u8(offset: number): number {
    return this.view.getUint8(offset);
  }

  u16(offset: number): number {
    return this.view.getUint16(offset, true);
  }

  i16(offset: number): number {
    return this.view.getInt16(offset, true);
  }

  u32(offset: number): number {
    return this.view.getUint32(offset, true);
  }

  subarray(start: number, end: number): Uint8Array {
    return this.bytes.subarray(start, end);
  }

  string(offset: number): { value: string; nextOffset: number } {
    if (offset + 2 > this.bytes.byteLength) {
      return { value: '', nextOffset: this.bytes.byteLength };
    }
    const len = this.u16(offset);
    const start = offset + 2;
    const end = Math.min(this.bytes.byteLength, start + len);
    const value = Buffer.from(this.bytes.buffer, this.bytes.byteOffset + start, end - start).toString('utf8');
    return { value, nextOffset: end };
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
}

function parseOldPalette(reader: BinaryReader, offset: number, end: number, palette: Uint8Array[]): void {
  if (offset + 2 > end) return;
  const numPackets = reader.u16(offset);
  let pos = offset + 2;
  let index = 0;

  for (let p = 0; p < numPackets && pos + 2 <= end; p++) {
    const skip = reader.u8(pos);
    let count = reader.u8(pos + 1);
    pos += 2;
    index += skip;
    if (count === 0) count = 256;

    for (let i = 0; i < count && pos + 3 <= end; i++) {
      const r = reader.u8(pos);
      const g = reader.u8(pos + 1);
      const b = reader.u8(pos + 2);
      pos += 3;
      if (index < palette.length) {
        palette[index] = new Uint8Array([r, g, b, 255]);
      }
      index++;
    }
  }
}

function parsePaletteChunk(reader: BinaryReader, offset: number, end: number, palette: Uint8Array[]): void {
  if (offset + 20 > end) return;
  const newSize = reader.u32(offset);
  const firstColor = reader.u32(offset + 4);
  const lastColor = reader.u32(offset + 8);
  let pos = offset + 20;

  while (palette.length < newSize) {
    palette.push(new Uint8Array([0, 0, 0, 255]));
  }

  for (let i = firstColor; i <= lastColor && pos + 6 <= end; i++) {
    const flags = reader.u16(pos);
    const r = reader.u8(pos + 2);
    const g = reader.u8(pos + 3);
    const b = reader.u8(pos + 4);
    const a = reader.u8(pos + 5);
    pos += 6;

    if (flags & 1) {
      const str = reader.string(pos);
      pos = str.nextOffset;
    }

    if (i < palette.length) {
      palette[i] = new Uint8Array([r, g, b, a]);
    }
  }
}

function convertCelToRgba(
  src: Uint8Array,
  celW: number,
  celH: number,
  celX: number,
  celY: number,
  canvasW: number,
  canvasH: number,
  colorDepth: number,
  palette: Uint8Array[],
  transparentIndex: number,
  isBackgroundLayer: boolean
): Uint8Array {
  const out = new Uint8Array(canvasW * canvasH * 4);
  const bytesPerPixel = colorDepth === 32 ? 4 : colorDepth === 16 ? 2 : 1;

  for (let y = 0; y < celH; y++) {
    const dstY = celY + y;
    if (dstY < 0 || dstY >= canvasH) continue;

    for (let x = 0; x < celW; x++) {
      const dstX = celX + x;
      if (dstX < 0 || dstX >= canvasW) continue;

      const srcIdx = (y * celW + x) * bytesPerPixel;
      const dstIdx = (dstY * canvasW + dstX) * 4;
      if (srcIdx + bytesPerPixel > src.byteLength) continue;

      if (colorDepth === 32) {
        out[dstIdx] = src[srcIdx];
        out[dstIdx + 1] = src[srcIdx + 1];
        out[dstIdx + 2] = src[srcIdx + 2];
        out[dstIdx + 3] = src[srcIdx + 3];
      } else if (colorDepth === 16) {
        const val = src[srcIdx];
        const alpha = src[srcIdx + 1];
        out[dstIdx] = val;
        out[dstIdx + 1] = val;
        out[dstIdx + 2] = val;
        out[dstIdx + 3] = alpha;
      } else {
        const palIdx = src[srcIdx];
        if (!isBackgroundLayer && palIdx === transparentIndex) {
          continue;
        }
        const color = palette[palIdx];
        if (color) {
          out[dstIdx] = color[0];
          out[dstIdx + 1] = color[1];
          out[dstIdx + 2] = color[2];
          out[dstIdx + 3] = color[3];
        }
      }
    }
  }

  return out;
}

export function parseAseprite(bytes: Uint8Array): ParsedPxoDocument {
  if (bytes.byteLength < 128) {
    throw new Error('Invalid .aseprite file: header is shorter than 128 bytes.');
  }

  const reader = new BinaryReader(bytes);
  const magic = reader.u16(4);
  if (magic !== ASE_FILE_MAGIC) {
    throw new Error(
      `Invalid .aseprite file: expected magic 0xA5E0, got 0x${magic.toString(16).toUpperCase()}.`
    );
  }

  const frameCount = reader.u16(6);
  const width = reader.u16(8);
  const height = reader.u16(10);
  const colorDepth = reader.u16(12);
  const transparentIndex = reader.u8(28);
  const rawNumColors = reader.u16(32);
  const numColors = rawNumColors === 0 ? 256 : rawNumColors;

  if (width <= 0 || height <= 0) {
    throw new Error('Invalid .aseprite file: canvas width/height must be positive.');
  }
  if (frameCount <= 0) {
    throw new Error('Invalid .aseprite file: no frames found.');
  }
  if (colorDepth !== 32 && colorDepth !== 16 && colorDepth !== 8) {
    throw new Error(`Unsupported .aseprite color depth: ${colorDepth}-bit.`);
  }

  const warnings: string[] = [];
  const palette: Uint8Array[] = Array.from({ length: Math.max(256, numColors) }, () =>
    new Uint8Array([0, 0, 0, 255])
  );
  const layers: PxoLayer[] = [];
  const layerFlags: number[] = [];
  const parentStack: number[] = []; // layer index per childLevel
  const tags: PxoTag[] = [];
  const frameDurationsMs: number[] = [];
  const frameCels: PxoCelData[][] = [];
  const celLookup = new Map<string, PxoCelData>(); // `${frameIdx}:${layerIdx}` for linked cels
  let hasOldPalette = false;
  let hasNewPalette = false;
  let tilemapWarned = false;

  let frameOffset = 128;

  for (let frameIdx = 0; frameIdx < frameCount; frameIdx++) {
    if (frameOffset + 16 > reader.length) {
      warnings.push(`Truncated file at frame ${frameIdx + 1}.`);
      break;
    }

    const bytesInFrame = reader.u32(frameOffset);
    const frameMagic = reader.u16(frameOffset + 4);
    if (frameMagic !== ASE_FRAME_MAGIC) {
      throw new Error(
        `Invalid frame header at frame ${frameIdx + 1}: expected 0xF1FA, got 0x${frameMagic.toString(16).toUpperCase()}.`
      );
    }

    const oldChunkCount = reader.u16(frameOffset + 6);
    const durationMs = reader.u16(frameOffset + 8);
    const newChunkCount = reader.u32(frameOffset + 12);
    const chunkCount = newChunkCount === 0 ? oldChunkCount : newChunkCount;

    frameDurationsMs.push(durationMs > 0 ? durationMs : 100);
    const cels: PxoCelData[] = [];
    frameCels.push(cels);

    const frameEnd = Math.min(reader.length, frameOffset + bytesInFrame);
    let chunkOffset = frameOffset + 16;

    for (let c = 0; c < chunkCount && chunkOffset + 6 <= frameEnd; c++) {
      const chunkSize = reader.u32(chunkOffset);
      const chunkType = reader.u16(chunkOffset + 4);
      if (chunkSize < 6) break;

      const dataStart = chunkOffset + 6;
      const dataEnd = Math.min(frameEnd, chunkOffset + chunkSize);

      switch (chunkType) {
        case CHUNK_OLD_PALETTE_4:
        case CHUNK_OLD_PALETTE_11: {
          if (!hasNewPalette) {
            parseOldPalette(reader, dataStart, dataEnd, palette);
            hasOldPalette = true;
          }
          break;
        }
        case CHUNK_PALETTE: {
          parsePaletteChunk(reader, dataStart, dataEnd, palette);
          hasNewPalette = true;
          break;
        }
        case CHUNK_LAYER: {
          if (dataStart + 16 <= dataEnd) {
            const flags = reader.u16(dataStart);
            const rawType = reader.u16(dataStart + 2);
            const childLevel = reader.u16(dataStart + 4);
            const blendModeId = reader.u16(dataStart + 10);
            const opacityByte = reader.u8(dataStart + 12);
            const { value: rawName } = reader.string(dataStart + 16);

            const layerIndex = layers.length;
            const parent = childLevel > 0 ? (parentStack[childLevel - 1] ?? -1) : -1;
            parentStack[childLevel] = layerIndex;
            parentStack.length = childLevel + 1;

            layers.push({
              index: layerIndex,
              name: rawName.trim() || `Layer ${layerIndex + 1}`,
              type: rawType,
              isGroup: rawType === 1,
              visible: (flags & 1) !== 0,
              opacity: opacityByte / 255,
              blendMode: ASE_BLEND_MODE_MAP[blendModeId] ?? 'source-over',
              parent,
            });
            layerFlags.push(flags);
          }
          break;
        }
        case CHUNK_CEL: {
          if (dataStart + 16 <= dataEnd) {
            const layerIndex = reader.u16(dataStart);
            const celX = reader.i16(dataStart + 2);
            const celY = reader.i16(dataStart + 4);
            const opacityByte = reader.u8(dataStart + 6);
            const celType = reader.u16(dataStart + 7);
            const zIndex = reader.i16(dataStart + 9);
            const contentStart = dataStart + 16;

            if (celType === 1 && contentStart + 2 <= dataEnd) {
              // Linked cel
              const linkedFrame = reader.u16(contentStart);
              const ref = celLookup.get(`${linkedFrame}:${layerIndex}`);
              if (ref) {
                const linkedCel: PxoCelData = {
                  layerIndex,
                  opacity: opacityByte / 255,
                  zIndex,
                  rgbaBase64: ref.rgbaBase64,
                };
                cels.push(linkedCel);
                celLookup.set(`${frameIdx}:${layerIndex}`, linkedCel);
              }
            } else if ((celType === 0 || celType === 2) && contentStart + 4 <= dataEnd) {
              const celW = reader.u16(contentStart);
              const celH = reader.u16(contentStart + 2);
              const pixelStart = contentStart + 4;
              const rawSlice = reader.subarray(pixelStart, dataEnd);

              let pixelBytes: Uint8Array;
              if (celType === 2) {
                try {
                  pixelBytes = unzlibSync(rawSlice);
                } catch (err) {
                  const detail = err instanceof Error ? err.message : String(err);
                  warnings.push(
                    `Failed to decompress cel at frame ${frameIdx + 1}, layer ${layerIndex + 1}: ${detail}`
                  );
                  break;
                }
              } else {
                pixelBytes = rawSlice;
              }

              const isBg = ((layerFlags[layerIndex] ?? 0) & 8) !== 0;
              const rgba = convertCelToRgba(
                pixelBytes,
                celW,
                celH,
                celX,
                celY,
                width,
                height,
                colorDepth,
                palette,
                transparentIndex,
                isBg
              );

              const celData: PxoCelData = {
                layerIndex,
                opacity: opacityByte / 255,
                zIndex,
                rgbaBase64: uint8ToBase64(rgba),
              };
              cels.push(celData);
              celLookup.set(`${frameIdx}:${layerIndex}`, celData);
            } else if (celType === 3 && !tilemapWarned) {
              warnings.push('Tilemap cels are not yet rendered in this viewer.');
              tilemapWarned = true;
            }
          }
          break;
        }
        case CHUNK_TAGS: {
          if (dataStart + 10 <= dataEnd) {
            const numTags = reader.u16(dataStart);
            let pos = dataStart + 10;

            for (let t = 0; t < numTags && pos + 17 <= dataEnd; t++) {
              const fromFrame = reader.u16(pos);
              const toFrame = reader.u16(pos + 2);
              const r = reader.u8(pos + 13);
              const g = reader.u8(pos + 14);
              const b = reader.u8(pos + 15);
              const nameRes = reader.string(pos + 17);
              pos = nameRes.nextOffset;

              const from = Math.max(1, Math.min(frameCount, fromFrame + 1));
              const to = Math.max(from, Math.min(frameCount, toFrame + 1));
              tags.push({
                name: nameRes.value.trim() || `Tag ${t + 1}`,
                from,
                to,
                color: `rgba(${r}, ${g}, ${b}, 1)`,
                rawColor: `${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}FF`,
              });
            }
          }
          break;
        }
      }

      chunkOffset += chunkSize;
    }

    frameOffset += bytesInFrame;
  }

  if (colorDepth === 8 && !hasNewPalette && !hasOldPalette) {
    warnings.push('Indexed sprite has no palette chunk; colors may appear black.');
  }

  const baseDurationMs = frameDurationsMs[0] || 100;
  const fps = Math.max(0.5, Math.min(120, Math.round((1000 / baseDurationMs) * 100) / 100));

  let nonEmptyCelCount = 0;
  const frames: PxoFrame[] = frameCels.map((cels, index) => {
    cels.sort((a, b) => a.zIndex - b.zIndex || a.layerIndex - b.layerIndex);
    nonEmptyCelCount += cels.length;
    const durMs = frameDurationsMs[index] ?? baseDurationMs;
    return {
      index,
      duration: Math.max(0.05, +(durMs / baseDurationMs).toFixed(3)),
      cels,
    };
  });

  return {
    pxoVersion: 0,
    formatLabel: `ASE ${colorDepth}b`,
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
