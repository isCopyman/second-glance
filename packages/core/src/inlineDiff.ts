import * as Diff from 'diff';

export interface InlineDiffPart {
    value: string;
    added?: boolean;
    removed?: boolean;
}

// Protect TeX expressions before splitting prose into words, individual Han characters,
// whitespace and punctuation. Keep every character, including escaped dollar signs.
const TEX = /\\\$|\$\$[^\n]*?\$\$|\$(?:\\.|[^$\\\n])+\$|\\\([^\n]*?\\\)|\\\[[^\n]*?\\\]|\\ref\{[^{}\n]*\}/;
const WORD = /\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}\p{M}_])+|\s+|[^\s\p{L}\p{N}\p{M}_]/u;
const TOKEN = new RegExp(TEX.source + '|' + WORD.source, 'gu');

export function wordTokens(text: string): string[] {
    return text.match(TOKEN) ?? [];
}

/** A short unchanged bridge belongs to the surrounding rewrite, within one line only. */
function joinsEdits(tokens: string[]): boolean {
    let words = 0;
    for (const token of tokens) {
        if (/[\r\n]/.test(token) || (/[\p{L}\p{N}]/u.test(token) && ++words >= 3)) {
            return false;
        }
    }
    return true;
}

function replacement(before: string, after: string): InlineDiffPart[] {
    // Only a single contiguous spelling edit in a long word merits letter-level marks.
    if (/^\p{L}{6,}$/u.test(before) && /^\p{L}{6,}$/u.test(after)) {
        const chars = Diff.diffChars(before, after, { maxEditLength: 1000 });
        if (chars) {
            const common = chars.filter(c => !c.added && !c.removed);
            if (common.every(c => c === chars[0] || c === chars[chars.length - 1]) &&
                common.reduce((sum, c) => sum + c.count, 0) * 2 >= Math.max(before.length, after.length)) {
                return chars.map(({ value, added, removed }) => ({ value, added, removed }));
            }
        }
    }
    const parts: InlineDiffPart[] = [];
    if (before) {
        parts.push({ value: before, removed: true });
    }
    if (after) {
        parts.push({ value: after, added: true });
    }
    return parts;
}

export function diffInline(oldText: string, newText: string): InlineDiffPart[] {
    const words = Diff.diffArrays(wordTokens(oldText), wordTokens(newText), { maxEditLength: 1000 });
    if (!words) {
        return replacement(oldText, newText);
    }
    const result: InlineDiffPart[] = [];
    let before = '';
    let after = '';
    for (let i = 0; i < words.length; i++) {
        const part = words[i];
        const value = part.value.join('');
        if (part.removed) {
            before += value;
        } else if (part.added) {
            after += value;
        } else if ((before || after) && i + 1 < words.length && joinsEdits(part.value)) {
            before += value;
            after += value;
        } else {
            result.push(...replacement(before, after), { value });
            before = after = '';
        }
    }
    return result.concat(replacement(before, after));
}
