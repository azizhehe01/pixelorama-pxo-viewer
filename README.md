# Pixelorama PXO Viewer

Preview Pixelorama (`.pxo`) pixel art and animations directly inside the editor area of VS Code and Open VSX compatible IDEs (Cursor, VSCodium, Windsurf, etc.).

## Features

- **Native `.pxo` v8 support**: Reads `.pxo` ZIP archives (`data.json` + raw RGBA8 byte buffers under `image_data/frames/<1-indexed>/layer_<1-indexed>`).
- **Crisp nearest-neighbor zoom**: Mouse wheel zoom anchored at cursor, integer-friendly Fit (`0`), `1:1` actual size (`1`), and click-drag panning.
- **Pixel grid overlay**: Toggleable pixel grid rendered cleanly at screen coordinates when zoomed to 4x or higher (`G`).
- **Transparency checkerboard**: Toggleable checkerboard background that adapts to light and dark IDE themes (`C`).
- **Layer visibility toggles**: Inspect layers in Pixelorama stack order with group hierarchy, opacity readout, individual visibility toggles, and Show All / Hide All controls.
- **Animation playback & scrubbing**: Play / Pause (`Space`), frame stepping (`ArrowLeft` / `ArrowRight`), scrubber slider, frame duration multiplier support, and live playback FPS override.
- **Animation tags**: Displays tags with their `RRGGBBAA` color swatches and frame ranges both in the sidebar and along the timeline track. Click a tag to loop playback inside its frame range.
- **Canvas info & pixel inspector**: Shows dimensions, pixel count, frames, layers, populated cels, base FPS, frame duration, PXO version, file size, and hovered pixel `(x, y)` coordinates with hex color.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause animation |
| `Left` / `Right` | Previous / Next frame |
| `+` / `-` | Zoom in / out |
| `0` | Fit canvas to viewport |
| `1` | Reset zoom to 1:1 |
| `G` | Toggle pixel grid |
| `C` | Toggle checkerboard |
| `I` | Toggle inspector sidebar |
| `R` | Reload `.pxo` file |

## Development

```bash
npm install
npm run typecheck
npm run compile
```

Press `F5` in VS Code to launch an Extension Development Host and open any `.pxo` file.

Run the parser unit tests:

```bash
npm run test:parser
```

## Build `.vsix` & Publish

Before publishing, update `"publisher"`, `"repository"`, `"bugs"`, and `"homepage"` in `package.json` with your own publisher ID and repository URL.

### 1. Build `.vsix` locally

```bash
npm run vscode:prepublish
npm run package
```

This outputs `pixelorama-pxo-viewer.vsix`, which can be installed via **Extensions > ... > Install from VSIX...** or `code --install-extension pixelorama-pxo-viewer.vsix`.

### 2. Publish to VS Code Marketplace

```bash
npx vsce login <your-publisher-name>
npm run publish:marketplace
```

### 3. Publish to Open VSX

```bash
npx ovsx create-namespace <your-publisher-name>
export OVX_TOKEN="<your-open-vsx-token>"
npm run publish:openvsx
```

### Automated Publishing (GitHub Actions)

A workflow is included at `.github/workflows/release.yml`. Pushing a tag matching `v*` (for example `v0.1.0`) will typecheck, bundle, package `.vsix`, and publish to both registries if the repository secrets `VSCE_PAT` and `OVSX_PAT` are configured.

## License

MIT
