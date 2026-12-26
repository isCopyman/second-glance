import * as vscode from 'vscode';
import { DiffTracker, TrackChangesEvent } from './diffTracker';
import { getFileIdentityKey, getFileIdentityKeys } from './fileIdentity';
import { blockCodeLensPolicy } from './reviewMode';
import { uiText, uiTextFormat } from './uiLocalization';

/**
 * Provides CodeLens actions for change blocks
 */
export class DiffCodeLensProvider implements vscode.CodeLensProvider {
    private _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
    public readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;
    private lensCache = new Map<string, vscode.CodeLens[]>();

    constructor(
        private diffTracker: DiffTracker,
        private readonly isInlineReviewRendering: (document: vscode.TextDocument) => boolean = () => false,
        private readonly getUnanchoredBlockIds: (document: vscode.TextDocument) => ReadonlySet<string> = () => new Set(),
        private readonly getOverflowBlockIds: (document: vscode.TextDocument) => ReadonlySet<string> = () => new Set()
    ) {
        // Refresh CodeLens when diff changes
        this.diffTracker.onDidTrackChanges((event: TrackChangesEvent) => {
            if (event.fullRefresh) {
                this.clearLensCache();
                this._onDidChangeCodeLenses.fire();
                return;
            }

            const affectedFiles = getFileIdentityKeys([
                ...event.changedFiles,
                ...event.removedFiles
            ]);
            if (affectedFiles.size === 0) {
                return;
            }

            this.invalidateLensCacheForFiles(affectedFiles);
            this._onDidChangeCodeLenses.fire();
        });
    }

    public refresh(): void {
        this.clearLensCache();
        this._onDidChangeCodeLenses.fire();
    }

    public provideCodeLenses(
        document: vscode.TextDocument,
        _token: vscode.CancellationToken
    ): vscode.CodeLens[] | Thenable<vscode.CodeLens[]> {
        if (!this.diffTracker.getIsRecording()) {
            return [];
        }

        if (document.uri.scheme !== 'file') {
            return [];
        }

        // An unsaved buffer shows its live draft blocks. Their actions target this buffer version:
        // Reject edits the buffer, Keep saves first (see AGENTS.md).
        const draft = document.isDirty ? this.diffTracker.getDraftPreview(document) : undefined;
        if (!draft && this.diffTracker.isDocumentOutOfSyncWithTrackedChange(document)) {
            return [];
        }

        // Each review mode decides which blocks carry text buttons. With the floating toolbar of the
        // blocks mode, only blocks without an inset (anchor line could wrap, or the proposal is
        // unavailable) get them.
        const policy = blockCodeLensPolicy();
        const insetRendering = policy === 'withoutFloatingToolbar' && this.isInlineReviewRendering(document);
        const unanchored = insetRendering ? this.getUnanchoredBlockIds(document) : undefined;
        if (unanchored && unanchored.size === 0) {
            return [];
        }

        const cacheKey = `${this.getCacheKey(document)}::${draft ? 'draft' : 'saved'}::${policy}::${unanchored ? [...unanchored].join(',') : '*'}`;
        const cached = this.lensCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        const filePath = document.uri.fsPath;
        const blocks = draft ? draft.blocks : this.diffTracker.getChangeBlocks(filePath);
        const hasKnownBaseline = draft !== undefined || this.diffTracker.hasKnownBaseline(filePath);

        if (blocks.length === 0) {
            this.lensCache.set(cacheKey, []);
            return [];
        }

        const codeLenses: vscode.CodeLens[] = [];

        // File-level Keep/Reject live in the editor title bar. An unknown baseline is the exception:
        // establishing it is the only safe action, so it stays visible at the top of the file.
        if (!hasKnownBaseline && !unanchored) {
            codeLenses.push(new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
                title: `✓ ${uiText('keepAllEstablishBaseline')}`,
                command: 'secondGlance.keepAllBlocksInFile',
                arguments: [filePath],
                tooltip: uiText('keepAndSetBaseline')
            }));
        }
        if (policy === 'none') {
            this.lensCache.set(cacheKey, codeLenses);
            return codeLenses;
        }

        const overflow = this.getOverflowBlockIds(document);
        // Block-level actions
        blocks.forEach((block, index) => {
            if (unanchored && !unanchored.has(block.blockId)) {
                return;
            }
            // Position CodeLens at the start of the block
            const line = Math.max(0, block.startLine - 1);
            const range = new vscode.Range(line, 0, line, 0);

            if (overflow.has(block.blockId)) {
                codeLenses.push(new vscode.CodeLens(range, {
                    title: uiText('showOldText'),
                    command: 'secondGlance.goToBlock',
                    arguments: [filePath, block.blockId]
                }));
            }

            if (hasKnownBaseline) {
                // "Reject" action. The command id remains stable for extension compatibility.
                codeLenses.push(new vscode.CodeLens(range, draft
                    ? {
                        title: `✕ ${uiText('reject')}`,
                        command: 'secondGlance.rejectDraftBlock',
                        arguments: [document.uri, block.blockId, document.version]
                    }
                    : {
                        title: `✕ ${uiText('reject')}`,
                        command: 'secondGlance.revertBlock',
                        arguments: [filePath, block.blockId],
                        tooltip: uiText('rejectPendingRestoreBaseline')
                    }));

                // "Keep" action
                codeLenses.push(new vscode.CodeLens(range, draft
                    ? {
                        title: `✓ ${uiText('keep')}`,
                        command: 'secondGlance.keepDraftBlock',
                        arguments: [document.uri, block.blockId, document.version]
                    }
                    : {
                        title: `✓ ${uiText('keep')}`,
                        command: 'secondGlance.keepBlock',
                        arguments: [filePath, block.blockId],
                        tooltip: uiText('keepPendingAdvanceBaseline')
                    }));
            }

            // Block counter and navigation
            const totalBlocks = blocks.length;
            const blockNum = index + 1;

            if (totalBlocks > 1) {
                // Previous block
                if (index > 0) {
                    codeLenses.push(new vscode.CodeLens(range, {
                        title: '↑',
                        command: 'secondGlance.goToBlock',
                        arguments: [filePath, blocks[index - 1].blockId],
                        tooltip: uiText('previousChangeBlock')
                    }));
                }

                // Block counter
                codeLenses.push(new vscode.CodeLens(range, {
                    title: uiTextFormat('changePosition', { current: blockNum, total: totalBlocks }),
                    command: '',
                    arguments: []
                }));

                // Next block
                if (index < totalBlocks - 1) {
                    codeLenses.push(new vscode.CodeLens(range, {
                        title: '↓',
                        command: 'secondGlance.goToBlock',
                        arguments: [filePath, blocks[index + 1].blockId],
                        tooltip: uiText('nextChangeBlock')
                    }));
                }
            }
        });

        this.lensCache.set(cacheKey, codeLenses);
        return codeLenses;
    }

    public dispose(): void {
        this.clearLensCache();
        this._onDidChangeCodeLenses.dispose();
    }

    private getCacheKey(document: vscode.TextDocument): string {
        return `${getFileIdentityKey(document.uri.fsPath)}::${document.version}`;
    }

    private clearLensCache(): void {
        this.lensCache.clear();
    }

    private invalidateLensCacheForFiles(filePaths: Set<string>): void {
        if (filePaths.size === 0) {
            return;
        }

        const prefixes = Array.from(filePaths).map(filePath => `${filePath}::`);
        for (const key of this.lensCache.keys()) {
            if (prefixes.some(prefix => key.startsWith(prefix))) {
                this.lensCache.delete(key);
            }
        }
    }

}
