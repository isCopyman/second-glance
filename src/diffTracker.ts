import { onSettingsChanged } from './settings';
import * as vscode from 'vscode';
import { uiText, uiTextFormat } from './uiLocalization';
import {
    ReviewTracker, StorageNotice, CaptureFailure, CaptureWarning, MAX_TRACKABLE_FILE_SIZE_BYTES,
    isLikelyBinary, FileDiff, LineChange, ChangeBlock, TrackChangesEvent, RestoreOptions,
    buildDiffViewFromContents, groupChangeBlocks, hasSameLogicalLines
} from '../packages/core';
import { EditorWorkspace } from './workspaceHost';
import { scopeFile } from './projectScope';
export type * from '../packages/core/dist/types';
import * as path from 'path';
import * as fs from 'fs';
import { getFileIdentityKey } from './fileIdentity';
import { sessionFiles } from './baselineObjectStore';
import { ACTIVITY_DIRECTORY, ActivityJournal } from '../packages/core';

export class DiffTracker extends ReviewTracker {
    protected notifyChanges(event: TrackChangesEvent): void {
        this._onDidTrackChanges.fire(event);
    }

    private readonly draftPreviewCache = new Map<string, {
        version: number;
        original: string;
        preview: { lineChanges: LineChange[]; blocks: ChangeBlock[] };
    }>();
    private readonly _onDidRecordActivity = new vscode.EventEmitter<string>();
    public readonly onDidRecordActivity = this._onDidRecordActivity.event;
    private readonly _onDidChangeRecordingState = new vscode.EventEmitter<boolean>();
    private readonly _onDidTrackChanges = new vscode.EventEmitter<TrackChangesEvent>();
    private readonly _onDidChangeBaselineState = new vscode.EventEmitter<'idle' | 'building' | 'ready'>();

    public readonly onDidChangeRecordingState = this._onDidChangeRecordingState.event;
    public readonly onDidTrackChanges = this._onDidTrackChanges.event;
    public readonly onDidChangeBaselineState = this._onDidChangeBaselineState.event;

    constructor(storageUri?: vscode.Uri) {
        super(new EditorWorkspace(), storageUri && sessionFiles(storageUri));
        for (const folder of vscode.workspace.workspaceFolders ?? []) {
            const file = scopeFile(folder.uri.fsPath);
            const refresh = (now: fs.Stats, before: fs.Stats) => {
                if (now.nlink || before.nlink) void this.reloadIgnoreRules();
            };
            fs.watchFile(file, { interval: 200, persistent: false }, refresh);
            this.disposables.push({ dispose: () => fs.unwatchFile(file, refresh) });
        }
        this.activity = storageUri?.scheme === 'file'
            ? new ActivityJournal(
                path.join(storageUri.fsPath, ACTIVITY_DIRECTORY),
                undefined,
                file => this._onDidRecordActivity.fire(file)
            )
            : undefined;
        this.disposables.push(
            vscode.workspace.onDidOpenTextDocument(this.onDocumentOpened, this)
        );

        this.disposables.push(
            vscode.workspace.onWillSaveTextDocument(this.onWillSaveDocument, this)
        );

        this.disposables.push(
            vscode.workspace.onDidSaveTextDocument(this.onDidSaveDocument, this)
        );

        this.disposables.push(
            onSettingsChanged(e => {
                if (
                    e.affectsConfiguration('secondGlance.useGitIgnoreExcludes') ||
                    e.affectsConfiguration('secondGlance.useBuiltInExcludes') ||
                    e.affectsConfiguration('secondGlance.useUnityExcludes') ||
                    e.affectsConfiguration('secondGlance.useLatexExcludes') ||
                    e.affectsConfiguration('secondGlance.useVSCodeExcludes') ||
                    e.affectsConfiguration('secondGlance.useVSCodeFilesExcludes') ||
                    e.affectsConfiguration('secondGlance.useVSCodeSearchExcludes') ||
                    e.affectsConfiguration('secondGlance.useVSCodeWatcherExcludes') ||
                    e.affectsConfiguration('secondGlance.watchExclude') ||
                    e.affectsConfiguration('secondGlance.trackInclude') ||
                    e.affectsConfiguration('secondGlance.skipKnownBinaryFiles') ||
                    e.affectsConfiguration('files.watcherExclude') ||
                    e.affectsConfiguration('search.exclude') ||
                    e.affectsConfiguration('files.exclude')
                ) {
                    this.scopeChanged();
                }
            })
        );
    }

    protected recordingChanged(active: boolean): void {
        this._onDidChangeRecordingState.fire(active);
    }

    protected baselineChanged(state: 'idle' | 'building' | 'ready'): void {
        this._onDidChangeBaselineState.fire(state);
    }

    protected disposeEvents(): void {
        this._onDidChangeRecordingState.dispose();
        this._onDidTrackChanges.dispose();
        this._onDidChangeBaselineState.dispose();
        this._onDidRecordActivity.dispose();
    }

    protected captureWarning(code: CaptureWarning): void {
        void vscode.window.showWarningMessage(uiText(code));
    }

    protected watcherFailed(limitReached: boolean, building: boolean): void {
        const suffix = uiText(building ? 'watcherCannotMonitorBaseline' : 'watcherFallback');
        void vscode.window.showWarningMessage(uiTextFormat(limitReached ? 'watcherLimitReached' : 'watcherFailed', { suffix }));
    }

    protected captureFailed(code: CaptureFailure, error?: unknown): void {
        const message = code === 'settingsChanged'
            ? 'Second Glance: Tracking settings changed while the baseline was being captured. Recording stopped; start it again to use the new settings.'
            : uiText(code);
        if (error !== undefined) {
            console.error(message, error);
        }
        const detail = error instanceof Error ? error.message : undefined;
        vscode.window.showErrorMessage(detail
            ? uiTextFormat('failureWithCause', { message, cause: detail })
            : message);
    }

    protected storageNotice(code: StorageNotice, count = 0): void {
        if (code === 'baselineCorruptNoRecovery') {
            void vscode.window.showErrorMessage(uiText(code));
        } else {
            void vscode.window.showWarningMessage(code === 'baselineSnapshotsUnreadable'
                ? uiTextFormat(code, { count }) : uiText(code));
        }
    }

    private onWillSaveDocument(event: vscode.TextDocumentWillSaveEvent): void {
        if (event.document.uri.scheme === 'file') {
            this.noteEditorSave(event.document.uri.fsPath);
        }
        this.captureSnapshotBeforeDocumentSave(event.document);
    }

    private onDidSaveDocument(doc: vscode.TextDocument): void {
        this.observe({ kind: 'saved', document: doc });
    }

    private captureSnapshotBeforeDocumentSave(doc: vscode.TextDocument): void {
        if (!this.isRecording) {
            return;
        }

        if (doc.uri.scheme !== 'file') {
            return;
        }

        const filePath = this.rememberFilePath(doc.uri.fsPath);
        if (this.isPathIgnored(doc.uri)) {
            return;
        }

        if (this.fileSnapshots.has(filePath) || this.filesWithoutTextBaseline.has(filePath)) {
            return;
        }

        try {
            const originalContent = fs.readFileSync(filePath, 'utf8');
            this.fileSnapshots.set(filePath, originalContent);
            this.baselineExistingFiles.delete(filePath);
            this.filesWithUnknownBaseline.add(filePath);
            this.filesAwaitingCreateConfirmation.delete(filePath);
        } catch (error) {
            if (this.isFileNotFoundError(error)) {
                // A first save has a known absent baseline. The saved bytes will therefore
                // appear as a normal Created Pending file.
                this.fileSnapshots.set(filePath, '');
                this.baselineExistingFiles.delete(filePath);
                this.filesWithUnknownBaseline.delete(filePath);
                this.filesAwaitingCreateConfirmation.delete(filePath);
            } else {
                // Do not turn unsaved editor bytes into a baseline when disk cannot be read.
                this.filesWithoutTextBaseline.add(filePath);
                this.rememberReconciliationPath(filePath);
                return;
            }
        }

        this.rememberReconciliationPath(filePath);
        this.schedulePersistState();
    }

    protected hasDirtyOpenDocument(filePath: string): boolean {
        const fileKey = getFileIdentityKey(filePath);
        return vscode.workspace.textDocuments.some(document =>
            document.uri.scheme === 'file' &&
            getFileIdentityKey(document.uri.fsPath) === fileKey &&
            document.isDirty
        );
    }

    private onDocumentOpened(doc: vscode.TextDocument): void {
        this.ensureSnapshotForDocument(doc);
    }

    private async createFileWithoutOverwrite(uri: vscode.Uri, content: string): Promise<boolean> {
        await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(uri.fsPath)));
        const edit = new vscode.WorkspaceEdit();
        edit.createFile(uri, {
            contents: new TextEncoder().encode(content),
            overwrite: false,
            ignoreIfExists: false
        });
        return vscode.workspace.applyEdit(edit);
    }

    protected async replaceFileIfCurrent(
        filePath: string,
        content: string,
        options: RestoreOptions
    ): Promise<string | undefined> {
        filePath = this.resolveFilePath(filePath);
        const uri = vscode.Uri.file(filePath);
        if (options.deleteIfMissingInBaseline) {
            const fileKey = getFileIdentityKey(filePath);
            const openDocument = vscode.workspace.textDocuments.find(document =>
                document.uri.scheme === 'file' &&
                getFileIdentityKey(document.uri.fsPath) === fileKey
            );
            if (
                openDocument &&
                (openDocument.getText() !== options.expectedCurrentContent ||
                    (options.expectedDocumentVersion !== undefined &&
                        openDocument.version !== options.expectedDocumentVersion))
            ) {
                return undefined;
            }
            return await this.deleteFileForMissingBaseline(uri, filePath) ? '' : undefined;
        }

        if (!options.expectedCurrentExists) {
            try {
                if (!await this.createFileWithoutOverwrite(uri, content)) {
                    return undefined;
                }
                return content;
            } catch (error) {
                console.error(`Failed to restore ${filePath}:`, error);
                return undefined;
            }
        }

        let doc: vscode.TextDocument;
        try {
            doc = await vscode.workspace.openTextDocument(uri);
        } catch (error) {
            console.error(`Failed to open ${filePath} for restore:`, error);
            return undefined;
        }

        try {
            const wasDirty = doc.isDirty;
            if (
                doc.getText() !== options.expectedCurrentContent ||
                (options.expectedDocumentVersion !== undefined &&
                    doc.version !== options.expectedDocumentVersion)
            ) {
                console.warn(`Skipped restoring ${filePath}: the open document changed before the edit.`);
                return wasDirty
                    ? undefined
                    : this.restoreCleanFileOnDisk(uri, filePath, content, options.expectedCurrentContent, doc);
            }

            const editVersion = doc.version;
            const edit = new vscode.WorkspaceEdit();
            const fullRange = this.getFullDocumentRange(doc);

            edit.replace(uri, fullRange, content);
            const success = await vscode.workspace.applyEdit(edit);
            if (
                !success ||
                doc.version <= editVersion ||
                !hasSameLogicalLines(doc.getText(), content)
            ) {
                console.warn(`Failed to restore ${filePath}: VS Code did not apply the requested content.`);
                return wasDirty
                    ? undefined
                    : this.restoreCleanFileOnDisk(uri, filePath, content, options.expectedCurrentContent, doc);
            }

            if (!await doc.save()) {
                console.warn(`Failed to restore ${filePath}: VS Code did not save the edited document.`);
                return undefined;
            }
            if (
                doc.version <= editVersion ||
                !hasSameLogicalLines(doc.getText(), content)
            ) {
                console.warn(`Failed to restore ${filePath}: the document changed while it was being saved.`);
                return wasDirty
                    ? undefined
                    : this.restoreCleanFileOnDisk(uri, filePath, content, options.expectedCurrentContent, doc);
            }
            return doc.getText();
        } catch (error) {
            console.error(`Failed to restore ${filePath}:`, error);
            return undefined;
        }
    }

    private async restoreCleanFileOnDisk(
        uri: vscode.Uri,
        filePath: string,
        content: string,
        expectedCurrentContent: string,
        document: vscode.TextDocument
    ): Promise<string | undefined> {
        if (document.isDirty && !hasSameLogicalLines(document.getText(), content)) {
            return undefined;
        }

        try {
            const current = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
            if (current !== content && current !== expectedCurrentContent) {
                return undefined;
            }
            if (current !== content) {
                await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
            }
            const restored = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
            if (restored !== content) {
                return undefined;
            }
            return content;
        } catch (error) {
            console.error(`Failed to restore clean file ${filePath}:`, error);
            return undefined;
        }
    }

    private async replaceCleanFileOnDisk(
        uri: vscode.Uri,
        expectedCurrentContent: string,
        nextContent: string,
        document: vscode.TextDocument
    ): Promise<boolean> {
        if (document.isDirty) {
            return false;
        }

        try {
            const current = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
            if (!hasSameLogicalLines(current, expectedCurrentContent)) {
                return false;
            }
            await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(nextContent));
            const written = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
            return written === nextContent;
        } catch (error) {
            console.error(`Failed to replace clean file ${uri.fsPath}:`, error);
            return false;
        }
    }

    private async deleteFileForMissingBaseline(uri: vscode.Uri, filePath: string): Promise<boolean> {
        try {
            const edit = new vscode.WorkspaceEdit();
            edit.deleteFile(uri, { ignoreIfNotExists: true, recursive: false });
            return await vscode.workspace.applyEdit(edit);
        } catch (error) {
            console.error(`Failed to delete new file ${filePath}:`, error);
            return false;
        }
    }

    public isDocumentOutOfSyncWithTrackedChange(document: vscode.TextDocument): boolean {
        if (document.uri.scheme !== 'file') {
            return false;
        }

        if (!document.isDirty) {
            return false;
        }

        const trackedChange = this.trackedChanges.get(this.resolveFilePath(document.uri.fsPath));
        return trackedChange !== undefined && trackedChange.currentContent !== document.getText();
    }

    public getDirtyOutOfSyncFiles(filePaths: Iterable<string>): string[] {
        const targets = new Set([...filePaths].map(filePath => this.resolveFilePath(filePath)));
        if (targets.size === 0) {
            return [];
        }

        const blockedFiles: string[] = [];
        const seen = new Set<string>();
        for (const document of vscode.workspace.textDocuments) {
            if (document.uri.scheme !== 'file') {
                continue;
            }

            const filePath = this.resolveFilePath(document.uri.fsPath);
            if (!targets.has(filePath) || seen.has(filePath)) {
                continue;
            }

            if (this.isDocumentOutOfSyncWithTrackedChange(document)) {
                blockedFiles.push(filePath);
                seen.add(filePath);
            }
        }

        return blockedFiles;
    }

    protected getOpenDocumentVersion(filePath: string): number | undefined {
        const fileKey = getFileIdentityKey(filePath);
        return vscode.workspace.textDocuments.find(document =>
            document.uri.scheme === 'file' && getFileIdentityKey(document.uri.fsPath) === fileKey
        )?.version;
    }

    protected async replaceBlockIfCurrent(
        filePath: string, nextText: string, tracked: FileDiff, expectedDocumentVersion: number | undefined
    ): Promise<string | undefined> {
        const uri = vscode.Uri.file(filePath);
        if (tracked.isDeleted) {
            return await this.createFileWithoutOverwrite(uri, nextText) ? nextText : undefined;
        }
        const doc = await vscode.workspace.openTextDocument(uri);
        if (
            !hasSameLogicalLines(doc.getText(), tracked.currentContent) ||
            (expectedDocumentVersion !== undefined && doc.version !== expectedDocumentVersion)
        ) {
            return await this.replaceCleanFileOnDisk(uri, tracked.currentContent, nextText, doc)
                ? nextText : undefined;
        }

        const editVersion = doc.version;
        const edit = new vscode.WorkspaceEdit();
        const fullRange = this.getFullDocumentRange(doc);
        edit.replace(uri, fullRange, nextText);

        const success = await vscode.workspace.applyEdit(edit);
        if (
            !success ||
            doc.version !== editVersion + 1 ||
            !hasSameLogicalLines(doc.getText(), nextText)
        ) {
            return undefined;
        }

        if (!await doc.save()) {
            return undefined;
        }
        if (
            doc.version !== editVersion + 1 ||
            !hasSameLogicalLines(doc.getText(), nextText)
        ) {
            return undefined;
        }

        return doc.getText();
    }

    /**
     * Reject one block of an unsaved draft by editing the buffer only. Nothing is written to disk
     * and the edit joins the editor's undo stack, exactly as if the user had retyped the old text.
     * The draft must still be the one the user saw (`expectedVersion`).
     */
    public async revertDraftBlock(document: vscode.TextDocument, blockId: string, expectedVersion: number): Promise<boolean> {
        const filePath = this.resolveFilePath(document.uri.fsPath);
        const original = this.fileSnapshots.get(filePath);
        const block = this.getDraftPreview(document)?.blocks.find(candidate => candidate.blockId === blockId);
        if (document.version !== expectedVersion || original === undefined || !block) {
            return false;
        }
        return this.replaceBufferText(document, this.revertBlockText(document.getText(), original, block));
    }

    /** Reject a whole unsaved draft: the buffer returns to the baseline, undoably, without a disk write. */
    public async revertDraftFile(document: vscode.TextDocument, expectedVersion: number): Promise<boolean> {
        const original = this.fileSnapshots.get(this.resolveFilePath(document.uri.fsPath));
        if (document.version !== expectedVersion || original === undefined || !this.getDraftPreview(document)) {
            return false;
        }
        return this.replaceBufferText(document, original);
    }

    /** One minimal buffer edit from the current text to `next`, so cursor and undo history stay natural. */
    private async replaceBufferText(document: vscode.TextDocument, next: string): Promise<boolean> {
        const current = document.getText();
        if (next === current) {
            return true;
        }
        let prefix = 0;
        while (prefix < current.length && prefix < next.length && current[prefix] === next[prefix]) {
            prefix++;
        }
        let suffix = 0;
        while (
            suffix < current.length - prefix && suffix < next.length - prefix &&
            current[current.length - 1 - suffix] === next[next.length - 1 - suffix]
        ) {
            suffix++;
        }
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
            document.uri,
            new vscode.Range(document.positionAt(prefix), document.positionAt(current.length - suffix)),
            next.slice(prefix, next.length - suffix)
        );
        return await vscode.workspace.applyEdit(edit) && document.getText() === next;
    }

    /**
     * Keep one block of an unsaved draft: save the buffer first, so the baseline only ever takes
     * saved disk content, then keep the same block from the saved Pending state.
     */
    public async keepDraftBlock(document: vscode.TextDocument, blockId: string, expectedVersion: number): Promise<boolean> {
        const filePath = this.resolveFilePath(document.uri.fsPath);
        const shown = this.getDraftPreview(document)?.blocks.some(candidate => candidate.blockId === blockId);
        if (document.version !== expectedVersion || !shown || !await document.save()) {
            return false;
        }
        return this.runFileMutation(filePath, async () => {
            await this.readFileAndUpdate(filePath, document.uri, 'change', true);
            return this.keepBlockNow(filePath, blockId);
        });
    }

    /**
     * Keep one hunk from the native diff editor gutter. VS Code supplies the baseline with exactly
     * that hunk applied (\`originalWithModifiedChanges\`), which becomes the new baseline, so the kept
     * region is precisely what the user saw. An unsaved buffer is saved first, so the baseline only
     * takes saved content; the working file itself is never rewritten.
     */
    public async keepDiffEditorHunk(document: vscode.TextDocument, newBaseline: string): Promise<boolean> {
        const filePath = this.resolveFilePath(document.uri.fsPath);
        if (this.fileSnapshots.get(filePath) === undefined || this.filesWithUnknownBaseline.has(filePath)) {
            return false;
        }
        if (document.isDirty && !await document.save()) {
            return false;
        }
        return this.runFileMutation(filePath, async () => {
            await this.readFileAndUpdate(filePath, document.uri, 'change', true);
            return this.keepSelection(filePath, newBaseline);
        });
    }

    /**
     * Live draft preview of an unsaved editor buffer against the baseline. It is display-only:
     * it never changes the baseline, Pending, or counts, and review actions stay unavailable
     * for the buffer until it is saved and observed like any other disk change.
     */
    public getDraftPreview(document: vscode.TextDocument): { lineChanges: LineChange[]; blocks: ChangeBlock[] } | undefined {
        if (document.uri.scheme !== 'file' || !document.isDirty || !this.isRecording || this.isPathIgnored(document.uri)) {
            return undefined;
        }
        const filePath = this.resolveFilePath(document.uri.fsPath);
        const original = this.fileSnapshots.get(filePath);
        if (original === undefined || this.filesWithUnknownBaseline.has(filePath)) {
            return undefined;
        }
        const cached = this.draftPreviewCache.get(filePath);
        if (cached && cached.version === document.version && cached.original === original) {
            return cached.preview;
        }
        const text = document.getText();
        const lineChanges = text === original ? [] : buildDiffViewFromContents(original, text).lineChanges;
        const preview = { lineChanges, blocks: groupChangeBlocks(filePath, lineChanges) };
        this.draftPreviewCache.set(filePath, { version: document.version, original, preview });
        return preview;
    }

    private ensureSnapshotForDocument(doc: vscode.TextDocument): void {
        if (!this.isRecording) {
            return;
        }

        if (doc.uri.scheme !== 'file') {
            return;
        }

        const filePath = this.rememberFilePath(doc.uri.fsPath);
        if (this.fileSnapshots.has(filePath) || this.filesWithoutTextBaseline.has(filePath)) {
            return;
        }

        if (this.isPathIgnored(doc.uri)) {
            return;
        }

        let content: Uint8Array;
        try {
            content = fs.readFileSync(filePath);
        } catch {
            return;
        }
        if (
            content.byteLength > MAX_TRACKABLE_FILE_SIZE_BYTES ||
            isLikelyBinary(content)
        ) {
            if (!this.snapshotInitialized) {
                this.filesWithoutTextBaseline.add(filePath);
                this.rememberReconciliationPath(filePath);
            }
            return;
        }

        const diskText = new TextDecoder('utf-8').decode(content);
        if (this.snapshotInitialized) {
            this.filesAwaitingCreateConfirmation.delete(filePath);
            this.fileSnapshots.set(filePath, diskText);
            this.baselineExistingFiles.delete(filePath);
            this.filesWithUnknownBaseline.add(filePath);
            this.updateTrackedDiff(filePath, diskText, { currentExists: true });
        } else {
            this.fileSnapshots.set(filePath, diskText);
            this.baselineExistingFiles.add(filePath);
            this.filesWithUnknownBaseline.delete(filePath);
        }
        this.rememberReconciliationPath(filePath);
        this.schedulePersistState();
    }

    private getFullDocumentRange(doc: vscode.TextDocument): vscode.Range {
        if (doc.lineCount === 0) {
            return new vscode.Range(0, 0, 0, 0);
        }

        const firstLine = doc.lineAt(0);
        const lastLine = doc.lineAt(doc.lineCount - 1);
        const end = lastLine.rangeIncludingLineBreak.end;
        return new vscode.Range(firstLine.range.start, end);
    }
}
