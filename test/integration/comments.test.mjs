import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as vscode from 'vscode';

const require = createRequire(import.meta.url);
const { CommentStore } = require('../../out/commentStore.js');
const { run } = require('../../out/cli.js');

const content = '# Notes\n\nThe lounge has opened. It is spacious.\n\nWe chose a route.\n';

describe('Comments', () => {
    const store = new CommentStore();
    let uri;

    before(async () => {
        assert.match(store.directory, /\.vscode-test/, 'tests must not use the real comment directory');
        await vscode.extensions.getExtension('highbro.second-glance').activate();
        uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'comments-fixture.md');
    });

    beforeEach(async () => {
        await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
    });

    afterEach(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        store.list().forEach(comment => store.delete(comment.id));
        await until(async () => (await threads()).length === 0, 'threads to go away');
        await rm(uri.fsPath, { force: true });
    });

    const threads = () => vscode.commands.executeCommand('secondGlance.provideComments');

    /** Selects `quote`, runs Add Comment as the context menu does, and submits `body`. */
    async function comment(quote, body) {
        const document = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(document);
        const start = document.getText().indexOf(quote);
        editor.selection = new vscode.Selection(document.positionAt(start), document.positionAt(start + quote.length));
        const before = store.list().length;
        const thread = await vscode.commands.executeCommand('secondGlance.addComment');
        assert.ok(editor.selection.isEmpty, 'stray keys must not replace the commented text');
        const stored = await vscode.commands.executeCommand('secondGlance.submitComment', { thread, text: body });
        assert.equal(store.list().length, before + 1);
        return { document, editor, stored };
    }

    it('comments on a selection twice on one line without touching the file', async () => {
        const { stored, document } = await comment('The lounge', 'Which kind?');
        await comment('spacious', 'Say how.');
        const shown = await threads();
        assert.equal(shown.length, 2, 'a second comment on the same line is its own thread');
        assert.equal(document.getText(shown[0].range), 'The lounge');
        assert.equal(shown[0].comments[0].body.value, 'Which kind?');
        assert.equal(stored.quote, 'The lounge');
        assert.equal(await readFile(uri.fsPath, 'utf8'), content);
        assert.equal(document.isDirty, false);
    });

    it('keeps a cursor comment at a position and removes its thread on delete', async () => {
        const { document, stored } = await comment('', 'Add a heading here.');
        const [thread] = await threads();
        assert.equal(thread.range.isEmpty, true);
        assert.equal(stored.quote, '');
        await vscode.commands.executeCommand('secondGlance.deleteComment', thread);
        assert.equal(store.read(stored.id), undefined);
        assert.deepEqual(await threads(), []);
        assert.equal(document.isDirty, false);
    });

    it('follows its text through typing, an outside rewrite, and a rename', async () => {
        const { editor, document } = await comment('We chose a route.', 'Name it.');
        await editor.edit(edit => edit.insert(new vscode.Position(0, 0), 'First.\n\n'));
        await until(async () => document.getText((await threads())[0].range) === 'We chose a route.', 'the range to follow typing');
        await document.save();
        assert.equal(store.list()[0].anchor.line, 7, 'saving remembers the new place');

        const rewritten = document.getText().replace('We chose a route.', 'We chose Oakway.');
        await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(rewritten));
        await until(async () => {
            const [thread] = await threads();
            return document.getText() === rewritten && document.getText(thread.range) === 'We chose Oakway.' && /\(/.test(thread.label.replace('（', '('));
        }, 'the comment to stay on the rewritten sentence');

        const renamed = vscode.Uri.joinPath(uri, '..', 'comments-renamed.md');
        const edit = new vscode.WorkspaceEdit();
        edit.renameFile(uri, renamed, { overwrite: true });
        await vscode.workspace.applyEdit(edit);
        await until(async () => (await threads())[0]?.uri.fsPath === renamed.fsPath, 'the comment to follow the rename');
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await rm(renamed.fsPath, { force: true });
    });

    it('shows what an agent writes with the command and keeps both sides of a discussion', async () => {
        const { stored } = await comment('spacious', 'Say how.');
        const cli = (...args) => assert.equal(run(args, path.dirname(uri.fsPath), () => { }, message => assert.fail(message)), 0);
        cli('reply', stored.id, '-m', 'Changed to "varies hourly".', '--as', 'codex');
        cli('comment', uri.fsPath, '--quote', 'We chose a route.', '-m', 'Which one?', '--as', 'codex');
        await until(async () => (await threads()).length === 2, 'the agent comment');
        const [mine] = (await threads()).filter(thread => thread.comments.length === 2);
        assert.equal(mine.comments[1].author.name, 'codex');
        assert.deepEqual(mine.comments.map(entry => entry.contextValue), ['own', 'other']);

        await vscode.commands.executeCommand('secondGlance.replyComment', { thread: mine, text: 'Good.' });
        assert.deepEqual(store.read(stored.id).entries.map(entry => entry.author), ['user', 'codex', 'user']);

        await vscode.commands.executeCommand('secondGlance.editComment', mine.comments[0]);
        assert.equal(mine.comments[0].mode, vscode.CommentMode.Editing);
        mine.comments[0].body = 'Say how much.';
        await vscode.commands.executeCommand('secondGlance.saveComment', mine.comments[0]);
        assert.equal(store.read(stored.id).entries[0].body, 'Say how much.');

        await vscode.commands.executeCommand('secondGlance.resolveComment', mine);
        assert.equal(store.read(stored.id).resolved.by, 'user');
        assert.equal(mine.state, vscode.CommentThreadState.Resolved);
        await vscode.commands.executeCommand('secondGlance.reopenComment', mine);
        assert.equal(store.read(stored.id).resolved, undefined);
    });
});

async function until(condition, what) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
        if (await condition()) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for ${what}`);
}
