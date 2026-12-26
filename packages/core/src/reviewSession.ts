import * as path from 'path';
import type { ActivityJournal } from './activityJournal';
import { getFileIdentityKey } from './fileIdentity';
import { asTextChanges, diffReviewLines } from './reviewLineDiff';
import {
    buildDiffViewFromContents, buildDiffViewFromLines, groupChangeBlocks,
    keepBlockText, keepSelectionText, revertBlockText, toTextLineModel
} from './reviewText';
import type {
    FileDiff, LineChange, InlineDiffView, ChangeBlock, TrackChangesEvent, BatchMutationResult,
    PendingFileStatus, ReviewDecisionSummary, ReviewDecisionUndoResult
} from './types';

export interface FileFingerprint {
    size: number;
    mtime: number;
}

interface ReviewBaselineState {
    snapshot: string | undefined;
    exists: boolean;
    withoutText: boolean;
    unknown: boolean;
    awaitingCreate: boolean;
}

interface ReviewWorkspaceState {
    content: string;
    exists: boolean;
}

type ReviewDecision = ReviewDecisionSummary & (
    | {
        kind: 'keep';
        baselineBefore: ReviewBaselineState;
        baselineAfter: ReviewBaselineState;
    }
    | {
        kind: 'reject';
        baseline: ReviewBaselineState;
        workspaceBefore: ReviewWorkspaceState;
        workspaceAfter: ReviewWorkspaceState;
    }
);

export type CurrentFileState =
    | { kind: 'text'; content: string; fingerprint?: FileFingerprint }
    | { kind: 'missing' }
    | { kind: 'untrackable'; fingerprint?: FileFingerprint }
    | { kind: 'unavailable' };

export interface RestoreOptions {
    deleteIfMissingInBaseline: boolean;
    expectedCurrentContent: string;
    expectedCurrentExists: boolean;
    expectedDocumentVersion: number | undefined;
}

/** Saved review state and decisions. Observation, persistence and guarded edits are supplied by the tracker. */
export abstract class ReviewSession {
    protected isRecording = false;
    protected disposed = false;
    protected fileSnapshots = new Map<string, string>();
    protected baselineExistingFiles = new Set<string>();
    protected filesWithoutTextBaseline = new Set<string>();
    protected filesWithUnknownBaseline = new Set<string>();
    protected filesAwaitingCreateConfirmation = new Set<string>();
    protected trackedChanges = new Map<string, FileDiff>();
    private trackedChangesVersion = 0;
    private trackedChangesCacheVersion = -1;
    private trackedChangesCache: FileDiff[] = [];
    protected lineChanges = new Map<string, LineChange[]>();
    private lineChangesVersionByFile = new Map<string, number>();
    private changeBlocksCache = new Map<string, { version: number; blocks: ChangeBlock[] }>();
    protected inlineViews = new Map<string, InlineDiffView>();
    protected snapshotInitialized = false;
    protected baselineBuilding = false;
    protected activeFileMutations = new Map<string, Promise<void>>();
    protected preferredFilePaths = new Map<string, string>();
    protected persistTimer: NodeJS.Timeout | undefined;
    protected activity: ActivityJournal | undefined;
    // Rebuilding Pending from a restored baseline re-reads files; that is not a new change.
    protected activityPaused = 0;
    // When each file was last saved from a VS Code editor, to tell those saves from other writers.
    protected editorSaveTimes = new Map<string, number>();
    protected lastReviewDecision: ReviewDecision | undefined;
    private nextReviewDecisionId = 1;

    protected abstract getTrackedAndPendingChangeFilePaths(): string[];
    protected abstract flushPendingChangesForFile(filePath: string, mutationOwned?: boolean): Promise<void>;
    protected abstract flushPendingChangesForFiles(filePaths: Iterable<string>, mutationOwned?: boolean): Promise<void>;
    protected abstract rememberReconciliationPath(filePath: string): void;
    protected abstract schedulePersistState(): void;
    protected abstract flushPersistState(throwOnError?: boolean): Promise<void>;
    protected abstract readCurrentFileState(filePath: string): Promise<CurrentFileState>;
    protected abstract getOpenDocumentVersion(filePath: string): number | undefined;
    public abstract getDirtyOutOfSyncFiles(filePaths: Iterable<string>): string[];
    protected abstract replaceFileIfCurrent(filePath: string, content: string, options: RestoreOptions): Promise<string | undefined>;
    protected abstract replaceBlockIfCurrent(
        filePath: string, nextText: string, tracked: FileDiff, expectedDocumentVersion: number | undefined
    ): Promise<string | undefined>;
    protected abstract notifyChanges(event: TrackChangesEvent): void;

    protected rememberFilePath(filePath: string): string {
        const normalized = path.normalize(filePath);
        const key = getFileIdentityKey(normalized);
        const preferred = this.preferredFilePaths.get(key);
        if (preferred) {
            return preferred;
        }

        this.preferredFilePaths.set(key, normalized);
        return normalized;
    }

    protected resolveFilePath(filePath: string): string {
        const normalized = path.normalize(filePath);
        return this.preferredFilePaths.get(getFileIdentityKey(normalized)) ?? normalized;
    }

    protected updateTrackedDiff(
        filePath: string,
        currentContent: string,
        options?: { baselineChanged?: boolean; currentExists?: boolean }
    ): void {
        filePath = this.rememberFilePath(filePath);
        let originalContent = this.fileSnapshots.get(filePath);
        if (originalContent === undefined) {
            this.fileSnapshots.set(filePath, currentContent);
            this.baselineExistingFiles.delete(filePath);
            this.filesWithUnknownBaseline.add(filePath);
            this.rememberReconciliationPath(filePath);
            this.schedulePersistState();
            return;
        }

        const currentExists = options?.currentExists ?? true;
        const tracked = this.trackedChanges.get(filePath);
        if (
            options?.baselineChanged !== true &&
            tracked?.originalContent === originalContent &&
            tracked.currentContent === currentContent &&
            tracked.isDeleted === !currentExists
        ) {
            return;
        }
        if (this.activity && this.activityPaused === 0) {
            const existedBefore = tracked
                ? !tracked.isDeleted
                : this.baselineExistingFiles.has(filePath) || this.filesWithUnknownBaseline.has(filePath);
            // The save event or the file watcher may report an editor save first.
            const savedAt = this.editorSaveTimes.get(filePath);
            this.editorSaveTimes.delete(filePath);
            this.activity.record(
                filePath,
                existedBefore ? tracked?.currentContent ?? originalContent : undefined,
                currentExists ? currentContent : undefined,
                content => this.findCopySource(filePath, content),
                savedAt !== undefined && Date.now() - savedAt < 10_000 ? 'vscode' : 'disk'
            );
        }

        const originalModel = toTextLineModel(originalContent);
        const currentModel = toTextLineModel(currentContent);
        const sameLogicalLines =
            originalModel.lines.length === currentModel.lines.length &&
            originalModel.lines.every((line, index) => line === currentModel.lines[index]);
        const baselineExists = this.baselineExistingFiles.has(filePath);
        const unknownBaselineAddition =
            !baselineExists &&
            currentExists &&
            this.filesWithUnknownBaseline.has(filePath);

        // Ignore text-equivalent observations unless confirmed existence changed.
        if (
            sameLogicalLines &&
            (baselineExists === currentExists || unknownBaselineAddition)
        ) {
            if (this.clearTrackedFileState(filePath)) {
                this.emitTrackChangesEvent({
                    removedFiles: [filePath],
                    baselineChanged: options?.baselineChanged ?? false
                });
            }
            return;
        }

        const parts = diffReviewLines(originalModel.lines, currentModel.lines);
        const view = buildDiffViewFromLines(
            originalModel.lines, currentModel.lines, originalModel.hasFinalEol, currentModel.hasFinalEol, parts
        );
        const fileName = path.basename(filePath);
        const isDeleted = !currentExists;

        this.setTrackedChange(filePath, {
            filePath,
            fileName,
            originalContent,
            currentContent,
            isDeleted,
            changes: asTextChanges(parts),
            timestamp: new Date()
        });

        this.lineChanges.set(filePath, view.lineChanges);
        this.markLineChangesUpdated(filePath);
        this.inlineViews.set(filePath, view.inlineView);
        this.emitTrackChangesEvent({
            changedFiles: [filePath],
            baselineChanged: options?.baselineChanged ?? false
        });
    }

    /** Where the activity log lives, once there is workspace storage. */
    public getActivityDirectory(): string | undefined {
        return this.activity?.directory;
    }

    public flushActivity(): Promise<void> {
        return this.activity?.flush() ?? Promise.resolve();
    }

    /** Another file whose saved text equals `content`, so a new copy is logged as one. */
    private findCopySource(filePath: string, content: string): string | undefined {
        if (content.split('\n').length < 3) {
            return undefined;
        }
        for (const [other, tracked] of this.trackedChanges) {
            if (other !== filePath && !tracked.isDeleted && tracked.currentContent === content) {
                return other;
            }
        }
        for (const [other, snapshot] of this.fileSnapshots) {
            if (other !== filePath && snapshot === content && !this.trackedChanges.has(other)) {
                return other;
            }
        }
        return undefined;
    }

    public async revertAllChanges(): Promise<number> {
        return this.revertFiles(this.getTrackedAndPendingChangeFilePaths());
    }

    public async keepAllChanges(): Promise<number> {
        return this.keepFiles(this.getTrackedAndPendingChangeFilePaths());
    }

    public getLastReviewDecision(): ReviewDecisionSummary | undefined {
        const decision = this.lastReviewDecision;
        return decision
            ? { id: decision.id, kind: decision.kind, filePath: decision.filePath }
            : undefined;
    }

    public async reverseReviewDecision(decisionId: number): Promise<ReviewDecisionUndoResult> {
        const decision = this.lastReviewDecision;
        if (!decision || decision.id !== decisionId) {
            return 'stale';
        }
        if (this.disposed || this.baselineBuilding || this.activeFileMutations.has(decision.filePath)) {
            return 'failed';
        }

        const releaseMutation = this.reserveFileMutations([decision.filePath]);
        try {
            if (!this.lastReviewDecision || this.lastReviewDecision.id !== decisionId) {
                return 'stale';
            }
            return decision.kind === 'keep'
                ? this.undoKeepDecision(decision)
                : this.restoreRejectDecision(decision);
        } finally {
            releaseMutation();
        }
    }

    private async undoKeepDecision(
        decision: Extract<ReviewDecision, { kind: 'keep' }>
    ): Promise<ReviewDecisionUndoResult> {
        if (!this.baselineStateEquals(decision.filePath, decision.baselineAfter)) {
            return 'stale';
        }

        const current = await this.readCurrentFileState(decision.filePath);
        if (current.kind !== 'text' && current.kind !== 'missing') {
            return 'failed';
        }

        this.applyBaselineState(decision.filePath, decision.baselineBefore);
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
            this.persistTimer = undefined;
        }
        try {
            await this.flushPersistState(true);
        } catch {
            this.applyBaselineState(decision.filePath, decision.baselineAfter);
            this.updateTrackedDiffFromCurrentState(decision.filePath, current, true);
            this.schedulePersistState();
            return 'failed';
        }

        this.updateTrackedDiffFromCurrentState(decision.filePath, current, true);
        this.lastReviewDecision = undefined;
        return 'undone-keep';
    }

    private async restoreRejectDecision(
        decision: Extract<ReviewDecision, { kind: 'reject' }>
    ): Promise<ReviewDecisionUndoResult> {
        if (!this.baselineStateEquals(decision.filePath, decision.baseline)) {
            return 'stale';
        }

        const current = await this.readCurrentFileState(decision.filePath);
        if (!this.workspaceStateEquals(current, decision.workspaceAfter)) {
            return 'stale';
        }

        const baseline = this.captureBaselineState(decision.filePath);
        let restored = false;
        try {
            restored = await this.restoreFileToContent(
                decision.filePath,
                decision.workspaceBefore.content,
                {
                    deleteIfMissingInBaseline: !decision.workspaceBefore.exists,
                    expectedCurrentContent: decision.workspaceAfter.content,
                    expectedCurrentExists: decision.workspaceAfter.exists,
                    expectedDocumentVersion: this.getOpenDocumentVersion(decision.filePath)
                }
            );
        } finally {
            // restoreFileToContent is also used by normal Reject and updates baseline bookkeeping.
            // A decision Restore changes only the workspace, so put the authoritative baseline back.
            this.applyBaselineState(decision.filePath, baseline);
        }

        if (!restored) {
            const actual = await this.readCurrentFileState(decision.filePath);
            this.updateTrackedDiffFromCurrentState(decision.filePath, actual);
            return 'failed';
        }

        this.updateTrackedDiff(
            decision.filePath,
            decision.workspaceBefore.content,
            { currentExists: decision.workspaceBefore.exists }
        );
        this.lastReviewDecision = undefined;
        return 'restored-reject';
    }

    private captureBaselineState(filePath: string): ReviewBaselineState {
        filePath = this.resolveFilePath(filePath);
        return {
            snapshot: this.fileSnapshots.get(filePath),
            exists: this.baselineExistingFiles.has(filePath),
            withoutText: this.filesWithoutTextBaseline.has(filePath),
            unknown: this.filesWithUnknownBaseline.has(filePath),
            awaitingCreate: this.filesAwaitingCreateConfirmation.has(filePath)
        };
    }

    private applyBaselineState(filePath: string, state: ReviewBaselineState): void {
        filePath = this.resolveFilePath(filePath);
        if (state.snapshot === undefined) {
            this.fileSnapshots.delete(filePath);
        } else {
            this.fileSnapshots.set(filePath, state.snapshot);
        }
        this.setMembership(this.baselineExistingFiles, filePath, state.exists);
        this.setMembership(this.filesWithoutTextBaseline, filePath, state.withoutText);
        this.setMembership(this.filesWithUnknownBaseline, filePath, state.unknown);
        this.setMembership(this.filesAwaitingCreateConfirmation, filePath, state.awaitingCreate);
        this.rememberReconciliationPath(filePath);
    }

    private baselineStateEquals(filePath: string, expected: ReviewBaselineState): boolean {
        const current = this.captureBaselineState(filePath);
        return current.snapshot === expected.snapshot &&
            current.exists === expected.exists &&
            current.withoutText === expected.withoutText &&
            current.unknown === expected.unknown &&
            current.awaitingCreate === expected.awaitingCreate;
    }

    private workspaceStateEquals(current: CurrentFileState, expected: ReviewWorkspaceState): boolean {
        return expected.exists
            ? current.kind === 'text' && current.content === expected.content
            : current.kind === 'missing';
    }

    private updateTrackedDiffFromCurrentState(
        filePath: string,
        state: CurrentFileState,
        baselineChanged = false
    ): void {
        if (state.kind === 'text') {
            this.updateTrackedDiff(filePath, state.content, { currentExists: true, baselineChanged });
        } else if (state.kind === 'missing') {
            this.updateTrackedDiff(filePath, '', { currentExists: false, baselineChanged });
        }
    }

    private recordKeepDecision(
        filePath: string,
        baselineBefore: ReviewBaselineState,
        baselineAfter: ReviewBaselineState
    ): void {
        this.lastReviewDecision = {
            id: this.nextReviewDecisionId++,
            kind: 'keep',
            filePath,
            baselineBefore,
            baselineAfter
        };
    }

    private recordRejectDecision(
        filePath: string,
        baseline: ReviewBaselineState,
        workspaceBefore: ReviewWorkspaceState,
        workspaceAfter: ReviewWorkspaceState
    ): void {
        this.lastReviewDecision = {
            id: this.nextReviewDecisionId++,
            kind: 'reject',
            filePath,
            baseline,
            workspaceBefore,
            workspaceAfter
        };
    }

    public async revertFile(filePath: string, expected?: FileDiff): Promise<boolean> {
        filePath = this.resolveFilePath(filePath);
        return this.runFileMutation(filePath, () => this.revertFileNow(filePath, expected));
    }

    private async revertFileNow(filePath: string, expected?: FileDiff): Promise<boolean> {
        await this.flushPendingChangesForFile(filePath, true);
        if (expected && this.trackedChanges.get(filePath) !== expected) return false;
        if (this.getDirtyOutOfSyncFiles([filePath]).length > 0) {
            return false;
        }

        const change = this.trackedChanges.get(filePath);
        if (!change || this.filesWithUnknownBaseline.has(filePath)) {
            return false;
        }
        const baseline = this.captureBaselineState(filePath);
        const workspaceBefore = {
            content: change.currentContent,
            exists: !change.isDeleted
        };
        const workspaceAfter = {
            content: change.originalContent,
            exists: this.baselineExistingFiles.has(filePath)
        };

        const restored = await this.restoreFileToContent(
            change.filePath,
            change.originalContent,
            {
                deleteIfMissingInBaseline: !this.baselineExistingFiles.has(change.filePath),
                expectedCurrentContent: change.currentContent,
                expectedCurrentExists: !change.isDeleted,
                expectedDocumentVersion: this.getOpenDocumentVersion(change.filePath)
            }
        );
        if (!restored) {
            return false;
        }

        this.clearTrackedFileState(filePath);
        this.emitTrackChangesEvent({ removedFiles: [filePath] });
        this.recordRejectDecision(filePath, baseline, workspaceBefore, workspaceAfter);

        return true;
    }

    public async revertFiles(filePaths: string[]): Promise<number> {
        const result = await this.revertFilesDetailed(filePaths);
        return result.successfulFilePaths.length;
    }

    public async revertFilesDetailed(filePaths: string[]): Promise<BatchMutationResult> {
        const requestedFilePaths = [...new Set(filePaths.map(filePath =>
            this.resolveFilePath(filePath)
        ))];
        const result: BatchMutationResult = {
            successfulFilePaths: [],
            skippedFilePaths: [],
            failedFilePaths: []
        };
        if (this.disposed || this.baselineBuilding) {
            result.skippedFilePaths.push(...requestedFilePaths);
            return result;
        }

        const availableFilePaths = requestedFilePaths
            .filter(filePath => {
                if (this.activeFileMutations.has(filePath)) {
                    result.skippedFilePaths.push(filePath);
                    return false;
                }
                return true;
            });
        const releaseMutations = this.reserveFileMutations(availableFilePaths);
        try {
            await this.flushPendingChangesForFiles(availableFilePaths, true);
            const blockedFiles = new Set(this.getDirtyOutOfSyncFiles(availableFilePaths));
            const changes: FileDiff[] = [];
            for (const filePath of availableFilePaths) {
                const change = this.trackedChanges.get(filePath);
                if (
                    !change ||
                    blockedFiles.has(filePath) ||
                    this.filesWithUnknownBaseline.has(filePath)
                ) {
                    result.skippedFilePaths.push(filePath);
                } else {
                    changes.push(change);
                }
            }

            for (const change of changes) {
                const restored = await this.restoreFileToContent(
                    change.filePath,
                    change.originalContent,
                    {
                        deleteIfMissingInBaseline: !this.baselineExistingFiles.has(change.filePath),
                        expectedCurrentContent: change.currentContent,
                        expectedCurrentExists: !change.isDeleted,
                        expectedDocumentVersion: this.getOpenDocumentVersion(change.filePath)
                    }
                );
                if (!restored) {
                    result.failedFilePaths.push(change.filePath);
                    continue;
                }

                this.clearTrackedFileState(change.filePath);
                result.successfulFilePaths.push(change.filePath);
            }

            if (result.successfulFilePaths.length > 0) {
                this.lastReviewDecision = undefined;
                this.emitTrackChangesEvent({ removedFiles: result.successfulFilePaths });
            }

            return result;
        } finally {
            releaseMutations();
        }
    }

    public getIsRecording(): boolean {
        return this.isRecording;
    }

    public getBaselineState(): 'idle' | 'building' | 'ready' {
        if (!this.isRecording) {
            return 'idle';
        }
        return this.baselineBuilding ? 'building' : 'ready';
    }

    public hasReviewBaseline(): boolean {
        return this.snapshotInitialized;
    }

    public getTrackedChanges(): FileDiff[] {
        if (this.trackedChangesCacheVersion !== this.trackedChangesVersion) {
            this.trackedChangesCache = Array.from(this.trackedChanges.values())
                .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
            this.trackedChangesCacheVersion = this.trackedChangesVersion;
        }

        return this.trackedChangesCache.slice();
    }

    public getTrackedChange(filePath: string): FileDiff | undefined {
        return this.trackedChanges.get(this.resolveFilePath(filePath));
    }

    public getPendingFileStatus(filePath: string): PendingFileStatus | undefined {
        filePath = this.resolveFilePath(filePath);
        const change = this.trackedChanges.get(filePath);
        if (!change) {
            return undefined;
        }
        if (change.isDeleted) {
            return 'deleted';
        }
        if (this.filesWithUnknownBaseline.has(filePath)) {
            return 'unknown';
        }
        return this.baselineExistingFiles.has(filePath) ? 'modified' : 'created';
    }

    public async getTrackedChangesAfterFlush(): Promise<FileDiff[]> {
        await this.flushPendingChangesForFiles(this.getTrackedAndPendingChangeFilePaths());
        return this.getTrackedChanges();
    }

    public async getDirtyOutOfSyncFilesAfterFlush(filePaths: Iterable<string>): Promise<string[]> {
        const targets = [...new Set([...filePaths].map(filePath => this.resolveFilePath(filePath)))];
        await this.flushPendingChangesForFiles(targets);
        return this.getDirtyOutOfSyncFiles(targets);
    }

    public getLineChanges(filePath: string): LineChange[] | undefined {
        return this.lineChanges.get(this.resolveFilePath(filePath));
    }

    public getOriginalContent(filePath: string): string | undefined {
        return this.fileSnapshots.get(this.resolveFilePath(filePath));
    }

    public hasKnownBaseline(filePath: string): boolean {
        filePath = this.resolveFilePath(filePath);
        return this.fileSnapshots.has(filePath) && !this.filesWithUnknownBaseline.has(filePath);
    }

    public getInlineContent(filePath: string): string | undefined {
        filePath = this.resolveFilePath(filePath);
        const view = this.ensureInlineView(filePath);
        if (!view) {
            return undefined;
        }

        return view.content;
    }

    public getInlineView(filePath: string): InlineDiffView | undefined {
        return this.ensureInlineView(this.resolveFilePath(filePath));
    }

    public buildInlineViewFromContents(originalContent: string, currentContent: string): InlineDiffView {
        return buildDiffViewFromContents(
            originalContent,
            currentContent
        ).inlineView;
    }

    private reserveFileMutations(filePaths: readonly string[]): () => void {
        const resolvedFilePaths = filePaths.map(filePath => this.resolveFilePath(filePath));
        let resolveCompletion!: () => void;
        const completion = new Promise<void>(resolve => {
            resolveCompletion = resolve;
        });
        resolvedFilePaths.forEach(filePath => this.activeFileMutations.set(filePath, completion));

        return () => {
            resolvedFilePaths.forEach(filePath => this.activeFileMutations.delete(filePath));
            resolveCompletion();
        };
    }

    protected async runFileMutation(filePath: string, mutation: () => Promise<boolean>): Promise<boolean> {
        filePath = this.resolveFilePath(filePath);
        if (this.disposed || this.baselineBuilding || this.activeFileMutations.has(filePath)) {
            return false;
        }

        const releaseMutation = this.reserveFileMutations([filePath]);
        try {
            return await mutation();
        } finally {
            releaseMutation();
        }
    }

    /**
     * Revert a specific change block to its original content
     */
    public async revertBlock(filePath: string, blockRef: string | number, expected?: FileDiff): Promise<boolean> {
        filePath = this.resolveFilePath(filePath);
        return this.runFileMutation(filePath, () => this.revertBlockNow(filePath, blockRef, expected));
    }

    private async revertBlockNow(filePath: string, blockRef: string | number, expected?: FileDiff): Promise<boolean> {
        await this.flushPendingChangesForFile(filePath, true);
        if (expected && this.trackedChanges.get(filePath) !== expected) return false;
        if (this.getDirtyOutOfSyncFiles([filePath]).length > 0) {
            return false;
        }
        if (this.filesWithUnknownBaseline.has(filePath)) {
            return false;
        }

        const tracked = this.trackedChanges.get(filePath);
        const originalContent = this.fileSnapshots.get(filePath);

        if (originalContent === undefined || !tracked) {
            return false;
        }
        const baseline = this.captureBaselineState(filePath);
        const workspaceBefore = {
            content: tracked.currentContent,
            exists: !tracked.isDeleted
        };

        const block = this.resolveBlock(filePath, blockRef);
        if (!block) {
            return false;
        }
        const expectedDocumentVersion = this.getOpenDocumentVersion(filePath);

        try {
            const nextText = this.revertBlockText(tracked.currentContent, originalContent, block);

            if (nextText === tracked.currentContent) {
                return true;
            }

            const content = await this.replaceBlockIfCurrent(filePath, nextText, tracked, expectedDocumentVersion);
            if (content === undefined) {
                return false;
            }
            this.updateTrackedDiff(filePath, content, { currentExists: true });
            this.recordRejectDecision(filePath, baseline, workspaceBefore, { content, exists: true });
            return true;
        } catch (error) {
            console.error(`Failed to revert block in ${filePath}:`, error);
            return false;
        }
    }

    protected readonly revertBlockText = revertBlockText;

    protected keepSelection(filePath: string, newBaseline: string): boolean {
        const tracked = this.trackedChanges.get(filePath);
        if (!tracked || tracked.isDeleted) {
            return false;
        }
        const baselineBefore = this.captureBaselineState(filePath);
        this.fileSnapshots.set(filePath, keepSelectionText(tracked.currentContent, newBaseline));
        this.baselineExistingFiles.add(filePath);
        this.schedulePersistState();
        this.updateTrackedDiff(filePath, tracked.currentContent, { baselineChanged: true, currentExists: true });
        this.recordKeepDecision(filePath, baselineBefore, this.captureBaselineState(filePath));
        return true;
    }

    /**
     * Keep a specific change block (accept the changes)
     * Updates the snapshot so this block's changes become the new baseline
     */
    public async keepBlock(filePath: string, blockRef: string | number, expected?: FileDiff): Promise<boolean> {
        filePath = this.resolveFilePath(filePath);
        return this.runFileMutation(filePath, () => this.keepBlockNow(filePath, blockRef, expected));
    }

    protected async keepBlockNow(filePath: string, blockRef: string | number, expected?: FileDiff): Promise<boolean> {
        await this.flushPendingChangesForFile(filePath, true);
        if (expected && this.trackedChanges.get(filePath) !== expected) return false;

        if (this.filesWithUnknownBaseline.has(filePath)) {
            return false;
        }

        const block = this.resolveBlock(filePath, blockRef);
        if (!block) {
            return false;
        }

        const tracked = this.trackedChanges.get(filePath);
        const originalContent = this.fileSnapshots.get(filePath);

        if (originalContent === undefined || !tracked) {
            return false;
        }
        const baselineBefore = this.captureBaselineState(filePath);
        const currentText = tracked.currentContent;
        const newSnapshot = keepBlockText(originalContent, currentText, block, this.lineChanges.get(filePath) ?? []);
        this.fileSnapshots.set(filePath, newSnapshot);
        if (tracked.isDeleted) {
            this.baselineExistingFiles.delete(filePath);
        } else {
            this.baselineExistingFiles.add(filePath);
        }
        this.schedulePersistState();

        // Recompute diff against updated snapshot
        this.updateTrackedDiff(filePath, currentText, {
            baselineChanged: true,
            currentExists: !tracked.isDeleted
        });
        this.recordKeepDecision(filePath, baselineBefore, this.captureBaselineState(filePath));
        return true;
    }

    /**
     * Keep all changes in a file (accept all changes)
     * Updates the snapshot to match current document content
     */
    public async keepAllChangesInFile(filePath: string, expected?: FileDiff): Promise<boolean> {
        filePath = this.resolveFilePath(filePath);
        return this.runFileMutation(filePath, () => this.keepAllChangesInFileNow(filePath, expected));
    }

    private async keepAllChangesInFileNow(filePath: string, expected?: FileDiff): Promise<boolean> {
        await this.flushPendingChangesForFile(filePath, true);
        if (expected && this.trackedChanges.get(filePath) !== expected) return false;

        const tracked = this.trackedChanges.get(filePath);
        if (!tracked) {
            return false;
        }
        const baselineBefore = this.captureBaselineState(filePath);

        // Update snapshot to current content
        this.fileSnapshots.set(filePath, tracked.currentContent);
        if (tracked.isDeleted) {
            this.baselineExistingFiles.delete(filePath);
        } else {
            this.baselineExistingFiles.add(filePath);
        }
        this.filesWithUnknownBaseline.delete(filePath);
        this.filesAwaitingCreateConfirmation.delete(filePath);
        this.rememberReconciliationPath(filePath);

        this.clearTrackedFileState(filePath);

        this.emitTrackChangesEvent({
            removedFiles: [filePath],
            baselineChanged: true
        });
        this.schedulePersistState();
        this.recordKeepDecision(filePath, baselineBefore, this.captureBaselineState(filePath));
        return true;
    }

    public async keepFiles(filePaths: string[]): Promise<number> {
        const result = await this.keepFilesDetailed(filePaths);
        return result.successfulFilePaths.length;
    }

    public async keepFilesDetailed(filePaths: string[]): Promise<BatchMutationResult> {
        const requestedFilePaths = [...new Set(filePaths.map(filePath =>
            this.resolveFilePath(filePath)
        ))];
        const result: BatchMutationResult = {
            successfulFilePaths: [],
            skippedFilePaths: [],
            failedFilePaths: []
        };
        if (this.disposed || this.baselineBuilding) {
            result.skippedFilePaths.push(...requestedFilePaths);
            return result;
        }

        const availableFilePaths = requestedFilePaths
            .filter(filePath => {
                if (this.activeFileMutations.has(filePath)) {
                    result.skippedFilePaths.push(filePath);
                    return false;
                }
                return true;
            });
        const releaseMutations = this.reserveFileMutations(availableFilePaths);
        try {
            await this.flushPendingChangesForFiles(availableFilePaths, true);

            const changes: FileDiff[] = [];
            for (const filePath of availableFilePaths) {
                const change = this.trackedChanges.get(filePath);
                if (change) {
                    changes.push(change);
                } else {
                    result.skippedFilePaths.push(filePath);
                }
            }
            if (changes.length === 0) {
                return result;
            }

            const previousBaseline = changes.map(change => ({
                filePath: change.filePath,
                snapshot: this.fileSnapshots.get(change.filePath),
                existed: this.baselineExistingFiles.has(change.filePath),
                withoutText: this.filesWithoutTextBaseline.has(change.filePath),
                unknown: this.filesWithUnknownBaseline.has(change.filePath),
                awaitingCreate: this.filesAwaitingCreateConfirmation.has(change.filePath)
            }));
            for (const change of changes) {
                this.fileSnapshots.set(change.filePath, change.currentContent);
                if (change.isDeleted) {
                    this.baselineExistingFiles.delete(change.filePath);
                } else {
                    this.baselineExistingFiles.add(change.filePath);
                }
                this.filesWithUnknownBaseline.delete(change.filePath);
                this.filesAwaitingCreateConfirmation.delete(change.filePath);
            }

            try {
                if (this.persistTimer) {
                    clearTimeout(this.persistTimer);
                    this.persistTimer = undefined;
                }
                await this.flushPersistState(true);
            } catch {
                for (const previous of previousBaseline) {
                    if (previous.snapshot === undefined) {
                        this.fileSnapshots.delete(previous.filePath);
                    } else {
                        this.fileSnapshots.set(previous.filePath, previous.snapshot);
                    }
                    this.setMembership(this.baselineExistingFiles, previous.filePath, previous.existed);
                    this.setMembership(this.filesWithoutTextBaseline, previous.filePath, previous.withoutText);
                    this.setMembership(this.filesWithUnknownBaseline, previous.filePath, previous.unknown);
                    this.setMembership(this.filesAwaitingCreateConfirmation, previous.filePath, previous.awaitingCreate);
                }
                result.failedFilePaths.push(...changes.map(change => change.filePath));
                this.schedulePersistState();
                return result;
            }

            for (const change of changes) {
                this.rememberReconciliationPath(change.filePath);
                this.clearTrackedFileState(change.filePath);
                result.successfulFilePaths.push(change.filePath);
            }
            if (result.successfulFilePaths.length > 0) {
                this.lastReviewDecision = undefined;
            }
            this.emitTrackChangesEvent({
                removedFiles: result.successfulFilePaths,
                baselineChanged: true
            });
            return result;
        } finally {
            releaseMutations();
        }
    }

    private setMembership(values: Set<string>, filePath: string, included: boolean): void {
        if (included) {
            values.add(filePath);
        } else {
            values.delete(filePath);
        }
    }

    /**
     * Get change blocks for a file (used by CodeLens)
     */
    public getChangeBlocks(filePath: string): ChangeBlock[] {
        filePath = this.resolveFilePath(filePath);
        const currentVersion = this.lineChangesVersionByFile.get(filePath) ?? 0;
        const cached = this.changeBlocksCache.get(filePath);
        if (cached && cached.version === currentVersion) {
            return cached.blocks.slice();
        }

        const blocks = groupChangeBlocks(filePath, this.lineChanges.get(filePath) ?? []);
        this.changeBlocksCache.set(filePath, { version: currentVersion, blocks });
        return blocks.slice();
    }

    private resolveBlock(filePath: string, blockRef: string | number): ChangeBlock | undefined {
        const blocks = this.getChangeBlocks(filePath);
        if (typeof blockRef === 'number') {
            if (blockRef < 0 || blockRef >= blocks.length) {
                return undefined;
            }
            return blocks[blockRef];
        }

        return blocks.find(block => block.blockId === blockRef);
    }

    private ensureInlineView(filePath: string): InlineDiffView | undefined {
        const cached = this.inlineViews.get(filePath);
        if (cached) {
            return cached;
        }

        const view = this.buildDiffView(filePath);
        if (!view) {
            return undefined;
        }

        this.lineChanges.set(filePath, view.lineChanges);
        this.markLineChangesUpdated(filePath);
        this.inlineViews.set(filePath, view.inlineView);
        return view.inlineView;
    }

    private getCurrentContent(filePath: string): string | undefined {
        return this.trackedChanges.get(filePath)?.currentContent;
    }

    private buildDiffView(filePath: string): { lineChanges: LineChange[]; inlineView: InlineDiffView } | undefined {
        const originalContent = this.fileSnapshots.get(filePath);
        const currentContent = this.getCurrentContent(filePath);

        if (originalContent === undefined || currentContent === undefined) {
            return undefined;
        }

        return buildDiffViewFromContents(originalContent, currentContent);
    }

    private setTrackedChange(filePath: string, diff: FileDiff): void {
        const added = !this.trackedChanges.has(filePath);
        this.trackedChanges.set(filePath, diff);
        // An agent can change the scope while VS Code is closed. Persist membership,
        // without scheduling a new index write for every edit to a pending file.
        if (added) this.schedulePersistState();
        this.markTrackedChangesDirty();
    }

    private deleteTrackedChange(filePath: string): void {
        if (this.trackedChanges.delete(filePath)) {
            this.schedulePersistState();
            this.markTrackedChangesDirty();
        }
    }

    protected hasTrackedFileState(filePath: string): boolean {
        return this.trackedChanges.has(filePath) ||
            this.lineChanges.has(filePath) ||
            this.inlineViews.has(filePath);
    }

    protected clearTrackedFileState(filePath: string): boolean {
        const hadState = this.hasTrackedFileState(filePath);

        this.deleteTrackedChange(filePath);
        this.lineChanges.delete(filePath);
        this.markLineChangesUpdated(filePath);
        this.inlineViews.delete(filePath);

        return hadState;
    }

    protected clearTrackedChanges(): void {
        if (this.trackedChanges.size === 0) {
            return;
        }
        this.trackedChanges.clear();
        this.schedulePersistState();
        this.markTrackedChangesDirty();
    }

    private markTrackedChangesDirty(): void {
        this.trackedChangesVersion++;
    }

    private bumpLineChangesVersion(filePath: string): number {
        const current = this.lineChangesVersionByFile.get(filePath) ?? 0;
        const next = current + 1;
        this.lineChangesVersionByFile.set(filePath, next);
        return next;
    }

    private invalidateChangeBlocksCache(filePath: string): void {
        this.changeBlocksCache.delete(filePath);
    }

    protected resetChangeBlocksCaches(): void {
        this.changeBlocksCache.clear();
        this.lineChangesVersionByFile.clear();
    }

    private markLineChangesUpdated(filePath: string): void {
        this.bumpLineChangesVersion(filePath);
        this.invalidateChangeBlocksCache(filePath);
    }

    protected emitTrackChangesEvent(event: Partial<TrackChangesEvent>): void {
        const normalizeFiles = (files: string[] | undefined): string[] => {
            if (!files || files.length === 0) {
                return [];
            }
            return [...new Set(files)];
        };

        this.notifyChanges({
            changedFiles: normalizeFiles(event.changedFiles),
            removedFiles: normalizeFiles(event.removedFiles),
            fullRefresh: event.fullRefresh === true,
            baselineChanged: event.baselineChanged === true
        });
    }

    private async restoreFileToContent(filePath: string, content: string, options: RestoreOptions): Promise<boolean> {
        const restored = await this.replaceFileIfCurrent(filePath, content, options);
        if (restored === undefined) {
            return false;
        }
        this.fileSnapshots.set(filePath, restored);
        if (options.deleteIfMissingInBaseline) {
            this.baselineExistingFiles.delete(filePath);
            this.filesWithUnknownBaseline.delete(filePath);
            this.filesAwaitingCreateConfirmation.delete(filePath);
        }
        return true;
    }
}
