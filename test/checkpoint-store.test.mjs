import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ShadowGitCheckpointStore } from '../out/checkpoints/shadowGitCheckpointStore.js';

const execFileAsync = promisify(execFile);
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'second-glance-checkpoint-'));

try {
  const workspaceRoot = path.join(temporaryRoot, 'workspace');
  const storageRoot = path.join(temporaryRoot, 'extension-storage');
  await mkdir(workspaceRoot, { recursive: true });
  await Promise.all([
    writeFile(path.join(workspaceRoot, '.gitignore'), 'ignored.txt\n', 'utf8'),
    writeFile(path.join(workspaceRoot, 'article.md'), 'baseline\n', 'utf8'),
    writeFile(path.join(workspaceRoot, 'obsolete.md'), 'remove later\n', 'utf8'),
    writeFile(path.join(workspaceRoot, 'ignored.txt'), 'private\n', 'utf8')
  ]);
  await git(workspaceRoot, ['init']);
  await git(workspaceRoot, ['add', '.']);
  await git(workspaceRoot, [
    '-c', 'user.name=Checkpoint Test',
    '-c', 'user.email=checkpoint@example.invalid',
    'commit', '-m', 'fixture'
  ]);

  const store = new ShadowGitCheckpointStore(storageRoot, workspaceRoot);
  assert.equal(await store.isGitAvailable(), true);
  const first = await store.capture('Before edits');
  assert.equal(first.integrity, 'verified');
  assert.equal(first.fileCount, 3);
  assert.equal((await store.readCheckpointFile(first.id, 'article.md')).toString('utf8'), 'baseline\n');

  await Promise.all([
    writeFile(path.join(workspaceRoot, 'article.md'), 'revised\nsecond line\n', 'utf8'),
    rm(path.join(workspaceRoot, 'obsolete.md')),
    writeFile(path.join(workspaceRoot, 'created.md'), 'new\n', 'utf8'),
    writeFile(path.join(workspaceRoot, 'ignored.txt'), 'changed private\n', 'utf8')
  ]);
  const projectStatusBeforeCompare = await git(workspaceRoot, ['status', '--porcelain=v1']);
  const changes = await store.compareToCurrent(first.id);
  assert.deepEqual(
    changes.map(change => [change.path, change.status]),
    [
      ['article.md', 'modified'],
      ['created.md', 'added'],
      ['obsolete.md', 'deleted']
    ]
  );
  assert.equal(changes.some(change => change.path === 'ignored.txt'), false);
  assert.equal(await git(workspaceRoot, ['status', '--porcelain=v1']), projectStatusBeforeCompare);

  const second = await store.capture('After edits');
  assert.equal(second.fileCount, 3);
  assert.notEqual(second.tree, first.tree);
  const checkpointIndexPath = path.join(storageRoot, 'checkpoints.json');
  const indexAfterSecondCapture = await readFile(checkpointIndexPath, 'utf8');
  const restoredStore = new ShadowGitCheckpointStore(storageRoot, workspaceRoot);
  assert.deepEqual((await restoredStore.list()).map(record => record.label), ['After edits', 'Before edits']);
  assert.deepEqual(await restoredStore.compareToCurrent(second.id), []);
  assert.equal(await git(workspaceRoot, ['status', '--porcelain=v1']), projectStatusBeforeCompare);

  const [concurrentA, concurrentB] = await Promise.all([
    store.capture('Concurrent A'),
    store.capture('Concurrent B')
  ]);
  assert.notEqual(concurrentA.commit, concurrentB.commit);
  assert.deepEqual(
    (await store.list()).map(record => record.label),
    ['Concurrent B', 'Concurrent A', 'After edits', 'Before edits']
  );
  assert.equal(
    (await shadowGit(storageRoot, ['rev-list', 'refs/difftrackerplus/checkpoints/head']))
      .trim().split('\n').filter(Boolean).length,
    4
  );

  await writeFile(checkpointIndexPath, indexAfterSecondCapture, 'utf8');
  const staleIndexStore = new ShadowGitCheckpointStore(storageRoot, workspaceRoot);
  assert.deepEqual(
    (await staleIndexStore.list()).map(record => record.label),
    ['Concurrent B', 'Concurrent A', 'After edits', 'Before edits']
  );

  await writeFile(checkpointIndexPath, '{not valid json', 'utf8');
  const recoveredStore = new ShadowGitCheckpointStore(storageRoot, workspaceRoot);
  const recoveredRecords = await recoveredStore.list();
  assert.deepEqual(
    recoveredRecords.map(record => record.label),
    ['Concurrent B', 'Concurrent A', 'After edits', 'Before edits']
  );
  assert.equal(
    (await recoveredStore.readCheckpointFile(recoveredRecords.at(-1).id, 'article.md')).toString('utf8'),
    'baseline\n'
  );
  assert.equal(JSON.parse(await readFile(checkpointIndexPath, 'utf8')).checkpoints.length, 4);

  const writerOne = new ShadowGitCheckpointStore(storageRoot, workspaceRoot);
  const writerTwo = new ShadowGitCheckpointStore(storageRoot, workspaceRoot);
  let barrierArrivals = 0;
  let releaseBarrier;
  const barrier = new Promise(resolve => { releaseBarrier = resolve; });
  for (const writer of [writerOne, writerTwo]) {
    const captureStableCurrentTree = writer.captureStableCurrentTree.bind(writer);
    writer.captureStableCurrentTree = async () => {
      barrierArrivals += 1;
      if (barrierArrivals === 2) releaseBarrier();
      await barrier;
      return captureStableCurrentTree();
    };
  }
  const competingResults = await Promise.allSettled([
    writerOne.capture('Window A'),
    writerTwo.capture('Window B')
  ]);
  assert.equal(competingResults.filter(result => result.status === 'fulfilled').length, 1);
  const rejectedWriter = competingResults.find(result => result.status === 'rejected');
  assert.match(rejectedWriter.reason.message, /Another checkpoint writer advanced/);
  const afterCompetingWriters = await new ShadowGitCheckpointStore(storageRoot, workspaceRoot).list();
  assert.equal(afterCompetingWriters.length, 5);
  assert.ok(['Window A', 'Window B'].includes(afterCompetingWriters[0].label));
  assert.equal(
    (await shadowGit(storageRoot, ['rev-list', 'refs/difftrackerplus/checkpoints/head']))
      .trim().split('\n').filter(Boolean).length,
    5
  );

  console.log('PASS independent Shadow Git checkpoint capture compare concurrency and metadata recovery');
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}

async function git(cwd, args) {
  const result = await execFileAsync('git', args, { cwd, windowsHide: true, encoding: 'utf8' });
  return result.stdout;
}

async function shadowGit(storageRoot, args) {
  const result = await execFileAsync(
    'git',
    [`--git-dir=${path.join(storageRoot, 'objects.git')}`, ...args],
    { windowsHide: true, encoding: 'utf8' }
  );
  return result.stdout;
}
