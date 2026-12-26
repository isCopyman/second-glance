import * as Diff from 'diff';

// Bound Myers' search by edit distance. Large sparse edits still get precise hunks.
export const MAX_LINE_EDITS = 1000;

export function diffReviewLines(before: readonly string[], after: readonly string[]): Diff.ArrayChange<string>[] {
    const oldLines = before as string[];
    const newLines = after as string[];
    return Diff.diffArrays(oldLines, newLines, { maxEditLength: MAX_LINE_EDITS }) ?? [
        { value: oldLines, count: oldLines.length, added: false, removed: true },
        { value: newLines, count: newLines.length, added: true, removed: false }
    ].filter(part => part.count > 0);
}

/** Preserve FileDiff.changes for API consumers without diffing the file again. */
export function asTextChanges(parts: Diff.ArrayChange<string>[]): Diff.Change[] {
    return parts.map((part, i) => {
        // A separator normally belongs to the preceding line. A pure insertion or deletion
        // at EOF owns its leading separator, since the unchanged side has none there.
        const previous = parts[i - 1];
        const next = parts[i + 1];
        let value = part.value.join('\n');
        if (!next && previous && !previous.added && !previous.removed) {
            value = '\n' + value;
        } else if (next) {
            const endsOld = part.removed && next.added && !parts[i + 2];
            const endsCommon = !part.added && !part.removed && !parts[i + 2];
            if (!endsOld && !endsCommon) {
                value += '\n';
            }
        }
        return { ...part, value };
    });
}
