import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const { ActivityJournal, activityHash, buildActivityEntry } = require('../out/activityJournal.js');
const { activitySteps, replayActivity, summarizeFileActivity } = require('../out/activityReport.js');
const { parseSince } = require('../out/historyCommand.js');
const { run } = require('../out/cli.js');
const { reviewLines } = require('../out/pendingReport.js');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'second-glance-history-'));

function cli(args, cwd) {
    let out = '';
    let err = '';
    const code = run(args, cwd, text => { out += `${text}\n`; }, text => { err += `${text}\n`; });
    return { code, out, err };
}

try {
    // Entries hold only the changed lines and a hash of the result.
    const entry = buildActivityEntry('a.tex', 'one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n', new Date('2026-11-13T05:00:00Z'));
    assert.deepEqual(entry.edits, [{ o: 2, n: 2, del: ['two'], ins: ['TWO'] }, { o: 4, n: 4, del: [], ins: ['four'] }]);
    assert.equal(entry.kind, 'edit');
    assert.equal(buildActivityEntry('a.tex', 'same\r\n', 'same\n', new Date()), undefined);
    assert.deepEqual(buildActivityEntry('b.tex', undefined, 'x\ny\nz\n', new Date(), () => 'a.tex').copyOf, 'a.tex');
    assert.equal(buildActivityEntry('b.tex', 'x\n', undefined, new Date()).kind, 'delete');

    // An afternoon: the first paragraph is rewritten in many saves, the third once.
    const root = path.join(sandbox, 'demo');
    const storage = path.join(sandbox, 'workspaceStorage');
    const store = path.join(storage, 'demo-window', 'highbro.second-glance');
    fs.mkdirSync(path.join(root, 'sections'), { recursive: true });
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, 'session-state.json'), '{}');
    fs.writeFileSync(path.join(store, 'review-scope.json'), JSON.stringify({ version: 1, roots: [root], excluded: [path.join(root, 'out.log')] }));
    const intro = path.join(root, 'sections', 'intro.tex');
    const copy = path.join(root, 'sections', 'intro_v2.tex');
    const start = '\\section{Intro}\n\nThe lounge has opened.\nIt is spacious.\n\nTickets are free.\n\nWe chose a route.\n';
    let clock = Date.parse('2026-11-13T05:00:00Z');
    const journal = new ActivityJournal(path.join(store, 'activity'), () => new Date(clock));
    let text = start;
    const record = (file, previous, next) => {
        clock += 5 * 60_000;
        journal.record(file, previous, next, content => (content === text ? intro : undefined));
        return next;
    };
    const save = (file, next) => record(file, text, next);
    for (let round = 1; round <= 6; round++) {
        text = save(intro, text.replace(/The lounge has opened[^\n]*/, `The lounge has opened, round ${round}.`));
    }
    text = save(intro, text.replace('We chose a route.', 'We chose Oakway.'));
    text = save(intro, text.replace('round 6', 'by the end of 2025'));
    record(copy, undefined, text);
    record(path.join(root, 'out.log'), undefined, 'excluded\n');
    await journal.flush();
    fs.writeFileSync(intro, text);
    fs.writeFileSync(copy, text);

    const since = ['--since', '2026-11-13T00:00:00Z', '--storage', storage];
    // Like git log: every save is its own node, newest first, and the excluded file is absent.
    const result = cli(['history', '--json', ...since], root);
    assert.equal(result.code, 0, result.err);
    const report = JSON.parse(result.out);
    assert.equal(report.total, 9);
    assert.deepEqual(report.saves.slice(0, 3).map(save => [save.path, save.kind]), [
        ['sections/intro_v2.tex', 'create'], ['sections/intro.tex', 'edit'], ['sections/intro.tex', 'edit']
    ]);
    assert.equal(report.saves[0].copyOf, 'sections/intro.tex');
    const rounds = report.saves.filter(save => save.path === 'sections/intro.tex');
    assert.deepEqual(rounds.map(save => save.now), [...Array(8)].map((_, index) =>
        [index === 1 ? { startLine: 8, endLine: 8 } : { startLine: 3, endLine: 4 }]));
    assert.equal(new Set(report.saves.map(save => save.id)).size, 9);

    // -n keeps the newest saves; --until ends the window.
    assert.equal(JSON.parse(cli(['history', '--json', '-n', '2', ...since], root).out).saves.length, 2);
    assert.equal(JSON.parse(cli(['history', '--json', '--until', '2026-11-13T05:20:00Z', ...since], root).out).total, 4);

    // The text log is one line per save; -p adds each change.
    const textReport = cli(['history', ...since, 'sections'], root).out;
    assert.match(textReport, /9 save\(s\) in 2 file\(s\)/);
    assert.match(textReport, /^[0-9a-f]{7} {2}(?:\d\d-\d\d )?\d\d:\d\d {2}outside {2}sections\/intro_v2\.tex .*created as a copy of sections\/intro\.tex/m);
    assert.match(textReport, /sections\/intro\.tex +\+1 -1 {6}line 8 {2}We chose Oakway\./);
    assert.doesNotMatch(textReport, /out\.log/);
    assert.doesNotMatch(textReport, /\{\+/);
    assert.match(cli(['history', '-p', ...since], root).out, /^ {4}We chose \[-a route-\]\{\+Oakway\+\}\.$/m);

    // Like git diff A B: the combined change per file over the window.
    const net = JSON.parse(cli(['history', '--net', '--json', ...since], root).out);
    assert.deepEqual(net.files.map(file => [file.path, file.saves]), [['sections/intro.tex', 8], ['sections/intro_v2.tex', 1]]);
    assert.equal(net.files[0].complete, true);
    assert.equal(net.files[0].netChange, [
        '@@ -3,1 +3,1 @@',
        'The lounge has opened{+, by the end of 2025+}.',
        '@@ -8,1 +8,1 @@',
        'We chose [-a route-]{+Oakway+}.'
    ].join('\n'));
    assert.equal(net.files[1].netChange, undefined, 'An unchanged copy has no net change');

    // Like git show: one save by id.
    const shown = cli(['show', rounds[1].id.slice(0, 5), '--storage', storage], root);
    assert.equal(shown.code, 0, shown.err);
    assert.match(shown.out, new RegExp(`^save ${rounds[1].id} {2}sections/intro\\.tex`));
    assert.match(shown.out, /Where: {2}line 8 {2}\+1 -1/);
    assert.match(shown.out, /^We chose \[-a route-\]\{\+Oakway\+\}\.$/m);
    assert.equal(cli(['show', 'zzzzzzz', '--storage', storage], root).code, 2);

    // An edit made while VS Code was not watching stops the replay: the saves are still listed
    // with their own line numbers, but no longer placed in the current file or combined.
    fs.writeFileSync(intro, `${text}Unobserved.\n`);
    const changed = JSON.parse(cli(['history', '--json', ...since, 'sections/intro.tex'], root).out);
    assert.equal(changed.total, 8);
    assert.deepEqual(changed.saves[0].now, []);
    assert.match(cli(['history', ...since, 'sections/intro.tex'], root).out, /line 3 at the time/);
    const changedNet = JSON.parse(cli(['history', '--net', '--json', ...since, 'sections/intro.tex'], root).out).files[0];
    assert.equal(changedNet.replayedFrom, undefined);
    assert.equal(changedNet.netChange, undefined);
    assert.match(cli(['history', '--net', ...since, 'sections/intro.tex'], root).out, /cannot be rebuilt/);

    // VS Code's Local History holds a full snapshot whose hash is the last recorded one, so the
    // replay continues from it; lines still cannot be placed in the changed current file.
    const localHistory = path.join(sandbox, 'History', 'Ab12');
    fs.mkdirSync(localHistory, { recursive: true });
    fs.writeFileSync(path.join(localHistory, 'entries.json'), JSON.stringify({
        version: 1,
        resource: pathToFileURL(intro).href.replace(/^file:\/\/\/([A-Za-z]):/, 'file:///$1%3A'),
        entries: [{ id: 'old1.tex', timestamp: 1 }, { id: 'zz9Q.tex', source: 'Workspace Edit', timestamp: 2 }]
    }));
    fs.writeFileSync(path.join(localHistory, 'old1.tex'), 'unrelated\n');
    fs.writeFileSync(path.join(localHistory, 'zz9Q.tex'), text);
    const bridgedNet = JSON.parse(cli(['history', '--net', '--json', ...since, 'sections/intro.tex'], root).out).files[0];
    assert.equal(bridgedNet.complete, true);
    assert.equal(bridgedNet.netChange, net.files[0].netChange);
    const bridgedLog = JSON.parse(cli(['history', '--json', '-p', ...since, 'sections/intro.tex'], root).out);
    assert.deepEqual(bridgedLog.saves[0].now, [], 'the current file has an unobserved change');
    assert.equal(bridgedLog.saves[0].change, '@@ -3,1 +3,1 @@\nThe lounge has opened, [-round 6-]{+by the end of 2025+}.');

    // A gap inside the window ends the replay there, and the net change starts from that point.
    const entries = [
        buildActivityEntry('f', 'a\nb\n', 'a\nB\n', new Date('2026-11-13T05:00:00Z')),
        buildActivityEntry('f', 'a\nB\nc\n', 'A\nB\nc\n', new Date('2026-11-13T06:00:00Z'))
    ];
    const partial = summarizeFileActivity('f', entries, reviewLines('A\nB\nc\n'));
    assert.equal(partial.complete, false);
    assert.equal(partial.replayedFrom, '2026-11-13T06:00:00.000Z');
    assert.deepEqual(partial.startLines, ['a', 'B', 'c', '']);

    // A Local History snapshot with the recorded hash bridges that gap exactly; a wrong one does not.
    const snapshots = new Map([[activityHash(reviewLines('a\nB\n')), reviewLines('a\nB\n')]]);
    const bridged = replayActivity(entries, reviewLines('A\nB\nc\n'), hash => snapshots.get(hash));
    assert.equal(bridged.complete, true);
    assert.deepEqual(bridged.before[0], ['a', 'b', '']);
    assert.deepEqual(bridged.after[0], ['a', 'B', '']);
    assert.deepEqual(bridged.before[1], ['a', 'B', 'c', '']);
    assert.equal(bridged.connectedFrom, 1, 'lines before the gap do not map onto the current file');
    assert.equal(replayActivity(entries, reviewLines('A\nB\nc\n'), () => reviewLines('a\nX\n')).complete, false);

    // Timeline steps: one per save, each with its writer and its before and after text.
    const at = minutes => new Date(Date.parse('2026-11-13T05:00:00Z') + minutes * 60_000);
    const steps = ['p1\n\np2\n', 'p1 a\n\np2\n', 'p1 ab\n\np2\n', 'p1 ab\n\np2 agent\n', 'p1 abc\n\np2 agent\n', 'p1 abcd\n\np2 agent\n'];
    const sources = ['vscode', 'vscode', 'disk', 'vscode', 'vscode'];
    const minutes = [0, 5, 6, 7, 60];
    const runs = sources.map((source, index) =>
        buildActivityEntry('g', steps[index], steps[index + 1], at(minutes[index]), undefined, source));
    const finalLines = reviewLines(steps[steps.length - 1]);
    const timeline = activitySteps(runs, replayActivity(runs, finalLines), finalLines);
    assert.deepEqual(timeline.map(step => step.source), sources);
    timeline.forEach((step, index) => {
        assert.deepEqual(step.before, reviewLines(steps[index]));
        assert.deepEqual(step.after, reviewLines(steps[index + 1]));
        assert.deepEqual([step.added, step.removed], [1, 1]);
    });
    assert.deepEqual(timeline[1].paragraphs.map(paragraph => paragraph.preview), ['p1 ab']);
    assert.deepEqual(timeline[1].now.map(paragraph => paragraph.preview), ['p1 abcd']);
    assert.deepEqual(timeline[2].paragraphs.map(paragraph => [paragraph.startLine, paragraph.preview]), [[3, 'p2 agent']]);

    const now = new Date('2026-11-13T10:00:00Z');
    assert.equal(parseSince('3h', now).toISOString(), '2026-11-13T07:00:00.000Z');
    assert.equal(parseSince('2d', now).toISOString(), '2026-11-11T10:00:00.000Z');
    assert.equal(parseSince('13:30', now).getHours(), 13);
    assert.equal(parseSince('soon', now), undefined);

    console.log('PASS activity history');
} finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
}
