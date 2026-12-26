import { createHash } from 'crypto';
import * as path from 'path';
import { ACTIVITY_DIRECTORY, ActivityEntry } from './activityJournal';
import { ActivityStep, FileActivity, readActivity, summarizeFileActivity } from './activityReport';
import { buildHunks, formatUnifiedDiff, formatWordDiff, PendingHunk, reviewLines } from './pendingReport';
import { readCurrent } from './pendingStore';
import { getFileIdentityKey } from './fileIdentity';
import { LocalHistory, localHistoryDirectoryFor } from './localHistory';

/**
 * The history commands follow Git's split between nodes and queries over them: `history` lists
 * every save like `git log` (`-p` adds each change), `show` prints one save like `git show`, and
 * `history --net` gives each file's combined change over a window like `git diff A B`. Grouping
 * saves into larger units is left to the reader.
 */
const PROSE_EXTENSIONS = new Set(['.tex', '.md', '.markdown', '.txt', '.bib', '.rst', '.adoc', '.qmd', '.rmd', '.mdx', '.typ']);

/** `3h`, `2d`, `45m`, `13:00` (today), or any date `Date.parse` reads. */
export function parseSince(value: string, now: Date): Date | undefined {
    const relative = /^(\d+)([mhd])$/.exec(value);
    if (relative) {
        const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[relative[2] as 'm' | 'h' | 'd'];
        return new Date(now.getTime() - Number(relative[1]) * unit);
    }
    const clock = /^(\d{1,2}):(\d{2})$/.exec(value);
    if (clock) {
        const today = new Date(now);
        today.setHours(Number(clock[1]), Number(clock[2]), 0, 0);
        return today;
    }
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? undefined : new Date(parsed);
}

/** A short stable id for one save, like an abbreviated commit hash. */
export function saveId(entry: ActivityEntry): string {
    return createHash('sha256').update(`${entry.file}\n${entry.t}`, 'utf8').digest('hex').slice(0, 7);
}

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

function clockTime(iso: string, withDate: boolean): string {
    const time = new Date(iso);
    const clock = `${pad(time.getHours())}:${pad(time.getMinutes())}`;
    return withDate ? `${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${clock}` : clock;
}

interface LoadedFile {
    relativePath: string;
    words: boolean;
    activity: FileActivity;
}

interface Scope {
    storeDirectory: string;
    root: string;
    targets: string[];
    excluded: readonly string[];
}

/** Every file's saves since `since`, replayed from the file on disk. */
function loadFiles(scope: Scope, since: Date): LoadedFile[] {
    const excludedKeys = new Set(scope.excluded.map(getFileIdentityKey));
    const within = (parent: string, file: string) => {
        const relative = path.relative(parent, file);
        return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
    };
    const inScope = (file: string) =>
        within(scope.root, file) &&
        (scope.targets.length === 0 || scope.targets.some(target => within(target, file))) &&
        !excludedKeys.has(getFileIdentityKey(file));
    const byFile = new Map<string, ActivityEntry[]>();
    for (const entry of readActivity(path.join(scope.storeDirectory, ACTIVITY_DIRECTORY), since)) {
        if (inScope(entry.file)) {
            const key = getFileIdentityKey(entry.file);
            byFile.set(key, [...(byFile.get(key) ?? []), entry]);
        }
    }
    const localHistory = new LocalHistory(localHistoryDirectoryFor(scope.storeDirectory));
    return [...byFile.values()].map(entries => {
        const file = entries[entries.length - 1].file;
        const current = readCurrent(file);
        return {
            relativePath: relativeTo(scope.root, file),
            words: PROSE_EXTENSIONS.has(path.extname(file).toLowerCase()),
            activity: summarizeFileActivity(
                file,
                entries,
                current.kind === 'text' ? reviewLines(current.content) : undefined,
                localHistory.finderFor(file)
            )
        };
    });
}

function relativeTo(root: string, file: string): string {
    return path.relative(root, file).split(path.sep).join('/');
}

function sourceLabel(step: ActivityStep): string {
    return step.source === 'vscode' ? 'VS Code' : step.source === 'disk' ? 'outside' : 'unknown';
}

function linesLabel(start: number, end: number): string {
    return start === end ? `line ${start}` : `lines ${start}-${end}`;
}

/** Where a save landed: lines of the current file when the replay reached it, else at the time. */
function placeLabel(step: ActivityStep, root: string): string {
    const entry = step.entry;
    if (entry.kind === 'create') {
        return entry.copyOf ? `created as a copy of ${relativeTo(root, entry.copyOf)}` : 'created';
    }
    if (entry.kind === 'delete') {
        return 'deleted';
    }
    if (step.now.length > 0) {
        const places = step.now.map(paragraph => linesLabel(paragraph.startLine, paragraph.endLine));
        return places.length > 3 ? `${places.slice(0, 3).join(', ')} +${places.length - 3} more` : places.join(', ');
    }
    const first = entry.edits?.[0];
    return first ? `${linesLabel(first.n, first.n + Math.max(first.ins.length, 1) - 1)} at the time` : '';
}

function previewOf(step: ActivityStep): string {
    const preview = step.paragraphs[0]?.preview
        ?? step.entry.edits?.flatMap(edit => edit.ins).find(line => line.trim())?.trim().slice(0, 60);
    return preview ?? '';
}

function stripHeader(text: string, words: boolean): string {
    // Drop the file header lines: the surrounding report names the file already.
    return text.split('\n').slice(words ? 1 : 2).join('\n');
}

function formatHunks(relativePath: string, status: 'modified' | 'added' | 'deleted', hunks: PendingHunk[], words: boolean): string | undefined {
    if (hunks.length === 0) {
        return undefined;
    }
    const text = words ? formatWordDiff(relativePath, status, hunks) : formatUnifiedDiff(relativePath, status, hunks);
    return stripHeader(text, words);
}

/** One save's change: from the replayed texts, with context, or else from the stored lines. */
function stepChange(step: ActivityStep, file: LoadedFile, context: number): string | undefined {
    const entry = step.entry;
    if (entry.copyOf) {
        return undefined;
    }
    if (entry.omitted) {
        return `(too large to store: -${entry.omitted.del} +${entry.omitted.ins} lines)`;
    }
    const status = entry.kind === 'create' ? 'added' : entry.kind === 'delete' ? 'deleted' : 'modified';
    if (step.before && step.after) {
        return formatHunks(file.relativePath, status, buildHunks(step.before, step.after, context), file.words);
    }
    const hunks: PendingHunk[] = (entry.edits ?? []).map(edit => ({
        oldStart: edit.o,
        oldCount: edit.del.length,
        newStart: edit.n,
        newCount: edit.ins.length,
        lines: [
            ...edit.del.map(text => ({ kind: '-' as const, text })),
            ...edit.ins.map(text => ({ kind: '+' as const, text }))
        ]
    }));
    return formatHunks(file.relativePath, status, hunks, file.words);
}

function capped(text: string, maxLines: number, more: string): string[] {
    const lines = text.split('\n');
    const shown = lines.slice(0, maxLines);
    if (lines.length > maxLines) {
        shown.push(`… ${lines.length - maxLines} more line(s); ${more}`);
    }
    return shown;
}

export interface HistoryOptions extends Scope {
    since: Date;
    until?: Date;
    json: boolean;
    /** Print each save's change (`-p`). */
    patch: boolean;
    /** Print each file's combined change over the window instead of the saves. */
    net: boolean;
    /** Most saves listed, newest first. */
    limit: number;
    context?: number;
    maxLines: number;
    write: (text: string) => void;
}

export function runHistory(options: HistoryOptions): number {
    const files = loadFiles(options, options.since);
    const untilIso = options.until?.toISOString();
    const inWindow = (step: ActivityStep) => untilIso === undefined || step.entry.t <= untilIso;
    const multiDay = new Date(options.since).toDateString() !== new Date(options.until ?? Date.now()).toDateString();
    const time = (iso: string) => clockTime(iso, multiDay);
    const window = `since ${clockTime(options.since.toISOString(), true)}` +
        (options.until ? ` until ${clockTime(options.until.toISOString(), true)}` : '');

    const saves = files
        .flatMap(file => file.activity.steps.filter(inWindow).map(step => ({ file, step })))
        .sort((left, right) => right.step.entry.t.localeCompare(left.step.entry.t));
    if (saves.length === 0) {
        options.write(options.json
            ? JSON.stringify({ root: options.root, since: options.since.toISOString(), until: untilIso, total: 0, saves: [], files: [] }, null, 2)
            : `No recorded saves under ${options.root} ${window}.`);
        return 0;
    }
    const contextFor = (file: LoadedFile) => options.context ?? (file.words ? 0 : 3);

    if (options.net) {
        return writeNet(options, files, inWindow, time, window);
    }

    const shown = saves.slice(0, options.limit);
    if (options.json) {
        options.write(JSON.stringify({
            root: options.root,
            since: options.since.toISOString(),
            until: untilIso,
            total: saves.length,
            saves: shown.map(({ file, step }) => ({
                id: saveId(step.entry),
                time: step.entry.t,
                path: file.relativePath,
                source: step.source,
                kind: step.entry.kind,
                added: step.added,
                removed: step.removed,
                copyOf: step.entry.copyOf ? relativeTo(options.root, step.entry.copyOf) : undefined,
                now: step.now.map(({ startLine, endLine }) => ({ startLine, endLine })),
                preview: previewOf(step),
                change: options.patch ? stepChange(step, file, contextFor(file)) : undefined
            }))
        }, null, 2));
        return 0;
    }

    const fileCount = new Set(saves.map(save => save.file.relativePath)).size;
    const output = [
        `History under ${options.root} ${window}: ${saves.length} save(s) in ${fileCount} file(s), ` +
            'newest first. "VS Code" = saved in a VS Code editor; "outside" = written by something else (agent, script, Git).',
        'Line numbers are of the current file unless marked "at the time".'
    ];
    if (options.patch) {
        output.push('Word diffs mark [-removed-] and {+added+} text.');
    }
    const width = Math.max(...shown.map(save => save.file.relativePath.length));
    for (const { file, step } of shown) {
        const counts = `+${step.added} -${step.removed}`.padEnd(9);
        const place = placeLabel(step, options.root);
        const preview = previewOf(step);
        output.push(
            `${saveId(step.entry)}  ${time(step.entry.t)}  ${sourceLabel(step).padEnd(7)}  ` +
            `${file.relativePath.padEnd(width)}  ${counts}  ${place}${preview ? `  ${preview}` : ''}`
        );
        if (options.patch) {
            const change = stepChange(step, file, contextFor(file));
            if (change) {
                output.push(...capped(change, options.maxLines, `second-glance show ${saveId(step.entry)}`).map(line => `    ${line}`), '');
            }
        }
    }
    if (saves.length > shown.length) {
        output.push(`… ${saves.length - shown.length} older save(s); use -n ${saves.length} or a later --since.`);
    }
    options.write(output.join('\n').trimEnd());
    return 0;
}

function writeNet(
    options: HistoryOptions,
    files: LoadedFile[],
    inWindow: (step: ActivityStep) => boolean,
    time: (iso: string) => string,
    window: string
): number {
    const results = files.map(file => {
        const steps = file.activity.steps.filter(inWindow);
        if (steps.length === 0) {
            return undefined;
        }
        const first = steps[0];
        const last = steps[steps.length - 1];
        const replayed = steps.findIndex(step => step.before !== undefined);
        const start = replayed >= 0 ? steps[replayed].before : undefined;
        const end = last.after;
        let change: string | undefined;
        if (start !== undefined && end !== undefined) {
            const status = last.entry.kind === 'delete' ? 'deleted' : start.length === 0 ? 'added' : 'modified';
            change = formatHunks(file.relativePath, status, buildHunks(start, end, options.context ?? (file.words ? 0 : 3)), file.words);
        }
        return {
            file,
            steps,
            first,
            last,
            replayable: start !== undefined && end !== undefined,
            complete: replayed === 0,
            replayedFrom: replayed >= 0 ? steps[replayed].entry.t : undefined,
            change
        };
    }).filter(result => result !== undefined)
        .sort((left, right) => right!.steps.length - left!.steps.length || left!.file.relativePath.localeCompare(right!.file.relativePath));

    if (options.json) {
        options.write(JSON.stringify({
            root: options.root,
            since: options.since.toISOString(),
            until: options.until?.toISOString(),
            files: results.map(result => ({
                path: result!.file.relativePath,
                saves: result!.steps.length,
                savedInVSCode: result!.steps.filter(step => step.source === 'vscode').length,
                writtenOutside: result!.steps.filter(step => step.source === 'disk').length,
                first: result!.first.entry.t,
                last: result!.last.entry.t,
                complete: result!.complete,
                replayedFrom: result!.replayedFrom,
                netChange: result!.change
            }))
        }, null, 2));
        return 0;
    }

    const output = [`Net change per file under ${options.root} ${window}. Word diffs mark [-removed-] and {+added+} text.`];
    const shownChanges = new Map<string, string>();
    for (const result of results) {
        const { file, steps, first, last, change } = result!;
        const span = first === last ? time(first.entry.t) : `${time(first.entry.t)}–${time(last.entry.t)}`;
        output.push('', `${file.relativePath} — ${steps.length} save(s), ${span}`);
        if (!result!.replayable) {
            output.push('  Changed since its last recorded save (for example while VS Code was closed), so the net change cannot be rebuilt; list the saves instead.');
            continue;
        }
        if (!change) {
            output.push('  No net change: the file ends the window as it started.');
            continue;
        }
        const since = result!.complete ? '' : ` since ${time(result!.replayedFrom!)} (earlier saves could not be replayed)`;
        const sameAs = shownChanges.get(change);
        if (sameAs) {
            output.push(`  Net change${since}: same as ${sameAs}.`);
            continue;
        }
        shownChanges.set(change, file.relativePath);
        output.push(`  Net change${since}:`);
        output.push(...capped(change, options.maxLines, `use --max-lines ${change.split('\n').length}`).map(line => `    ${line}`));
    }
    options.write(output.join('\n'));
    return 0;
}

/** `second-glance show <id>...`: one save each, with its change in full. */
export function runShow(options: Scope & { ids: string[]; json: boolean; context?: number; write: (text: string) => void; warn: (text: string) => void }): number {
    const files = loadFiles(options, new Date(0));
    const all = files.flatMap(file => file.activity.steps.map(step => ({ file, step, id: saveId(step.entry) })));
    const found = [];
    for (const id of options.ids) {
        const matches = all.filter(save => save.id.startsWith(id.toLowerCase()));
        if (matches.length !== 1) {
            options.warn(matches.length === 0 ? `No recorded save ${id} under ${options.root}.` : `Save id ${id} is ambiguous; give more characters.`);
            return 2;
        }
        found.push(matches[0]);
    }
    const shown = found.map(({ file, step, id }) => ({
        id,
        file,
        step,
        change: stepChange(step, file, options.context ?? (file.words ? 0 : 3))
    }));
    if (options.json) {
        options.write(JSON.stringify(shown.map(({ id, file, step, change }) => ({
            id,
            time: step.entry.t,
            path: file.relativePath,
            source: step.source,
            kind: step.entry.kind,
            added: step.added,
            removed: step.removed,
            copyOf: step.entry.copyOf ? relativeTo(options.root, step.entry.copyOf) : undefined,
            now: step.now.map(({ startLine, endLine }) => ({ startLine, endLine })),
            change
        })), null, 2));
        return 0;
    }
    const output: string[] = [];
    for (const { id, file, step, change } of shown) {
        const source = step.source === 'vscode' ? 'saved in a VS Code editor'
            : step.source === 'disk' ? 'written outside VS Code (agent, script, Git)' : 'writer unknown';
        output.push(
            `save ${id}  ${file.relativePath}`,
            `Date:   ${new Date(step.entry.t).toLocaleString()} (${source})`,
            `Where:  ${placeLabel(step, options.root) || 'unknown'}  +${step.added} -${step.removed}`,
            ''
        );
        if (change) {
            output.push(...(file.words ? ['Word diff: [-removed-] {+added+}'] : []), change, '');
        }
    }
    options.write(output.join('\n').trimEnd());
    return 0;
}
