import { createHash } from 'crypto';
import { appendFile, mkdir, readdir, rm, stat } from 'fs/promises';
import * as path from 'path';
import { buildHunks, reviewLines } from './pendingReport';

/**
 * A log of every saved change Second Glance observes, so an agent can see how a file evolved,
 * including the user's own edits that no agent transcript holds. It is read-only evidence: it
 * cannot restore anything, and Pending never reads it. Each entry holds only the changed lines
 * and a hash of the resulting text, so the history can be replayed backwards from the file on
 * disk and verified at every step.
 */
export const ACTIVITY_DIRECTORY = 'activity';
const RETENTION_DAYS = 30;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
// Larger changes are counted but not stored, which ends the replay at that entry.
const MAX_STORED_CHARACTERS = 256 * 1024;

export interface ActivityEdit {
    /** First changed line in the previous text (1-based); for an insertion, the line it precedes. */
    o: number;
    /** The same position in the new text. */
    n: number;
    del: string[];
    ins: string[];
}

export interface ActivityEntry {
    t: string;
    file: string;
    kind: 'create' | 'edit' | 'delete';
    /** Hash of the text after this change; empty once the file is deleted. */
    h: string;
    edits?: ActivityEdit[];
    /** A new file whose text equals this other file's at the time. */
    copyOf?: string;
    /** Line counts of a change too large to store. */
    omitted?: { del: number; ins: number };
    /**
     * Saved from a VS Code editor (most likely the user), or written to disk by anything else,
     * such as an agent in a terminal, a script, or Git. Absent in entries before 0.15.0.
     */
    src?: ActivitySource;
}

export type ActivitySource = 'vscode' | 'disk';

export function activityHash(lines: readonly string[]): string {
    return createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex').slice(0, 16);
}

/** The entry for one observed change, or undefined when the text did not change. */
export function buildActivityEntry(
    file: string,
    previous: string | undefined,
    current: string | undefined,
    time: Date,
    findCopyOf: (content: string) => string | undefined = () => undefined,
    source: ActivitySource = 'disk'
): ActivityEntry | undefined {
    const before = reviewLines(previous ?? '');
    const after = reviewLines(current ?? '');
    const sameText = before.length === after.length && before.every((line, index) => line === after[index]);
    if (sameText && (previous === undefined) === (current === undefined)) {
        return undefined;
    }
    const kind = previous === undefined ? 'create' : current === undefined ? 'delete' : 'edit';
    const entry: ActivityEntry = {
        t: time.toISOString(),
        file,
        kind,
        h: current === undefined ? '' : activityHash(after),
        src: source
    };
    const copyOf = kind === 'create' && after.length > 0 ? findCopyOf(current!) : undefined;
    if (copyOf) {
        return { ...entry, copyOf };
    }
    const edits = buildHunks(before, after, 0).map(hunk => ({
        o: hunk.oldStart,
        n: hunk.newStart,
        del: hunk.lines.filter(line => line.kind === '-').map(line => line.text),
        ins: hunk.lines.filter(line => line.kind === '+').map(line => line.text)
    }));
    const size = edits.reduce((total, edit) =>
        total + [...edit.del, ...edit.ins].reduce((sum, line) => sum + line.length + 1, 0), 0);
    if (size > MAX_STORED_CHARACTERS) {
        return {
            ...entry,
            omitted: {
                del: edits.reduce((total, edit) => total + edit.del.length, 0),
                ins: edits.reduce((total, edit) => total + edit.ins.length, 0)
            }
        };
    }
    return { ...entry, edits };
}

export class ActivityJournal {
    private writes: Promise<void> = Promise.resolve();

    constructor(
        readonly directory: string,
        private readonly now: () => Date = () => new Date(),
        private readonly onRecorded: (file: string) => void = () => undefined
    ) {
        this.writes = this.prune().catch(error => console.warn('Failed to prune the Second Glance activity log:', error));
    }

    record(
        file: string,
        previous: string | undefined,
        current: string | undefined,
        findCopyOf?: (content: string) => string | undefined,
        source?: ActivitySource
    ): void {
        const time = this.now();
        const entry = buildActivityEntry(file, previous, current, time, findCopyOf, source);
        if (!entry) {
            return;
        }
        const target = path.join(this.directory, `${entry.t.slice(0, 10)}.jsonl`);
        this.writes = this.writes.then(async () => {
            await mkdir(this.directory, { recursive: true });
            await appendFile(target, `${JSON.stringify(entry)}\n`, 'utf8');
            this.onRecorded(file);
        }).catch(error => console.warn('Failed to record Second Glance activity:', error));
    }

    flush(): Promise<void> {
        return this.writes;
    }

    /** Drops days past the retention period, then the oldest days while over the size cap. */
    private async prune(): Promise<void> {
        let names: string[];
        try {
            names = (await readdir(this.directory)).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort();
        } catch {
            return;
        }
        const cutoff = new Date(this.now().getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const kept: Array<{ name: string; size: number }> = [];
        for (const name of names) {
            const file = path.join(this.directory, name);
            if (name.slice(0, 10) < cutoff) {
                await rm(file, { force: true });
            } else {
                kept.push({ name, size: (await stat(file)).size });
            }
        }
        let total = kept.reduce((sum, day) => sum + day.size, 0);
        for (const day of kept.slice(0, -1)) {
            if (total <= MAX_TOTAL_BYTES) {
                break;
            }
            await rm(path.join(this.directory, day.name), { force: true });
            total -= day.size;
        }
    }
}
