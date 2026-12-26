import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { run } = require('../out/cli.js');
const { buildHunks, formatUnifiedDiff, formatWordDiff, renderBlockForClipboard, reviewLines, wordDiff, wordTokens } = require('../out/pendingReport.js');
const { selectReviewStore } = require('../out/pendingStore.js');
const { launcherScripts } = require('../out/cliLauncher.js');

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'second-glance-cli-'));

/** A window's storage as the extension writes it: objects, a signed v6 index and the scope. */
function writeStore(storage, id, { roots, snapshots, existing, unknown = [], excluded, isRecording = true, corrupt = false }) {
    const directory = path.join(storage, id, 'highbro.second-glance');
    fs.mkdirSync(directory, { recursive: true });
    const files = snapshots.map(([filePath, content]) => {
        const hash = sha256(content);
        fs.mkdirSync(path.join(directory, 'baseline-objects', hash.slice(0, 2)), { recursive: true });
        fs.writeFileSync(path.join(directory, 'baseline-objects', hash.slice(0, 2), hash.slice(2)), content);
        return [filePath, hash];
    });
    const index = {
        isRecording,
        baselineExistingFiles: existing,
        filesWithoutTextBaseline: [],
        filesWithUnknownBaseline: unknown,
        version: 6,
        files
    };
    const checksum = corrupt ? '0'.repeat(64) : sha256(JSON.stringify(index));
    fs.writeFileSync(path.join(directory, 'session-state.json'), JSON.stringify({ ...index, checksum }));
    if (excluded) {
        fs.writeFileSync(path.join(directory, 'review-scope.json'), JSON.stringify({ version: 1, roots, excluded }));
    } else {
        fs.writeFileSync(path.join(storage, id, 'workspace.json'), JSON.stringify({ folder: pathToFileURL(roots[0]).href }));
    }
    return directory;
}

function cli(args, cwd) {
    let out = '';
    let err = '';
    const code = run(args, cwd, text => { out += `${text}\n`; }, text => { err += `${text}\n`; });
    return { code, out, err };
}

try {
    // Lines and word tokens follow the review UI: Han characters one at a time, words whole.
    assert.deepEqual(reviewLines('a\r\nb\n'), ['a', 'b', '']);
    assert.deepEqual(reviewLines(''), []);
    assert.deepEqual(wordTokens('图标 SVG-based 序列'), ['图', '标', ' ', 'SVG', '-', 'based', ' ', '序', '列']);
    assert.equal(wordDiff('### 5. 图标颜色选项', '### 5. 图标颜色选项（请确认文件顺序）'), '### 5. 图标颜色选项{+（请确认文件顺序）+}');
    assert.equal(wordDiff('keep the old word', 'keep the new word'), 'keep the [-old-]{+new+} word');
    assert.equal(wordDiff('See \\ref{fig:a} at $t=1$', 'See \\ref{fig:b} at $t=2$'),
        'See [-\\ref{fig:a} at $t=1$-]{+\\ref{fig:b} at $t=2$+}');
    assert.equal(wordDiff('optimised', 'optimized'), 'optimi[-s-]{+z+}ed');
    // Markers stay on one line, and changed blank lines and line breaks are named, not empty.
    assert.equal(wordDiff('Bells rang.', '```latex\nBells rang.'), '{+```latex+}\nBells rang.');
    assert.equal(wordDiff('a\nb', 'a b'), 'a[-(line break)-]{+ +}b');
    assert.equal(wordDiff('one', 'one\n\ntwo'), 'one\n{+(blank line)+}\n{+two+}');
    assert.equal(formatWordDiff('a.tex', 'modified', buildHunks(['', 'x', 'y'], ['x', 'y', '', 'z'], 0)),
        '=== a.tex (modified)\n@@ -1,1 +0,0 @@\n[-(blank line)-]\n@@ -3,0 +3,2 @@\n{+(blank line)+}\n{+z+}');

    // Changes closer than twice the context share one hunk; farther ones get their own.
    const old = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    const changed = old.map((line, index) => (index === 2 || index === 6 || index === 17 ? `${line}!` : line));
    const hunks = buildHunks(old, changed, 2);
    assert.deepEqual(hunks.map(hunk => [hunk.oldStart, hunk.oldCount, hunk.newStart, hunk.newCount]), [[1, 9, 1, 9], [16, 5, 16, 5]]);
    assert.equal(formatUnifiedDiff('a.txt', 'added', buildHunks([], ['x'], 3)), '--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,1 @@\n+x');

    // Copying one block: the gutter passes the baseline with only that block applied; two lines
    // added above it in the current file move its new-side line numbers down by two.
    const blockBaseline = 'intro\n\nThe gate is open.\n\nAt the north gate, guests waited.\n';
    const blockCurrent = 'intro\nnew one\nnew two\n\nThe gate is open.\n\nAt the north gate几点开门, guests waited.\n';
    const withBlock = 'intro\n\nThe gate is open.\n\nAt the north gate几点开门, guests waited.\n';
    const prose = renderBlockForClipboard('sections/intro.tex', 'latex', blockBaseline, withBlock, blockCurrent);
    assert.equal(prose.line, 7);
    assert.equal(prose.text, [
        'Changes since my last review. Removed text is marked [-like this-], added text {+like this+}.',
        '=== sections/intro.tex (modified)',
        '@@ -5,1 +7,1 @@',
        'At the north gate{+几点开门+}, guests waited.'
    ].join('\n'));
    const code = renderBlockForClipboard('a.py', 'python', 'a = 1\nb = 2\n', 'a = 1\nb = 3\n', 'a = 1\nb = 3\n');
    assert.equal(code.text, '--- a/a.py\n+++ b/a.py\n@@ -1,3 +1,3 @@\n a = 1\n-b = 2\n+b = 3\n ');
    assert.equal(renderBlockForClipboard('a.py', 'python', 'same\n', 'same\n', 'same\n'), undefined);

    // A recorded workspace: one remark, one rewrite, one deletion, one new file, and files that
    // must stay out of Pending (unchanged, excluded, or first seen without a baseline).
    const storage = path.join(sandbox, 'workspaceStorage');
    const root = path.join(sandbox, 'sample');
    const at = (...segments) => path.join(root, ...segments);
    fs.mkdirSync(at('chapters'), { recursive: true });
    fs.mkdirSync(at('results'), { recursive: true });
    const notesBefore = '# 特色\n\n### 5. 图标颜色选项直接从共享 SVG 目录中读取\n\n默认主题为浅色。\n';
    fs.writeFileSync(at('notes.md'), notesBefore.replace('目录中读取', '目录中读取（请确认文件顺序）').replace(/\n/g, '\r\n'));
    fs.writeFileSync(at('chapters', 'intro.tex'), 'Hello world.\nSecond line.\n');
    fs.writeFileSync(at('same.txt'), 'same\r\n');
    fs.writeFileSync(at('results', 'run.csv'), 'a,b\n3,4\n');
    fs.writeFileSync(at('new.md'), 'fresh\n');
    fs.writeFileSync(at('seen.txt'), 'first seen\n');
    writeStore(storage, 'sample-window', {
        roots: [root],
        snapshots: [
            [at('notes.md'), notesBefore],
            [at('chapters', 'intro.tex'), 'Hello world.\nFirst line.\n'],
            [at('same.txt'), 'same\n'],
            [at('results', 'run.csv'), 'a,b\n1,2\n'],
            [at('gone.txt'), 'bye\n'],
            [at('new.md'), ''],
            [at('seen.txt'), 'first seen\n']
        ],
        existing: [at('notes.md'), at('chapters', 'intro.tex'), at('same.txt'), at('results', 'run.csv'), at('gone.txt')],
        unknown: [at('seen.txt')],
        excluded: [at('results', 'run.csv')]
    });

    const env = ['--storage', storage];
    process.env.SECOND_GLANCE_SCOPE = path.join(sandbox, 'rules');
    const scope = (...args) => {
        const result = cli(['scope', ...args, '--json', ...env], root);
        assert.equal(result.code, 0, result.err);
        return JSON.parse(result.out);
    };
    const journal = path.join(storage, 'sample-window', 'highbro.second-glance', 'activity');
    fs.mkdirSync(journal);
    const t = new Date().toISOString();
    fs.writeFileSync(path.join(journal, t.slice(0, 10) + '.jsonl'),
        JSON.stringify({ t, file: at('chapters', 'intro.tex') }) + '\n');
    assert.deepEqual(scope().folders.chapters, { pending: 1, saves: 1 });
    assert.deepEqual(scope().extensions['.tex'], { pending: 1, saves: 1 });
    scope('track', '**/*');
    for (const file of ['.git', '.git/HEAD', '.git/refs/heads/main', 'sub/.git', 'sub/.git/config']) {
        assert.equal(scope('why', file).tracked, false, file);
    }
    scope('remove', '**/*');
    fs.writeFileSync(at('.gitignore'), 'notes.md\n');
    assert.equal(scope('why', 'notes.md').source, '.gitignore');
    const policyFile = path.join(storage, 'sample-window', 'highbro.second-glance', 'review-scope.json');
    const originalScope = JSON.parse(fs.readFileSync(policyFile, 'utf8'));
    const policy = { ...scope().settings, gitFiles: ['chapters/.gitignore'], exclude: ['generated/'] };
    fs.writeFileSync(policyFile, JSON.stringify({ ...originalScope, policies: { [root]: policy } }));
    fs.writeFileSync(at('chapters', '.gitignore'), '*.tmp\n');
    assert.equal(scope('why', 'chapters/a.tmp').source, 'chapters/.gitignore');
    assert.equal(scope('why', 'generated/notes.md').source, 'secondGlance.watchExclude');
    assert.ok(scope().git.some(group => group.source === 'chapters/.gitignore'));
    fs.writeFileSync(policyFile, JSON.stringify(originalScope));
    scope('gitignore', 'off');
    assert.equal(scope('why', 'notes.md').tracked, true);
    scope('gitignore', 'on');
    assert.equal(scope('why', 'notes.md').rule.author, 'agent');
    scope('ignore', 'chapters/', '*.txt', '--as', 'codex', '--reason', 'generated');
    assert.equal(JSON.parse(cli(['status', '--json', ...env, 'chapters'], root).out).files.length, 0);
    assert.equal(scope('why', 'chapters/intro.tex').rule.author, 'codex');
    assert.equal(scope('why', 'chapters/intro.tex').rule.reason, 'generated');
    scope('track', '/notes.md');
    assert.equal(scope('why', 'notes.md').tracked, true);
    scope('only', '*.tex');
    assert.equal(scope('why', 'notes.md').tracked, false);
    scope('remove', 'chapters/');
    assert.equal(scope('why', 'chapters/intro.tex').tracked, true);
    assert.equal(scope('why', 'chapters/intro.tex').rule.kind, 'only');
    scope('remove', '*.tex');
    scope('remove', '*.txt');
    scope('remove', '/notes.md');
    scope('remove', 'gitignore');
    assert.equal(fs.readFileSync(at('.gitignore'), 'utf8'), 'notes.md\n');
    assert.equal(fs.existsSync(at('.vscode', 'settings.json')), false);
    fs.unlinkSync(at('.gitignore'));
    let result = cli(['status', ...env], at('chapters'));
    assert.equal(result.code, 0, result.err);
    assert.equal(result.out, [
        `Pending under ${root}: 4 file(s)`,
        'M  chapters/intro.tex  +1 -1',
        'D  gone.txt            +0 -2',
        'A  new.md              +2 -0',
        'M  notes.md            +1 -1',
        ''
    ].join('\n'));

    result = cli(['status', '--json', ...env, 'notes.md'], root);
    assert.deepEqual(JSON.parse(result.out), {
        root,
        recording: true,
        files: [{ path: 'notes.md', status: 'modified', added: 1, removed: 1 }]
    });

    result = cli(['diff', '--words', ...env, 'notes.md'], root);
    assert.equal(result.out, '=== notes.md (modified)\n@@ -3,1 +3,1 @@\n### 5. 图标颜色选项直接从共享 SVG 目录中读取{+（请确认文件顺序）+}\n');

    result = cli(['diff', ...env, 'chapters'], root);
    assert.equal(result.out, [
        '--- a/chapters/intro.tex',
        '+++ b/chapters/intro.tex',
        '@@ -1,3 +1,3 @@',
        ' Hello world.',
        '-First line.',
        '+Second line.',
        ' ',
        ''
    ].join('\n'));

    // A nested window wins for its own folder; a verified previous index replaces a corrupt one.
    const nested = writeStore(storage, 'chapters-window', {
        roots: [at('chapters')],
        snapshots: [[at('chapters', 'intro.tex'), 'Hello world.\nSecond line.\n']],
        existing: [at('chapters', 'intro.tex')],
        corrupt: true
    });
    const stores = [{ directory: 'outer', roots: [root] }, { directory: 'inner', roots: [at('chapters')] }];
    assert.equal(selectReviewStore(stores, at('chapters', 'intro.tex')).store.directory, 'inner');
    assert.equal(selectReviewStore(stores, at('notes.md')).store.directory, 'outer');
    assert.equal(selectReviewStore(stores, sandbox), undefined);
    result = cli(['status', ...env], at('chapters'));
    assert.equal(result.code, 2);
    assert.match(result.err, /failed verification/);
    const valid = JSON.parse(fs.readFileSync(path.join(nested, 'session-state.json'), 'utf8'));
    delete valid.checksum;
    fs.writeFileSync(path.join(nested, 'session-state.json.previous'), JSON.stringify({ ...valid, checksum: sha256(JSON.stringify(valid)) }));
    result = cli(['status', ...env], at('chapters'));
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /No Pending changes under .*chapters\./);
    // Without a scope file the roots come from VS Code's workspace.json, with a warning.
    assert.match(result.err, /no exclusion list/);

    result = cli(['status', ...env], sandbox);
    assert.equal(result.code, 2);
    assert.match(result.err, /No Second Glance review baseline covers/);
    assert.equal(cli(['commit'], root).code, 2);
    assert.equal(cli(['--help'], root).code, 0);

    // Launchers run the CLI on VS Code's runtime and quote paths for each shell.
    const drive = 'X:';
    const scripts = launcherScripts(`${drive}\\VS Code\\Code.exe`, `${drive}\\ext's\\out\\cli.js`, `${drive}\\data\\workspaceStorage`);
    assert.equal(scripts.get('difftracker'), scripts.get('second-glance'));
    assert.equal(scripts.get('difftracker.cmd'), scripts.get('second-glance.cmd'));
    assert.equal(scripts.get('second-glance.cmd'), `@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\nset "SECOND_GLANCE_WORKSPACE_STORAGE=${drive}\\data\\workspaceStorage"\r\n"${drive}\\VS Code\\Code.exe" "${drive}\\ext\'s\\out\\cli.js" %*\r\n`);
    assert.equal(scripts.get('second-glance'), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 SECOND_GLANCE_WORKSPACE_STORAGE='${drive}/data/workspaceStorage' exec '${drive}/VS Code/Code.exe' '${drive}/ext'\\''s/out/cli.js' \"$@\"\n`);

    console.log('PASS pending CLI');
} finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
}
