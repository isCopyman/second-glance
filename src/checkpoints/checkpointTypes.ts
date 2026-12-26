export type CheckpointChangeStatus = 'added' | 'modified' | 'deleted';

export interface CheckpointCapturePolicy {
    id: 'git-visible-disk-v1';
    scope: 'workspace-folder';
    dirtyBuffers: 'blocked';
    ignoredFiles: 'workspace-gitignore';
}

export interface CheckpointRecord {
    id: string;
    label: string;
    capturedAt: string;
    workspaceRoot: string;
    commit: string;
    tree: string;
    fileCount: number;
    integrity: 'verified';
    capturePolicy: CheckpointCapturePolicy;
}

export interface CheckpointFileChange {
    path: string;
    status: CheckpointChangeStatus;
    addedLines?: number;
    deletedLines?: number;
    binary: boolean;
}

export const CHECKPOINT_CAPTURE_POLICY: CheckpointCapturePolicy = {
    id: 'git-visible-disk-v1',
    scope: 'workspace-folder',
    dirtyBuffers: 'blocked',
    ignoredFiles: 'workspace-gitignore'
};
