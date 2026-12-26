import * as vscode from 'vscode';
import { DiffTracker, TrackChangesEvent } from './diffTracker';
import { getFileIdentityKey, getFileIdentityKeys } from './fileIdentity';

export class CurrentContentProvider implements vscode.TextDocumentContentProvider {
    private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this.changeEmitter.event;

    constructor(private readonly diffTracker: DiffTracker) {
        this.diffTracker.onDidTrackChanges((event: TrackChangesEvent) => {
            if (event.fullRefresh) {
                vscode.workspace.textDocuments
                    .filter(document => document.uri.scheme === 'second-glance-current')
                    .forEach(document => this.changeEmitter.fire(document.uri));
                return;
            }

            const affectedFiles = new Set([
                ...event.changedFiles,
                ...event.removedFiles
            ]);
            const affectedKeys = getFileIdentityKeys(affectedFiles);
            vscode.workspace.textDocuments
                .filter(document =>
                    document.uri.scheme === 'second-glance-current' &&
                    affectedKeys.has(getFileIdentityKey(document.uri.fsPath))
                )
                .forEach(document => this.changeEmitter.fire(document.uri));
        });
    }

    provideTextDocumentContent(uri: vscode.Uri): string {
        const filePath = uri.fsPath || decodeURIComponent(uri.path);
        const fileKey = getFileIdentityKey(filePath);
        const change = this.diffTracker.getTrackedChanges()
            .find(candidate => getFileIdentityKey(candidate.filePath) === fileKey);

        return change?.currentContent ?? this.diffTracker.getOriginalContent(filePath) ?? '';
    }

    dispose(): void {
        this.changeEmitter.dispose();
    }
}
