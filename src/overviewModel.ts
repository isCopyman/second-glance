import type { ChangeBlock, PendingFileStatus } from '../packages/core';
import type { InlineDiffPart } from './inlineDiff';

export const PAGE_ROWS = 32;
export interface Summary {
    path: string;
    label: string;
    revision: number;
    status: PendingFileStatus;
    added: number;
    deleted: number;
}
export interface Row {
    line: number;
    kind: string;
    parts: InlineDiffPart[];
}
export type Action = 'keep' | 'reject' | 'keepFile' | 'rejectFile' | 'open' | 'copy';
export type Request =
    | { type: 'ready' }
    | { type: 'undo'; decision: number }
    | { type: 'layout'; path: string; revision: number }
    | { type: 'page'; path: string; revision: number; index: number; start: number }
    | { type: 'act'; path: string; revision: number; index: number; action: Action };

export type Response =
    | { type: 'summary'; files: Summary[]; labels: Record<string, string>; decision?: number; result?: 'ok' | 'cancel' | 'failed' }
    | { type: 'layout'; revision: number; sizes: number[] }
    | { type: 'page'; revision: number; index: number; start: number; rows: Row[] };

export function blockRows(block: ChangeBlock, start: number, inline: (a: string, b: string) => InlineDiffPart[]): Row[] {
    return block.changes.slice(start, start + PAGE_ROWS).map(change => ({
        line: change.type === 'deleted' ? change.originalLineNumber! : change.lineNumber,
        kind: change.type,
        parts: change.type === 'modified'
            ? inline(change.oldText!, change.newText!)
            : [{ value: change.newText ?? change.oldText ?? '' }]
    }));
}

// The block after a decision takes the removed block's slot. If it was the
// last block, follow the old file order even if a save changed timestamps.
export function successor(before: string[], after: string[], path: string, index: number, count: number) {
    if (after.includes(path) && index < count) return { path, index };
    const next = before.slice(before.indexOf(path) + 1).find(file => after.includes(file));
    return { path: next ?? after[0], index: 0 };
}
