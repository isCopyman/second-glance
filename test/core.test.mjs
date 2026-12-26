import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
// This process has no VS Code runtime or test doubles.
const core = require('../packages/core');
const file = path.resolve('a.txt');
assert.equal(core.getFileIdentityKey('sub/../a.txt'),
    core.getFileIdentityKey('a.txt'));
assert.equal(core.getFileIdentityKeys([file, file]).size, 1);
assert.equal(require('../out/fileIdentity.js').getFileIdentityKey, core.getFileIdentityKey);
console.log('PASS standalone core and extension use the same file identities');

const original = 'a\r\nold\r\nz';
const current = 'a\r\nnew\r\nz';
const { lineChanges } = core.buildDiffViewFromContents(original, current);
const [block] = core.groupChangeBlocks(file, lineChanges);
assert.equal(core.revertBlockText(current, original, block), original);
assert.equal(core.keepBlockText(original, current, block, lineChanges), current);
assert.equal(core.keepSelectionText(current, 'a\nselected\nz'), 'a\r\nselected\r\nz');
console.log('PASS standalone core reviews a block and a selection without changing line endings');

const save = core.buildActivityEntry(file, 'before', 'after', new Date(0), undefined, 'vscode');
const write = core.buildActivityEntry(file, 'after', 'outside', new Date(1));
assert.deepEqual([save.src, write.src], ['vscode', 'disk']);
assert.equal(core.replayActivity([save, write], ['outside']).complete, true);
assert.equal(core.replayActivity([save, write], ['unobserved']).complete, false);
console.log('PASS standalone history preserves save sources and stops at unobserved writes');

class MemoryReview extends core.ReviewSession {
    constructor() {
        super();
        this.fileSnapshots.set(file, original);
        this.baselineExistingFiles.add(file);
        this.updateTrackedDiff(file, current);
    }
    notifyChanges(event) { this.last = event; }
    flushPendingChangesForFile() {}
    schedulePersistState() {}
    rememberReconciliationPath() {}
    getDirtyOutOfSyncFiles() { return []; }
    getOpenDocumentVersion() {}
    replaceBlockIfCurrent(path, next, tracked) {
        assert.equal(path, file);
        assert.equal(tracked.currentContent, current);
        return next;
    }
}
const review = new MemoryReview();
assert.deepEqual(review.last.changedFiles, [file]);
assert.equal(await review.keepBlock(file, block.blockId), true);
assert.equal(review.getOriginalContent(file), current);
assert.deepEqual(review.last.removedFiles, [file]);
const rejection = new MemoryReview();
assert.equal(await rejection.revertBlock(file, block.blockId), true);
assert.equal(rejection.getOriginalContent(file), original);
assert.deepEqual(rejection.getTrackedChanges(), []);
console.log('PASS standalone review applies Keep and Reject and publishes changed paths');

for (const action of ['keepBlock', 'revertBlock', 'keepAllChangesInFile', 'revertFile']) {
    const session = new MemoryReview();
    const shown = session.getTrackedChange(file);
    session.flushPendingChangesForFile = () => session.updateTrackedDiff(file, current.replace('new', 'later'));
    const args = action.endsWith('Block') ? [file, block.blockId, shown] : [file, shown];
    assert.equal(await session[action](...args), false, action);
    assert.equal(session.getOriginalContent(file), original);
    assert.equal(session.getLastReviewDecision(), undefined);
}
console.log('PASS overview decisions refuse a different revision at the same lines after flush');

const { blockRows, PAGE_ROWS, successor } = require('../out/overviewModel.js');
const long = 'A day by the river. '.repeat(250);
const modified = { type: 'modified', lineNumber: 9, oldText: long + 'west', newText: long + 'east' };
const rows = blockRows({ changes: Array(20000).fill(modified) }, 0, core.diffInline);
assert.equal(rows.length, PAGE_ROWS);
assert.deepEqual(rows[0].parts.map(p => p.value), [long, 'west', 'east']);
assert.ok(rows[0].parts[1].removed && rows[0].parts[2].added);
const order = ['notes.tex', 'code.ts', 'draft.md'];
assert.deepEqual(successor(order, order, order[0], 1, 2), { path: order[0], index: 1 });
assert.deepEqual(successor(order, order, order[0], 1, 1), { path: order[1], index: 0 });
assert.deepEqual(successor(order, order.slice(0,2), order[2], 0, 0), { path: order[0], index: 0 });
console.log('PASS overview pages long files, highlights prose inline and crosses files without regrouping');

assert.equal(core.isLikelyBinary(Buffer.from('hello')), false);
assert.equal(core.isLikelyBinary(Uint8Array.of(0)), true);
assert.equal(core.readStoredBaseline, require('../out/pendingStore.js').readStoredBaseline);
console.log('PASS CLI uses the standalone session reader and file classifier');

const uri = { fsPath: file, scheme: 'file' };
const root = { uri: { fsPath: path.dirname(file), scheme: 'file' } };
let emit;
let disk = original;
const sources = [];
class NodeTracker extends core.ReviewTracker {
    recordingChanged() {}
    baselineChanged(state) { if (state === 'ready') this.ready(); }
    notifyChanges() {}
    disposeEvents() {}
    captureFailed(code, error) { throw error ?? new Error(code); }
}
const tracker = new NodeTracker({
    roots: [root],
    rootFor: () => root,
    file: fsPath => ({ fsPath, scheme: 'file' }),
    pattern: (_, pattern) => ({ pattern }),
    list: async () => [uri],
    stat: async () => ({ size: disk.length, mtime: 1 }),
    read: async () => Buffer.from(disk),
    setting: (key, fallback) => key === 'useGitIgnoreExcludes' ? false : fallback,
    explicitBoolean: () => undefined,
    exclusions: () => ({}),
    watch(_, listener) { emit = listener; return { dispose() { emit = undefined; } }; }
});
tracker.activity = { record(...args) { sources.push(args.at(-1)); }, async flush() {} };
const ready = new Promise(resolve => { tracker.ready = resolve; });
tracker.startRecording();
await ready;
assert.equal(tracker.getOriginalContent(file), original);
disk = current;
emit({ kind: 'saved', document: { uri, getText: () => disk } });
assert.equal(tracker.getTrackedChange(file).currentContent, current);
disk = 'another change';
emit({ kind: 'change', uri });
assert.equal((await tracker.getTrackedChangesAfterFlush())[0].currentContent, disk);
assert.deepEqual(sources, ['vscode', 'disk']);
await tracker.dispose();
assert.equal(emit, undefined);
console.log('PASS standalone workspace observes editor saves and external writes separately');
