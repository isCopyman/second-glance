import assert from 'node:assert/strict';
import {
    formatDiffStats,
    getChangeBlockStats,
    getDiffStats,
    selectAdjacentFileDiff,
    sortFileDiffs,
    sumDiffStats
} from '../out/diffTreeModel.js';

function file(fileName, timestamp, changes, filePath = `/workspace/${fileName}`) {
    return {
        fileName,
        filePath,
        timestamp: new Date(timestamp),
        changes,
        originalContent: '',
        currentContent: '',
        isDeleted: false
    };
}

const older = file('alpha.ts', '2026-08-07T10:00:00Z', [
    { added: true, count: 3 },
    { removed: true, count: 2 }
]);
const newer = file('zeta.ts', '2026-08-07T11:00:00Z', [
    { added: true, count: 4 }
]);
const tied = file('beta.ts', '2026-08-07T11:00:00Z', [
    { removed: true, count: 1 }
]);

assert.deepEqual(getDiffStats(older), { added: 3, deleted: 2 });
assert.deepEqual(sumDiffStats([older, newer, tied]), { added: 7, deleted: 3 });
assert.equal(formatDiffStats({ added: 7, deleted: 3 }), '+7 -3');
assert.equal(formatDiffStats({ added: 0, deleted: 0 }), '');
assert.deepEqual(getChangeBlockStats({
    changes: [
        { type: 'added' },
        { type: 'modified' },
        { type: 'deleted' },
        { type: 'unchanged' }
    ]
}), { added: 2, deleted: 2 });
assert.deepEqual(sortFileDiffs([older, tied, newer], 'time').map(item => item.fileName), [
    'beta.ts',
    'zeta.ts',
    'alpha.ts'
]);
assert.deepEqual(sortFileDiffs([older, tied, newer], 'name').map(item => item.fileName), [
    'alpha.ts',
    'beta.ts',
    'zeta.ts'
]);

const navigationOrder = sortFileDiffs([older, tied, newer], 'name');
assert.equal(selectAdjacentFileDiff(navigationOrder, undefined, 'next')?.fileName, 'alpha.ts');
assert.equal(selectAdjacentFileDiff(navigationOrder, undefined, 'previous')?.fileName, 'zeta.ts');
assert.equal(selectAdjacentFileDiff(navigationOrder, older.filePath, 'next')?.fileName, 'beta.ts');
assert.equal(selectAdjacentFileDiff(navigationOrder, older.filePath, 'previous')?.fileName, 'zeta.ts');
assert.equal(selectAdjacentFileDiff(navigationOrder, newer.filePath, 'next')?.fileName, 'alpha.ts');
assert.equal(selectAdjacentFileDiff([], older.filePath, 'next'), undefined);
console.log('PASS diff tree statistics and ordering');
