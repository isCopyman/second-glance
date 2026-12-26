export interface SimilarityLine {
    text: string;
    normalized: string;
}

export interface SimilarityPairing {
    pairedByAdded: Map<number, number>;
    unpairedDeleted: number[];
    unpairedAdded: number[];
}

export function calculateSetSimilarity(
    first: string | undefined,
    second: string | undefined
): number {
    const firstTokens = tokenizeForSimilarity(first);
    const secondTokens = tokenizeForSimilarity(second);

    if (firstTokens.length === 0 && secondTokens.length === 0) {
        return 1;
    }

    const firstCounts = countTokens(firstTokens);
    const secondCounts = countTokens(secondTokens);
    let overlapCount = 0;
    for (const [token, firstCount] of firstCounts.entries()) {
        overlapCount += Math.min(firstCount, secondCounts.get(token) ?? 0);
    }

    const totalCount = firstTokens.length + secondTokens.length;
    return totalCount > 0 ? (2 * overlapCount) / totalCount : 0;
}

export function pairLinesBySimilarity(
    deletedLines: SimilarityLine[],
    addedLines: string[],
    addedNormalized: string[]
): SimilarityPairing {
    const pairedByAdded = new Map<number, number>();
    const moreAdded = addedLines.length > deletedLines.length;
    const pairs = Math.min(deletedLines.length, addedLines.length);
    let extra = Math.abs(deletedLines.length - addedLines.length);
    let next = 0;
    // Look ahead on the longer side only. Keep enough lines for the remaining pairs and
    // prefer the positional match on ties or when no nearby line resembles this one.
    for (let i = 0; i < pairs; i++) {
        let best = next;
        let bestSimilarity = 0;
        for (let j = next; extra > 0 && j <= next + Math.min(extra, 5); j++) {
            const addedIndex = moreAdded ? j : i;
            const similarity = calculatePairSimilarity(
                deletedLines[moreAdded ? i : j],
                addedLines[addedIndex],
                addedNormalized[addedIndex]
            );
            if (similarity >= 0.3 && similarity > bestSimilarity) {
                bestSimilarity = similarity;
                best = j;
            }
        }
        pairedByAdded.set(moreAdded ? best : i, moreAdded ? i : best);
        extra -= best - next;
        next = best + 1;
    }

    const usedDeleted = new Set(pairedByAdded.values());
    return {
        pairedByAdded,
        unpairedDeleted: deletedLines
            .map((_, index) => index)
            .filter(index => !usedDeleted.has(index)),
        unpairedAdded: addedLines
            .map((_, index) => index)
            .filter(index => !pairedByAdded.has(index))
    };
}

function calculatePairSimilarity(
    deleted: SimilarityLine,
    addedLine: string,
    addedNormalized: string
): number {
    if (deleted.normalized.length > 0 && deleted.normalized === addedNormalized) {
        return 1;
    }

    return Math.max(
        calculateSetSimilarity(deleted.text, addedLine),
        calculateSetSimilarity(deleted.normalized, addedNormalized)
    );
}

function tokenizeForSimilarity(input: string | undefined): string[] {
    const normalized = (input ?? '').trim().replace(/\s+/g, ' ');
    if (!normalized) {
        return [];
    }

    const tokens = normalized.match(/[A-Za-z0-9_]+/g);
    if (tokens && tokens.length > 0) {
        return tokens;
    }

    return [...normalized.replace(/\s+/g, '')];
}

function countTokens(tokens: string[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const token of tokens) {
        counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    return counts;
}
