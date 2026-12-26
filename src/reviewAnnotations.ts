import type { DiffLineAnnotation, FileDiffMetadata, Hunk } from '@pierre/diffs';
import type { ReviewChangeBlock } from './reviewWebviewProtocol';

export type ReviewAnnotationSide = 'additions' | 'deletions';

export type ReviewAnnotationMetadata = {
    blockId: string;
    blockIndex: number;
    strategy: string;
};

export type ResolvedReviewAnnotation = {
    side: ReviewAnnotationSide;
    lineNumber: number;
    strategy: string;
};

export function toPositiveInt(value: unknown): number | undefined {
    const num = Number(value);
    if (!Number.isFinite(num)) {
        return undefined;
    }
    const int = Math.trunc(num);
    return int > 0 ? int : undefined;
}

function uniqueSortedPositiveNumbers(values: readonly unknown[] | undefined): number[] {
    if (!Array.isArray(values)) {
        return [];
    }
    const unique = new Set<number>();
    values.forEach(value => {
        const int = toPositiveInt(value);
        if (int !== undefined) {
            unique.add(int);
        }
    });
    return [...unique].sort((a, b) => a - b);
}

function clampLineNumber(lineNumber: unknown, totalLines: number): number {
    if (totalLines <= 0) {
        return 1;
    }
    const normalized = toPositiveInt(lineNumber) ?? 1;
    return Math.max(1, Math.min(normalized, totalLines));
}

function getSideLineCount(diffMeta: FileDiffMetadata, side: ReviewAnnotationSide): number {
    const lines = side === 'additions' ? diffMeta.newLines : diffMeta.oldLines;
    return Array.isArray(lines) ? lines.length : 0;
}

function getHunkSideRange(
    hunk: Hunk | undefined,
    side: ReviewAnnotationSide,
    sideLineCount: number
): { start: number; end: number } | undefined {
    if (!hunk || sideLineCount <= 0) {
        return undefined;
    }
    const start = toPositiveInt(side === 'additions' ? hunk.additionStart : hunk.deletionStart);
    const count = toPositiveInt(side === 'additions' ? hunk.additionCount : hunk.deletionCount);
    if (start === undefined || count === undefined) {
        return undefined;
    }
    const end = start + count - 1;
    if (end < 1 || start > sideLineCount) {
        return undefined;
    }
    return {
        start: clampLineNumber(start, sideLineCount),
        end: clampLineNumber(end, sideLineCount)
    };
}

function findHunkForBlock(
    block: ReviewChangeBlock,
    diffMeta: FileDiffMetadata,
    side: ReviewAnnotationSide
): Hunk | undefined {
    if (!Array.isArray(diffMeta.hunks) || diffMeta.hunks.length === 0) {
        return undefined;
    }

    const rangeStart = toPositiveInt(
        side === 'additions'
            ? block.startLine
            : (block.originalStartLine ?? block.originalEndLine)
    );
    const rangeEnd = toPositiveInt(
        side === 'additions'
            ? block.endLine
            : (block.originalEndLine ?? block.originalStartLine)
    ) ?? rangeStart;

    if (rangeStart === undefined || rangeEnd === undefined) {
        return undefined;
    }

    return diffMeta.hunks.find(hunk => {
        const start = toPositiveInt(side === 'additions' ? hunk.additionStart : hunk.deletionStart);
        const count = toPositiveInt(side === 'additions' ? hunk.additionCount : hunk.deletionCount);
        if (start === undefined || count === undefined) {
            return false;
        }
        const end = start + count - 1;
        return rangeStart <= end && rangeEnd >= start;
    });
}

export function resolveBlockAnnotation(block: ReviewChangeBlock): ResolvedReviewAnnotation {
    const side: ReviewAnnotationSide = block.type === 'deleted' ? 'deletions' : 'additions';
    const currentLineNumbers = uniqueSortedPositiveNumbers(block.currentLineNumbers);
    const originalLineNumbers = uniqueSortedPositiveNumbers(block.originalLineNumbers);

    if (side === 'additions') {
        if (currentLineNumbers.length > 0) {
            return {
                side,
                lineNumber: currentLineNumbers[currentLineNumbers.length - 1],
                strategy: 'block.currentLineNumbers.last'
            };
        }

        return {
            side,
            lineNumber: toPositiveInt(block.endLine) ?? toPositiveInt(block.startLine) ?? 1,
            strategy: 'block.endLine'
        };
    }

    if (originalLineNumbers.length > 0) {
        return {
            side,
            lineNumber: originalLineNumbers[originalLineNumbers.length - 1],
            strategy: 'block.originalLineNumbers.last'
        };
    }

    return {
        side,
        lineNumber: toPositiveInt(block.originalEndLine) ?? toPositiveInt(block.originalStartLine) ?? 1,
        strategy: 'block.originalEndLine'
    };
}

export function validateAnnotationTarget(
    annotation: ResolvedReviewAnnotation,
    block: ReviewChangeBlock,
    diffMeta: FileDiffMetadata
): ResolvedReviewAnnotation | undefined {
    const sideLineCount = getSideLineCount(diffMeta, annotation.side);
    if (sideLineCount <= 0) {
        return undefined;
    }

    const target = toPositiveInt(annotation.lineNumber);
    if (target !== undefined && target <= sideLineCount) {
        return {
            ...annotation,
            lineNumber: target,
            strategy: `${annotation.strategy} -> direct`
        };
    }

    const hunkRange = getHunkSideRange(
        findHunkForBlock(block, diffMeta, annotation.side),
        annotation.side,
        sideLineCount
    );
    if (hunkRange) {
        const base = target ?? hunkRange.end;
        return {
            ...annotation,
            lineNumber: Math.max(hunkRange.start, Math.min(base, hunkRange.end)),
            strategy: `${annotation.strategy} -> hunk-range`
        };
    }

    const candidates = annotation.side === 'additions'
        ? uniqueSortedPositiveNumbers(block.currentLineNumbers)
        : uniqueSortedPositiveNumbers(block.originalLineNumbers);
    const inRangeCandidates = candidates.filter(line => line >= 1 && line <= sideLineCount);
    if (inRangeCandidates.length > 0) {
        return {
            ...annotation,
            lineNumber: inRangeCandidates[inRangeCandidates.length - 1],
            strategy: `${annotation.strategy} -> block-candidate`
        };
    }

    return {
        ...annotation,
        lineNumber: clampLineNumber(target ?? 1, sideLineCount),
        strategy: `${annotation.strategy} -> global-clamp`
    };
}

export function getBlockAnnotations(
    changeBlocks: readonly ReviewChangeBlock[],
    diffMeta: FileDiffMetadata
): DiffLineAnnotation<ReviewAnnotationMetadata>[] {
    const annotations: DiffLineAnnotation<ReviewAnnotationMetadata>[] = [];
    const seenBlockIds = new Set<string>();

    changeBlocks.forEach(block => {
        if (seenBlockIds.has(block.blockId)) {
            return;
        }
        seenBlockIds.add(block.blockId);

        const resolved = resolveBlockAnnotation(block);
        const validated = validateAnnotationTarget(resolved, block, diffMeta);
        if (!validated) {
            return;
        }

        annotations.push({
            side: validated.side,
            lineNumber: validated.lineNumber,
            metadata: {
                blockId: block.blockId,
                blockIndex: block.blockIndex,
                strategy: validated.strategy
            }
        });
    });

    return annotations;
}
