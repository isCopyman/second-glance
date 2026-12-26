import { diffInline } from './inlineDiff';
export { wordTokens } from './inlineDiff';
import { diffReviewLines } from './reviewLineDiff';

/**
 * Text renderings of one file's Pending change for agents and terminals. Lines follow the review
 * UI: line endings are normalised and a final newline ends in one more, empty line.
 */
export interface PendingHunkLine {
    kind: ' ' | '-' | '+';
    text: string;
}

export interface PendingHunk {
    oldStart: number;
    oldCount: number;
    newStart: number;
    newCount: number;
    lines: PendingHunkLine[];
}

export function reviewLines(content: string): string[] {
    const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    return normalized.length === 0 ? [] : normalized.split('\n');
}

export function buildHunks(oldLines: readonly string[], newLines: readonly string[], context: number): PendingHunk[] {
    const all: PendingHunkLine[] = [];
    for (const part of diffReviewLines(oldLines, newLines)) {
        const kind = part.added ? '+' : part.removed ? '-' : ' ';
        for (const text of part.value) {
            all.push({ kind, text });
        }
    }

    const hunks: PendingHunk[] = [];
    let index = 0;
    let oldLine = 1;
    let newLine = 1;
    // Line numbers before each entry of `all`, so a hunk can start anywhere.
    const oldAt: number[] = [];
    const newAt: number[] = [];
    for (const line of all) {
        oldAt.push(oldLine);
        newAt.push(newLine);
        if (line.kind !== '+') {
            oldLine++;
        }
        if (line.kind !== '-') {
            newLine++;
        }
    }

    while (index < all.length) {
        if (all[index].kind === ' ') {
            index++;
            continue;
        }
        const start = Math.max(0, index - context);
        let end = index;
        // Extend over changes whose context would touch or overlap this hunk's.
        while (end < all.length) {
            if (all[end].kind !== ' ') {
                end++;
                continue;
            }
            let next = end;
            while (next < all.length && all[next].kind === ' ') {
                next++;
            }
            if (next < all.length && next - end <= 2 * context) {
                end = next;
                continue;
            }
            end = Math.min(all.length, end + context);
            break;
        }
        const lines = all.slice(start, end);
        hunks.push({
            oldStart: oldAt[start],
            oldCount: lines.filter(line => line.kind !== '+').length,
            newStart: newAt[start],
            newCount: lines.filter(line => line.kind !== '-').length,
            lines
        });
        index = end;
    }
    return hunks;
}

function hunkHeader(hunk: PendingHunk): string {
    // As in unified diffs, an empty side is numbered by the line before it.
    const oldStart = hunk.oldCount === 0 ? hunk.oldStart - 1 : hunk.oldStart;
    const newStart = hunk.newCount === 0 ? hunk.newStart - 1 : hunk.newStart;
    return `@@ -${oldStart},${hunk.oldCount} +${newStart},${hunk.newCount} @@`;
}

export function formatUnifiedDiff(
    relativePath: string,
    status: 'modified' | 'added' | 'deleted',
    hunks: readonly PendingHunk[]
): string {
    const output = [
        status === 'added' ? '--- /dev/null' : `--- a/${relativePath}`,
        status === 'deleted' ? '+++ /dev/null' : `+++ b/${relativePath}`
    ];
    for (const hunk of hunks) {
        output.push(hunkHeader(hunk));
        for (const line of hunk.lines) {
            output.push(`${line.kind}${line.text}`);
        }
    }
    return output.join('\n');
}

const BLANK_LINE = '(blank line)';
const LINE_BREAK = '(line break)';

/**
 * Wraps changed text line by line, so a marker never spans a line break and a changed blank
 * line or line break stays visible instead of printing as `{++}` or `[--]`.
 */
function markText(text: string, open: string, close: string, added: boolean): string {
    const segments = text.split('\n');
    if (segments.every(segment => segment === '')) {
        // Only line breaks: a joined line loses its break, a split line keeps the new one.
        return `${open}${LINE_BREAK}${close}${added ? '\n'.repeat(segments.length - 1) : ''}`;
    }
    return segments.map((segment, index) => {
        if (segment !== '') {
            return `${open}${segment}${close}`;
        }
        const wholeLine = index > 0 && index < segments.length - 1;
        return wholeLine ? `${open}${BLANK_LINE}${close}` : '';
    }).join('\n');
}

function markLines(lines: readonly string[], open: string, close: string): string {
    return lines.map(line => `${open}${line === '' ? BLANK_LINE : line}${close}`).join('\n');
}

export function wordDiff(oldText: string, newText: string): string {
    let output = '';
    for (const part of diffInline(oldText, newText)) {
        const text = part.value;
        output += part.added ? markText(text, '{+', '+}', true) : part.removed ? markText(text, '[-', '-]', false) : text;
    }
    return output;
}

export function formatWordDiff(
    relativePath: string,
    status: 'modified' | 'added' | 'deleted',
    hunks: readonly PendingHunk[]
): string {
    const output = [`=== ${relativePath} (${status})`];
    for (const hunk of hunks) {
        output.push(hunkHeader(hunk));
        let index = 0;
        while (index < hunk.lines.length) {
            if (hunk.lines[index].kind === ' ') {
                output.push(hunk.lines[index].text);
                index++;
                continue;
            }
            const removed: string[] = [];
            const added: string[] = [];
            while (index < hunk.lines.length && hunk.lines[index].kind !== ' ') {
                (hunk.lines[index].kind === '-' ? removed : added).push(hunk.lines[index].text);
                index++;
            }
            if (removed.length === 0) {
                output.push(markLines(added, '{+', '+}'));
            } else if (added.length === 0) {
                output.push(markLines(removed, '[-', '-]'));
            } else {
                output.push(wordDiff(removed.join('\n'), added.join('\n')));
            }
        }
    }
    return output.join('\n');
}

// Prose reads best as a word diff; code keeps the unified form that tools and agents expect.
const PROSE_LANGUAGES = new Set(['plaintext', 'markdown', 'latex', 'tex', 'bibtex', 'restructuredtext', 'asciidoc']);

/**
 * One review block as text to paste into a chat. `withBlock` is the baseline with only this
 * block applied, as the diff editor's gutter passes it; the new-side line numbers are then
 * shifted by the other changes above the block, so they point into the current file.
 */
export function renderBlockForClipboard(
    relativePath: string,
    languageId: string,
    baseline: string,
    withBlock: string,
    current: string
): { text: string; words: boolean; line: number } | undefined {
    const words = PROSE_LANGUAGES.has(languageId);
    const baselineLines = reviewLines(baseline);
    const hunks = buildHunks(baselineLines, reviewLines(withBlock), words ? 0 : 3);
    if (hunks.length === 0) {
        return undefined;
    }
    const allChanges = buildHunks(baselineLines, reviewLines(current), 0);
    for (const hunk of hunks) {
        const firstChange = hunk.oldStart + hunk.lines.findIndex(line => line.kind !== ' ');
        hunk.newStart += allChanges
            .filter(change => change.oldStart < firstChange && change.oldStart + change.oldCount <= firstChange)
            .reduce((shift, change) => shift + change.newCount - change.oldCount, 0);
    }
    const text = words
        ? 'Changes since my last review. Removed text is marked [-like this-], added text {+like this+}.\n' +
            formatWordDiff(relativePath, 'modified', hunks)
        : formatUnifiedDiff(relativePath, 'modified', hunks);
    // The first changed line in the current file, as the editor numbers it.
    const first = hunks[0];
    return { text, words, line: first.newStart + first.lines.findIndex(line => line.kind !== ' ') };
}
