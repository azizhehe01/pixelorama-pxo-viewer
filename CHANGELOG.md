# Changelog

All notable changes to `pixelorama-pxo-viewer` will be documented in this file.

## [0.1.0] - 2026-12-24

### Added
- Custom readonly editor (`pixeloramaPxoViewer.preview`) for `.pxo` files.
- `.pxo` v8 ZIP parser supporting `data.json` (`size_x`, `size_y`, `fps`, `layers`, `frames`, `tags` with `RRGGBBAA` colors) and raw RGBA8 buffers in `image_data/frames/<1-indexed>/layer_<1-indexed>`.
- HTML5 Canvas viewer with nearest-neighbor zoom, pan, pixel grid overlay, and theme-aware transparency checkerboard.
- Layer inspector with group hierarchy and visibility toggles.
- Animation playback controls (play/pause, frame stepping, scrubber, FPS override, duration multipliers) and clickable animation tags.
- Canvas metadata readout and hovered pixel coordinate/hex inspector.
- Packaging and publishing configuration for `.vsix`, VS Code Marketplace, and Open VSX.
