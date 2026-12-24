import * as vscode from 'vscode';
import { PxoEditorProvider } from './pxoEditorProvider';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new PxoEditorProvider(context);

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
        vscode.window.showWarningMessage('Select a .pxo file to preview.');
        return;
      }
      await vscode.commands.executeCommand(
        'vscode.openWith',
        targetUri,
        PxoEditorProvider.viewType
      );
    })
  );
}

export function deactivate(): void {
  // No persistent resources to clean up
}
