import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { getFileIdentityKey } from './fileIdentity';
import { hasSameLogicalLines } from './reviewText';

export const REVIEW_SCOPE_FILE = 'review-scope.json';
export const SESSION_STATE_FILES = ['session-state.json', 'session-state.json.previous', 'session-state.json.tmp'];
// The extension's limits for text it tracks.
export const MAX_TRACKABLE_FILE_SIZE_BYTES = 5 * 1024 * 1024;

/** Written by the extension: its workspace roots and the baseline files its rules now exclude. */
export interface ReviewScope {
    policies?: Record<string, import('./scopeRules').ScopeSettings>;
    version: 1;
    roots: string[];
    excluded: string[];
}

export interface StoredBaseline {
    isRecording: boolean;
    snapshots: Array<[filePath: string, content: string]>;
    baselineExistingFiles: string[];
    filesWithUnknownBaseline: string[];
    unreadable: string[];
}

export interface PendingFile {
    filePath: string;
    status: 'modified' | 'added' | 'deleted';
    baseline: string;
    current: string;
}

export function readJson(file: string): unknown {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    } catch {
        return undefined;
    }
}

export function isStringList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every(entry => typeof entry === 'string');
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The checksum-verified session document, as the extension accepts it (version 5 or 6). */
function readSessionDocument(file: string): Record<string, unknown> | undefined {
    return verifiedSession(readJson(file));
}

export function verifiedSession(raw: unknown): Record<string, unknown> | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const { checksum, ...unsigned } = raw as Record<string, unknown>;
    const version = unsigned.version;
    if ((version !== 5 && version !== 6) || typeof checksum !== 'string' ||
        sha256(JSON.stringify(unsigned)) !== checksum || typeof unsigned.isRecording !== 'boolean' ||
        !isStringList(unsigned.baselineExistingFiles) || !isStringList(unsigned.filesWithUnknownBaseline)) {
        return undefined;
    }
    return unsigned;
}

function readObject(directory: string, hash: string): string | undefined {
    try {
        const bytes = fs.readFileSync(path.join(directory, 'baseline-objects', hash.slice(0, 2), hash.slice(2)));
        const content = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
        return sha256(content) === hash ? content : undefined;
    } catch {
        return undefined;
    }
}

export function readStoredBaseline(directory: string): StoredBaseline | undefined {
    for (const name of SESSION_STATE_FILES) {
        const document = readSessionDocument(path.join(directory, name));
        if (!document) {
            continue;
        }
        const snapshots: Array<[string, string]> = [];
        const unreadable: string[] = [];
        if (document.version === 6) {
            for (const entry of document.files as Array<[string, string]>) {
                const content = readObject(directory, entry[1]);
                if (content === undefined) {
                    unreadable.push(entry[0]);
                } else {
                    snapshots.push([entry[0], content]);
                }
            }
        } else {
            snapshots.push(...document.fileSnapshots as Array<[string, string]>);
        }
        return {
            isRecording: document.isRecording as boolean,
            snapshots,
            baselineExistingFiles: document.baselineExistingFiles as string[],
            filesWithUnknownBaseline: document.filesWithUnknownBaseline as string[],
            unreadable
        };
    }
    return undefined;
}

export function isLikelyBinary(content: Uint8Array): boolean {
    const sampleSize = Math.min(content.length, 8192);
    let nonPrintable = 0;
    for (let index = 0; index < sampleSize; index++) {
        const byte = content[index];
        if (byte === 0x00) {
            return true;
        }
        if ((byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) || byte === 0x7f) {
            nonPrintable++;
        }
    }
    return sampleSize > 0 && nonPrintable / sampleSize > 0.3;
}

export function readCurrent(filePath: string): { kind: 'text'; content: string } | { kind: 'missing' } | { kind: 'untrackable' } {
    try {
        if (fs.statSync(filePath).size > MAX_TRACKABLE_FILE_SIZE_BYTES) {
            return { kind: 'untrackable' };
        }
        const bytes = fs.readFileSync(filePath);
        return isLikelyBinary(bytes)
            ? { kind: 'untrackable' }
            : { kind: 'text', content: new TextDecoder('utf-8').decode(bytes) };
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'missing' } : { kind: 'untrackable' };
    }
}

/** Pending files, by the same rules as the review UI, sorted by path. */
export function computePending(
    baseline: StoredBaseline,
    excluded: readonly string[],
    include: (filePath: string) => boolean = () => true
): PendingFile[] {
    const excludedKeys = new Set(excluded.map(getFileIdentityKey));
    const existingKeys = new Set(baseline.baselineExistingFiles.map(getFileIdentityKey));
    const unknownKeys = new Set(baseline.filesWithUnknownBaseline.map(getFileIdentityKey));
    const pending: PendingFile[] = [];
    for (const [filePath, content] of baseline.snapshots) {
        const key = getFileIdentityKey(filePath);
        if (excludedKeys.has(key) || !include(filePath)) {
            continue;
        }
        const existed = existingKeys.has(key);
        const unknown = unknownKeys.has(key);
        const current = readCurrent(filePath);
        if (current.kind === 'text') {
            // A file first seen with unknown provenance has no baseline before that content.
            if (hasSameLogicalLines(content, current.content) && (existed || unknown)) {
                continue;
            }
            pending.push({
                filePath,
                status: existed || unknown ? 'modified' : 'added',
                baseline: content,
                current: current.content
            });
        } else if (current.kind === 'missing' && (existed || unknown)) {
            pending.push({ filePath, status: 'deleted', baseline: content, current: '' });
        }
    }
    return pending.sort((left, right) => left.filePath.localeCompare(right.filePath));
}
