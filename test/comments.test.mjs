import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'second-glance-comments-'));
process.env.SECOND_GLANCE_COMMENTS = path.join(sandbox, 'comments');
const { CommentStore, commentMark, followEdit, locateComment, makeAnchor, newComment, normalizeText, positionAt, offsetAt, surroundings, trimRange } =
    require('../out/commentStore.js');
const { run } = require('../out/cli.js');

const text = `\\section{Introduction}

Follow the yellow arrows towards hand-painted signs, dial number one marks the trail. It is narrow.

Check the controls. The dial changes, and the dial turns.

We chose a route.
`;

function on(source, quote, from = 0) {
    const start = source.indexOf(quote, from);
    assert.ok(start >= 0, quote);
    return newComment('f.tex', source, start, start + quote.length, { author: 'user', body: 'note' });
}

function placed(source, comment) {
    const place = locateComment(source, comment);
    return [place.state, source.slice(place.start, place.end)];
}

function cli(...args) {
    let out = '';
    let err = '';
    const code = run([...args, '--storage', path.join(sandbox, 'none')], sandbox, value => { out += `${value}\n`; }, value => { err += `${value}\n`; });
    return { code, out, err };
}

try {
    // Offsets, lines, and whitespace around a selection.
    assert.equal(normalizeText('\uFEFFa\r\nb\rc'), 'a\nb\nc');
    assert.deepEqual(positionAt('ab\ncd', 4), { line: 1, character: 1 });
    assert.equal(offsetAt('ab\ncd', 0, Infinity), 2);
    assert.equal(offsetAt('ab\ncd', 9, 0), 5);
    assert.deepEqual(trimRange('x  yes \n', 1, 8), [3, 6]);
    assert.deepEqual(trimRange('x   ', 1, 4), [1, 1]);

    // The place follows its text when lines are added above or the paragraph moves.
    const phrase = on(text, 'hand-painted signs');
    assert.deepEqual(placed(text, phrase), ['exact', 'hand-painted signs']);
    assert.deepEqual(placed(`% new\n% lines\n${text}`, phrase), ['exact', 'hand-painted signs']);

    // A repeated short word is told apart by what surrounds it, and never jumps to another match.
    const secondDial = on(text, 'dial', text.indexOf('and the dial'));
    const secondStart = `% x\n${text}`.indexOf('dial turns');
    assert.equal(locateComment(`% x\n${text}`, secondDial).start, secondStart);
    assert.deepEqual(placed(text.replace('and the dial turns', 'and the key turns'), secondDial), ['edited', 'key']);
    assert.equal(locateComment('The dial is a word in an unrelated file.\n', secondDial).state, 'lost');

    // An agent rewrote the passage: its surroundings still place it. A removed one keeps its spot.
    assert.deepEqual(placed(text.replace('hand-painted signs', 'wooden markers'), phrase), ['edited', 'wooden markers']);
    assert.deepEqual(placed(text.replace('hand-painted signs', ''), phrase), ['deleted', '']);
    const paragraph = on(text, 'Check the controls. The dial changes, and the dial turns.');
    assert.deepEqual(placed(text.replace('Check the controls. The dial changes, and the dial turns.', 'Check again.'), paragraph),
        ['edited', 'Check again.']);
    assert.equal(locateComment(text.replace('Check the controls. The dial changes, and the dial turns.\n\n', ''), paragraph).state, 'deleted');

    // After an edit is remembered, the original text still wins when the edit is undone.
    const edited = text.replace('hand-painted signs', 'wooden markers');
    const place = locateComment(edited, phrase);
    const remembered = { ...phrase, anchor: makeAnchor(edited, place.start, place.end) };
    assert.deepEqual(placed(edited.replace('It is narrow.', 'It bends.'), remembered), ['edited', 'wooden markers']);
    assert.deepEqual(placed(text, remembered), ['exact', 'hand-painted signs']);

    // Typing beside a passage that occurs twice never moves the comment to the other copy.
    const twice = `${text}\n${text}`;
    const first = on(twice, 'hand-painted signs');
    const near = twice.replace('Follow the yellow arrows towards', 'S towards');
    const from = locateComment(twice, first);
    assert.equal(followEdit(twice, near, from, first.quote).start, near.indexOf('hand-painted signs'));
    const inside = followEdit(twice, twice.replace('hand-painted signs', 'hand-painted, blue signs'), from, first.quote);
    assert.deepEqual([inside.state, inside.end - inside.start], ['edited', 'hand-painted, blue signs'.length]);
    assert.equal(followEdit(twice, twice.replace('towards hand-painted', 'to red'), from, first.quote), undefined);
    assert.equal(followEdit(twice, twice.replace('hand-painted signs', ''), from, first.quote), undefined);
    assert.deepEqual(followEdit(twice, `${twice}more`, from, first.quote), from);

    // A comment on a position follows the text around it.
    const at = text.indexOf(' It is narrow.');
    const position = newComment('f.tex', text, at, at, { author: 'user', body: 'cite' });
    const moved = `% x\n${text}`.replace(' It is narrow.', ' It is quite narrow.');
    assert.equal(locateComment(moved, position).start, moved.indexOf(' It is quite'));
    const empty = newComment('e', '', 0, 0, { author: 'user', body: 'x' });
    assert.deepEqual(locateComment('', empty), { state: 'exact', start: 0, end: 0 });

    // One malformed thread must not prevent loading other comments during activation.
    const mixed = new CommentStore(path.join(sandbox, 'mixed'));
    const reply = { author: 'reviewer', body: 'ok', t: new Date().toISOString() };
    const thread = { ...phrase, entries: [...phrase.entries, reply], resolved: { by: 'user', t: reply.t } };
    mixed.write(thread);
    mixed.write(position);
    const bad = [
        ...[{ quote: null }, { prefix: 1 }, { suffix: undefined }, { offset: -1 }, { line: 0 }]
            .map(fields => ({ anchor: { ...phrase.anchor, ...fields } })),
        ...[null, { ...reply, author: 1 }, { ...reply, body: undefined }, { ...reply, t: 'invalid' }]
            .map(entry => ({ entries: [...phrase.entries, entry] })),
        { resolved: { t: reply.t } }
    ];
    bad.forEach((fields, i) => mixed.write({ ...phrase, id: `bad${i}`, ...fields }));
    assert.deepEqual(mixed.list().map(c => c.id), [thread.id, position.id]);
    assert.equal(commentMark(text, locateComment(text, position)), 'position');
    assert.equal(commentMark(text, locateComment(text, phrase)), 'words');
    assert.equal(commentMark(text, locateComment(text, paragraph)), 'line');
    assert.equal(commentMark('  first\nsecond  \nthird', { start: 2, end: 14 }), 'line');
    assert.equal(commentMark('  first\nsecond  \nthird', { start: 4, end: 14 }), 'words');

    // The text around it stays within the paragraph.
    assert.deepEqual(surroundings(text, locateComment(text, phrase)), {
        before: 'Follow the yellow arrows towards ', after: ', dial number one marks the trail. It is narrow.'
    });

    // The command: an agent comments, reads, replies, and resolves.
    const file = path.join(sandbox, 'intro.tex');
    fs.writeFileSync(file, text.replace(/\n/g, '\r\n'));
    const store = new CommentStore();
    assert.match(cli('comments').out, /^No open comments/);
    const mine = { ...phrase, file };
    store.write(mine);
    assert.equal(cli('comment', 'intro.tex', '--quote', 'We chose a route.', '-m', 'Name the route.', '--as', 'codex').code, 0);
    assert.equal(cli('comment', 'intro.tex', '--line', '5', '-m', 'Tighten.').code, 0);
    const listed = cli('comments').out;
    assert.match(listed, /^3 open comment\(s\)/);
    assert.match(listed, new RegExp(`${mine.id}  intro\\.tex  line 3\\n  Text: Follow the yellow arrows towards \\[\\[hand-painted signs\\]\\], dial`));
    assert.match(listed, /codex \d\d-\d\d \d\d:\d\d: Name the route\./);
    assert.match(listed, /line 5\n  Text: \[\[Check the controls\. .* turns\.\]\]\n  agent /);
    assert.equal(cli('reply', mine.id, '-m', 'Changed.', '--as', 'claude').code, 0);
    assert.deepEqual(store.read(mine.id).entries.map(entry => entry.author), ['user', 'claude']);
    assert.equal(cli('resolve', mine.id.slice(0, 5), '--as', 'claude').code, 0);
    assert.equal(JSON.parse(cli('comments', '--json').out).comments.length, 2);
    assert.match(cli('comments', '--all').out, /resolved by claude/);
    assert.equal(JSON.parse(cli('comments', '--all', '--json', 'intro.tex').out).comments[0].quote, 'hand-painted signs');
    assert.equal(cli('reply', mine.id, '-m', 'One more question.').code, 0);
    assert.equal(store.read(mine.id).resolved, undefined);
    assert.match(cli('comments', 'other').out, /^No open comments/);

    // Mistakes are refused with a reason, and nobody can sign as the user.
    assert.match(cli('comment', 'intro.tex', '--quote', 'not there', '-m', 'x').err, /not in the file/);
    assert.match(cli('comment', 'intro.tex', '--quote', 'dial', '-m', 'x').err, /occurs 3 times/);
    assert.match(cli('comment', 'intro.tex', '-m', 'x').err, /needs --quote/);
    assert.match(cli('comment', 'intro.tex', '--line', '1').err, /needs -m/);
    assert.match(cli('reply', mine.id, '-m', 'x', '--as', 'user').err, /sign with your own name/);
    assert.match(cli('reply', 'zzzzzzz', '-m', 'x').err, /No comment/);
    assert.equal(fs.readFileSync(file, 'utf8'), text.replace(/\n/g, '\r\n'), 'Commenting never changes the file');
    assert.deepEqual(fs.readdirSync(store.directory).filter(name => !name.endsWith('.json')), []);

    console.log('PASS comments');
} finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
}
