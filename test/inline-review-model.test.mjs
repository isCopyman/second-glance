import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import {
    shiftedInsetLine,
    adjacentBlockIndex,
    buildInlineReviewInsetSpecs,
    buildInlineReviewLayout,
    displayWidth,
    nearestBlockIndex
} from '../out/inlineReviewModel.js';

function change(overrides) {
    return {
        lineNumber: 1,
        type: 'modified',
        originalLineNumber: 1,
        oldText: 'old',
        newText: 'new',
        ...overrides
    };
}

function block(overrides) {
    return {
        blockId: 'file::block-1',
        blockIndex: 0,
        startLine: 1,
        endLine: 1,
        type: 'modified',
        changes: [change()],
        ...overrides
    };
}

const wrap = {
    mode: 'on',
    wordWrapColumn: 80,
    indicator: false,
    wrappingIndent: 'same',
    keepAll: false,
    verticalScrollbarWidth: 14
};

const blocks = [
    block({
        blockId: 'file::first<&',
        changes: [change({ oldText: '<old & unsafe>', newText: 'new', lineNumber: 1 })]
    }),
    block({
        blockId: 'file::second',
        blockIndex: 1,
        startLine: 8,
        endLine: 8,
        type: 'added',
        changes: [change({ type: 'added', oldText: undefined, newText: 'added', lineNumber: 8 })]
    })
];

const specs = buildInlineReviewInsetSpecs({ blocks, tabSize: 4, wrap });

// A replaced block shows its old text with a floating toolbar; a pure insertion gets a
// toolbar-only row. Neither depends on which block is active.
assert.deepEqual(specs.map(spec => [spec.kind, spec.blockId, spec.afterLine, spec.height]), [
    ['deleted-lines', 'file::first<&', -1, 1],
    ['hunk-toolbar', 'file::second', 6, 1]
]);
assert.doesNotMatch(specs[0].html, /<old & unsafe>/);
assert.match(specs[0].html, /\\u003cold \\u0026 unsafe\\u003e/, 'old text travels as script-safe JSON');
assert.doesNotMatch(specs[0].html, /\.deleted-line::before/, 'no edge marker over the first character');
assert.match(specs[0].html, /data-command="rejectBlock"/);
assert.match(specs[0].html, /data-command="keepBlock"/);
assert.match(specs[0].html, /function computeLineBreaks\(/, 'the webview wraps with the ported VS Code algorithm');
assert.match(specs[0].html, /command: 'measure'/);
assert.match(specs[0].html, /command: 'ready'/);
assert.doesNotMatch(specs[0].html, /file::/, 'block ids stay on the host, so reuse survives id changes');
assert.doesNotMatch(specs[0].html, /padding-right/, 'old text keeps the full editor width');
assert.match(specs[1].html, /\.bar:not\(\.active\) \{ opacity: \.55; \}/);

// The visible pane is 416px wide. An unwrapped inset extends beyond the pane.
function measureInset(spec, syntax, rendered = []) {
    const width = spec.html.includes('"mode":"off"') ? 1000 : 416;
    const reports = [];
    const bar = spec.html.includes('id="bar"') ? {
        style: {}, classList: { toggle() {} },
        getBoundingClientRect() { return { left: width - 208 - parseFloat(this.style.marginRight || 0) }; }
    } : null;
    const elements = {
        bar, counter: { textContent: '' }, actions: {}, rows: {
            replaceChildren() { rendered.length = 0; },
            appendChild(row) { rendered.push(row.spans); }
        },
        probe: { getBoundingClientRect() { return { width: this.textContent.length * 10 }; } }
    };
    let receive;
    runInNewContext(spec.html.match(/<script>([\s\S]*?)<\/script>/)[1], {
        acquireVsCodeApi: () => ({ postMessage(message) {
            if (message.command === 'measure') reports.push(message.rows);
        } }),
        ResizeObserver: class { observe() {} },
        IntersectionObserver: class {
            constructor(callback) { this.observe = () => callback([{ boundingClientRect: { width }, intersectionRect: { width: 416 } }]); }
        },
        window: { innerWidth: width, innerHeight: 20 * spec.height, addEventListener(_, fn) { receive = fn; } },
        document: {
            documentElement: { style: { setProperty() {} } }, addEventListener() {},
            getElementById: id => elements[id],
            createElement: () => ({
                style: {}, textContent: '', spans: [], appendChild(span) {
                    this.textContent += span.textContent;
                    this.spans.push([span.textContent, span.style.color, span.className]);
                },
                getBoundingClientRect() { return { right: this.textContent.length * 10 }; }
            })
        }
    });
    const state = { command: 'state', position: '第 12/34 个', canReview: true };
    receive({ data: { ...state, active: false } });
    receive({ data: { ...state, active: true } });
    if (syntax) receive({ data: { command: 'syntax', lines: syntax } });
    receive({ data: { ...state, stale: true } });
    return [reports, bar?.style.top];
}

const paragraph = length => block({ changes: [change({ oldText: 'x'.repeat(length) })] });
const inset = (length, options) => buildInlineReviewInsetSpecs({
    blocks: [paragraph(length)], tabSize: 4, wrap, wrapColumns: 40, ...options
})[0];
assert.deepEqual(measureInset(inset(60)), [[2], '20px'], 'last row fits exactly with an 8px gap');
const rendered = [];
assert.deepEqual(measureInset(inset(60), [[[45, '#146'], [60, '#720']]], rendered), [[2], '20px']);
assert.deepEqual(rendered[1], [['xxxxx', '#146', 'content'], ['x'.repeat(15), '#720', 'content']],
    'syntax color crosses the wrap without losing changed-word marks or resizing the inset');
assert.deepEqual(measureInset(inset(61)), [[3], '40px'], 'reserve one row even when inactive');
assert.deepEqual(measureInset(inset(61, { wrap: { ...wrap, mode: 'off' }, wrapColumns: undefined })),
    [[2], '20px'], 'unwrapped overflow');
assert.deepEqual(measureInset(specs[1]), [[1], undefined], 'pure insertion keeps its toolbar row');
const textOnly = buildInlineReviewInsetSpecs({ blocks: [paragraph(61), blocks[1]], tabSize: 4, wrap, toolbar: false });
assert.equal(textOnly.length, 1);
assert.deepEqual(measureInset(textOnly[0]), [[2], undefined], 'no toolbar space in CodeLens mode');
const repeated = buildInlineReviewInsetSpecs({
    blocks: [paragraph(60), { ...paragraph(60), startLine: 32, endLine: 32, blockIndex: 11 }],
    tabSize: 4, wrap
});
assert.notEqual(repeated[0].measureKey, repeated[1].measureKey, 'identical text can have different counter widths');
const moved = buildInlineReviewInsetSpecs({
    blocks: [{ ...paragraph(60), startLine: 2, endLine: 2 }], tabSize: 4, wrap,
    measuredHeights: new Map([[repeated[0].measureKey, 3]])
});
assert.equal(moved[0].height, 3, 'inserting a line above keeps the measured toolbar row');
assert.equal(repeated[0].key, repeated[1].key, 'renumbering after Keep only changes pushed state');
const shifted = buildInlineReviewInsetSpecs({
    blocks: [blocks[1], { ...paragraph(60), startLine: 7, endLine: 7, blockIndex: 1 }], tabSize: 4, wrap
});
assert.equal(shifted[1].key, repeated[0].key, 'a new block above does not reload unchanged HTML');

const edit = (start, end, text) => ({ range: { start: { line: start }, end: { line: end } }, text });
const edits = [edit(1, 1, 'a\r\nb\r\n'), edit(5, 8, ''), edit(11, 11, 'c\n')];
assert.equal(shiftedInsetLine(10, edits), 9, 'all ranges refer to the original document');
assert.equal(shiftedInsetLine(10, [...edits].reverse()), 9);
assert.equal(shiftedInsetLine(9, [edit(1, 3, ''), edit(7, 7, '\n\n\n'), edit(10, 11, '')]), 10, 'undo');
assert.equal(shiftedInsetLine(10, edits), 9, 'redo');
assert.equal(shiftedInsetLine(-1, edits), -1);
assert.equal(shiftedInsetLine(5, edits), undefined, 're-anchor when the edit starts on the anchor');
assert.equal(shiftedInsetLine(8, edits), undefined, 're-anchor when the edit ends on the anchor');

// Moving the active block or toggling the baseline state never changes html.
const again = buildInlineReviewInsetSpecs({ blocks: [...blocks].reverse(), tabSize: 4, wrap });
assert.deepEqual(again.map(spec => spec.key).sort(), specs.map(spec => spec.key).sort());

// A draft (unsaved) preview shows old text only; insertions have nothing to show yet.
const draftSpecs = buildInlineReviewInsetSpecs({ blocks, tabSize: 4, wrap, draft: true });
assert.deepEqual(draftSpecs.map(spec => spec.kind), ['deleted-lines']);
assert.equal(draftSpecs[0].key, specs[0].key, 'saving a draft reuses the same webview');

const labelRemoval = buildInlineReviewInsetSpecs({
    blocks: [block({ changes: [
        change({ originalLineNumber: 2, oldText: 'A blue boat', newText: 'A red boat' }),
        change({ type: 'deleted', originalLineNumber: 1, oldText: 'label' })
    ] })], tabSize: 4, wrap
})[0];
assert.match(labelRemoval.html, /\[\["label",true\]\],\[\["A ",false\],\["blue",true\]/);

const pureDeletion = block({
    blockId: 'file::delete',
    startLine: 5,
    endLine: 5,
    type: 'deleted',
    changes: [change({ type: 'deleted', lineNumber: 5, oldText: 'gone', newText: undefined })]
});
const deletionSpecs = buildInlineReviewInsetSpecs({ blocks: [pureDeletion], tabSize: 2, wrap });
assert.deepEqual(deletionSpecs.map(spec => [spec.kind, spec.afterLine, spec.height]), [['deleted-lines', 3, 1]]);
assert.match(deletionSpecs[0].html, /tab-size: 2/);
assert.match(deletionSpecs[0].html, /\[\["gone",true\]\]/);

// Estimated rows follow the editor wrap algorithm; a measured height replaces the estimate.
const longOld = 'x'.repeat(100);
const wideOld = '灯塔'.repeat(20);
const wrappedBlock = block({
    blockId: 'file::wrapped',
    startLine: 3,
    endLine: 3,
    changes: [change({ lineNumber: 3, oldText: `${longOld}\n${wideOld}`, newText: 'short' })]
});
const wrappedOptions = { blocks: [wrappedBlock], tabSize: 4, wrap, wrapColumns: 30 };
const wrapped = buildInlineReviewInsetSpecs(wrappedOptions);
assert.equal(wrapped[0].height, Math.ceil(100 / 30) + Math.ceil(80 / 30));
const measured = buildInlineReviewInsetSpecs({
    ...wrappedOptions,
    measuredHeights: new Map([[wrapped[0].measureKey, 9]])
});
assert.equal(measured[0].height, 9);
assert.equal(measured[0].measureKey, wrapped[0].measureKey);
assert.match(measured[0].html, /const heightLines = 9;/);

// A block whose anchor line may wrap goes below its own last line instead of splitting that line.
const layout = buildInlineReviewLayout({
    ...wrappedOptions,
    blocks: [wrappedBlock, blocks[0]],
    canAnchorAfter: line => line !== 1
});
assert.deepEqual(layout.unanchoredBlockIds, []);
assert.deepEqual(layout.specs.map(spec => [spec.blockId, spec.afterLine]), [['file::wrapped', 2], ['file::first<&', -1]]);

// When its own last line may wrap too, the block is left to CodeLens.
const unanchoredLayout = buildInlineReviewLayout({
    ...wrappedOptions,
    blocks: [wrappedBlock, blocks[0]],
    canAnchorAfter: line => line !== 1 && line !== 2
});
assert.deepEqual(unanchoredLayout.unanchoredBlockIds, ['file::wrapped']);
assert.deepEqual(unanchoredLayout.specs.map(spec => spec.blockId), ['file::first<&'], 'line 1 has no anchor line to split');

const many = Array.from({ length: 30 }, (_, i) => block({
    blockId: String(i), blockIndex: i, startLine: i * 2 + 1, endLine: i * 2 + 1
}));
const capped = buildInlineReviewLayout({ blocks: many, tabSize: 4, wrap });
assert.equal(capped.specs.length, 12);
assert.deepEqual(capped.unanchoredBlockIds, many.slice(12).map(b => b.blockId), 'overflow keeps CodeLens actions');
const nearEnd = buildInlineReviewLayout({ blocks: many, tabSize: 4, wrap, cursorLine: 59 });
assert.deepEqual(nearEnd.specs.map(s => s.blockId), many.slice(-12).map(b => b.blockId));
assert.deepEqual(nearEnd.overflowBlockIds, many.slice(0, 18).map(b => b.blockId));
const middle = buildInlineReviewLayout({ blocks: many, tabSize: 4, wrap, cursorLine: 31 });
assert.deepEqual(middle.specs.map(s => s.blockId), many.slice(9, 21).map(b => b.blockId));
const limited = buildInlineReviewLayout({ blocks: many, tabSize: 4, wrap, cursorLine: 31, insetLimit: 1 });
assert.deepEqual(limited.specs.map(s => s.blockId), ['15']);

assert.equal(displayWidth('a\tb', 4), 5);
assert.equal(displayWidth('灯塔 ok', 4), 7);

const chineseHtml = buildInlineReviewInsetSpecs({
    blocks: [block({ blockId: 'localized' })],
    tabSize: 4,
    wrap,
    strings: {
        previousChange: '上一个变更',
        nextChange: '下一个变更',
        reject: '拒绝',
        keep: '保留',
        rejectThisPending: '拒绝这个变更',
        keepThisPending: '保留这个变更'
    }
})[0].html;
assert.match(chineseHtml, />拒绝</);
assert.match(chineseHtml, />保留</);
assert.match(chineseHtml, /title="上一个变更"/);

assert.deepEqual(buildInlineReviewInsetSpecs({ blocks: [], tabSize: 4, wrap }), []);

// Only the changed words of a modified line are emphasized; whole deleted lines stay emphasized.
const wordHtml = buildInlineReviewInsetSpecs({
    blocks: [block({
        blockId: 'words',
        changes: [change({ oldText: 'keep the old <word> here', newText: 'keep the new <word> here' })]
    })],
    tabSize: 4,
    wrap
})[0].html;
assert.match(wordHtml, /\[\["keep the ",false\],\["old",true\],\[" \\u003cword\\u003e here",false\]\]/);

// Cursor-relative block targeting used by the editor-title actions.
const spans = [{ startLine: 3, endLine: 5 }, { startLine: 10, endLine: 10 }, { startLine: 20, endLine: 24 }];
assert.equal(nearestBlockIndex([], 1), -1);
assert.equal(nearestBlockIndex(spans, 4), 0);
assert.equal(nearestBlockIndex(spans, 1), 0);
assert.equal(nearestBlockIndex(spans, 9), 1);
assert.equal(nearestBlockIndex(spans, 18), 2);
assert.equal(nearestBlockIndex([{ startLine: 8, endLine: 7 }], 7), 0);
assert.equal(adjacentBlockIndex([], 1, 'next'), -1);
assert.equal(adjacentBlockIndex(spans, 4, 'next'), 1);
assert.equal(adjacentBlockIndex(spans, 4, 'previous'), 2, 'previous wraps from the first block');
assert.equal(adjacentBlockIndex(spans, 10, 'previous'), 0);
assert.equal(adjacentBlockIndex(spans, 12, 'next'), 2);
assert.equal(adjacentBlockIndex(spans, 22, 'next'), 0, 'next wraps from the last block');
assert.equal(adjacentBlockIndex(spans, 15, 'previous'), 1);

console.log('PASS inline review inset model');

// Dense edits read as phrases. A single spelling edit in a long word stays precise.
{
    const { diffInline } = await import('../out/inlineDiff.js');
    const marked = (oldText, newText) => diffInline(oldText, newText)
        .map(part => part.removed ? `[-${part.value}-]` : part.added ? `{+${part.value}+}` : part.value)
        .join('');
    assert.equal(marked('aaaa', 'aa'), '[-aaaa-]{+aa+}');
    assert.equal(marked('MCU', 'CPU'), '[-MCU-]{+CPU+}');
    assert.equal(marked('catalogue', 'cataloxue'), 'catalo[-g-]{+x+}ue');
    assert.equal(marked('catalogue', 'catiloxue'), '[-catalogue-]{+catiloxue+}');
    assert.equal(marked('red, in the east', 'blue, in the west'), '[-red, in the east-]{+blue, in the west+}');
    assert.equal(marked('red on the far pier', 'blue on the far boat'), '[-red-]{+blue+} on the far [-pier-]{+boat+}');
    assert.equal(marked('A $x + 2$ here', 'A $x + 3$ here'), 'A [-$x + 2$-]{+$x + 3$+} here');
    assert.equal(marked('See \\ref{tab:a}.', 'See \\ref{tab:b}.'), 'See [-\\ref{tab:a}-]{+\\ref{tab:b}+}.');
    assert.equal(marked('$$v=1$$', '$$v=2$$'), '[-$$v=1$$-]{+$$v=2$$+}');
    assert.equal(marked('东门经过长堤到南站', '西门经过长堤到北站'), '[-东-]{+西+}门经过长堤到[-南-]{+北+}站');
    assert.equal(marked('not optimised for', 'not optimized for'), 'not optimi[-s-]{+z+}ed for');
    assert.equal(marked('from several providers', 'from many providers'), 'from [-several-]{+many+} providers');
    assert.equal(marked('the same inputs', 'the same inputs; with'), 'the same inputs{+; with+}');
}
