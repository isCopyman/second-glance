import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseDiffFromFile } from '@pierre/diffs';

const require = createRequire(import.meta.url);
const {
    resolveBlockAnnotation,
    validateAnnotationTarget
} = require('../out/reviewAnnotations.js');

function toLogicalDiffContent(content) {
    const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (normalized.length === 0) {
        return '';
    }

    const hasFinalEol = normalized.endsWith('\n');
    const split = normalized.split('\n');
    const lines = hasFinalEol ? split.slice(0, -1) : split;
    return lines.join('\n');
}

function resolveAndValidate(block, oldContents, newContents) {
    const diffMeta = parseDiffFromFile(
        { name: 'sample.txt', contents: oldContents },
        { name: 'sample.txt', contents: newContents }
    );
    const resolved = resolveBlockAnnotation(block);
    return validateAnnotationTarget(resolved, block, diffMeta);
}

function resolveAndValidateLogical(block, oldContents, newContents) {
    const diffMeta = parseDiffFromFile(
        { name: 'sample.txt', contents: toLogicalDiffContent(oldContents) },
        { name: 'sample.txt', contents: toLogicalDiffContent(newContents) }
    );
    const resolved = resolveBlockAnnotation(block);
    return validateAnnotationTarget(resolved, block, diffMeta);
}

function runCase(name, fn) {
    try {
        fn();
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        console.error(error);
        process.exitCode = 1;
    }
}

runCase('middle blank-line insertion anchors exact added line', () => {
    const oldContents = 'use std::io;\n\nfn main() {}\n';
    const newContents = 'use std::io;\n\n\nfn main() {}\n';
    const block = {
        blockId: 'b1',
        blockIndex: 0,
        type: 'added',
        startLine: 3,
        endLine: 3,
        originalStartLine: 0,
        originalEndLine: 0,
        currentLineNumbers: [3],
        originalLineNumbers: []
    };

    const annotation = resolveAndValidate(block, oldContents, newContents);
    assert.equal(annotation?.side, 'additions');
    assert.equal(annotation?.lineNumber, 3);
});

runCase('tail blank-line insertion remains visible and anchors EOF added line', () => {
    const oldContents = 'a\nb\n';
    const newContents = 'a\nb\n\n';
    const block = {
        blockId: 'b2',
        blockIndex: 0,
        type: 'added',
        startLine: 3,
        endLine: 3,
        originalStartLine: 0,
        originalEndLine: 0,
        currentLineNumbers: [3],
        originalLineNumbers: []
    };

    const annotation = resolveAndValidate(block, oldContents, newContents);
    assert.equal(annotation?.side, 'additions');
    assert.equal(annotation?.lineNumber, 3);
});

runCase('modified line anchors on additions side', () => {
    const oldContents = 'a\nold\nb\n';
    const newContents = 'a\nnew\nb\n';
    const block = {
        blockId: 'b3',
        blockIndex: 0,
        type: 'modified',
        startLine: 2,
        endLine: 2,
        originalStartLine: 2,
        originalEndLine: 2,
        currentLineNumbers: [2],
        originalLineNumbers: [2]
    };

    const annotation = resolveAndValidate(block, oldContents, newContents);
    assert.equal(annotation?.side, 'additions');
    assert.equal(annotation?.lineNumber, 2);
});

runCase('deleted line anchors on deletions side original line', () => {
    const oldContents = 'a\nremoved\nb\n';
    const newContents = 'a\nb\n';
    const block = {
        blockId: 'b4',
        blockIndex: 0,
        type: 'deleted',
        startLine: 2,
        endLine: 2,
        originalStartLine: 2,
        originalEndLine: 2,
        currentLineNumbers: [2],
        originalLineNumbers: [2]
    };

    const annotation = resolveAndValidate(block, oldContents, newContents);
    assert.equal(annotation?.side, 'deletions');
    assert.equal(annotation?.lineNumber, 2);
});

runCase('CRLF tail blank-line insertion keeps stable anchor', () => {
    const oldContents = 'a\r\nb\r\n';
    const newContents = 'a\r\nb\r\n\r\n';
    const block = {
        blockId: 'b5',
        blockIndex: 0,
        type: 'added',
        startLine: 3,
        endLine: 3,
        originalStartLine: 0,
        originalEndLine: 0,
        currentLineNumbers: [3],
        originalLineNumbers: []
    };

    const annotation = resolveAndValidate(block, oldContents, newContents);
    assert.equal(annotation?.side, 'additions');
    assert.equal(annotation?.lineNumber, 3);
});

runCase('out-of-range line falls back deterministically', () => {
    const oldContents = 'a\nb\n';
    const newContents = 'a\nb\n\n';
    const block = {
        blockId: 'b6',
        blockIndex: 0,
        type: 'added',
        startLine: 999,
        endLine: 999,
        originalStartLine: 0,
        originalEndLine: 0,
        currentLineNumbers: [999],
        originalLineNumbers: []
    };

    const annotation1 = resolveAndValidate(block, oldContents, newContents);
    const annotation2 = resolveAndValidate(block, oldContents, newContents);

    assert.equal(annotation1?.side, 'additions');
    assert.equal(annotation1?.lineNumber, 3);
    assert.deepEqual(annotation1, annotation2);
});

runCase('final-EOL-only change has no logical webview hunks', () => {
    const oldContents = 'if __name__ == "__main__":\n    pass';
    const newContents = 'if __name__ == "__main__":\n    pass\n';

    const diffMeta = parseDiffFromFile(
        { name: 'sample.txt', contents: toLogicalDiffContent(oldContents) },
        { name: 'sample.txt', contents: toLogicalDiffContent(newContents) }
    );

    assert.equal((diffMeta.hunks ?? []).length, 0);
});

runCase('real content change with final-EOL toggle keeps stable logical block anchor', () => {
    const oldContents = 'a\nold\nb';
    const newContents = 'a\nnew\nb\n';
    const block = {
        blockId: 'b7',
        blockIndex: 0,
        type: 'modified',
        startLine: 2,
        endLine: 2,
        originalStartLine: 2,
        originalEndLine: 2,
        currentLineNumbers: [2],
        originalLineNumbers: [2]
    };

    const diffMeta = parseDiffFromFile(
        { name: 'sample.txt', contents: toLogicalDiffContent(oldContents) },
        { name: 'sample.txt', contents: toLogicalDiffContent(newContents) }
    );
    assert.equal((diffMeta.hunks ?? []).length, 1);

    const annotation = resolveAndValidateLogical(block, oldContents, newContents);
    assert.equal(annotation?.side, 'additions');
    assert.equal(annotation?.lineNumber, 2);
});
