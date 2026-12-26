import * as vscode from 'vscode';
import type { ChangeBlock, FileDiff, TrackChangesEvent } from './diffTracker';

export type { ChangeBlock, FileDiff, TrackChangesEvent } from './diffTracker';

export interface InlineReviewStatus {
    proposedApiAvailable: boolean;
    activeInsets: number;
    renderedEditors: number;
    fileToolbars: number;
    deletedLineInsets: number;
    hunkToolbars: number;
    /** Height in editor lines of each rendered inset, after any webview measurement. */
    insetHeights: number[];
    /** Blocks left to CodeLens because of wrapping or the per-editor inset limit. */
    unanchoredBlocks: number;
    /** Wrapping columns measured by each rendered editor's insets; empty when lines never wrap. */
    wrapColumns: number[];
    /** Rendered editors showing a read-only draft preview of an unsaved buffer. */
    draftEditors: number;
}

/**
 * Stable integration surface for other VS Code extensions.
 *
 * Integrations may control capture and inspect review state. Keep and Reject stay in the
 * user-facing review UI so another extension cannot silently approve or discard work.
 */
export interface DiffTrackerApi {
    startRecording(): Promise<void>;
    stopRecording(): void;
    isRecording(): boolean;
    getBaselineState(): 'idle' | 'building' | 'ready';
    getTrackedChanges(): FileDiff[];
    getTrackedChangesAfterFlush(): Promise<FileDiff[]>;
    getChangeBlocks(filePath: string): ChangeBlock[];
    getInlineReviewStatus(): InlineReviewStatus;
    readonly onDidChangeRecordingState: vscode.Event<boolean>;
    readonly onDidTrackChanges: vscode.Event<TrackChangesEvent>;
    readonly onDidChangeBaselineState: vscode.Event<'idle' | 'building' | 'ready'>;
}
