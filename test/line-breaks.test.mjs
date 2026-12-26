import assert from 'node:assert/strict';
import { computeLineBreaks } from '../out/lineBreaks.js';

const base = { tabSize: 4, halfWidth: 1, fullWidth: 2, wrappingIndent: 'same', keepAll: false };
const rows = (text, columns, options = {}) => {
    const { breaks } = computeLineBreaks(text, { ...base, columns, ...options });
    return [0, ...breaks, text.length].slice(0, -1).map((start, index, starts) =>
        text.slice(start, index + 1 < starts.length ? starts[index + 1] : text.length));
};

assert.deepEqual(computeLineBreaks('anything at all', { ...base, columns: -1 }), { breaks: [], indent: 0 });
assert.deepEqual(rows('short', 10), ['short']);

// Breaks after spaces; a trailing space past the column also forces the break, as in VS Code.
assert.deepEqual(rows('hello world foo', 11), ['hello ', 'world foo']);
assert.deepEqual(rows('alpha beta gamma delta', 12), ['alpha beta ', 'gamma delta']);

// A word longer than the row breaks inside the word.
assert.deepEqual(rows('abcdefghijkl', 5), ['abcde', 'fghij', 'kl']);

// Hyphens are not break opportunities in VS Code (CSS would break after them).
assert.deepEqual(rows('sky-blues notebooks', 8), ['sky-blue', 's ', 'notebook', 's']);

// CJK ideographs break between characters and count as full width.
assert.deepEqual(rows('海边公园地图', 5), ['海边', '公园', '地图']);

// Continuation rows keep the line's indentation.
const indented = computeLineBreaks('    abc def ghi', { ...base, columns: 10 });
assert.equal(indented.indent, 4);
assert.deepEqual(indented.breaks, [8, 12], "continuation rows have columns - indent cells");
assert.equal(computeLineBreaks('    abc def ghi', { ...base, columns: 10, wrappingIndent: 'none' }).indent, 0);

// Pixel widths drive the decision: full-width characters narrower than two cells fit more per row.
assert.deepEqual(rows('海边公园地图', 5, { fullWidth: 1.5 }), ['海边公', '园地图']);

console.log('PASS VS Code monospace line breaks');
