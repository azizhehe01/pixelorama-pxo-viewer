import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zlibSync } from 'fflate';
import esbuild from 'esbuild';

const outFile = path.resolve('test/.asepriteParser.bundle.mjs');
await esbuild.build({
  entryPoints: ['src/asepriteParser.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outfile: outFile,
  external: ['fflate'],
});

const { parseAseprite } = await import(`file://${outFile}`);

function makeChunk(type, payload) {
  const buf = Buffer.alloc(6 + payload.length);
  buf.writeUInt32LE(buf.length, 0);
  buf.writeUInt16LE(type, 4);
  Buffer.from(payload).copy(buf, 6);
  return buf;
}

function makeString(str) {
  const s = Buffer.from(str, 'utf8');
  const buf = Buffer.alloc(2 + s.length);
  buf.writeUInt16LE(s.length, 0);
  s.copy(buf, 2);
  return buf;
}

function makeLayerChunk({ flags = 1, type = 0, childLevel = 0, blendMode = 0, opacity = 255, name }) {
  const head = Buffer.alloc(16);
  head.writeUInt16LE(flags, 0);
  head.writeUInt16LE(type, 2);
  head.writeUInt16LE(childLevel, 4);
  head.writeUInt16LE(0, 6);
  head.writeUInt16LE(0, 8);
  head.writeUInt16LE(blendMode, 10);
  head.writeUInt8(opacity, 12);
  return makeChunk(0x2004, Buffer.concat([head, makeString(name)]));
}

function makeCompressedCelChunk({ layerIndex, x = 0, y = 0, opacity = 255, zIndex = 0, w, h, pixels }) {
  const head = Buffer.alloc(20);
  head.writeUInt16LE(layerIndex, 0);
  head.writeInt16LE(x, 2);
  head.writeInt16LE(y, 4);
  head.writeUInt8(opacity, 6);
  head.writeUInt16LE(2, 7); // compressed image
  head.writeInt16LE(zIndex, 9);
  head.writeUInt16LE(w, 16);
  head.writeUInt16LE(h, 18);
  const compressed = Buffer.from(zlibSync(pixels));
  return makeChunk(0x2005, Buffer.concat([head, compressed]));
}

function makeLinkedCelChunk({ layerIndex, linkedFrame, opacity = 255, zIndex = 0 }) {
  const head = Buffer.alloc(18);
  head.writeUInt16LE(layerIndex, 0);
  head.writeInt16LE(0, 2);
  head.writeInt16LE(0, 4);
  head.writeUInt8(opacity, 6);
  head.writeUInt16LE(1, 7); // linked cel
  head.writeInt16LE(zIndex, 9);
  head.writeUInt16LE(linkedFrame, 16);
  return makeChunk(0x2005, head);
}

function makeTagsChunk(tags) {
  const head = Buffer.alloc(10);
  head.writeUInt16LE(tags.length, 0);
  const parts = [head];
  for (const t of tags) {
    const entry = Buffer.alloc(17);
    entry.writeUInt16LE(t.from, 0);
    entry.writeUInt16LE(t.to, 2);
    entry.writeUInt8(0, 4);
    entry.writeUInt16LE(0, 5);
    entry.writeUInt8(t.r, 13);
    entry.writeUInt8(t.g, 14);
    entry.writeUInt8(t.b, 15);
    parts.push(entry, makeString(t.name));
  }
  return makeChunk(0x2018, Buffer.concat(parts));
}

function makePaletteChunk(colors) {
  const head = Buffer.alloc(20);
  head.writeUInt32LE(colors.length, 0);
  head.writeUInt32LE(0, 4);
  head.writeUInt32LE(colors.length - 1, 8);
  const parts = [head];
  for (const [r, g, b, a] of colors) {
    const entry = Buffer.alloc(6);
    entry.writeUInt16LE(0, 0);
    entry.writeUInt8(r, 2);
    entry.writeUInt8(g, 3);
    entry.writeUInt8(b, 4);
    entry.writeUInt8(a, 5);
    parts.push(entry);
  }
  return makeChunk(0x2019, Buffer.concat(parts));
}

function makeFrame(durationMs, chunks) {
  const payload = Buffer.concat(chunks);
  const head = Buffer.alloc(16);
  head.writeUInt32LE(16 + payload.length, 0);
  head.writeUInt16LE(0xf1fa, 4);
  head.writeUInt16LE(chunks.length, 6);
  head.writeUInt16LE(durationMs, 8);
  head.writeUInt32LE(chunks.length, 12);
  return Buffer.concat([head, payload]);
}

function makeAsepriteFile({ width, height, colorDepth, transparentIndex = 0, frames }) {
  const body = Buffer.concat(frames);
  const head = Buffer.alloc(128);
  head.writeUInt32LE(128 + body.length, 0);
  head.writeUInt16LE(0xa5e0, 4);
  head.writeUInt16LE(frames.length, 6);
  head.writeUInt16LE(width, 8);
  head.writeUInt16LE(height, 10);
  head.writeUInt16LE(colorDepth, 12);
  head.writeUInt8(transparentIndex, 28);
  return new Uint8Array(Buffer.concat([head, body]));
}

try {
  // 1. 32-bit RGBA with group layer, compressed cel, linked cel, tags, duration multiplier
  const celPixels = new Uint8Array([
    255, 0, 0, 255,   0, 255, 0, 255,
    0, 0, 255, 255,   255, 255, 255, 255,
  ]);
  const rgbaFile = makeAsepriteFile({
    width: 4,
    height: 4,
    colorDepth: 32,
    frames: [
      makeFrame(100, [
        makeLayerChunk({ name: 'Group', type: 1, childLevel: 0, flags: 1, opacity: 255 }),
        makeLayerChunk({ name: 'Body', type: 0, childLevel: 1, flags: 1, opacity: 128, blendMode: 1 }),
        makeTagsChunk([{ name: 'Walk', from: 0, to: 1, r: 56, g: 183, b: 100 }]),
        makeCompressedCelChunk({ layerIndex: 1, x: 1, y: 1, w: 2, h: 2, pixels: celPixels }),
      ]),
      makeFrame(200, [
        makeLinkedCelChunk({ layerIndex: 1, linkedFrame: 0 }),
      ]),
    ],
  });

  const parsed = parseAseprite(rgbaFile);
  assert.equal(parsed.formatLabel, 'ASE 32b');
  assert.equal(parsed.width, 4);
  assert.equal(parsed.height, 4);
  assert.equal(parsed.fps, 10);
  assert.equal(parsed.layers.length, 2);
  assert.equal(parsed.layers[0].isGroup, true);
  assert.equal(parsed.layers[1].parent, 0);
  assert.equal(parsed.layers[1].blendMode, 'multiply');
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.frames[1].duration, 2);
  assert.equal(parsed.frames[0].cels.length, 1);
  assert.equal(parsed.frames[1].cels.length, 1);
  assert.equal(parsed.frames[0].cels[0].rgbaBase64, parsed.frames[1].cels[0].rgbaBase64);
  assert.equal(parsed.tags.length, 1);
  assert.equal(parsed.tags[0].name, 'Walk');
  assert.equal(parsed.tags[0].from, 1);
  assert.equal(parsed.tags[0].to, 2);
  assert.equal(parsed.tags[0].color, 'rgba(56, 183, 100, 1)');

  const decoded = Buffer.from(parsed.frames[0].cels[0].rgbaBase64, 'base64');
  // Top-left of cel at (1, 1) in 4x4 canvas -> offset (1*4 + 1)*4 = 20
  assert.deepEqual([...decoded.subarray(20, 24)], [255, 0, 0, 255]);
  // (0, 0) should be transparent
  assert.deepEqual([...decoded.subarray(0, 4)], [0, 0, 0, 0]);

  // 2. 8-bit Indexed mode with palette + transparent index
  const indexedFile = makeAsepriteFile({
    width: 2,
    height: 1,
    colorDepth: 8,
    transparentIndex: 0,
    frames: [
      makeFrame(100, [
        makePaletteChunk([
          [0, 0, 0, 255], // index 0 = transparent on non-bg layer
          [255, 128, 0, 255], // index 1 = orange
        ]),
        makeLayerChunk({ name: 'Sprite', type: 0, flags: 1 }),
        makeCompressedCelChunk({ layerIndex: 0, w: 2, h: 1, pixels: new Uint8Array([0, 1]) }),
      ]),
    ],
  });

  const parsedIdx = parseAseprite(indexedFile);
  assert.equal(parsedIdx.formatLabel, 'ASE 8b');
  const idxDecoded = Buffer.from(parsedIdx.frames[0].cels[0].rgbaBase64, 'base64');
  assert.deepEqual([...idxDecoded.subarray(0, 4)], [0, 0, 0, 0]);
  assert.deepEqual([...idxDecoded.subarray(4, 8)], [255, 128, 0, 255]);

  // 3. Invalid inputs
  assert.throws(() => parseAseprite(new Uint8Array(10)), /shorter than 128/i);
  const badMagic = new Uint8Array(128);
  assert.throws(() => parseAseprite(badMagic), /0xA5E0/i);

  console.log('All asepriteParser tests passed.');
} finally {
  if (fs.existsSync(outFile)) {
    fs.unlinkSync(outFile);
  }
}
