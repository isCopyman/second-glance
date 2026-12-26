import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { migrateLegacyStorage, migrateComments } = require('../out/storageMigration.js');
const root = await mkdtemp(path.join(os.tmpdir(), 'second-glance-migration-'));
const newer = 'highbro.second-glance';
const previous = 'highbro.difftrackerplus';
const workspace = path.join(root, 'workspaceStorage', 'window');
const global = path.join(root, 'globalStorage');
const target = { fsPath: path.join(workspace, newer) };
const source = path.join(workspace, previous);
const thread = path.join('.difftracker', 'comments', 'thread.json');

async function put(file, content) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
}

async function digest(file) {
    const hash = createHash('sha256');
    for await (const part of createReadStream(file)) hash.update(part);
    return hash.digest('hex');
}

try {
    await put(path.join(workspace, 'virtushda.diff-tracker', 'session-state.json'), 'earlier');
    await put(path.join(source, 'session-state.json'), 'latest');
    await put(path.join(source, 'activity', 'journal.jsonl'), 'history');
    const ref = 'checkpoints/sample/refs/difftrackerplus/checkpoints/head';
    await put(path.join(global, previous, ref), 'snapshot');
    await put(path.join(root, thread), 'comment');
    const objects = Array.from({ length: 10 }, (_, i) => 'baseline-objects/' + i);
    const block = Buffer.alloc(8 * 1024 * 1024);
    for (const [i, file] of objects.entries()) await put(path.join(source, file), block.fill(i));
    // Exit the child halfway through the real directory copy, without running finally.
    const child = spawnSync(process.execPath, ['-e', `
        const fs = require('node:fs/promises');
        const copy = fs.cp;
        let count = 0;
        fs.cp = (from, to, options) => copy(from, to, { ...options, filter(file) {
            if (/baseline-objects.[0-9]$/.test(file) && ++count === 6) process.exit(86);
            return true;
        } });
        require('./out/storageMigration.js').migrateLegacyStorage([{ fsPath: process.argv[1] }]);
    `, target.fsPath], { encoding: 'utf8' });
    assert.equal(child.status, 86, child.stderr);
    await assert.rejects(readdir(target.fsPath), { code: 'ENOENT' });
    const [partial] = (await readdir(workspace)).filter(name => name.startsWith(newer + '.staging-'));
    assert.ok(partial);
    const active = target.fsPath + '.staging-' + process.pid + '-abcdef';
    await put(path.join(active, 'session-state.json'), 'in progress');
    await put(path.join(target.fsPath + '.staging-ABC123', 'session-state.json'), 'old partial');
    await put(path.join(target.fsPath + '.staging-not-ours', 'notes'), 'leave alone');
    const destinations = [target, { fsPath: path.join(global, newer) }];
    assert.deepEqual(await migrateLegacyStorage(destinations), destinations);
    await assert.rejects(readdir(path.join(workspace, partial)), { code: 'ENOENT' });
    await assert.rejects(readdir(target.fsPath + '.staging-ABC123'), { code: 'ENOENT' });
    assert.deepEqual(await readdir(active), ['session-state.json']);
    assert.deepEqual(await readdir(target.fsPath + '.staging-not-ours'), ['notes']);
    await migrateComments(root);
    for (const file of [...objects, 'session-state.json', 'activity/journal.jsonl']) {
        assert.equal(await digest(path.join(target.fsPath, file)), await digest(path.join(source, file)));
    }
    assert.equal(await readFile(path.join(target.fsPath, 'session-state.json'), 'utf8'), 'latest');
    assert.equal(await readFile(path.join(global, newer, ref), 'utf8'), 'snapshot');
    const moved = path.join(root, '.second-glance', 'comments', 'thread.json');
    assert.equal(await readFile(moved, 'utf8'), 'comment');
    await rm(moved);
    await migrateComments(root);
    await assert.rejects(readFile(moved), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(root, thread), 'utf8'), 'comment');
    assert.deepEqual(await migrateLegacyStorage(destinations), []);
    console.log('PASS 80 MiB migration after interruption, old data preserved, comments and checkpoints');
} finally {
    await rm(root, { recursive: true, force: true });
}
