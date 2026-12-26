import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { rootsOverlap, findOverlappingRoots, TrackedRootsRegistry, OVERLAP_HEARTBEAT_MS } = require('../out/workspaceOverlap.js');

// Parent and child folders overlap in both directions; siblings and name prefixes do not.
assert.equal(rootsOverlap('/work/repo', '/work/repo/packages/app', false), true);
assert.equal(rootsOverlap('/work/repo/packages/app', '/work/repo', false), true);
assert.equal(rootsOverlap('/work/repo', '/work/repo/', false), true);
assert.equal(rootsOverlap('/work/repo', '/work/repo-old', false), false);
assert.equal(rootsOverlap('/work/a', '/work/b', false), false);
const drive = 'X:';
assert.equal(rootsOverlap(`${drive}\\Work\\Repo`, `${drive.toLowerCase()}/work/repo/src`, true), true);
assert.equal(rootsOverlap('/work/Repo', '/work/repo/src', false), false);

// Only other, live windows count.
const now = 1_000_000;
const entries = [
    { pid: 1, roots: ['/work/repo/src'], heartbeat: now },
    { pid: 2, roots: ['/work/repo'], heartbeat: now },
    { pid: 3, roots: ['/work/repo'], heartbeat: now - 10 * OVERLAP_HEARTBEAT_MS },
    { pid: 4, roots: ['/elsewhere'], heartbeat: now }
];
assert.deepEqual(findOverlappingRoots(['/work/repo/src'], 1, entries, now, false), ['/work/repo']);

// The registry finds a parent window, ignores its own file, and removes stale ones.
const directory = await mkdtemp(path.join(os.tmpdir(), 'second-glance-overlap-'));
try {
    let clock = now;
    const parent = new TrackedRootsRegistry(directory, 10, () => clock);
    const child = new TrackedRootsRegistry(directory, 20, () => clock);
    assert.deepEqual(await parent.heartbeat([path.join(directory, 'repo')]), []);
    assert.deepEqual(await child.heartbeat([path.join(directory, 'repo', 'src')]), [path.join(directory, 'repo')]);
    assert.deepEqual(await parent.heartbeat([path.join(directory, 'repo')]), [path.join(directory, 'repo', 'src')]);

    await writeFile(path.join(directory, 'broken.json'), '{', 'utf8');
    await child.withdraw();
    assert.deepEqual(await parent.heartbeat([path.join(directory, 'repo')]), []);

    await child.heartbeat([path.join(directory, 'repo', 'src')]);
    clock += 10 * OVERLAP_HEARTBEAT_MS;
    assert.deepEqual(await parent.heartbeat([path.join(directory, 'repo')]), []);
    assert.deepEqual((await readdir(directory)).sort(), ['10.json', 'broken.json']);
} finally {
    await rm(directory, { recursive: true, force: true });
}

console.log('PASS workspace overlap detection');
