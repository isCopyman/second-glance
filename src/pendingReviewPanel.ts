import { settings } from './settings';
import { changeRules } from './projectScope';
import { exclusionRuleFor } from './reviewExclusion';
import * as path from 'path';
import * as vscode from 'vscode';
import { ChangeBlock, DiffTracker, FileDiff } from './diffTracker';
import {
    DiffTreeSortOrder,
    changedWords,
    getDiffStats,
    sortFileDiffs,
    sumDiffStats
} from './diffTreeModel';
import { getFileIdentityKey } from './fileIdentity';
import { resolveUiLanguage, uiText, uiTextFormat, type UiLanguage } from './uiLocalization';

export interface PendingPanelHunk {
    blockId: string;
    index: number;
    count: number;
    line: number;
    type: ChangeBlock['type'];
    preview: string;
    words: string;
}

export interface PendingPanelFile {
    filePath: string;
    relativePath: string;
    fileName: string;
    directory: string;
    status: 'created' | 'modified' | 'deleted' | 'unknown';
    knownBaseline: boolean;
    added: number;
    deleted: number;
    expanded: boolean;
    expandable: boolean;
    hunks: PendingPanelHunk[];
}

export interface PendingPanelState {
    scope: { file: string; label: string; author?: string; reason?: string; rule?: string; since?: string }[];
    canResume: boolean;
    decisionId?: number;
    recordingState: 'idle' | 'building' | 'ready';
    showFolders: boolean;
    files: PendingPanelFile[];
    totals: {
        files: number;
        added: number;
        deleted: number;
    };
    strings: PendingPanelStrings;
}

export interface PendingPanelStrings {
    language: UiLanguage;
    fileCount: string;
    openOverview: string;
    pendingFileCount: string;
    recordingOn: string;
    recordingOff: string;
    recordingBuilding: string;
    startRecording: string;
    resumeRecording: string;
    startFresh: string;
    startRecordingHint: string;
    recordingPausedWithPending: string;
    noPendingChanges: string;
    rejectAllPending: string;
    keepAllPending: string;
    undoDecision: string;
    nextPendingFile: string;
    rejectPendingUnder: string;
    keepPendingUnder: string;
    openPath: string;
    rejectPath: string;
    keepPath: string;
    rejectHunkNumber: string;
    keepHunkNumber: string;
}

interface PendingPanelMessage {
    decisionId?: number;
    command?: string;
    filePath?: string;
    blockId?: string;
    filePaths?: string[];
    expanded?: boolean;
    label?: string;
}

export class PendingReviewPanel implements vscode.WebviewViewProvider, vscode.Disposable {
    private view: vscode.WebviewView | undefined;
    private readonly expandedFiles = new Set<string>();
    private readonly wordCounts = new WeakMap<ChangeBlock, number>();

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly diffTracker: DiffTracker
    ) { }

    resolveWebviewView(view: vscode.WebviewView): void {
        this.view = view;
        view.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'webview')]
        };
        view.webview.html = this.getHtml(view.webview);
        view.webview.onDidReceiveMessage(message => {
            void this.handleMessage(message as PendingPanelMessage);
        });
        this.refresh();
    }

    refresh(): void {
        const state = this.buildState();
        if (!this.view) {
            return;
        }

        this.view.title = uiText('pendingChanges', state.strings.language);
        this.view.badge = state.totals.files > 0
            ? { value: state.totals.files, tooltip: state.strings.pendingFileCount }
            : undefined;
        void this.view.webview.postMessage({ type: 'update', state });
    }

    sortedChanges(): FileDiff[] {
        const config = settings();
        const files = this.diffTracker.getTrackedChanges();
        if (!config.get<boolean>('showFolders', false)) {
            return sortFileDiffs(files, config.get<DiffTreeSortOrder>('sortOrder', 'time'));
        }
        // Follow the tree in display order, directories before files at each level.
        return files.map(file => ({ file, parts: this.toWorkspaceRelative(file.filePath).split('/') }))
            .sort(({ parts: a }, { parts: b }) => {
                for (let i = 0; i < Math.min(a.length, b.length); i++) {
                    const fileA = i === a.length - 1;
                    const fileB = i === b.length - 1;
                    if (fileA !== fileB) return fileA ? 1 : -1;
                    const order = a[i].localeCompare(b[i]);
                    if (order) return order;
                }
                return 0;
            }).map(entry => entry.file);
    }

    buildState(): PendingPanelState {
        const config = settings();
        const changes = this.sortedChanges();
        const totals = sumDiffStats(changes);
        const language = resolveUiLanguage();

        return {
            recordingState: this.diffTracker.getBaselineState(),
            canResume: this.diffTracker.hasReviewBaseline(),
            decisionId: this.diffTracker.getLastReviewDecision()?.id,
            showFolders: config.get<boolean>('showFolders', false),
            files: changes.map(change => this.toPanelFile(change)),
            scope: Array.from(this.diffTracker.scopeHistory.values())
                .filter(record => record.pending || record.since)
                .map(({ file, decision, since }) => ({
                    file, label: this.toWorkspaceRelative(file), since,
                    author: decision?.rule?.author,
                    reason: decision?.rule?.reason,
                    rule: [decision?.rule?.kind ?? decision?.source, decision?.pattern].filter(Boolean).join(' ')
                })),
            totals: {
                files: changes.length,
                added: totals.added,
                deleted: totals.deleted
            },
            strings: this.panelStrings(changes.length, language)
        };
    }

    dispose(): void {
        this.view = undefined;
        this.expandedFiles.clear();
    }

    private toPanelFile(change: FileDiff): PendingPanelFile {
        const identity = getFileIdentityKey(change.filePath);
        const relativePath = this.toWorkspaceRelative(change.filePath);
        const directory = path.posix.dirname(relativePath);
        const stats = getDiffStats(change);
        const status = this.diffTracker.getPendingFileStatus(change.filePath) ?? 'modified';
        const blocks = status === 'modified' ? this.diffTracker.getChangeBlocks(change.filePath) : [];
        const expandable = blocks.length > 1;
        const expanded = expandable && this.expandedFiles.has(identity);
        const knownBaseline = this.diffTracker.hasKnownBaseline(change.filePath);

        return {
            filePath: change.filePath,
            relativePath,
            fileName: path.posix.basename(relativePath),
            directory: directory === '.' ? '' : directory,
            status,
            knownBaseline,
            added: stats.added,
            deleted: stats.deleted,
            expanded,
            expandable,
            hunks: expanded ? this.panelHunks(change, blocks) : []
        };
    }

    private panelHunks(change: FileDiff, blocks: ChangeBlock[]): PendingPanelHunk[] {
        const current = change.currentContent.split('\n');
        const original = change.originalContent.split('\n');
        return blocks.map((block, index) => {
            const deleted = block.type === 'deleted';
            const lines = deleted ? original : current;
            let start = (deleted ? block.changes[0].originalLineNumber ?? 1 : block.startLine) - 1;
            while (start > 0 && lines[start - 1].trim()) start--;
            const preview = Array.from(lines[start]?.trim() ?? '').slice(0, 24).join('');
            const count = this.wordCounts.get(block) ?? changedWords(block);
            this.wordCounts.set(block, count);
            return {
                blockId: block.blockId,
                index: index + 1,
                count: blocks.length,
                line: Math.max(1, block.startLine),
                type: block.type,
                preview,
                words: uiTextFormat(count === 1 ? 'oneWordChanged' : 'wordsChanged', { count })
            };
        });
    }

    toWorkspaceRelative(filePath: string): string {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
        if (!workspaceFolder) {
            return path.basename(filePath);
        }

        const relativePath = path.relative(workspaceFolder.uri.fsPath, filePath)
            .split(path.sep)
            .join('/');
        const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
        return workspaceFolders.length > 1
            ? `${workspaceFolder.name}/${relativePath}`
            : relativePath;
    }

    private async handleMessage(message: PendingPanelMessage): Promise<void> {
        switch (message.command) {
            case 'overview':
                await vscode.commands.executeCommand('secondGlance.openOverview');
                return;
            case 'nextPendingFile':
                await vscode.commands.executeCommand('secondGlance.nextPendingFile');
                return;
            case 'undoDecision':
                await vscode.commands.executeCommand('secondGlance.reverseReviewDecision', message.decisionId);
                break;
            case 'ready':
                this.refresh();
                return;
            case 'trackAgain': {
                const file = message.filePath;
                if (!file || !this.diffTracker.scopeHistory.get(file)?.pending) return;
                const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.fsPath;
                const pattern = root && exclusionRuleFor(root, file, false);
                if (root && pattern) {
                    changeRules(root, 'track', [pattern], 'user');
                    await this.diffTracker.reloadIgnoreRules();
                    this.refresh();
                }
                return;
            }
            case 'toggleFile':
                this.toggleFile(message.filePath, message.expanded);
                return;
            case 'openFile':
                await this.executeForTrackedFile('secondGlance.openDiffDefault', message.filePath);
                return;
            case 'openHunk':
                await this.executeForTrackedFile('secondGlance.openPendingBlock', message.filePath, message.blockId);
                return;
            case 'keepFile':
                await this.executeForTrackedFile('secondGlance.keepAllBlocksInFile', message.filePath);
                return;
            case 'rejectFile':
                await this.executeForTrackedFile('secondGlance.revertFile', message.filePath);
                return;
            case 'keepHunk':
                await this.executeForTrackedFile('secondGlance.keepBlock', message.filePath, message.blockId);
                return;
            case 'rejectHunk':
                await this.executeForTrackedFile('secondGlance.revertBlock', message.filePath, message.blockId);
                return;
            case 'keepFolder':
                await vscode.commands.executeCommand('secondGlance.keepFolderChanges', this.folderTarget(message));
                return;
            case 'rejectFolder':
                await vscode.commands.executeCommand('secondGlance.revertFolderChanges', this.folderTarget(message));
                return;
            case 'keepAll':
                await vscode.commands.executeCommand('secondGlance.keepAllChanges');
                return;
            case 'rejectAll':
                await vscode.commands.executeCommand('secondGlance.revertAllChanges');
                return;
            case 'startRecording':
                await vscode.commands.executeCommand('secondGlance.startRecording');
                return;
            case 'startFresh':
                await vscode.commands.executeCommand('secondGlance.startFresh');
                return;
        }
    }

    private toggleFile(filePath: string | undefined, expanded: boolean | undefined): void {
        if (!filePath || !this.diffTracker.getTrackedChange(filePath)) {
            return;
        }
        const identity = getFileIdentityKey(filePath);
        if (expanded === false) {
            this.expandedFiles.delete(identity);
        } else {
            this.expandedFiles.add(identity);
        }
        this.refresh();
    }

    private async executeForTrackedFile(command: string, filePath?: string, blockId?: string): Promise<void> {
        if (!filePath || !this.diffTracker.getTrackedChange(filePath)) {
            return;
        }
        await vscode.commands.executeCommand(command, filePath, blockId);
    }

    private folderTarget(message: PendingPanelMessage): { label: string; folderFilePaths: string[] } {
        const tracked = new Map(this.diffTracker.getTrackedChanges().map(change => [
            getFileIdentityKey(change.filePath),
            change.filePath
        ]));
        const filePaths = (message.filePaths ?? [])
            .map(filePath => tracked.get(getFileIdentityKey(filePath)))
            .filter((filePath): filePath is string => !!filePath);
        return {
            label: message.label || uiText('folder'),
            folderFilePaths: filePaths
        };
    }

    private panelStrings(fileCount: number, language: UiLanguage): PendingPanelStrings {
        const format = (key: Parameters<typeof uiTextFormat>[0], values: Record<string, string | number>) =>
            uiTextFormat(key, values, language);
        return {
            language,
            fileCount: format(fileCount === 1 ? 'fileCountOne' : 'fileCountMany', { count: fileCount }),
            openOverview: uiText('openOverview', language),
            pendingFileCount: format('pendingFileCount', { count: fileCount }),
            recordingOn: uiText('recordingOn', language),
            recordingOff: uiText('recordingOff', language),
            recordingBuilding: uiText('recordingBuilding', language),
            startRecording: uiText('startRecording', language),
            resumeRecording: uiText('resumeRecording', language),
            startFresh: uiText('startFresh', language),
            startRecordingHint: uiText('startRecordingHint', language),
            recordingPausedWithPending: uiText('recordingPausedWithPending', language),
            noPendingChanges: uiText('noPendingChanges', language),
            rejectAllPending: uiText('rejectAllPending', language),
            keepAllPending: uiText('keepAllPending', language),
            undoDecision: uiText('undoDecision', language),
            nextPendingFile: uiText('nextPendingFile', language),
            rejectPendingUnder: uiText('rejectPendingUnder', language),
            keepPendingUnder: uiText('keepPendingUnder', language),
            openPath: uiText('openPath', language),
            rejectPath: uiText('rejectPath', language),
            keepPath: uiText('keepPath', language),
            rejectHunkNumber: uiText('rejectHunkNumber', language),
            keepHunkNumber: uiText('keepHunkNumber', language)
        };
    }

    private getHtml(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'webview', 'pending-panel.js'));
        const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'webview', 'pending-panel.css'));
        return `<!DOCTYPE html>
<html lang="${resolveUiLanguage()}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource};">
    <link rel="stylesheet" href="${styleUri}">
    <title>${uiText('pendingChanges')}</title>
</head>
<body>
    <main id="app" aria-live="polite"></main>
    <script src="${scriptUri}"></script>
</body>
</html>`;
    }
}
