import type { ChangeBlock, InlineDiffView, InlineLineType, LineChange } from './types';
import { diffReviewLines, MAX_LINE_EDITS } from './reviewLineDiff';
import { pairLinesBySimilarity } from './diffSimilarity';

interface PendingRemovedLine {
    text: string;
    normalized: string;
    originalLineNumber: number;
}

interface TextLineModel {
    lines: string[];
    hasFinalEol: boolean;
    dominantEol: '\n' | '\r\n' | '\r';
}

export function groupChangeBlocks(filePath: string, lineChanges: LineChange[]): ChangeBlock[] {
    // Keep original order from diff computation; sorting by line number can break EOF deletions.
    const changes = lineChanges
        .filter(c => c.type !== 'unchanged');

    if (changes.length === 0) {
        return [];
    }

    const shouldMerge = (prev: LineChange, next: LineChange): boolean => {
        const prevSegment = prev.segmentId;
        const nextSegment = next.segmentId;
        if (prevSegment !== undefined && nextSegment !== undefined) {
            return prevSegment === nextSegment;
        }
        if (prevSegment !== undefined || nextSegment !== undefined) {
            return false;
        }
        return next.lineNumber <= prev.lineNumber + 1;
    };

    const groupedChanges: LineChange[][] = [];
    let currentGroup: LineChange[] = [];
    for (const change of changes) {
        if (currentGroup.length === 0) {
            currentGroup = [change];
            continue;
        }

        const prev = currentGroup[currentGroup.length - 1];
        if (shouldMerge(prev, change)) {
            currentGroup.push(change);
        } else {
            groupedChanges.push(currentGroup);
            currentGroup = [change];
        }
    }

    if (currentGroup.length > 0) {
        groupedChanges.push(currentGroup);
    }

    const idCounter = new Map<string, number>();
    const blocks = groupedChanges.map((group, index) => {
        const startLine = group.reduce((min, change) => Math.min(min, change.lineNumber), Infinity);
        const endLine = group.reduce((max, change) => Math.max(max, change.lineNumber), 0);

        const hasAdded = group.some(change => change.type === 'added');
        const hasDeleted = group.some(change => change.type === 'deleted');
        const hasModified = group.some(change => change.type === 'modified');
        const type: 'added' | 'modified' | 'deleted' =
            hasModified || (hasAdded && hasDeleted)
                ? 'modified'
                : (hasDeleted ? 'deleted' : 'added');

        const originalLineNumbers = group
            .map(change => change.originalLineNumber)
            .filter((n): n is number => n !== undefined)
            .sort((a, b) => a - b);
        const originalStart = originalLineNumbers.length > 0 ? originalLineNumbers[0] : 0;
        const originalEnd = originalLineNumbers.length > 0 ? originalLineNumbers[originalLineNumbers.length - 1] : 0;
        const segmentIds = [...new Set(
            group
                .map(change => change.segmentId)
                .filter((segmentId): segmentId is number => segmentId !== undefined)
        )].sort((a, b) => a - b);
        const segmentKey = segmentIds.length > 0 ? segmentIds.join(',') : '0';
        const key = `${type}:${startLine}:${endLine}:${originalStart}:${originalEnd}:${segmentKey}`;
        const seen = idCounter.get(key) ?? 0;
        idCounter.set(key, seen + 1);

        return {
            startLine,
            endLine,
            type,
            changes: group,
            blockId: `${filePath}::${key}:${seen + 1}`,
            blockIndex: index
        };
    });
    return blocks;
}

/** Current text with one block restored to its baseline lines. */
export function revertBlockText(currentContent: string, originalContent: string, block: ChangeBlock): string {
    const currentModel = toTextLineModel(currentContent);
    const originalModel = toTextLineModel(originalContent);
    const startIdx = Math.max(0, block.startLine - 1);
    const end = block.type === 'deleted' ? startIdx : Math.max(startIdx, block.endLine);
    const restored = block.type === 'added' ? [] : getOrderedOriginalLines(block);
    const nextLines = currentModel.lines.slice(0, startIdx).concat(restored, currentModel.lines.slice(end));

    const nextHasFinalEol = blockTouchesEof(block, currentModel.lines.length, originalModel.lines.length)
        ? originalModel.hasFinalEol
        : currentModel.hasFinalEol;
    const nextEol = currentModel.lines.length === 0
        ? originalModel.dominantEol
        : currentModel.dominantEol;
    return serializeTextModel(
        { lines: nextLines, hasFinalEol: nextHasFinalEol, dominantEol: nextEol },
        nextEol
    );
}

export function buildDiffViewFromContents(
    originalContent: string,
    currentContent: string
): { lineChanges: LineChange[]; inlineView: InlineDiffView } {
    const originalModel = toTextLineModel(originalContent);
    const currentModel = toTextLineModel(currentContent);

    return buildDiffViewFromLines(
        originalModel.lines,
        currentModel.lines,
        originalModel.hasFinalEol,
        currentModel.hasFinalEol
    );
}

export function buildDiffViewFromLines(
    originalLines: string[],
    currentLines: string[],
    originalHasFinalEol: boolean,
    currentHasFinalEol: boolean,
    diffResult = diffReviewLines(originalLines, currentLines)
): { lineChanges: LineChange[]; inlineView: InlineDiffView } {
    const originalNormalized = originalLines.map(line => normalizeLineForMatch(line));
    const currentNormalized = currentLines.map(line => normalizeLineForMatch(line));

    const lineChanges: LineChange[] = [];
    const inlineLines: string[] = [];
    const inlineTypes: InlineLineType[] = [];

    let originalIndex = 0;
    let currentIndex = 0;
    let originalLineNumber = 1;
    let currentLineNumber = 1;
    let lastMatchedCurrentLine = 0;
    let nextSegmentId = 1;
    let activeSegmentId: number | undefined;

    const pendingRemoved: PendingRemovedLine[] = [];
    const beginSegment = (): number => {
        if (activeSegmentId === undefined) {
            activeSegmentId = nextSegmentId++;
        }
        return activeSegmentId;
    };
    const closeSegment = (): void => {
        activeSegmentId = undefined;
    };

    const flushPendingRemoved = () => {
        if (pendingRemoved.length === 0) {
            return;
        }

        const segmentId = beginSegment();
        const anchorLine = lastMatchedCurrentLine;
        pendingRemoved.forEach(removed => {
            lineChanges.push({
                lineNumber: currentLineNumber,
                type: 'deleted',
                originalLineNumber: removed.originalLineNumber,
                oldText: removed.text,
                anchorLineNumber: anchorLine,
                segmentId
            });
            inlineLines.push(removed.text);
            inlineTypes.push('deleted');
        });

        pendingRemoved.length = 0;
    };

    for (const change of diffResult) {
        const length = change.value.length;
        if (length === 0) {
            continue;
        }

        if (change.removed) {
            for (let i = 0; i < length; i++) {
                const oldLine = originalLines[originalIndex] ?? '';
                pendingRemoved.push({
                    text: oldLine,
                    normalized: originalNormalized[originalIndex] ?? normalizeLineForMatch(oldLine),
                    originalLineNumber
                });
                originalIndex++;
                originalLineNumber++;
            }
            continue;
        }

        if (change.added) {
            if (pendingRemoved.length + length > MAX_LINE_EDITS) {
                // A whole-file replacement has no reliable line pairs to refine.
                flushPendingRemoved();
            }
            const segmentId = beginSegment();
            const addedLines = currentLines.slice(currentIndex, currentIndex + length);
            const addedNormalized = currentNormalized.slice(currentIndex, currentIndex + length);
            const pairing = pairLinesBySimilarity(pendingRemoved, addedLines, addedNormalized);

            pairing.pairedByAdded.forEach((deletedIndex, addedIndex) => {
                const deleted = pendingRemoved[deletedIndex];
                const nextLine = addedLines[addedIndex] ?? '';
                lineChanges.push({
                    lineNumber: currentLineNumber + addedIndex,
                    type: 'modified',
                    originalLineNumber: deleted.originalLineNumber,
                    oldText: deleted.text,
                    newText: nextLine,
                    segmentId
                });
            });

            const canSuppressBlankDeletes =
                pendingRemoved.length > 0 &&
                pendingRemoved.every(removed => (removed.text ?? '').trim().length === 0) &&
                pendingRemoved.length === addedLines.length;

            pairing.unpairedDeleted.forEach(index => {
                const deleted = pendingRemoved[index];
                const isBlankDeleted = (deleted?.text ?? '').trim().length === 0;
                if (canSuppressBlankDeletes && isBlankDeleted) {
                    return;
                }

                lineChanges.push({
                    lineNumber: currentLineNumber,
                    type: 'deleted',
                    originalLineNumber: deleted.originalLineNumber,
                    oldText: deleted.text,
                    anchorLineNumber: lastMatchedCurrentLine,
                    segmentId
                });
            });

            pairing.unpairedAdded.forEach(index => {
                const addedLine = addedLines[index] ?? '';
                lineChanges.push({
                    lineNumber: currentLineNumber + index,
                    type: 'added',
                    newText: addedLine,
                    segmentId
                });
            });

            const inlineDeleted = canSuppressBlankDeletes
                ? pendingRemoved.filter(removed => (removed.text ?? '').trim().length !== 0)
                : pendingRemoved;

            inlineDeleted.forEach(removed => {
                inlineLines.push(removed.text);
                inlineTypes.push('deleted');
            });

            addedLines.forEach(line => {
                inlineLines.push(line ?? '');
                inlineTypes.push('added');
            });

            pendingRemoved.length = 0;
            currentIndex += length;
            currentLineNumber += length;
            continue;
        }

        flushPendingRemoved();
        closeSegment();

        for (let i = 0; i < length; i++) {
            const newLine = currentLines[currentIndex] ?? '';
            inlineLines.push(newLine);
            inlineTypes.push('unchanged');
            lineChanges.push({
                lineNumber: currentLineNumber,
                type: 'unchanged',
                originalLineNumber
            });
            originalIndex++;
            currentIndex++;
            originalLineNumber++;
            lastMatchedCurrentLine = currentLineNumber;
            currentLineNumber++;
        }
    }

    flushPendingRemoved();
    closeSegment();

    // Track metadata so final-EOL-only edits do not create phantom blocks.
    if (originalHasFinalEol !== currentHasFinalEol && lineChanges.every(change => change.type === 'unchanged')) {
        lineChanges.length = 0;
        inlineLines.length = 0;
        inlineTypes.length = 0;
        for (let i = 0; i < currentLines.length; i++) {
            inlineLines.push(currentLines[i] ?? '');
            inlineTypes.push('unchanged');
            lineChanges.push({
                lineNumber: i + 1,
                type: 'unchanged',
                originalLineNumber: i + 1
            });
        }
    }

    return {
        lineChanges,
        inlineView: {
            content: inlineLines.join('\n'),
            lineTypes: inlineTypes
        }
    };
}

function detectDominantEol(content: string): '\n' | '\r\n' | '\r' {
    const matches = content.match(/\r\n|\r|\n/g);
    if (!matches || matches.length === 0) {
        return '\n';
    }

    let lf = 0;
    let crlf = 0;
    let cr = 0;
    for (const token of matches) {
        if (token === '\r\n') {
            crlf++;
        } else if (token === '\r') {
            cr++;
        } else {
            lf++;
        }
    }

    if (crlf >= lf && crlf >= cr) {
        return '\r\n';
    }
    if (lf >= cr) {
        return '\n';
    }
    return '\r';
}

function normalizeEol(content: string): string {
    return content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function toTextLineModel(content: string): TextLineModel {
    const dominantEol = detectDominantEol(content);
    const normalized = normalizeEol(content);
    if (normalized.length === 0) {
        return { lines: [], hasFinalEol: false, dominantEol };
    }

    // Lines as the editor shows them: a final newline ends in one more, empty line. Removing or
    // adding that newline is then a visible one-line change instead of an invisible one.
    return { lines: normalized.split('\n'), hasFinalEol: false, dominantEol };
}

export function hasSameLogicalLines(left: string, right: string): boolean {
    const leftLines = toTextLineModel(left).lines;
    const rightLines = toTextLineModel(right).lines;
    return leftLines.length === rightLines.length &&
        leftLines.every((line, index) => line === rightLines[index]);
}

function serializeTextModel(model: TextLineModel, preferredEol?: '\n' | '\r\n' | '\r'): string {
    const eol = preferredEol ?? model.dominantEol;
    let value = model.lines.join(eol);
    if (model.hasFinalEol) {
        value += eol;
    }
    return value;
}

function getOrderedOriginalLines(block: ChangeBlock): string[] {
    const byOriginalLine = new Map<number, string>();
    for (const change of block.changes) {
        if (change.originalLineNumber === undefined || change.oldText === undefined) {
            continue;
        }
        if (!byOriginalLine.has(change.originalLineNumber)) {
            byOriginalLine.set(change.originalLineNumber, change.oldText);
        }
    }

    if (byOriginalLine.size > 0) {
        return [...byOriginalLine.entries()]
            .sort((a, b) => a[0] - b[0])
            .map((entry) => entry[1]);
    }

    const fallback: string[] = [];
    for (const change of block.changes) {
        if (change.oldText !== undefined) {
            fallback.push(change.oldText);
        }
    }
    return fallback;
}

function getOriginalInsertionIndex(lineChanges: LineChange[], block: ChangeBlock, originalLineCount: number): number {
    let preceding: LineChange | undefined;
    let following: LineChange | undefined;

    for (const change of lineChanges) {
        if (change.type !== 'unchanged' || change.originalLineNumber === undefined) {
            continue;
        }

        if (
            change.lineNumber < block.startLine &&
            (!preceding || change.lineNumber > preceding.lineNumber)
        ) {
            preceding = change;
        } else if (
            change.lineNumber > block.endLine &&
            (!following || change.lineNumber < following.lineNumber)
        ) {
            following = change;
        }
    }

    if (preceding?.originalLineNumber !== undefined) {
        return Math.min(originalLineCount, preceding.originalLineNumber);
    }
    if (following?.originalLineNumber !== undefined) {
        return Math.max(0, Math.min(originalLineCount, following.originalLineNumber - 1));
    }
    return 0;
}

function blockTouchesEof(
    block: ChangeBlock,
    currentLineCount: number,
    originalLineCount: number
): boolean {
    const touchesCurrent = currentLineCount === 0 || block.endLine >= currentLineCount;
    const maxOriginal = block.changes
        .map(change => change.originalLineNumber ?? 0)
        .reduce((max, value) => Math.max(max, value), 0);
    const touchesOriginal = maxOriginal > 0 && maxOriginal >= originalLineCount;
    return touchesCurrent || touchesOriginal;
}

function normalizeLineForMatch(input: string | undefined): string {
    let value = (input ?? '').trim();

    value = value.replace(/^\/\/\s?/, '');
    value = value.replace(/^#\s?/, '');
    value = value.replace(/^--\s?/, '');
    value = value.replace(/^\/\*\s?/, '');
    value = value.replace(/\*\/\s?$/, '');
    value = value.replace(/\s+/g, ' ');

    return value.trim();
}

export function keepSelectionText(currentContent: string, newBaseline: string): string {
    const { dominantEol } = toTextLineModel(currentContent);
    return serializeTextModel(toTextLineModel(newBaseline), dominantEol);
}

export function keepBlockText(
    originalContent: string, currentText: string, block: ChangeBlock, lineChanges: LineChange[]
): string {
    const originalModel = toTextLineModel(originalContent);
    const currentModel = toTextLineModel(currentText);
    let originalLines = originalModel.lines;
    const currentLines = currentModel.lines;

    // Get current file's lines for this block (what we want to keep)
    const currentBlockLines = currentLines.slice(block.startLine - 1, block.endLine);

    // Find original line numbers affected by this block
    const originalLineNumbers = block.changes
        .map(c => c.originalLineNumber)
        .filter((n): n is number => n !== undefined);

    if (block.type === 'deleted') {
        const deleted = new Set(originalLineNumbers);
        originalLines = originalLines.filter((_, i) => !deleted.has(i + 1));
    } else if (originalLineNumbers.length > 0) {
        // Modified or mixed block: replace original lines with current block lines
        const minOrig = originalLineNumbers.reduce((a, b) => Math.min(a, b));
        const maxOrig = originalLineNumbers.reduce((a, b) => Math.max(a, b));
        originalLines = originalLines.slice(0, minOrig - 1).concat(currentBlockLines, originalLines.slice(maxOrig));
    } else {
        // Pure addition (no original lines): insert at block position
        const insertIdx = getOriginalInsertionIndex(lineChanges, block, originalLines.length);
        originalLines = originalLines.slice(0, insertIdx).concat(currentBlockLines, originalLines.slice(insertIdx));
    }

    // Update snapshot using current editor newline style while keeping logical accepted content.
    const keepHasFinalEol = blockTouchesEof(block, currentModel.lines.length, originalModel.lines.length)
        ? currentModel.hasFinalEol
        : originalModel.hasFinalEol;
    return serializeTextModel(
        {
            lines: originalLines,
            hasFinalEol: keepHasFinalEol,
            dominantEol: currentModel.dominantEol
        },
        currentModel.dominantEol
    );
}
