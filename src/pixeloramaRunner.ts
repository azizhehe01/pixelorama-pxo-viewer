import { ChildProcess, execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';

const execFileAsync = promisify(execFile);

export type BridgeStatus = 'stopped' | 'starting' | 'running';

export interface PixeloramaLaunchSpec {
  command: string;
  args: string[];
  label: string;
  isFlatpak: boolean;
  flatpakId?: string;
}

const FLATPAK_ID = 'com.orama_interactive.Pixelorama';
const CONFIG_SECTION = 'pixeloramaPxoViewer';

function getConfig() {
  const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
  return {
    executablePath: (cfg.get<string>('executablePath') ?? '').trim(),
    headlessArgs: cfg.get<string[]>('headlessArgs') ?? ['--headless'],
    bridgePort: cfg.get<number>('bridgePort') ?? 7373,
  };
}

function checkPortOpen(port: number, host = '127.0.0.1', timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

async function commandExists(cmd: string): Promise<string | null> {
  const lookup = process.platform === 'win32' ? 'where' : 'which';
  try {
    const { stdout } = await execFileAsync(lookup, [cmd]);
    const firstLine = stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
    return firstLine ? firstLine.trim() : null;
  } catch {
    return null;
  }
}

export async function resolvePixeloramaLaunchSpec(
  overridePath?: string
): Promise<PixeloramaLaunchSpec | null> {
  const custom = (overridePath ?? '').trim();
  if (custom) {
    // Support commands like "flatpak run com.orama_interactive.Pixelorama"
    const parts = custom.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((p) => p.replace(/^"|"$/g, '')) ?? [custom];
    const cmd = parts[0];
    const baseArgs = parts.slice(1);
    const isFlatpak = cmd === 'flatpak' && baseArgs[0] === 'run' && Boolean(baseArgs[1]);
    return {
      command: cmd,
      args: baseArgs,
      label: custom,
      isFlatpak,
      flatpakId: isFlatpak ? baseArgs[1] : undefined,
    };
  }

  // 1. Direct binary on PATH
  for (const candidate of ['pixelorama', 'Pixelorama']) {
    const found = await commandExists(candidate);
    if (found) {
      return { command: found, args: [], label: found, isFlatpak: false };
    }
  }

  // 2. macOS app bundle
  if (process.platform === 'darwin') {
    const macBin = '/Applications/Pixelorama.app/Contents/MacOS/Pixelorama';
    if (fs.existsSync(macBin)) {
      return { command: macBin, args: [], label: macBin, isFlatpak: false };
    }
  }

  // 3. Linux Flatpak
  if (process.platform === 'linux') {
    try {
      await execFileAsync('flatpak', ['info', FLATPAK_ID]);
      return {
        command: 'flatpak',
        args: ['run', FLATPAK_ID],
        label: `flatpak run ${FLATPAK_ID}`,
        isFlatpak: true,
        flatpakId: FLATPAK_ID,
      };
    } catch {
      // Not installed via Flatpak
    }
  }

  return null;
}

export class PixeloramaBackgroundManager implements vscode.Disposable {
  private process: ChildProcess | null = null;
  private activeLaunchSpec: PixeloramaLaunchSpec | null = null;
  private status: BridgeStatus = 'stopped';
  private lastManaged = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private readonly output: vscode.OutputChannel;
  private readonly statusBar: vscode.StatusBarItem;
  private readonly statusEmitter = new vscode.EventEmitter<BridgeStatus>();

  public readonly onDidChangeStatus = this.statusEmitter.event;

  constructor() {
    this.output = vscode.window.createOutputChannel('Pixelorama Background');
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBar.command = 'pixeloramaPxoViewer.toggleBackground';
    this.updateStatusBar();
    this.statusBar.show();

    void this.refreshStatus();
    this.pollTimer = setInterval(() => {
      void this.refreshStatus();
    }, 3000);
  }

  public getStatus(): BridgeStatus {
    return this.status;
  }

  public isManagedByExtension(): boolean {
    return this.process !== null && !this.process.killed;
  }

  private setStatus(next: BridgeStatus): void {
    const managed = this.isManagedByExtension();
    if (this.status === next && this.lastManaged === managed) {
      return;
    }
    this.status = next;
    this.lastManaged = managed;
    this.updateStatusBar();
    this.statusEmitter.fire(next);
  }

  private getPixeloramaDataDir(spec: PixeloramaLaunchSpec | null): string | null {
    if (spec?.isFlatpak && spec.flatpakId) {
      return path.join(os.homedir(), '.var', 'app', spec.flatpakId, 'data', 'pixelorama');
    }
    if (process.platform === 'linux') {
      return path.join(os.homedir(), '.local', 'share', 'pixelorama');
    }
    if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Application Support', 'Pixelorama');
    }
    if (process.platform === 'win32' && process.env.APPDATA) {
      return path.join(process.env.APPDATA, 'Pixelorama');
    }
    return null;
  }

  private getStaleRunningFilePath(spec: PixeloramaLaunchSpec | null): string | null {
    const dataDir = this.getPixeloramaDataDir(spec);
    return dataDir ? path.join(dataDir, '.running') : null;
  }

  private async isFlatpakAppRunning(flatpakId: string): Promise<boolean> {
    try {
      const { stdout } = await execFileAsync('flatpak', ['ps', '--columns=application']);
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .includes(flatpakId);
    } catch {
      return false;
    }
  }

  private async checkQuarantinedBridge(spec: PixeloramaLaunchSpec | null): Promise<boolean> {
    const dataDir = this.getPixeloramaDataDir(spec);
    if (!dataDir) return true;

    const extPck = path.join(dataDir, 'extensions', 'PixMcpBridge.pck');
    const quarantinedPck = path.join(dataDir, 'give_in_bug_report', 'PixMcpBridge.pck');

    if (fs.existsSync(extPck) || !fs.existsSync(quarantinedPck)) {
      return true;
    }

    this.output.appendLine(
      `[warn] PixMcpBridge.pck was found quarantined at ${quarantinedPck} instead of ${extPck}.`
    );

    const action = await vscode.window.showWarningMessage(
      'PixMcpBridge.pck was quarantined by Pixelorama (in give_in_bug_report/). Restore it to extensions/ before starting?',
      'Restore & Start',
      'Start Anyway'
    );

    if (action === 'Restore & Start') {
      try {
        fs.mkdirSync(path.dirname(extPck), { recursive: true });
        fs.renameSync(quarantinedPck, extPck);
        this.output.appendLine(`[restore] Restored ${extPck} from quarantine.`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.output.appendLine(`[error] Failed to restore PixMcpBridge.pck: ${msg}`);
        vscode.window.showErrorMessage(`Failed to restore PixMcpBridge.pck: ${msg}`);
        return false;
      }
      return true;
    }

    return action === 'Start Anyway';
  }

  private clearStaleRunningFile(spec: PixeloramaLaunchSpec | null): void {
    const lockPath = this.getStaleRunningFilePath(spec);
    if (!lockPath) return;
    try {
      if (fs.existsSync(lockPath)) {
        fs.unlinkSync(lockPath);
        this.output.appendLine(`[cleanup] Removed stale lockfile: ${lockPath}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`[warn] Could not remove ${lockPath}: ${msg}`);
    }
  }

  private async waitForPortClosed(port: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!(await checkPortOpen(port))) {
        return true;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return !(await checkPortOpen(port));
  }

  private async waitForFlatpakStopped(flatpakId: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!(await this.isFlatpakAppRunning(flatpakId))) {
        return true;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return !(await this.isFlatpakAppRunning(flatpakId));
  }

  private updateStatusBar(): void {
    const { bridgePort } = getConfig();
    if (this.status === 'running') {
      this.statusBar.text = `$(circle-filled) Pixelorama:${bridgePort}`;
      this.statusBar.tooltip = this.isManagedByExtension()
        ? `Pixelorama headless running on 127.0.0.1:${bridgePort} (managed). Click to stop.`
        : `Pixelorama MCP bridge detected on 127.0.0.1:${bridgePort} (external). Click for options.`;
      this.statusBar.backgroundColor = undefined;
    } else if (this.status === 'starting') {
      this.statusBar.text = '$(sync~spin) Pixelorama';
      this.statusBar.tooltip = `Starting Pixelorama in background (waiting for port ${bridgePort})...`;
      this.statusBar.backgroundColor = undefined;
    } else {
      this.statusBar.text = '$(play) Pixelorama';
      this.statusBar.tooltip = 'Click to start Pixelorama in background (headless) for MCP';
      this.statusBar.backgroundColor = undefined;
    }
  }

  public async refreshStatus(): Promise<BridgeStatus> {
    const { bridgePort } = getConfig();
    const listening = await checkPortOpen(bridgePort);
    if (listening) {
      this.setStatus('running');
    } else if (this.process !== null && !this.process.killed) {
      this.setStatus('starting');
    } else {
      this.setStatus('stopped');
    }
    return this.status;
  }

  public async start(): Promise<void> {
    const { executablePath, headlessArgs, bridgePort } = getConfig();

    const alreadyListening = await checkPortOpen(bridgePort);
    if (alreadyListening) {
      this.setStatus('running');
      vscode.window.showInformationMessage(
        `Pixelorama MCP bridge is already running on 127.0.0.1:${bridgePort}.`
      );
      return;
    }

    if (this.process !== null && !this.process.killed) {
      vscode.window.showInformationMessage('Pixelorama background process is already starting.');
      return;
    }

    const spec = await resolvePixeloramaLaunchSpec(executablePath);
    if (!spec) {
      const action = await vscode.window.showErrorMessage(
        'Pixelorama executable was not found automatically. Configure "pixeloramaPxoViewer.executablePath" in Settings.',
        'Open Settings'
      );
      if (action === 'Open Settings') {
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          `${CONFIG_SECTION}.executablePath`
        );
      }
      return;
    }

    // Pre-flight: if no Pixelorama instance is running, clear any stale .running lockfile
    // left by a prior crash, reboot, or IDE close so Pixelorama won't quarantine extensions.
    const flatpakRunning =
      spec.isFlatpak && spec.flatpakId ? await this.isFlatpakAppRunning(spec.flatpakId) : false;
    if (!flatpakRunning) {
      this.clearStaleRunningFile(spec);
    }

    // Check if PixMcpBridge.pck was previously quarantined and offer one-click restore
    const shouldContinue = await this.checkQuarantinedBridge(spec);
    if (!shouldContinue) {
      return;
    }

    const fullArgs = [...spec.args, ...headlessArgs];
    this.output.appendLine(`[start] ${spec.command} ${fullArgs.join(' ')}`);
    this.activeLaunchSpec = spec;
    this.setStatus('starting');

    try {
      const child = spawn(spec.command, fullArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
      });
      this.process = child;

      child.stdout?.on('data', (chunk: Buffer) => {
        this.output.append(chunk.toString('utf8'));
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        this.output.append(chunk.toString('utf8'));
      });

      child.once('error', (err) => {
        this.output.appendLine(`[error] ${err.message}`);
        this.process = null;
        this.activeLaunchSpec = null;
        this.setStatus('stopped');
        vscode.window.showErrorMessage(`Failed to start Pixelorama: ${err.message}`);
      });

      child.once('exit', (code, signal) => {
        this.output.appendLine(`[exit] code=${code ?? 'null'} signal=${signal ?? 'null'}`);
        this.process = null;
        this.activeLaunchSpec = null;
        void this.refreshStatus();
      });

      // Wait briefly for bridge port to become ready
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline && this.process === child) {
        if (await checkPortOpen(bridgePort)) {
          this.setStatus('running');
          vscode.window.showInformationMessage(
            `Pixelorama background ready on 127.0.0.1:${bridgePort}.`
          );
          return;
        }
        await new Promise((r) => setTimeout(r, 500));
      }

      if (this.process === child) {
        this.output.appendLine(
          `[warn] Process is still running, but port ${bridgePort} is not listening yet. Verify pix-MCP Bridge (.pck) is installed and enabled in Pixelorama.`
        );
        const action = await vscode.window.showWarningMessage(
          `Pixelorama started in background, but port ${bridgePort} is not open yet. Check that pix-MCP Bridge (.pck) is installed in Pixelorama's extensions folder and enabled.`,
          'Show Output'
        );
        if (action === 'Show Output') {
          this.output.show(true);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.output.appendLine(`[error] ${msg}`);
      this.process = null;
      this.activeLaunchSpec = null;
      this.setStatus('stopped');
      vscode.window.showErrorMessage(`Failed to start Pixelorama: ${msg}`);
    }
  }

  public async stop(): Promise<void> {
    const { bridgePort } = getConfig();
    if (!this.process || this.process.killed) {
      const current = await this.refreshStatus();
      if (current === 'running') {
        vscode.window.showInformationMessage(
          'Pixelorama was started externally, so this extension will not close it automatically.'
        );
      }
      return;
    }

    const spec = this.activeLaunchSpec;
    const child = this.process;
    this.output.appendLine('[stop] Stopping managed Pixelorama background process...');

    child.kill('SIGTERM');
    let portClosed = await this.waitForPortClosed(bridgePort, 1500);
    let processGone =
      spec?.isFlatpak && spec.flatpakId
        ? await this.waitForFlatpakStopped(spec.flatpakId, 1500)
        : portClosed;

    if (!portClosed || !processGone) {
      this.output.appendLine('[stop] Still running after SIGTERM; forcing termination.');
      if (spec?.isFlatpak && spec.flatpakId) {
        try {
          await execFileAsync('flatpak', ['kill', spec.flatpakId]);
        } catch {
          // Ignore if already exited
        }
        processGone = await this.waitForFlatpakStopped(spec.flatpakId, 3000);
      } else {
        child.kill('SIGKILL');
      }
      portClosed = await this.waitForPortClosed(bridgePort, 2000);
    }

    if (portClosed && processGone) {
      this.clearStaleRunningFile(spec);
    }

    this.process = null;
    this.activeLaunchSpec = null;
    await this.refreshStatus();
    if (portClosed) {
      vscode.window.showInformationMessage('Pixelorama background stopped.');
    } else {
      vscode.window.showWarningMessage(
        `Attempted to stop Pixelorama, but port ${bridgePort} is still listening.`
      );
    }
  }

  public async toggle(): Promise<void> {
    const { executablePath, bridgePort } = getConfig();
    const current = await this.refreshStatus();
    if (current === 'stopped') {
      await this.start();
      return;
    }
    if (current === 'starting' || this.isManagedByExtension()) {
      await this.stop();
      return;
    }

    // Running externally — show helpful actions including optional stop
    const choice = await vscode.window.showQuickPick(
      [
        { label: `Stop Pixelorama (port ${bridgePort})`, id: 'stop' },
        { label: 'Show Output Log', id: 'log' },
        { label: 'Open Settings', id: 'settings' },
      ],
      { placeHolder: `Pixelorama MCP bridge is running on port ${bridgePort}` }
    );
    if (choice?.id === 'stop') {
      const spec = await resolvePixeloramaLaunchSpec(executablePath);
      if (spec?.isFlatpak && spec.flatpakId) {
        try {
          await execFileAsync('flatpak', ['kill', spec.flatpakId]);
        } catch {
          // Ignore if already exited
        }
        const closed = await this.waitForPortClosed(bridgePort, 2000);
        if (closed) {
          this.clearStaleRunningFile(spec);
          vscode.window.showInformationMessage('Pixelorama stopped.');
        }
        await this.refreshStatus();
      } else {
        vscode.window.showInformationMessage(
          'External non-Flatpak Pixelorama instance must be closed manually.'
        );
      }
    } else if (choice?.id === 'log') {
      this.output.show(true);
    } else if (choice?.id === 'settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', CONFIG_SECTION);
    }
  }

  public showOutput(): void {
    this.output.show(true);
  }

  public dispose(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.process && !this.process.killed) {
      const spec = this.activeLaunchSpec;
      this.process.kill('SIGTERM');
      if (spec?.isFlatpak && spec.flatpakId) {
        execFile('flatpak', ['kill', spec.flatpakId], () => {
          this.clearStaleRunningFile(spec);
        });
      } else {
        this.clearStaleRunningFile(spec);
      }
    }
    this.process = null;
    this.activeLaunchSpec = null;
    this.statusEmitter.dispose();
    this.statusBar.dispose();
    this.output.dispose();
  }
}
