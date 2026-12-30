import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { ParsedPxoDocument, parsePxo } from './pxoParser';
import { parseAseprite } from './asepriteParser';
import { BridgeStatus, PixeloramaBackgroundManager } from './pixeloramaRunner';

class PxoDocument implements vscode.CustomDocument {
  constructor(public readonly uri: vscode.Uri) {}
  dispose(): void {
    // Nothing to clean up for readonly document
  }
}

export class PxoEditorProvider implements vscode.CustomReadonlyEditorProvider<PxoDocument> {
  public static readonly viewType = 'pixeloramaPxoViewer.preview';

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly runner: PixeloramaBackgroundManager
  ) {}

  public openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): PxoDocument {
    return new PxoDocument(uri);
  }

  public async resolveCustomEditor(
    document: PxoDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    const mediaRoot = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [mediaRoot],
    };

    const fileName = path.basename(document.uri.fsPath || document.uri.path);
    webviewPanel.webview.html = this.getHtmlForWebview(webviewPanel.webview, fileName);

    const parseByExtension = (bytes: Uint8Array, name: string): ParsedPxoDocument => {
      const ext = path.extname(name).toLowerCase();
      if (ext === '.ase' || ext === '.aseprite') {
        return parseAseprite(bytes);
      }
      return parsePxo(bytes);
    };

    const loadAndSend = async () => {
      webviewPanel.webview.postMessage({ type: 'loading', fileName });
      try {
        const rawBytes = await vscode.workspace.fs.readFile(document.uri);
        const parsed: ParsedPxoDocument = parseByExtension(rawBytes, fileName);
        webviewPanel.webview.postMessage({
          type: 'documentLoaded',
          fileName,
          document: parsed,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        webviewPanel.webview.postMessage({
          type: 'error',
          fileName,
          message,
        });
      }
    };

    const sendBridgeStatus = (status: BridgeStatus) => {
      webviewPanel.webview.postMessage({
        type: 'bridgeStatus',
        status,
        managed: this.runner.isManagedByExtension(),
      });
    };

    const statusSubscription = this.runner.onDidChangeStatus((status) => {
      sendBridgeStatus(status);
    });

    const messageSubscription = webviewPanel.webview.onDidReceiveMessage((msg) => {
      if (!msg || typeof msg !== 'object') {
        return;
      }
      if (msg.type === 'ready') {
        sendBridgeStatus(this.runner.getStatus());
        void loadAndSend();
      } else if (msg.type === 'reload') {
        void loadAndSend();
      } else if (msg.type === 'toggleBackground') {
        void this.runner.toggle();
      }
    });

    // Reload automatically if the .pxo file changes on disk
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        vscode.Uri.joinPath(document.uri, '..'),
        path.basename(document.uri.fsPath || document.uri.path)
      )
    );
    const onChange = watcher.onDidChange(() => void loadAndSend());

    webviewPanel.onDidDispose(() => {
      statusSubscription.dispose();
      messageSubscription.dispose();
      onChange.dispose();
      watcher.dispose();
    });
  }

  private getHtmlForWebview(webview: vscode.Webview, fileName: string): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'viewer.css')
    );
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'media', 'viewer.js')
    );
    const escapedFileName = escapeHtml(fileName);

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: blob:; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';" />
  <title>${escapedFileName}</title>
  <link rel="stylesheet" href="${styleUri}" nonce="${nonce}" />
</head>
<body>
  <div id="app" class="app-shell">
    <header class="toolbar" role="toolbar" aria-label="Canvas controls">
      <div class="toolbar-group toolbar-title">
        <span class="file-name" id="file-name" title="${escapedFileName}">${escapedFileName}</span>
        <span class="meta-pill" id="version-badge" hidden>v8</span>
      </div>

      <div class="toolbar-group toolbar-zoom">
        <button id="btn-zoom-out" class="icon-btn" type="button" title="Zoom out (-)" aria-label="Zoom out">−</button>
        <span id="zoom-label" class="zoom-label" aria-live="polite">100%</span>
        <button id="btn-zoom-in" class="icon-btn" type="button" title="Zoom in (+)" aria-label="Zoom in">+</button>
        <button id="btn-zoom-fit" class="text-btn" type="button" title="Fit to viewport (0)">Fit</button>
        <button id="btn-zoom-reset" class="text-btn" type="button" title="Actual size 1:1 (1)">1:1</button>
      </div>

      <div class="toolbar-group toolbar-actions">
        <button id="btn-bg-runner" class="text-btn bg-runner-btn" type="button" data-status="stopped" title="Start / stop Pixelorama headless in background for MCP">
          <span class="status-dot" aria-hidden="true"></span>
          <span id="bg-runner-label">Run BG</span>
        </button>
        <button id="btn-grid" class="toggle-btn" type="button" aria-pressed="true" title="Toggle pixel grid (G)">Grid</button>
        <button id="btn-checker" class="toggle-btn" type="button" aria-pressed="true" title="Toggle transparency checkerboard (C)">Checker</button>
        <button id="btn-reload" class="icon-btn" type="button" title="Reload file (R)" aria-label="Reload file">↻</button>
        <button id="btn-sidebar" class="toggle-btn" type="button" aria-pressed="true" title="Toggle inspector sidebar (I)">Inspector</button>
      </div>
    </header>

    <div class="workspace">
      <main id="viewport" class="viewport" tabindex="0" aria-label="Pixelorama canvas viewport">
        <canvas id="canvas" class="viewer-canvas"></canvas>

        <div id="state-loading" class="state-overlay" role="status" aria-live="polite">
          <div class="state-card">
            <div class="spinner" aria-hidden="true"></div>
            <p>Loading ${escapedFileName}...</p>
          </div>
        </div>

        <div id="state-error" class="state-overlay" role="alert" hidden>
          <div class="state-card state-error">
            <h2>Unable to preview file</h2>
            <p id="error-message">Unknown error.</p>
            <button id="btn-error-retry" class="text-btn" type="button">Retry</button>
          </div>
        </div>

        <div id="state-empty" class="state-overlay" hidden>
          <div class="state-card">
            <h2>Empty canvas</h2>
            <p>No pixel data was found in this .pxo archive.</p>
          </div>
        </div>

        <div id="warning-banner" class="warning-banner" role="status" hidden></div>
      </main>

      <aside id="sidebar" class="sidebar" aria-label="Inspector">
        <section class="panel" aria-labelledby="heading-layers">
          <div class="panel-header">
            <h2 id="heading-layers">Layers</h2>
            <div class="panel-actions">
              <button id="btn-layers-all" class="link-btn" type="button" title="Show all layers">All</button>
              <button id="btn-layers-none" class="link-btn" type="button" title="Hide all layers">None</button>
            </div>
          </div>
          <ul id="layers-list" class="layers-list" role="list"></ul>
        </section>

        <section class="panel" aria-labelledby="heading-tags">
          <div class="panel-header">
            <h2 id="heading-tags">Animation Tags</h2>
            <button id="btn-tag-clear" class="link-btn" type="button" hidden>Clear filter</button>
          </div>
          <div id="tags-list" class="tags-list"></div>
        </section>

        <section class="panel" aria-labelledby="heading-info">
          <div class="panel-header">
            <h2 id="heading-info">Canvas Info</h2>
          </div>
          <dl id="canvas-info" class="info-grid"></dl>
        </section>
      </aside>
    </div>

    <footer class="timeline" aria-label="Animation playback">
      <div class="timeline-controls">
        <button id="btn-prev" class="icon-btn" type="button" title="Previous frame (Left Arrow)" aria-label="Previous frame">◀</button>
        <button id="btn-play" class="play-btn" type="button" aria-pressed="false" title="Play / Pause (Space)" aria-label="Play animation">Play</button>
        <button id="btn-next" class="icon-btn" type="button" title="Next frame (Right Arrow)" aria-label="Next frame">▶</button>
      </div>

      <div class="scrubber-wrap">
        <div id="tag-track" class="tag-track" aria-hidden="true"></div>
        <input id="frame-scrubber" class="frame-scrubber" type="range" min="1" max="1" value="1" step="1" aria-label="Frame scrubber" />
      </div>

      <div class="timeline-meta">
        <span id="frame-counter" class="mono-stat">1 / 1</span>
        <label class="fps-control" title="Playback FPS">
          <span>FPS</span>
          <input id="fps-input" type="number" min="0.5" max="120" step="0.5" value="6" aria-label="Frames per second" />
        </label>
        <span id="cursor-info" class="mono-stat cursor-info" aria-live="off"></span>
      </div>
    </footer>
  </div>

  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
