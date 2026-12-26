import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Comments on files, kept outside the files. Each comment is one JSON file in one directory shared
 * by every VS Code window and the `second-glance` command, so an agent adding a comment never
 * rewrites another one. A comment is tied to its text, not to a line number: it stores the quoted
 * text with the text around it and is located again whenever the file changes.
 */
export const USER_AUTHOR = 'user';
const CONTEXT_LENGTH = 64;

export interface CommentAnchor {
    /** The commented text as last seen; empty for a comment on a position. */
    quote: string;
    prefix: string;
    suffix: string;
    offset: number;
    /** 1-based, for when the text can no longer be found. */
    line: number;
}

export interface CommentEntry {
    author: string;
    body: string;
    t: string;
}

export interface StoredComment {
    version: 1;
    id: string;
    file: string;
    /** The commented text when the comment was made. */
    quote: string;
    anchor: CommentAnchor;
    resolved?: { by: string; t: string };
    /** The comment itself, then its replies. */
    entries: CommentEntry[];
}

/** `edited`: the text changed but its surroundings place it; `deleted`: only the surroundings are left. */
export type CommentPlaceState = 'exact' | 'edited' | 'deleted' | 'lost';

export interface CommentPlace {
    state: CommentPlaceState;
    start: number;
    end: number;
}

/** Classify logical lines before the editor soft-wraps them. Ignore indentation and trailing spaces. */
export function commentMark(text: string, { start, end }: CommentPlace): 'position' | 'line' | 'words' {
    if (start === end) {
        return 'position';
    }
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = text.indexOf('\n', end);
    const before = text.slice(lineStart, start);
    const after = text.slice(end, lineEnd < 0 ? text.length : lineEnd);
    return before.trim() || after.trim() ? 'words' : 'line';
}

export function commentsDirectory(): string {
    return process.env.SECOND_GLANCE_COMMENTS || path.join(os.homedir(), '.second-glance', 'comments');
}

/** Offsets are counted in this form, so CRLF and LF copies of a file agree. */
export function normalizeText(text: string): string {
    return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

/** 0-based line and column. */
export function positionAt(text: string, offset: number): { line: number; character: number } {
    let line = 0;
    let lineStart = 0;
    for (let next = text.indexOf('\n'); next >= 0 && next < offset; next = text.indexOf('\n', next + 1)) {
        line++;
        lineStart = next + 1;
    }
    return { line, character: offset - lineStart };
}

/** Offset of a 0-based line and column, clamped to the text. */
export function offsetAt(text: string, line: number, character: number): number {
    let start = 0;
    for (let index = 0; index < line; index++) {
        const next = text.indexOf('\n', start);
        if (next < 0) {
            return text.length;
        }
        start = next + 1;
    }
    const end = text.indexOf('\n', start);
    return Math.min(start + character, end < 0 ? text.length : end);
}

/** Drops whitespace at both ends; a selection of only whitespace becomes its start position. */
export function trimRange(text: string, start: number, end: number): [number, number] {
    const selected = text.slice(start, end);
    if (selected.trim() === '') {
        return [start, start];
    }
    return [
        start + selected.length - selected.trimStart().length,
        end - (selected.length - selected.trimEnd().length)
    ];
}

export function makeAnchor(text: string, start: number, end: number): CommentAnchor {
    return {
        quote: text.slice(start, end),
        prefix: text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
        suffix: text.slice(end, end + CONTEXT_LENGTH),
        offset: start,
        line: positionAt(text, start).line + 1
    };
}

function occurrences(text: string, needle: string): number[] {
    const found: number[] = [];
    for (let index = text.indexOf(needle); index >= 0; index = text.indexOf(needle, index + 1)) {
        found.push(index);
    }
    return found;
}

function nearest(offsets: number[], target: number): number | undefined {
    return offsets.reduce<number | undefined>((best, offset) =>
        best === undefined || Math.abs(offset - target) < Math.abs(best - target) ? offset : best, undefined);
}

/** How many characters around `start`–`end` still match the stored surroundings. */
function contextScore(text: string, start: number, end: number, anchor: CommentAnchor): number {
    let before = 0;
    while (before < anchor.prefix.length && text[start - 1 - before] === anchor.prefix[anchor.prefix.length - 1 - before]) {
        before++;
    }
    let after = 0;
    while (after < anchor.suffix.length && text[end + after] === anchor.suffix[after]) {
        after++;
    }
    return before + after;
}

function findQuote(text: string, quote: string, anchor: CommentAnchor): number | undefined {
    let best: { start: number; score: number } | undefined;
    for (const start of occurrences(text, quote)) {
        const score = contextScore(text, start, start + quote.length, anchor);
        if (!best || score > best.score ||
            (score === best.score && Math.abs(start - anchor.offset) < Math.abs(best.start - anchor.offset))) {
            best = { start, score };
        }
    }
    // A short quote such as one word needs its surroundings too, or it could match anywhere.
    const available = quote.length + anchor.prefix.length + anchor.suffix.length;
    return best && quote.length + best.score >= Math.min(20, available) ? best.start : undefined;
}

function findPosition(text: string, anchor: CommentAnchor): number | undefined {
    // A cursor in an empty file has no surrounding text to search for.
    if (!anchor.prefix && !anchor.suffix) {
        return 0;
    }
    for (const length of [32, 16, 8]) {
        const before = anchor.prefix.slice(-length);
        const after = anchor.suffix.slice(0, length);
        const start = nearest(occurrences(text, before + after).map(index => index + before.length), anchor.offset);
        if (start !== undefined) {
            return start;
        }
    }
    for (const length of [32, 16]) {
        const before = anchor.prefix.slice(-length);
        const after = anchor.suffix.slice(0, length);
        const sides = [
            ...(before.trim().length >= 8 ? occurrences(text, before).map(index => index + before.length) : []),
            ...(after.trim().length >= 8 ? occurrences(text, after) : [])
        ];
        const start = nearest(sides, anchor.offset);
        if (start !== undefined) {
            return start;
        }
    }
    return undefined;
}

/** The text now standing between the stored surroundings. */
function findBetween(text: string, anchor: CommentAnchor): [number, number] | undefined {
    const limit = anchor.quote.length * 4 + 400;
    for (const length of [32, 16]) {
        const before = anchor.prefix.trimEnd().slice(-length);
        const after = anchor.suffix.trimStart().slice(0, length);
        if (before === '' && after === '') {
            return undefined;
        }
        const starts = before === '' ? [0] : occurrences(text, before).map(index => index + before.length);
        const ranges = new Map<number, number>();
        for (const start of starts) {
            const end = after === '' ? text.length : text.indexOf(after, start);
            if (end >= 0 && end - start <= limit) {
                ranges.set(start, end);
            }
        }
        const start = nearest([...ranges.keys()], anchor.offset);
        if (start !== undefined) {
            return trimRange(text, start, ranges.get(start)!);
        }
    }
    return undefined;
}

/** Where a comment's text is now. `text` must be normalized. */
export function locateComment(text: string, comment: Pick<StoredComment, 'quote' | 'anchor'>): CommentPlace {
    const { anchor, quote } = comment;
    if (quote === '') {
        const start = findPosition(text, anchor);
        if (start !== undefined) {
            return { state: 'exact', start, end: start };
        }
    } else {
        // The original text first: undoing an edit makes the comment exact again.
        for (const candidate of new Set([quote, anchor.quote])) {
            const start = candidate === '' ? undefined : findQuote(text, candidate, anchor);
            if (start !== undefined) {
                return { state: candidate === quote ? 'exact' : 'edited', start, end: start + candidate.length };
            }
        }
        const between = findBetween(text, anchor);
        if (between) {
            return { state: between[0] === between[1] ? 'deleted' : 'edited', start: between[0], end: between[1] };
        }
    }
    const start = offsetAt(text, anchor.line - 1, 0);
    return { state: 'lost', start, end: start };
}

/**
 * Carries a place over an edit from `previous` to `next`, so typing next to a passage that also
 * occurs elsewhere never moves the comment there. Undefined when the edit crosses the place's
 * boundary or the text was already gone; then it has to be searched for again.
 */
export function followEdit(previous: string, next: string, place: CommentPlace, quote: string): CommentPlace | undefined {
    if (place.state === 'lost' || place.state === 'deleted') {
        return undefined;
    }
    const shorter = Math.min(previous.length, next.length);
    let same = 0;
    while (same < shorter && previous[same] === next[same]) {
        same++;
    }
    let sameEnd = 0;
    while (sameEnd < shorter - same && previous[previous.length - 1 - sameEnd] === next[next.length - 1 - sameEnd]) {
        sameEnd++;
    }
    const changeEnd = previous.length - sameEnd;
    const shift = next.length - previous.length;
    let { start, end } = place;
    if (changeEnd <= start) {
        start += shift;
        end += shift;
    } else if (same >= start && changeEnd <= end) {
        end += shift;
    } else if (same < end) {
        return undefined;
    }
    if (start === end && quote !== '') {
        return undefined;
    }
    return { state: next.slice(start, end) === quote ? 'exact' : 'edited', start, end };
}

/** The text before and after a comment, within its paragraph and at most `length` characters each. */
export function surroundings(text: string, place: CommentPlace, length = 160): { before: string; after: string } {
    let before = text.slice(0, place.start);
    before = before.slice(before.lastIndexOf('\n\n') + 1).trimStart();
    let after = text.slice(place.end);
    const paragraphEnd = after.indexOf('\n\n');
    after = (paragraphEnd < 0 ? after : after.slice(0, paragraphEnd)).trimEnd();
    return {
        before: before.length > length ? `…${before.slice(-length).replace(/^[\w-]*\s/, '')}` : before,
        after: after.length > length ? `${after.slice(0, length).replace(/\s[\w-]*$/, '')}…` : after
    };
}

export function newComment(
    file: string, text: string, start: number, end: number, entry: { author: string; body: string }, now = new Date()
): StoredComment {
    const anchor = makeAnchor(text, start, end);
    return {
        version: 1,
        id: randomBytes(4).toString('hex').slice(0, 7),
        file,
        quote: anchor.quote,
        anchor,
        entries: [{ ...entry, t: now.toISOString() }]
    };
}

function isTimestamp(value: unknown): boolean {
    return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isStoredComment(value: unknown): value is StoredComment {
    const comment = value as Partial<StoredComment> | undefined;
    const anchor = comment?.anchor;
    const resolved = comment?.resolved;
    return comment?.version === 1 && typeof comment.id === 'string' && typeof comment.file === 'string' &&
        typeof comment.quote === 'string' && typeof anchor?.quote === 'string' &&
        typeof anchor.prefix === 'string' && typeof anchor.suffix === 'string' &&
        Number.isSafeInteger(anchor.offset) && anchor.offset >= 0 &&
        Number.isSafeInteger(anchor.line) && anchor.line >= 1 &&
        (resolved === undefined || (typeof resolved?.by === 'string' && isTimestamp(resolved.t))) &&
        Array.isArray(comment.entries) && comment.entries.length > 0 &&
        comment.entries.every(entry => typeof entry?.author === 'string' &&
            typeof entry.body === 'string' && isTimestamp(entry.t));
}

export class CommentStore {
    constructor(readonly directory = commentsDirectory()) {}

    list(): StoredComment[] {
        let names: string[];
        try {
            names = fs.readdirSync(this.directory);
        } catch {
            return [];
        }
        return names
            .filter(name => name.endsWith('.json'))
            .map(name => this.read(name.slice(0, -'.json'.length)))
            .filter((comment): comment is StoredComment => comment !== undefined)
            .sort((left, right) => left.file.localeCompare(right.file) || left.anchor.offset - right.anchor.offset);
    }

    read(id: string): StoredComment | undefined {
        try {
            const value = JSON.parse(fs.readFileSync(this.pathOf(id), 'utf8')) as unknown;
            return isStoredComment(value) ? value : undefined;
        } catch {
            return undefined;
        }
    }

    write(comment: StoredComment): void {
        fs.mkdirSync(this.directory, { recursive: true });
        // Readers never see half a file, and a crash never loses the previous version.
        const temporary = `${this.pathOf(comment.id)}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, `${JSON.stringify(comment, null, 2)}\n`, 'utf8');
        for (let attempt = 0; ; attempt++) {
            try {
                fs.renameSync(temporary, this.pathOf(comment.id));
                return;
            } catch (error) {
                // Windows refuses to replace a file another process is reading at that moment.
                if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) {
                    fs.rmSync(temporary, { force: true });
                    throw error;
                }
                Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
            }
        }
    }

    /** Applies `change` to the comment as it is on disk now, so another writer's reply survives. */
    update(id: string, change: (comment: StoredComment) => void): StoredComment | undefined {
        const comment = this.read(id);
        if (comment) {
            change(comment);
            this.write(comment);
        }
        return comment;
    }

    delete(id: string): void {
        fs.rmSync(this.pathOf(id), { force: true });
    }

    private pathOf(id: string): string {
        return path.join(this.directory, `${path.basename(id)}.json`);
    }
}
