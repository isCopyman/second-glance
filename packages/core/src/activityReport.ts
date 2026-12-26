import * as fs from 'fs';
import * as path from 'path';
import { ActivityEdit, ActivityEntry, activityHash } from './activityJournal';
import type { SnapshotFinder } from './localHistory';

/**
 * Reads the activity log. Every save stays its own step, with where it landed in the current
 * file, so a reader can see each stage of the text and group the steps however it needs.
 */
export function readActivity(directory: string, since: Date): ActivityEntry[] {
    let names: string[];
    try {
        names = fs.readdirSync(directory).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort();
    } catch {
        return [];
    }
    const sinceIso = since.toISOString();
    const entries: ActivityEntry[] = [];
    for (const name of names) {
        if (name.slice(0, 10) < sinceIso.slice(0, 10)) {
            continue;
        }
        for (const line of fs.readFileSync(path.join(directory, name), 'utf8').split('\n')) {
            if (!line.trim()) {
                continue;
            }
            try {
                const entry = JSON.parse(line) as ActivityEntry;
                if (typeof entry.t === 'string' && entry.t >= sinceIso && typeof entry.file === 'string') {
                    entries.push(entry);
                }
            } catch {
                // A line cut short by a crash; the rest of the log still reads.
            }
        }
    }
    return entries.sort((left, right) => left.t.localeCompare(right.t));
}

/** A paragraph (blank-line separated) of some text, 1-based lines. */
export interface ParagraphRef {
    startLine: number;
    endLine: number;
    preview: string;
}

export interface FileActivity {
    file: string;
    saves: number;
    first: string;
    last: string;
    /** Set when the file was created in the window. */
    created?: { at: string; copyOf?: string };
    deleted: boolean;
    /** Text at the start of the window; undefined if the file did not exist or could not be replayed. */
    startLines?: string[];
    endLines?: string[];
    /** False when an unobserved or oversized change stopped the replay before the window start. */
    complete: boolean;
    /** Earliest time the replay reached. */
    replayedFrom?: string;
    /** Every save, oldest first. Grouping them is left to the reader. */
    steps: ActivityStep[];
    /** Saves from a VS Code editor, and writes by anything else (agents, scripts, Git). */
    savedInVSCode: number;
    writtenOutside: number;
}

/** Restores the text before `entry` from the text after it, or undefined if they do not match. */
function undoEntry(entry: ActivityEntry, after: string[]): string[] | undefined {
    if (!entry.edits) {
        return undefined;
    }
    const before = [...after];
    for (const edit of [...entry.edits].sort((left, right) => right.n - left.n)) {
        const start = edit.n - 1;
        if (edit.ins.some((line, index) => before[start + index] !== line)) {
            return undefined;
        }
        before.splice(start, edit.ins.length, ...edit.del);
    }
    return before;
}

/** Where 0-based line `line` of the text before `edits` ends up after them. */
function mapLine(line: number, edits: readonly ActivityEdit[]): number {
    let shift = 0;
    for (const edit of edits) {
        const start = edit.o - 1;
        if (line < start) {
            break;
        }
        if (line < start + edit.del.length) {
            return edit.n - 1;
        }
        shift += edit.ins.length - edit.del.length;
    }
    return line + shift;
}

function paragraphsOf(lines: readonly string[]): Array<{ start: number; end: number }> {
    const paragraphs: Array<{ start: number; end: number }> = [];
    let start: number | undefined;
    lines.forEach((line, index) => {
        if (line.trim() === '') {
            if (start !== undefined) {
                paragraphs.push({ start, end: index - 1 });
                start = undefined;
            }
        } else if (start === undefined) {
            start = index;
        }
    });
    if (start !== undefined) {
        paragraphs.push({ start, end: lines.length - 1 });
    }
    return paragraphs;
}

export interface ActivityReplay {
    /** Index of the earliest entry whose resulting text is known; `entries.length` if none. */
    earliest: number;
    /** True when the replay reached the window start or the file's creation. */
    complete: boolean;
    /** Text after each replayed entry, by entry index (empty after a deletion). */
    after: Array<string[] | undefined>;
    /** Text before each replayed entry, where known: empty for a new file, the copied text for a copy. */
    before: Array<string[] | undefined>;
    /** Earliest entry whose edits lead to the current file without a gap, so its lines map onto it. */
    connectedFrom: number;
}

/**
 * Replays a file's entries (oldest first) backwards from its current text (undefined if the file
 * no longer exists), checking each step against the recorded hashes. A change the log never saw,
 * for example while VS Code was closed, or an entry too large to store would end the replay there;
 * `findSnapshot` (VS Code's Local History) may supply the exact text the log recorded at that
 * point, verified by its hash, and the replay continues from it.
 */
export function replayActivity(
    entries: readonly ActivityEntry[],
    current: string[] | undefined,
    findSnapshot?: SnapshotFinder
): ActivityReplay {
    const replay: ActivityReplay = { earliest: entries.length, complete: false, after: [], before: [], connectedFrom: entries.length };
    const last = entries[entries.length - 1];
    if (!last) {
        return replay;
    }
    const lookup = (hash: string) => (hash && findSnapshot ? findSnapshot(hash) : undefined);
    let connected = last.h === (current === undefined ? '' : activityHash(current));
    let after = connected ? current ?? [] : lookup(last.h);
    for (let index = entries.length - 1; index >= 0 && after; index--) {
        const entry = entries[index];
        replay.after[index] = after;
        replay.earliest = index;
        if (connected) {
            replay.connectedFrom = index;
        }
        if (entry.kind === 'create') {
            // The story starts here: from the copied text, or from nothing.
            replay.before[index] = entry.copyOf ? after : [];
            replay.complete = true;
            break;
        }
        const before = undoEntry(entry, after);
        replay.before[index] = before;
        if (index === 0) {
            replay.complete = before !== undefined;
            break;
        }
        const previous = entries[index - 1].h;
        if (before && activityHash(before) === previous) {
            after = before;
        } else {
            // The file changed between these two saves without being observed.
            after = lookup(previous);
            connected = false;
        }
    }
    return replay;
}

/** Lines entry `index` wrote, as 0-based lines of the text after entry `to`. */
function touchedLines(entries: readonly ActivityEntry[], index: number, to: number): number[] {
    const entry = entries[index];
    let lines = (entry.edits ?? []).flatMap(edit =>
        edit.ins.length > 0
            ? Array.from({ length: edit.ins.length }, (_, offset) => edit.n - 1 + offset)
            : [edit.n - 1] // A pure deletion marks where the text was.
    );
    for (let later = index + 1; later <= to; later++) {
        const edits = entries[later].edits ?? [];
        lines = lines.map(line => mapLine(line, edits));
    }
    return lines;
}

/** The paragraphs of `target`, the text after entry `to`, that entry `index` wrote into, in order. */
export function entryParagraphs(entries: readonly ActivityEntry[], index: number, to: number, target: readonly string[]): ParagraphRef[] {
    const paragraphs = paragraphsOf(target);
    const hit = new Set<{ start: number; end: number }>();
    for (const line of touchedLines(entries, index, to)) {
        const paragraph = paragraphs.find(candidate => line <= candidate.end) ?? paragraphs[paragraphs.length - 1];
        if (paragraph) {
            hit.add(paragraph);
        }
    }
    return paragraphs.filter(paragraph => hit.has(paragraph)).map(paragraph => ({
        startLine: paragraph.start + 1,
        endLine: paragraph.end + 1,
        preview: target[paragraph.start].trim().slice(0, 60)
    }));
}

export interface ActivityStep {
    entry: ActivityEntry;
    source: 'vscode' | 'disk' | 'unknown';
    added: number;
    removed: number;
    /** Text before and after this save, when the replay reached it. */
    before?: string[];
    after?: string[];
    /** Paragraphs of the text after this save that it wrote into. */
    paragraphs: ParagraphRef[];
    /** The same places in the current file. */
    now: ParagraphRef[];
}

/** One step per entry (oldest first), with its texts where the replay reached it. */
export function activitySteps(entries: readonly ActivityEntry[], replay: ActivityReplay, current: string[] | undefined): ActivityStep[] {
    return entries.map((entry, index) => {
        const before = replay.before[index];
        const after = replay.after[index];
        const edits = entry.edits ?? [];
        return {
            entry,
            source: entry.src ?? 'unknown',
            added: entry.omitted?.ins ?? (entry.copyOf ? after?.length ?? 0 : edits.reduce((sum, edit) => sum + edit.ins.length, 0)),
            removed: entry.omitted?.del ?? edits.reduce((sum, edit) => sum + edit.del.length, 0),
            before,
            after,
            paragraphs: after && entry.kind === 'edit' ? entryParagraphs(entries, index, index, after) : [],
            now: index >= replay.connectedFrom && current && entry.kind !== 'delete'
                ? entryParagraphs(entries, index, entries.length - 1, current)
                : []
        };
    });
}

/**
 * Collects one file's entries (oldest first, all in the window) given its current text
 * (undefined if it no longer exists).
 */
export function summarizeFileActivity(
    file: string,
    entries: readonly ActivityEntry[],
    current: string[] | undefined,
    findSnapshot?: SnapshotFinder
): FileActivity {
    const creation = [...entries].reverse().find(entry => entry.kind === 'create');
    const replay = replayActivity(entries, current, findSnapshot);
    return {
        file,
        saves: entries.length,
        first: entries[0].t,
        last: entries[entries.length - 1].t,
        created: creation ? { at: creation.t, copyOf: creation.copyOf } : undefined,
        deleted: current === undefined,
        startLines: replay.before[replay.earliest],
        endLines: current,
        complete: replay.complete,
        replayedFrom: entries[replay.earliest]?.t,
        steps: activitySteps(entries, replay, current),
        savedInVSCode: entries.filter(entry => entry.src === 'vscode').length,
        writtenOutside: entries.filter(entry => entry.src === 'disk').length
    };
}
