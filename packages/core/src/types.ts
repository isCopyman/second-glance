import type * as Diff from 'diff';

export interface FileDiff {
    filePath: string;
    fileName: string;
    originalContent: string;
    currentContent: string;
    isDeleted: boolean;
    changes: Diff.Change[];
    timestamp: Date;
}

export interface LineChange {
    lineNumber: number;  // 1-based line number in current document
    type: 'added' | 'deleted' | 'modified' | 'unchanged';
    originalLineNumber?: number;  // Original line number for reference
    oldText?: string;  // Original text content (for modified/deleted lines)
    newText?: string;  // New text content (for modified lines)
    anchorLineNumber?: number;  // For deleted lines: the line in current doc where badge should show
    segmentId?: number; // Internal segment id to keep block grouping stable across EOF edge cases
}

export type InlineLineType = 'added' | 'deleted' | 'unchanged';

export interface InlineDiffView {
    content: string;
    lineTypes: InlineLineType[];
}

export interface ChangeBlock {
    blockId: string;
    blockIndex: number;
    startLine: number;
    endLine: number;
    type: 'added' | 'modified' | 'deleted';
    changes: LineChange[];
}

export interface TrackChangesEvent {
    changedFiles: string[];
    removedFiles: string[];
    fullRefresh: boolean;
    baselineChanged: boolean;
}

export interface BatchMutationResult {
    successfulFilePaths: string[];
    skippedFilePaths: string[];
    failedFilePaths: string[];
}

export interface PendingScopeRescanResult {
    status: 'completed' | 'cancelled' | 'unavailable';
    scannedFileCount: number;
    discoveredFilePaths: string[];
    missingFilePaths: string[];
    refreshedFilePaths: string[];
}

export type PendingFileStatus = 'created' | 'modified' | 'deleted' | 'unknown';

export interface ReviewDecisionSummary {
    id: number;
    kind: 'keep' | 'reject';
    filePath: string;
}

export type ReviewDecisionUndoResult =
    | 'undone-keep'
    | 'restored-reject'
    | 'stale'
    | 'failed';
