import type { ChangeBlock, FileDiff } from '../packages/core';
import { getFileIdentityKey } from './fileIdentity';
import { diffArrays } from 'diff';
import { wordTokens } from './pendingReport';

export function changedWords(block: ChangeBlock): number {
    const words = (side: 'oldText' | 'newText') => wordTokens(block.changes.map(c => c[side]).join(' '))
        .filter(token => /[\p{L}\p{N}]/u.test(token));
    let count = 0;
    let removed = 0;
    const before = words('oldText');
    const after = words('newText');
    // Large rewrites have no useful word alignment. Count the replacement as a whole.
    const parts = diffArrays(before, after, { maxEditLength: 1000 });
    if (!parts) return Math.max(before.length, after.length);
    for (const part of parts) {
        // A replacement counts once, including when the two sides have different lengths.
        if (part.added) count += Math.max(0, part.value.length - removed);
        removed = part.removed ? part.value.length : 0;
        count += removed;
    }
    return count;
}

export type DiffTreeSortOrder = 'time' | 'name';
export type PendingNavigationDirection = 'next' | 'previous';

export interface DiffStats {
    added: number;
    deleted: number;
}

export function getDiffStats(fileDiff: FileDiff): DiffStats {
    let added = 0;
    let deleted = 0;
    for (const change of fileDiff.changes ?? []) {
        if (change.added) {
            added += change.count ?? 0;
        } else if (change.removed) {
            deleted += change.count ?? 0;
        }
    }
    return { added, deleted };
}

export function getChangeBlockStats(block: ChangeBlock): DiffStats {
    let added = 0;
    let deleted = 0;

    for (const change of block.changes) {
        if (change.type === 'added') {
            added += 1;
        } else if (change.type === 'deleted') {
            deleted += 1;
        } else if (change.type === 'modified') {
            added += 1;
            deleted += 1;
        }
    }

    return { added, deleted };
}

export function sumDiffStats(files: FileDiff[]): DiffStats {
    return files.reduce((total, file) => {
        const stats = getDiffStats(file);
        total.added += stats.added;
        total.deleted += stats.deleted;
        return total;
    }, { added: 0, deleted: 0 });
}

export function formatDiffStats(stats: DiffStats): string {
    const parts: string[] = [];
    if (stats.added > 0) {
        parts.push(`+${stats.added}`);
    }
    if (stats.deleted > 0) {
        parts.push(`-${stats.deleted}`);
    }
    return parts.join(' ');
}

export function sortFileDiffs(files: FileDiff[], order: DiffTreeSortOrder): FileDiff[] {
    return [...files].sort((left, right) => {
        if (order === 'time') {
            const timeDifference = right.timestamp.getTime() - left.timestamp.getTime();
            if (timeDifference !== 0) {
                return timeDifference;
            }
        }
        return left.fileName.localeCompare(right.fileName) || left.filePath.localeCompare(right.filePath);
    });
}

export function selectAdjacentFileDiff(
    sortedFiles: FileDiff[],
    currentFilePath: string | undefined,
    direction: PendingNavigationDirection
): FileDiff | undefined {
    if (sortedFiles.length === 0) {
        return undefined;
    }

    if (!currentFilePath) {
        return direction === 'next' ? sortedFiles[0] : sortedFiles[sortedFiles.length - 1];
    }

    const currentIdentity = getFileIdentityKey(currentFilePath);
    const currentIndex = sortedFiles.findIndex(file =>
        getFileIdentityKey(file.filePath) === currentIdentity
    );
    if (currentIndex < 0) {
        return direction === 'next' ? sortedFiles[0] : sortedFiles[sortedFiles.length - 1];
    }

    const offset = direction === 'next' ? 1 : -1;
    const targetIndex = (currentIndex + offset + sortedFiles.length) % sortedFiles.length;
    return sortedFiles[targetIndex];
}
