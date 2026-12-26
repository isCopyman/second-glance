import * as path from 'path';
import {
    CommentPlace,
    CommentStore,
    locateComment,
    newComment,
    normalizeText,
    offsetAt,
    positionAt,
    StoredComment,
    surroundings,
    trimRange,
    USER_AUTHOR
} from './commentStore';
import { getFileIdentityKey } from './fileIdentity';
import { isWithin, readCurrent } from './pendingStore';

interface Output {
    write: (text: string) => void;
    warn: (text: string) => void;
}

const PLACE_NOTES: Record<CommentPlace['state'], string> = {
    exact: '',
    edited: '  (text edited since the comment)',
    deleted: '  (the commented text was deleted)',
    lost: '  (original place not found; last known line)'
};

function readText(file: string): string | undefined {
    const current = readCurrent(file);
    return current.kind === 'text' ? normalizeText(current.content) : undefined;
}

function shorten(text: string, length: number): string {
    return text.length <= length ? text : `${text.slice(0, length * 0.6)} […] ${text.slice(-length * 0.4)}`;
}

function localTime(iso: string): string {
    const time = new Date(iso);
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

/** `second-glance comments`: open comments with the text they are about and what surrounds it. */
export function listComments(
    store: CommentStore,
    options: Output & { root: string; targets: string[]; all: boolean; json: boolean }
): number {
    const scopes = options.targets.length > 0 ? options.targets : [options.root];
    const texts = new Map<string, string | undefined>();
    const shown = store.list()
        .filter(comment => scopes.some(scope => isWithin(scope, comment.file)) && (options.all || !comment.resolved))
        .map(comment => {
            const key = getFileIdentityKey(comment.file);
            if (!texts.has(key)) {
                texts.set(key, readText(comment.file));
            }
            const text = texts.get(key);
            const place = text === undefined ? undefined : locateComment(text, comment);
            const lines = text === undefined || !place
                ? undefined
                : [positionAt(text, place.start).line + 1, positionAt(text, place.end).line + 1];
            return {
                comment,
                place,
                lines,
                path: path.relative(options.root, comment.file).split(path.sep).join('/'),
                now: text !== undefined && place ? text.slice(place.start, place.end) : undefined,
                around: text !== undefined && place && place.state !== 'lost' ? surroundings(text, place) : undefined
            };
        })
        .sort((left, right) => left.path.localeCompare(right.path) || (left.place?.start ?? 0) - (right.place?.start ?? 0));

    if (options.json) {
        options.write(JSON.stringify({
            root: options.root,
            comments: shown.map(({ comment, place, lines, path: relativePath, now, around }) => ({
                id: comment.id,
                path: relativePath,
                startLine: lines?.[0],
                endLine: lines?.[1],
                place: place?.state ?? 'file missing',
                quote: comment.quote,
                currentText: place?.state === 'edited' ? now : undefined,
                before: around?.before,
                after: around?.after,
                resolved: comment.resolved,
                entries: comment.entries
            }))
        }, null, 2));
        return 0;
    }
    if (shown.length === 0) {
        options.write(`No ${options.all ? '' : 'open '}comments under ${scopes.join(', ')}.`);
        return 0;
    }
    const output = [
        `${shown.length} ${options.all ? '' : 'open '}comment(s) under ${options.root}. ` +
            '[[ ]] marks the commented text; [[here]] marks a comment on a position. "user" is the person using VS Code.'
    ];
    for (const { comment, place, lines, path: relativePath, now, around } of shown) {
        const where = !lines ? 'file missing' : lines[0] === lines[1] ? `line ${lines[0]}` : `lines ${lines[0]}-${lines[1]}`;
        output.push('', `${comment.id}  ${relativePath}  ${where}${place ? PLACE_NOTES[place.state] : ''}` +
            `${comment.resolved ? `  resolved by ${comment.resolved.by}` : ''}`);
        if (comment.quote !== '' && place?.state !== 'exact') {
            output.push(`  Was: ${shorten(comment.quote, 400).replace(/\n/g, '\n       ')}`);
        }
        if (around) {
            const marked = comment.quote === '' ? 'here' : shorten(now ?? '', 400);
            output.push(`  Text: ${`${around.before}[[${marked}]]${around.after}`.replace(/\n/g, '\n        ')}`);
        }
        for (const entry of comment.entries) {
            output.push(`  ${entry.author} ${localTime(entry.t)}: ${entry.body.replace(/\n/g, '\n    ')}`);
        }
    }
    options.write(output.join('\n'));
    return 0;
}

/** `second-glance comment <file>`: a new comment on quoted text or on a line. */
export function addComment(
    store: CommentStore,
    options: Output & { file: string; quote?: string; line?: number; body: string; author: string }
): number {
    const text = readText(options.file);
    if (text === undefined) {
        options.warn(`Cannot read ${options.file} as text.`);
        return 2;
    }
    let range: [number, number];
    if (options.quote !== undefined) {
        const quote = normalizeText(options.quote).trim();
        const found: number[] = [];
        for (let index = quote ? text.indexOf(quote) : -1; index >= 0; index = text.indexOf(quote, index + 1)) {
            found.push(index);
        }
        if (found.length === 0) {
            options.warn('That text is not in the file. --quote must match it exactly, including line breaks.');
            return 2;
        }
        const target = options.line === undefined ? undefined : options.line - 1;
        if (found.length > 1 && target === undefined) {
            const lines = found.map(index => positionAt(text, index).line + 1);
            options.warn(`That text occurs ${found.length} times (lines ${lines.join(', ')}); add --line or quote more.`);
            return 2;
        }
        const distance = (index: number) => Math.abs(positionAt(text, index).line - (target ?? 0));
        const start = found.reduce((best, index) => distance(index) < distance(best) ? index : best);
        range = [start, start + quote.length];
    } else {
        const line = options.line ?? 1;
        if (line > text.split('\n').length) {
            options.warn(`${options.file} has fewer than ${line} lines.`);
            return 2;
        }
        range = trimRange(text, offsetAt(text, line - 1, 0), offsetAt(text, line - 1, Infinity));
    }
    const comment = newComment(options.file, text, range[0], range[1], { author: options.author, body: options.body });
    store.write(comment);
    options.write(`Added comment ${comment.id} at line ${comment.anchor.line}.`);
    return 0;
}

function findById(store: CommentStore, id: string, warn: (text: string) => void): StoredComment | undefined {
    const matches = store.list().filter(comment => comment.id.startsWith(id.toLowerCase()));
    if (matches.length !== 1) {
        warn(matches.length === 0 ? `No comment ${id}.` : `Comment id ${id} is ambiguous; give more characters.`);
        return undefined;
    }
    return matches[0];
}

export function replyToComment(store: CommentStore, options: Output & { id: string; body: string; author: string }): number {
    const found = findById(store, options.id, options.warn);
    if (!found) {
        return 2;
    }
    store.update(found.id, comment => {
        comment.entries.push({ author: options.author, body: options.body, t: new Date().toISOString() });
        delete comment.resolved;
    });
    options.write(`Replied to comment ${found.id}.`);
    return 0;
}

export function resolveComment(store: CommentStore, options: Output & { id: string; author: string }): number {
    const found = findById(store, options.id, options.warn);
    if (!found) {
        return 2;
    }
    store.update(found.id, comment => {
        comment.resolved = { by: options.author, t: new Date().toISOString() };
    });
    options.write(`Resolved comment ${found.id}.`);
    return 0;
}

/** The name an agent signs with; `user` is kept for comments written in VS Code. */
export function agentName(name: string | undefined): string | undefined {
    const author = (name ?? 'agent').trim();
    return author === '' || author.toLowerCase() === USER_AUTHOR ? undefined : author;
}
