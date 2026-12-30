import * as vscode from 'vscode';
import { PxoEditorProvider } from './pxoEditorProvider';
import { PixeloramaBackgroundManager } from './pixeloramaRunner';

export function activate(context: vscode.ExtensionContext): void {
  const runner = new PixeloramaBackgroundManager();
  const provider = new PxoEditorProvider(context, runner);

  context.subscriptions.push(runner);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(PxoEditorProvider.viewType, provider, {
      webviewOptions: {
        retainContextWhenHidden: true,
      },
      supportsMultipleEditorsPerDocument: false,
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pixeloramaPxoViewer.openPreview', async (uri?: vscode.Uri) => {
      const targetUri =
        uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!targetUri) {
        vscode.window.showWarningMessage('Select a .pxo, .ase, or .aseprite file to preview.');
        return;
      }
      await vscode.commands.executeCommand(
        'vscode.openWith',
        targetUri,
        PxoEditorProvider.viewType
      );
    }),
    vscode.commands.registerCommand('pixeloramaPxoViewer.startBackground', () => runner.start()),
    vscode.commands.registerCommand('pixeloramaPxoViewer.stopBackground', () => runner.stop()),
    vscode.commands.registerCommand('pixeloramaPxoViewer.toggleBackground', () => runner.toggle()),
    vscode.commands.registerCommand('pixeloramaPxoViewer.showBackgroundLog', () => runner.showOutput())
  );
}

export function deactivate(): void {
  // No persistent resources to clean up
}
