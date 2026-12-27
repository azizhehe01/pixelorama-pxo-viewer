nemu# Changelog

All notable changes to `pixelorama-pxo-viewer` will be documented in this file.

## [0.3.0] - 2026-12-27

### Added
- Expandable Pixelorama-style per-frame thumbnail grid inside active Animation Tags: clicking a tag filters playback and reveals clickable square frame boxes with crisp nearest-neighbor previews, theme-aware checkerboards, frame numbers, and active-frame highlight. Thumbnails update live when layer visibility changes.

## [0.2.2] - 2026-12-27

### Fixed
- Allow full-canvas RGBA8 cel buffers even when `data.json` contains smaller or non-matching `image_size`/`offset` metadata (fixes skipped frames in files like `fantasy_pickaxe_action.pxo`).

## [0.2.1] - 2026-12-25

### Fixed
- Support trimmed/cropped cels in Pixelorama v1.2+ `.pxo` v8 files (`image_size: "Vector2i(w, h)"` and `offset: "(x, y)"`), blitting each cel accurately onto the full canvas instead of skipping it.

## [0.2.0] - 2026-12-24

### Added
- Support for Aseprite (`.ase` and `.aseprite`) binary files: RGBA (32-bit), Grayscale+Alpha (16-bit), and Indexed (8-bit) color modes, palette chunks (`0x2019`, `0x0004`, `0x0011`), compressed & raw & linked cels, layer hierarchy & blend modes, frame durations, and animation tags (`0x2018`).
- Format badge and Canvas Info readout now display `PXO v8` or `ASE <depth>b`.
- Unit tests for Aseprite binary parser (`test/aseprite.test.mjs`).

## [0.1.0] - 2026-12-24

### Added
- Custom readonly editor (`pixeloramaPxoViewer.preview`) for `.pxo` files.
- `.pxo` v8 ZIP parser supporting `data.json` (`size_x`, `size_y`, `fps`, `layers`, `frames`, `tags` with `RRGGBBAA` colors) and raw RGBA8 buffers in `image_data/frames/<1-indexed>/layer_<1-indexed>`.
- HTML5 Canvas viewer with nearest-neighbor zoom, pan, pixel grid overlay, and theme-aware transparency checkerboard.
- Layer inspector with group hierarchy and visibility toggles.
- Animation playback controls (play/pause, frame stepping, scrubber, FPS override, duration multipliers) and clickable animation tags.
- Canvas metadata readout and hovered pixel coordinate/hex inspector.
- Packaging and publishing configuration for `.vsix`, VS Code Marketplace, and Open VSX.
