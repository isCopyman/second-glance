import * as vscode from 'vscode';
import { DiffTracker, TrackChangesEvent } from './diffTracker';
import { getFileIdentityKey, getFileIdentityKeys } from './fileIdentity';

export class OriginalContentProvider implements vscode.TextDocumentContentProvider {
    private _onDidChange = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this._onDidChange.event;

    constructor(private diffTracker: DiffTracker) {
        this.diffTracker.onDidTrackChanges((event: TrackChangesEvent) => {
            if (!event.fullRefresh && !event.baselineChanged) {
                return;
            }

            const uris = new Set<string>();
            const fireDocumentUri = (uri: vscode.Uri): void => {
                const key = uri.toString();
                if (uris.has(key)) {
                    return;
                }
                uris.add(key);
                this._onDidChange.fire(uri);
            };
            const fireUri = (filePath: string): void => {
                const uri = vscode.Uri.file(filePath).with({ scheme: 'second-glance-original' });
                fireDocumentUri(uri);
            };

            if (event.fullRefresh) {
                vscode.workspace.textDocuments
                    .filter(doc => doc.uri.scheme === 'second-glance-original')
                    .forEach(doc => fireDocumentUri(doc.uri));

                this.diffTracker.getTrackedChanges().forEach(change => {
                    fireUri(change.filePath);
                });
                return;
            }

            const affectedFiles = new Set<string>([
                ...event.changedFiles,
                ...event.removedFiles
            ]);
            const affectedFileKeys = getFileIdentityKeys(affectedFiles);
            vscode.workspace.textDocuments
                .filter(doc =>
                    doc.uri.scheme === 'second-glance-original' &&
                    affectedFileKeys.has(getFileIdentityKey(doc.uri.fsPath))
                )
                .forEach(doc => fireDocumentUri(doc.uri));
            affectedFiles.forEach(filePath => {
                fireUri(filePath);
            });
        });
    }

    provideTextDocumentContent(uri: vscode.Uri): string {
        // URI format: second-glance-original:///<file-path>
        const filePath = uri.fsPath || decodeURIComponent(uri.path);

        // Get original content from snapshots
        const originalContent = this.diffTracker.getOriginalContent(filePath);
        if (originalContent !== undefined) {
            return originalContent;
        }

        return '// Original content not available';
    }

    public dispose() {
        this._onDidChange.dispose();
    }
}
