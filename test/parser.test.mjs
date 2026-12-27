import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import esbuild from 'esbuild';

// Bundle src/pxoParser.ts into a temp ESM module for Node testing
const outFile = path.resolve('test/.pxoParser.bundle.mjs');
await esbuild.build({
  entryPoints: ['src/pxoParser.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node18',
  outfile: outFile,
  external: ['fflate'],
});

const { parsePxo, parseTagColor } = await import(`file://${outFile}`);

try {
  // 1. Tag color parsing (RRGGBBAA, #RRGGBBAA, RRGGBB, Godot tuple)
  assert.deepEqual(parseTagColor('38b764ff'), {
    css: 'rgba(56, 183, 100, 1)',
    raw: '38B764FF',
  });
  assert.deepEqual(parseTagColor('#ff008080'), {
    css: 'rgba(255, 0, 128, 0.502)',
    raw: 'FF008080',
  });
  assert.deepEqual(parseTagColor('112233'), {
    css: '#112233',
    raw: '112233FF',
  });
  assert.deepEqual(parseTagColor('(1, 0, 0.5, 1)'), {
    css: 'rgba(255, 0, 128, 1)',
    raw: 'FF0080FF',
  });

  // 2. Build a synthetic .pxo v8 ZIP archive (2x2 sprite, 2 frames, 3 layers incl. group)
  const dataJson = {
    pxo_version: 8,
    size_x: 2,
    size_y: 2,
    fps: 12,
    layers: [
      { name: 'Background', type: 0, visible: true, opacity: 1.0, blend_mode: 0, parent: -1 },
      { name: 'FX Group', type: 1, visible: true, opacity: 0.8, blend_mode: 0, parent: -1 },
      { name: 'Sparkle', type: 0, visible: false, opacity: 0.5, blend_mode: 8, parent: 1 },
    ],
    frames: [
      { duration: 1.0, cels: [{ opacity: 1.0, z_index: 0 }, {}, { opacity: 0.75, z_index: 1 }] },
      { duration: 2.0, cels: [{ opacity: 1.0, z_index: 0 }, {}, { opacity: 1.0, z_index: 0 }] },
    ],
    tags: [
      { name: 'Idle', from: 1, to: 1, color: '38b764ff' },
      { name: 'Flash', from: 1, to: 2, color: 'ffcd75ff' },
    ],
  };

  // 2x2 RGBA8 = 16 bytes
  const f1l1 = new Uint8Array([
    255, 0, 0, 255,   0, 255, 0, 255,
    0, 0, 255, 255,   255, 255, 255, 128,
  ]);
  const f1l3 = new Uint8Array(16).fill(255);
  const f2l1 = new Uint8Array(16).fill(0);

  const archive = zipSync({
    'data.json': strToU8(JSON.stringify(dataJson)),
    'image_data/frames/1/layer_1': f1l1,
    'image_data/frames/1/layer_3': f1l3,
    'image_data/frames/2/layer_1': f2l1,
    // image_data/frames/2/layer_3 intentionally missing (empty cel)
  });

  const parsed = parsePxo(archive);

  assert.equal(parsed.pxoVersion, 8);
  assert.equal(parsed.width, 2);
  assert.equal(parsed.height, 2);
  assert.equal(parsed.fps, 12);
  assert.equal(parsed.layers.length, 3);
  assert.equal(parsed.layers[1].isGroup, true);
  assert.equal(parsed.layers[2].parent, 1);
  assert.equal(parsed.layers[2].blendMode, 'lighter');
  assert.equal(parsed.layers[2].visible, false);
  assert.equal(parsed.frames.length, 2);
  assert.equal(parsed.frames[0].cels.length, 2);
  assert.equal(parsed.frames[1].cels.length, 1);
  assert.equal(parsed.frames[1].duration, 2);
  assert.equal(parsed.nonEmptyCelCount, 3);
  assert.equal(parsed.tags.length, 2);
  assert.equal(parsed.tags[0].name, 'Idle');
  assert.equal(parsed.tags[0].color, 'rgba(56, 183, 100, 1)');
  assert.equal(parsed.warnings.length, 0);

  // Verify raw RGBA8 round-trip
  const decoded = Buffer.from(parsed.frames[0].cels[0].rgbaBase64, 'base64');
  assert.deepEqual(new Uint8Array(decoded), f1l1);

  // 3. Cropped cel (Pixelorama v1.2+ format: image_size="Vector2i(w, h)", offset="(x, y)")
  const croppedArchive = zipSync({
    'data.json': strToU8(
      JSON.stringify({
        pxo_version: 8,
        size_x: 4,
        size_y: 4,
        fps: 6,
        layers: [{ name: 'Roof', type: 0, visible: true, opacity: 1.0, blend_mode: 0, parent: -1 }],
        frames: [
          {
            duration: 1.0,
            cels: [{ opacity: 1.0, z_index: 0, image_size: 'Vector2i(2, 1)', offset: '(1, 2)' }],
          },
        ],
        tags: [],
      })
    ),
    'image_data/frames/1/layer_1': new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]),
  });
  const parsedCropped = parsePxo(croppedArchive);
  assert.equal(parsedCropped.warnings.length, 0);
  assert.equal(parsedCropped.nonEmptyCelCount, 1);
  const croppedDecoded = Buffer.from(parsedCropped.frames[0].cels[0].rgbaBase64, 'base64');
  assert.equal(croppedDecoded.length, 4 * 4 * 4);
  // Pixel at (1, 2) -> index (2*4 + 1)*4 = 36
  assert.deepEqual([...croppedDecoded.subarray(36, 40)], [255, 0, 0, 255]);
  // Pixel at (2, 2) -> index (2*4 + 2)*4 = 40
  assert.deepEqual([...croppedDecoded.subarray(40, 44)], [0, 255, 0, 255]);
  // Pixel at (0, 0) stays transparent
  assert.deepEqual([...croppedDecoded.subarray(0, 4)], [0, 0, 0, 0]);

  // 4. Full-canvas buffer with smaller/stale image_size & offset metadata
  const fullWithMetaArchive = zipSync({
    'data.json': strToU8(
      JSON.stringify({
        pxo_version: 8,
        size_x: 2,
        size_y: 2,
        fps: 6,
        layers: [{ name: 'Tool', type: 0, visible: true, opacity: 1.0, blend_mode: 0, parent: -1 }],
        frames: [
          {
            duration: 1.0,
            cels: [{ opacity: 1.0, z_index: 0, image_size: 'Vector2i(1, 1)', offset: '(1, 1)' }],
          },
        ],
        tags: [],
      })
    ),
    'image_data/frames/1/layer_1': f1l1,
  });
  const parsedFullWithMeta = parsePxo(fullWithMetaArchive);
  assert.equal(parsedFullWithMeta.warnings.length, 0);
  assert.equal(parsedFullWithMeta.nonEmptyCelCount, 1);
  assert.deepEqual(
    new Uint8Array(Buffer.from(parsedFullWithMeta.frames[0].cels[0].rgbaBase64, 'base64')),
    f1l1
  );

  // 5. Invalid inputs throw readable errors
  assert.throws(() => parsePxo(new Uint8Array()), /empty/i);
  assert.throws(() => parsePxo(strToU8('not a zip')), /extract/i);

  console.log('All pxoParser tests passed.');
} finally {
  if (fs.existsSync(outFile)) {
    fs.unlinkSync(outFile);
  }
}
