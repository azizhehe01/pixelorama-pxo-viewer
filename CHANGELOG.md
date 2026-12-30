nemu# Changelog

All notable changes to `pixelorama-pxo-viewer` will be documented in this file.

## [0.4.3] - 2026-12-30

### Fixed
- Pre-flight lockfile cleanup in `start()`: when no Pixelorama instance is running, removes stale `.running` lockfiles left by IDE closes, reloads, or crashes before spawning headless Pixelorama.
- Quarantine recovery prompt in `start()`: if `PixMcpBridge.pck` was moved to `give_in_bug_report/`, offers a one-click **Restore & Start** action instead of timing out after 15s.
- Wait for Flatpak app teardown (`flatpak ps`) in `stop()` before clearing `.running`, and clear `.running` in `dispose()` on IDE shutdown/reload.

## [0.4.2] - 2026-12-29

### Fixed
- Properly stop Flatpak headless Pixelorama instances by waiting for `bridgePort` (`7373`) to close (falling back to `flatpak kill`), instead of only waiting for the `flatpak run` wrapper to exit.
- Remove stale `.running` lockfiles after a managed headless process stops and its port closes, preventing Pixelorama from falsely quarantining `PixMcpBridge.pck` on the next launch.
- Keep `managed` flag synced to the viewer toolbar button and add a `Stop Pixelorama` option in the `Bridge On` quick pick menu.

## [0.4.1] - 2026-12-29

### Fixed
- Graceful shutdown (`SIGTERM` with 2s timeout before `flatpak kill` / `SIGKILL`) when stopping managed headless Pixelorama, preventing stale `.running` files from triggering Pixelorama's extension quarantine on next launch.
- Clearer warning message when `bridgePort` (`7373`) does not open in time, pointing to `pix-MCP Bridge (.pck)` installation and `Show Output`.

## [0.4.0] - 2026-12-29

### Added
- Background (headless) Pixelorama runner for MCP workflows (`pix-MCP Bridge`):
  - Status bar toggle button (`$(play) Pixelorama` / `$(circle-filled) Pixelorama:7373`) available immediately on startup.
  - Compact `Run BG` / `BG On` status button inside the viewer toolbar.
  - Commands: `Start Background (Headless)`, `Stop Background`, `Toggle Background (Headless)`, and `Show Background Log`.
  - Auto-detects Pixelorama on `PATH`, macOS `/Applications`, or Linux Flatpak (`com.orama_interactive.Pixelorama`).
  - Configurable settings: `pixeloramaPxoViewer.executablePath`, `pixeloramaPxoViewer.headlessArgs`, and `pixeloramaPxoViewer.bridgePort` (default `7373`).
  - Safely detects externally launched Pixelorama instances without killing them on stop/deactivate.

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
