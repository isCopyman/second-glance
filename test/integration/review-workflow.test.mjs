import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';

const require = createRequire(import.meta.url);
const { DiffTracker } = require('../../out/diffTracker.js');
const { computeLineBreaks } = require('../../out/lineBreaks.js');

const extensionId = 'highbro.second-glance';
const originalContent = '# Review fixture\n\nBaseline text.\n';
const keptContent = `${originalContent}\nAccepted line.\n`;
const rejectedContent = `${keptContent}Rejected line.\n`;

describe('Second Glance Extension Host', () => {
    let api;
    let fileUri;

    before(async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder, 'Expected the integration fixture workspace');
        await vscode.workspace.getConfiguration('secondGlance').update(
            'confirmBaselineResets',
            false,
            vscode.ConfigurationTarget.Global
        );
        // Most tests drive the plain editor; the redirect has its own test.
        await vscode.workspace.getConfiguration('secondGlance').update(
            'openPendingFilesAsDiff',
            false,
            vscode.ConfigurationTarget.Global
        );
        fileUri = vscode.Uri.file(path.join(workspaceFolder.uri.fsPath, 'review.md'));
        await vscode.workspace.fs.writeFile(fileUri, new TextEncoder().encode(originalContent));

        const extension = vscode.extensions.getExtension(extensionId);
        assert.ok(extension, `Expected ${extensionId} to be installed as the development extension`);
        api = await extension.activate();
    });

    beforeEach(async () => {
        await resetBaseline(api, fileUri, originalContent);
    });

    afterEach(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await writeText(fileUri, originalContent);
    });

    after(async () => {
        if (api.isRecording()) {
            await api.stopRecording();
        }
        await vscode.workspace.getConfiguration('secondGlance').update(
            'confirmBaselineResets',
            undefined,
            vscode.ConfigurationTarget.Global
        );
        await vscode.workspace.getConfiguration('secondGlance').update(
            'openPendingFilesAsDiff',
            undefined,
            vscode.ConfigurationTarget.Global
        );
    });

    it('copies storage from the legacy extension ID once and leaves the legacy copy intact', async () => {
        const { migrateLegacyStorage } = require('../../out/storageMigration.js');
        const root = await mkdtemp(path.join(os.tmpdir(), 'second-glance-migration-'));
        try {
            const legacy = path.join(root, 'virtushda.diff-tracker');
            await mkdir(path.join(legacy, 'checkpoints'), { recursive: true });
            await writeFile(path.join(legacy, 'pending-state.json'), '{"legacy":true}');
            await writeFile(path.join(legacy, 'checkpoints', 'marker'), 'shadow');
            const target = vscode.Uri.file(path.join(root, 'highbro.second-glance'));
            const missingParent = vscode.Uri.file(path.join(root, 'other-workspace', 'highbro.second-glance'));

            const migrated = await migrateLegacyStorage([target, missingParent, undefined]);
            assert.deepEqual(migrated.map(uri => uri.fsPath), [target.fsPath]);
            assert.equal(await readText(vscode.Uri.joinPath(target, 'pending-state.json')), '{"legacy":true}');
            assert.equal(await readText(vscode.Uri.joinPath(target, 'checkpoints', 'marker')), 'shadow');

            // Existing new-ID state is never overwritten by a later activation.
            await writeFile(path.join(target.fsPath, 'pending-state.json'), '{"current":true}');
            assert.deepEqual(await migrateLegacyStorage([target]), []);
            assert.equal(await readText(vscode.Uri.joinPath(target, 'pending-state.json')), '{"current":true}');
            assert.equal(await readText(vscode.Uri.file(path.join(legacy, 'pending-state.json'))), '{"legacy":true}');
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('opens an externally rewritten file with exactly the disk content', async () => {
        // Mirrors the Proposed API capture sequence that showed duplicated editor content.
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('reviewMode', 'blocks', vscode.ConfigurationTarget.Global);
        await config.update('defaultOpenMode', 'original', vscode.ConfigurationTarget.Global);
        const guideUri = vscode.Uri.file(path.join(path.dirname(fileUri.fsPath), 'rewrite-guide.tex'));
        const paragraph = 'The morning ferry delivers fresh fruit from several markets. '.repeat(20).trim();
        const before = `\\section{Introduction}\n\n${paragraph}\n`;
        const after = before.replace('from several markets', 'from many markets');
        try {
            await writeFile(guideUri.fsPath, before, 'utf8');
            await vscode.commands.executeCommand('secondGlance.clearDiffs');
            await new Promise(resolve => setTimeout(resolve, 1500));
            await writeFile(guideUri.fsPath, after, 'utf8');
            await waitForTrackedFile(api, guideUri.fsPath, after);

            const document = await vscode.workspace.openTextDocument(guideUri);
            await vscode.window.showTextDocument(document);
            await new Promise(resolve => setTimeout(resolve, 1000));
            assert.equal(document.isDirty, false);
            assert.equal(document.getText(), after);
        } finally {
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
            await config.update('defaultOpenMode', undefined, vscode.ConfigurationTarget.Global);
            await rm(guideUri.fsPath, { force: true });
        }
    });

    it('opens the original from an editor menu URI without changing Pending', async () => {
        await writeText(fileUri, keptContent);
        await waitForTrackedFile(api, fileUri.fsPath, keptContent);
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await vscode.commands.executeCommand('secondGlance.openOriginalFile', fileUri);
        assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), fileUri.toString());
        assert.equal(vscode.window.activeTextEditor?.document.getText(), keptContent);
        await vscode.commands.executeCommand('secondGlance.openOriginalFile');
        assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), fileUri.toString());
        assert.ok(api.getChangeBlocks(fileUri.fsPath).length > 0);
        assert.equal(await readText(fileUri), keptContent);
    });

    it('keeps and reverts real file hunks through registered commands', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('reviewMode', 'trackChanges', vscode.ConfigurationTarget.Global);
        try {
            await writeText(fileUri, keptContent);
            await waitForTrackedFile(api, fileUri.fsPath, keptContent);

            const document = await vscode.workspace.openTextDocument(fileUri);
            await vscode.window.showTextDocument(document);
            const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', fileUri);
            assert.ok(lenses.some(lens => lens.command?.command === 'secondGlance.keepBlock'));
            assert.ok(lenses.some(lens => lens.command?.command === 'secondGlance.revertBlock'));

            const keepBlock = api.getChangeBlocks(fileUri.fsPath)[0];
            assert.ok(keepBlock);
            assert.equal(
                await vscode.commands.executeCommand('secondGlance.keepBlock', fileUri.fsPath, keepBlock.blockId),
                true
            );
            assert.equal(await readText(fileUri), keptContent);
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);

            await writeText(fileUri, rejectedContent);
            await waitFor(() => document.getText() === rejectedContent, 'open editor to reload the external write');
            await waitForTrackedFile(api, fileUri.fsPath, rejectedContent);
            const revertBlock = api.getChangeBlocks(fileUri.fsPath)[0];
            assert.ok(revertBlock);
            assert.equal(
                await vscode.commands.executeCommand('secondGlance.revertBlock', fileUri.fsPath, revertBlock.blockId),
                true
            );
            assert.equal(await readText(fileUri), keptContent);
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
        } finally {
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    it('edits the working file inside the native side-by-side diff and keeps at the cursor', async () => {
        await writeText(fileUri, keptContent);
        await waitForTrackedFile(api, fileUri.fsPath, keptContent);

        await vscode.commands.executeCommand('secondGlance.showSideBySideDiff', fileUri.fsPath);
        await waitFor(
            () => vscode.window.activeTextEditor?.document.uri.toString() === fileUri.toString(),
            'diff editor to focus the editable working file'
        );
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        assert.ok(tab?.input instanceof vscode.TabInputTextDiff);
        assert.equal(tab.input.original.scheme, 'second-glance-original');
        assert.equal(tab.input.modified.toString(), fileUri.toString());

        // Edit through the diff editor's modified side, then save: Pending follows saved disk.
        const editor = vscode.window.activeTextEditor;
        const editedContent = `${keptContent}Edited in diff.\n`;
        const applied = await editor.edit(builder => builder.insert(editor.document.positionAt(keptContent.length), 'Edited in diff.\n'));
        assert.equal(applied, true, `edit applied; editor visible: ${vscode.window.visibleTextEditors.includes(editor)}`);
        assert.equal(editor.document.isDirty, true, `dirty after edit; text ${JSON.stringify(editor.document.getText())}`);
        assert.ok(await editor.document.save());
        await waitForTrackedFile(api, fileUri.fsPath, editedContent);

        const block = api.getChangeBlocks(fileUri.fsPath)[0];
        assert.ok(block);
        const cursor = new vscode.Position(Math.max(0, block.startLine - 1), 0);
        editor.selection = new vscode.Selection(cursor, cursor);
        assert.equal(await vscode.commands.executeCommand('secondGlance.keepBlockAtCursor'), true);
        assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
        assert.equal(await readText(fileUri), editedContent);
    });

    it('reopens the same overview tab and leaves Pending untouched', async () => {
        await writeText(fileUri, keptContent);
        await waitForTrackedFile(api, fileUri.fsPath, keptContent);
        const open = () => vscode.commands.executeCommand('secondGlance.openOverview');
        await open();
        await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputWebview,
            'the overview to become active');
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        await open();
        assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, tab);
        assert.equal(api.getChangeBlocks(fileUri.fsPath).length, 1);
    });

    it('creates and removes real proposed inline review surfaces', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('reviewMode', 'blocks', vscode.ConfigurationTarget.Global);
        try {
            assert.equal(typeof vscode.window.createWebviewTextEditorInset, 'function');
            const replacedContent = originalContent.replace('Baseline text.', 'Reviewed text.');
            await writeText(fileUri, replacedContent);
            await waitForTrackedFile(api, fileUri.fsPath, replacedContent);

            const document = await vscode.workspace.openTextDocument(fileUri);
            await vscode.window.showTextDocument(document);
            // The short old line shares its row with the toolbar. File actions are in the editor title bar.
            await waitFor(() => {
                const status = api.getInlineReviewStatus();
                return status.proposedApiAvailable &&
                    status.renderedEditors === 1 &&
                    status.fileToolbars === 0 &&
                    status.deletedLineInsets === 1 &&
                    status.hunkToolbars === 0;
            }, 'proposed inline review surfaces to render');

            const status = api.getInlineReviewStatus();
            assert.equal(status.activeInsets, 1);
            assert.deepEqual(status.insetHeights, [1]);
            assert.equal(status.draftEditors, 0);
            const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', fileUri);
            assert.equal(lenses.some(lens =>
                lens.command?.command === 'secondGlance.keepBlock' ||
                lens.command?.command === 'secondGlance.revertBlock'
            ), false);

            const block = api.getChangeBlocks(fileUri.fsPath)[0];
            assert.ok(block);
            assert.equal(
                await vscode.commands.executeCommand('secondGlance.keepBlock', fileUri.fsPath, block.blockId),
                true
            );
            await waitFor(async () => {
                const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', fileUri);
                return api.getInlineReviewStatus().activeInsets === 0 && lenses.length === 0;
            }, 'proposed inline review surfaces to disappear after Keep');
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
            assert.equal(await readText(fileUri), replacedContent);
        } finally {
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    it('wraps long old text in a measured inset and never anchors after a wrapping line', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        const editorConfig = vscode.workspace.getConfiguration('editor');
        await config.update('reviewMode', 'blocks', vscode.ConfigurationTarget.Global);
        await editorConfig.update('wordWrap', 'on', vscode.ConfigurationTarget.Global);
        try {
            // A long guide: each paragraph is one long physical line.
            const sentence = 'City buses occasionally take people to different central bookstores from several stations. ';
            const intro = sentence.repeat(6).trim();
            const oldParagraph = sentence.repeat(8).trim();
            const newParagraph = oldParagraph.replace('several stations', 'many stations');
            // End the first block with a short row so the toolbar fits regardless of the wrap point.
            const baseline = `# Paper\n\n${oldParagraph}\nDraft.\n${intro}\n${oldParagraph}\n`;
            const edited = `# Paper\n\n${newParagraph}\nFinal.\n${intro}\n${newParagraph}\n`;
            await resetBaseline(api, fileUri, baseline);
            await writeText(fileUri, edited);
            await waitForTrackedFile(api, fileUri.fsPath, edited);

            const document = await vscode.workspace.openTextDocument(fileUri);
            await vscode.window.showTextDocument(document);

            // The first paragraph follows a blank line, so its inset is safe. The webview measures
            // the wrapped old paragraph and the host grows the inset beyond one row per line.
            await waitFor(() => {
                const status = api.getInlineReviewStatus();
                return status.activeInsets === 1 && status.insetHeights[0] > 2 && status.wrapColumns.length === 1;
            }, 'measured inset height for wrapped old text');

            // The inset reproduces the editor's own soft wrap: the columns it derived from its width
            // and the ported algorithm predict exactly where the editor breaks the new paragraph,
            // and the old paragraph gets one inset row per predicted display row.
            const [columns] = api.getInlineReviewStatus().wrapColumns;
            const breakOptions = { columns, tabSize: 4, halfWidth: 1, fullWidth: 2, wrappingIndent: 'same', keepAll: false };
            const editorBreaks = await editorWrapOffsets(document, 2);
            assert.ok(editorBreaks.length >= 2, `the paragraph wraps in the editor (${editorBreaks.length} breaks)`);
            assert.deepEqual(editorBreaks, computeLineBreaks(newParagraph, breakOptions).breaks);
            await waitFor(
                () => api.getInlineReviewStatus().insetHeights[0] === 2 + computeLineBreaks(oldParagraph, breakOptions).breaks.length,
                'inset rows to match the wrapped paragraph plus one short row'
            );

            // The second changed paragraph follows a long wrapping line: CodeLens instead of an inset.
            const status = api.getInlineReviewStatus();
            assert.equal(status.unanchoredBlocks, 1);
            const blocks = api.getChangeBlocks(fileUri.fsPath);
            assert.equal(blocks.length, 2);
            const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', fileUri);
            const keepTargets = lenses
                .filter(lens => lens.command?.command === 'secondGlance.keepBlock')
                .map(lens => lens.command.arguments[1]);
            assert.deepEqual(keepTargets, [blocks[1].blockId]);
        } finally {
            await editorConfig.update('wordWrap', undefined, vscode.ConfigurationTarget.Global);
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    it('keeps old text near the cursor and offers Show old text after scrolling past the inset limit', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('reviewMode', 'blocks', vscode.ConfigurationTarget.Global);
        try {
            const text = word => Array.from({ length: 30 }, (_, i) => word + ' ' + i + '\nanchor ' + i).join('\n');
            await resetBaseline(api, fileUri, text('old'));
            await writeText(fileUri, text('new'));
            await waitForTrackedFile(api, fileUri.fsPath, text('new'));
            // A pending reload of the previous test's document can move a selection to EOF.
            const document = await vscode.workspace.openTextDocument(fileUri);
            await waitFor(() => document.getText() === text('new'), 'editor to load the 30 changed blocks');
            const editor = await vscode.window.showTextDocument(document, { selection: new vscode.Range(0, 0, 0, 0) });
            const blocks = api.getChangeBlocks(fileUri.fsPath);
            const last = blocks[29];
            const lenses = () => vscode.commands.executeCommand('vscode.executeCodeLensProvider', fileUri);
            const oldTextLink = (list, block) => list.find(lens =>
                lens.command?.command === 'secondGlance.goToBlock' && lens.command.arguments[1] === block.blockId &&
                lens.range.start.line === block.startLine - 1);
            await waitFor(async () => api.getInlineReviewStatus().activeInsets === 12 &&
                oldTextLink(await lenses(), last), 'first twelve insets');
            editor.revealRange(new vscode.Range(58, 0, 58, 0), vscode.TextEditorRevealType.InCenter);
            await waitFor(() => editor.visibleRanges.some(range => range.contains(new vscode.Position(58, 0))), 'scroll to end');
            const show = oldTextLink(await lenses(), last);
            assert.ok(show, 'scrolling alone leaves the last block on CodeLens');
            await vscode.commands.executeCommand(show.command.command, ...show.command.arguments);
            await waitFor(async () => {
                const list = await lenses();
                return oldTextLink(list, blocks[0]) && !oldTextLink(list, last);
            }, 'swap the last block into the inset budget');
            await vscode.commands.executeCommand('secondGlance.nextBlock');
            await waitFor(async () => oldTextLink(await lenses(), last), 'wrap to the first block');
            await vscode.commands.executeCommand('secondGlance.previousBlock');
            await waitFor(async () => oldTextLink(await lenses(), blocks[0]), 'wrap back to the last block');
            assert.equal(api.getInlineReviewStatus().deletedLineInsets, 12);
        } finally {
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    it('shows old text while typing and keeps the same inset once the draft is saved', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('reviewMode', 'blocks', vscode.ConfigurationTarget.Global);
        try {
            const document = await vscode.workspace.openTextDocument(fileUri);
            const editor = await vscode.window.showTextDocument(document);
            await vscode.commands.executeCommand('workbench.action.files.revert');
            const start = document.getText().indexOf('Baseline');
            await editor.edit(builder => builder.replace(
                new vscode.Range(document.positionAt(start), document.positionAt(start + 'Baseline'.length)),
                'Draft'
            ));
            assert.equal(document.isDirty, true);

            // The unsaved draft shows the replaced baseline line, read-only, and Pending is unchanged.
            await waitFor(() => {
                const status = api.getInlineReviewStatus();
                return status.draftEditors === 1 && status.deletedLineInsets === 1;
            }, 'draft preview inset while typing');
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);

            assert.equal(await document.save(), true);
            await waitFor(() => {
                const status = api.getInlineReviewStatus();
                return status.draftEditors === 0 && status.deletedLineInsets === 1 &&
                    api.getChangeBlocks(fileUri.fsPath).length === 1;
            }, 'saved Pending review in the same inset');
        } finally {
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    it('rejects an unsaved block in the buffer only and keeps it by saving first', async () => {
        const document = await vscode.workspace.openTextDocument(fileUri);
        const editor = await vscode.window.showTextDocument(document);
        await vscode.commands.executeCommand('workbench.action.files.revert');
        const replaceWord = async (from, to) => {
            const start = document.getText().indexOf(from);
            assert.ok(start >= 0);
            await editor.edit(builder => builder.replace(
                new vscode.Range(document.positionAt(start), document.positionAt(start + from.length)),
                to
            ));
            const line = document.positionAt(start).line;
            editor.selection = new vscode.Selection(line, 0, line, 0);
        };

        // Reject: the buffer returns to the baseline text; disk and Pending are untouched.
        await replaceWord('Baseline', 'Draft');
        assert.equal(await vscode.commands.executeCommand('secondGlance.rejectBlockAtCursor'), true);
        assert.equal(document.getText(), originalContent);
        assert.equal(await readText(fileUri), originalContent);
        assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);

        // Keep: the draft is saved first, then that block becomes the baseline.
        await replaceWord('Baseline', 'Kept draft');
        const kept = document.getText();
        assert.equal(await vscode.commands.executeCommand('secondGlance.keepBlockAtCursor'), true);
        assert.equal(document.isDirty, false);
        assert.equal(await readText(fileUri), kept);
        assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);

        // Reject All on a draft restores the baseline in the buffer, undoably.
        await replaceWord('Kept draft', 'Another draft');
        assert.equal(await vscode.commands.executeCommand('secondGlance.rejectActiveFile'), true);
        assert.equal(document.getText(), kept);
        await vscode.commands.executeCommand('undo');
        assert.match(document.getText(), /Another draft/);
        await vscode.commands.executeCommand('workbench.action.files.revert');
    });

    it('offers Word style Reject and Keep lenses on an unsaved draft for that buffer version only', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('reviewMode', 'trackChanges', vscode.ConfigurationTarget.Global);
        try {
            const document = await vscode.workspace.openTextDocument(fileUri);
            const editor = await vscode.window.showTextDocument(document);
            const replaceWord = async (from, to) => {
                const start = document.getText().indexOf(from);
                assert.ok(start >= 0);
                await editor.edit(builder => builder.replace(
                    new vscode.Range(document.positionAt(start), document.positionAt(start + from.length)),
                    to
                ));
            };
            const draftLens = async command => {
                let found;
                await waitFor(async () => {
                    const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', fileUri);
                    found = lenses?.find(lens => lens.command?.command === command &&
                        lens.command.arguments?.[2] === document.version);
                    return found;
                }, `${command} lens for the draft`);
                return found;
            };

            // Reject from the lens edits the buffer only.
            await replaceWord('Baseline', 'Draft');
            const reject = await draftLens('secondGlance.rejectDraftBlock');
            assert.equal(await vscode.commands.executeCommand(reject.command.command, ...reject.command.arguments), true);
            assert.equal(document.getText(), originalContent);
            assert.equal(await readText(fileUri), originalContent);
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);

            // A lens drawn for an older buffer version refuses instead of acting on newer text.
            await replaceWord('Baseline', 'Kept draft');
            const stale = await draftLens('secondGlance.keepDraftBlock');
            await replaceWord('Kept draft', 'Later draft');
            assert.equal(await vscode.commands.executeCommand(stale.command.command, ...stale.command.arguments), false);
            assert.equal(document.isDirty, true);
            assert.equal(await readText(fileUri), originalContent);

            // Keep from a current lens saves first and leaves nothing Pending.
            const keep = await draftLens('secondGlance.keepDraftBlock');
            assert.equal(await vscode.commands.executeCommand(keep.command.command, ...keep.command.arguments), true);
            assert.equal(document.isDirty, false);
            assert.match(await readText(fileUri), /Later draft/);
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
        } finally {
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    it('steps between the blocks of an unsaved draft', async () => {
        const document = await vscode.workspace.openTextDocument(fileUri);
        const editor = await vscode.window.showTextDocument(document);
        try {
            await editor.edit(builder => {
                builder.replace(new vscode.Range(0, 2, 0, 8), 'Draft');
                builder.replace(new vscode.Range(2, 0, 2, 8), 'Draft');
            });
            editor.selection = new vscode.Selection(0, 0, 0, 0);

            // Blocks that exist only in the buffer are still navigable while typing.
            await vscode.commands.executeCommand('secondGlance.nextBlock');
            assert.equal(editor.selection.active.line, 2);
            await vscode.commands.executeCommand('secondGlance.previousBlock');
            assert.equal(editor.selection.active.line, 0);
        } finally {
            await vscode.commands.executeCommand('workbench.action.files.revert');
        }
    });

    describe('stopping review of a file or folder', () => {
        const { changeRules, readRules, saveRules } = require('../../out/projectScope.js');
        const { PendingReviewPanel } = require('../../out/pendingReviewPanel.js');
        let outputName;
        let outputDir;
        let outputFile;
        let caseNumber = 0;
        let gitignoreUri;
        let gitignoreBefore;

        beforeEach(async () => {
            const root = path.dirname(fileUri.fsPath);
            // A fresh folder per case: the watcher merges a quick delete and re-create of the
            // same path into one change event, which a non-member path does not turn into Pending.
            outputName = `exclusion-output-${++caseNumber}`;
            outputDir = vscode.Uri.file(path.join(root, outputName));
            outputFile = vscode.Uri.joinPath(outputDir, 'run.csv');
            gitignoreUri = vscode.Uri.file(path.join(root, '.gitignore'));
            gitignoreBefore = await readText(gitignoreUri).catch(() => undefined);
            await mkdir(outputDir.fsPath, { recursive: true });
            await writeText(outputFile, 'step,loss\n1,0.5\n');
            await waitFor(async () => (await api.getTrackedChangesAfterFlush())
                .some(change => change.filePath === outputFile.fsPath), 'the output file in Pending');
        });

        afterEach(async () => {
            const config = vscode.workspace.getConfiguration('secondGlance');
            saveRules(path.dirname(fileUri.fsPath), []);
            // The fixture workspace switches .gitignore rules off; the .gitignore cases turn them on.
            await config.update('useGitIgnoreExcludes', false, vscode.ConfigurationTarget.Workspace);
            if (gitignoreBefore === undefined) {
                await rm(gitignoreUri.fsPath, { force: true });
            } else {
                await writeText(gitignoreUri, gitignoreBefore);
            }
            await api.tracker.reloadIgnoreRules();
            await rm(outputDir.fsPath, { recursive: true, force: true });
        });

        const pendingHasOutput = async () => (await api.getTrackedChangesAfterFlush())
            .some(change => change.filePath === outputFile.fsPath);
        const useGitignoreRules = () => vscode.workspace.getConfiguration('secondGlance')
            .update('useGitIgnoreExcludes', true, vscode.ConfigurationTarget.Workspace);

        it('saves an anchored local rule without touching settings or Git', async () => {
            const root = path.dirname(fileUri.fsPath);
            assert.equal(await vscode.commands.executeCommand('secondGlance.excludeFromReview', outputDir), true);
            assert.equal(vscode.workspace.getConfiguration('secondGlance').inspect('watchExclude')?.workspaceValue, undefined);
            assert.equal(readRules(root)[0].pattern, '/' + outputName + '/');
            assert.equal(await pendingHasOutput(), false);
            assert.equal(await readText(gitignoreUri).catch(() => undefined), gitignoreBefore);
        });

        it('shows CLI exclusions and starts again at saved disk from the Pending footer', async () => {
            const root = path.dirname(fileUri.fsPath);
            changeRules(root, 'ignore', ['/' + outputName + '/'], 'helper', 'generated');
            await waitFor(async () => !await pendingHasOutput(), 'CLI changes without reloading');
            const panel = new PendingReviewPanel(vscode.Uri.file(root), api.tracker);
            const entry = () => panel.buildState().scope.find(item => item.file === outputFile.fsPath);
            assert.equal(entry().author, 'helper');
            assert.equal(entry().reason, 'generated');
            await writeText(outputFile, 'during exclusion');
            await panel.handleMessage({ command: 'trackAgain', filePath: outputFile.fsPath });
            assert.ok(entry().since);
            assert.equal(await pendingHasOutput(), false);
            await writeText(outputFile, 'after');
            await waitFor(pendingHasOutput, 'edited after resuming');
            assert.equal(api.tracker.getOriginalContent(outputFile.fsPath), 'during exclusion');
            panel.dispose();
        });

        it('edits a single project rule in the scope panel and preserves assistant rules', async () => {
            const root = path.dirname(fileUri.fsPath);
            const { WatchExcludePanel } = require('../../out/watchExcludePanel.js');
            const config = vscode.workspace.getConfiguration('secondGlance');
            const before = config.inspect('watchExclude')?.globalValue;
            changeRules(root, 'ignore', ['*.tmp'], 'helper');
            const panel = WatchExcludePanel.createOrShow(vscode.Uri.file(root), api.tracker);
            try {
                await panel.handleMessage({ command: 'reload', root });
                const patterns = ['/' + outputName + '/'];
                await panel.handleMessage({ command: 'add', root, kind: 'ignore', patterns });
                const rules = readRules(root);
                assert.equal(rules[1].author, 'user');
                assert.equal(await pendingHasOutput(), false);
                await panel.handleMessage({ command: 'delete', root, kind: 'ignore', patterns, time: rules[1].time });
                assert.deepEqual(readRules(root), [rules[0]]);
                assert.equal(rules[0].author, 'helper');
                assert.deepEqual(vscode.workspace.getConfiguration('secondGlance').inspect('watchExclude')?.globalValue, before);
            } finally {
                panel.dispose();
            }
        });

        it('applies a hand-edited .gitignore without a restart', async () => {
            await useGitignoreRules();
            assert.equal(await pendingHasOutput(), true);
            await writeText(gitignoreUri, `${gitignoreBefore ?? ''}\n/${outputName}/\n`);
            await waitFor(async () => !await pendingHasOutput(), 'the output file to leave Pending');
        });
    });

    it('redraws the blocks after switching to the review diff tab and back', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('reviewMode', 'blocks', vscode.ConfigurationTarget.Global);
        try {
            const replacedContent = originalContent.replace('Baseline text.', 'Switched text.');
            await writeText(fileUri, replacedContent);
            await waitForTrackedFile(api, fileUri.fsPath, replacedContent);
            const document = await vscode.workspace.openTextDocument(fileUri);
            await vscode.window.showTextDocument(document);
            await waitFor(() => api.getInlineReviewStatus().deletedLineInsets === 1, 'blocks in the plain tab');

            // The diff tab stays open in the background after switching back to the plain tab.
            await vscode.commands.executeCommand('secondGlance.showNativeInlineDiff', fileUri.fsPath);
            await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff,
                'the review diff tab');
            // The native diff draws its own old lines; no inset may appear in its modified side.
            await waitFor(() => api.getInlineReviewStatus().activeInsets === 0, 'no insets inside the review diff');
            await new Promise(resolve => setTimeout(resolve, 500));
            assert.equal(api.getInlineReviewStatus().activeInsets, 0);
            await vscode.window.showTextDocument(document);
            await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputText,
                'the plain tab again');
            await waitFor(() => api.getInlineReviewStatus().deletedLineInsets === 1, 'blocks redrawn in the plain tab');
        } finally {
            await config.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    it('cycles the three review modes live, each with only its own surfaces', async () => {
        const config = () => vscode.workspace.getConfiguration('secondGlance');
        const replacedContent = originalContent.replace('Baseline text.', 'Styled text.');
        await writeText(fileUri, replacedContent);
        await waitForTrackedFile(api, fileUri.fsPath, replacedContent);
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(fileUri));
        const blockLenses = async () => (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', fileUri))
            .filter(lens => lens.command?.command === 'secondGlance.keepBlock').length;
        try {
            assert.equal(config().get('reviewMode'), 'gitDiff');
            assert.equal(await blockLenses(), 0, 'Git Diff shows no text buttons by default');
            await config().update('gitDiffCodeLens', true, vscode.ConfigurationTarget.Global);
            await waitFor(async () => await blockLenses() === 1, 'Git Diff text buttons once enabled');

            assert.equal(await vscode.commands.executeCommand('secondGlance.toggleReviewStyle'), 'blocks');
            await waitFor(async () => api.getInlineReviewStatus().deletedLineInsets === 1 && await blockLenses() === 0,
                'Cursor/Zed insets with floating buttons only');
            await config().update('blocksButtonStyle', 'codeLens', vscode.ConfigurationTarget.Global);
            await waitFor(async () => api.getInlineReviewStatus().deletedLineInsets === 1 && await blockLenses() === 1,
                'Cursor/Zed insets with text buttons');

            assert.equal(await vscode.commands.executeCommand('secondGlance.toggleReviewStyle'), 'trackChanges');
            await waitFor(async () => api.getInlineReviewStatus().activeInsets === 0 && await blockLenses() === 1,
                'track changes text buttons without insets');

            assert.equal(await vscode.commands.executeCommand('secondGlance.toggleReviewStyle'), 'gitDiff');
            assert.equal(config().get('reviewMode'), 'gitDiff');
        } finally {
            for (const key of ['reviewMode', 'gitDiffCodeLens', 'blocksButtonStyle']) {
                await config().update(key, undefined, vscode.ConfigurationTarget.Global);
            }
        }
    });

    it('opens a Pending file as the native inline diff unless the plain file is asked for', async () => {
        const config = vscode.workspace.getConfiguration('secondGlance');
        await config.update('openPendingFilesAsDiff', true, vscode.ConfigurationTarget.Global);
        const otherUri = vscode.Uri.file(path.join(path.dirname(fileUri.fsPath), 'redirect-other.md'));
        try {
            await writeText(otherUri, 'unchanged\n');
            const edited = `${originalContent}Pending line.\n`;
            await writeText(fileUri, edited);
            await waitForTrackedFile(api, fileUri.fsPath, edited);
            const activeInput = () => vscode.window.tabGroups.activeTabGroup.activeTab?.input;
            const isPendingDiff = () => {
                const input = activeInput();
                return input instanceof vscode.TabInputTextDiff &&
                    input.original.scheme === 'second-glance-original' &&
                    input.modified.toString() === fileUri.toString();
            };
            const plainTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
                tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === fileUri.toString()
            );

            // A file without Pending stays a plain tab; a preview of the Pending file replaces it.
            await vscode.window.showTextDocument(otherUri, { preview: true });
            assert.ok(activeInput() instanceof vscode.TabInputText);
            await vscode.window.showTextDocument(fileUri, { preview: true, selection: new vscode.Range(2, 0, 2, 4) });
            await waitFor(isPendingDiff, 'the Pending file to reopen as the native diff');
            await waitFor(() => plainTabs().length === 0, 'the plain tab to close');
            await waitFor(() => vscode.window.activeTextEditor?.selection.start.line === 2, `the requested position is kept (${vscode.window.activeTextEditor?.document.uri.toString()} ${vscode.window.activeTextEditor?.selection.start.line})`);

            // Open File asks for the plain tab explicitly.
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
            await vscode.commands.executeCommand('secondGlance.openOriginalFile', fileUri.fsPath);
            await new Promise(resolve => setTimeout(resolve, 300));
            const describeTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs.map(tab => `${group.viewColumn}:${tab.input?.constructor?.name}:${tab.input?.uri ?? tab.input?.modified}`)).join(' ; ');
            assert.equal(plainTabs().length, 1, describeTabs());
            assert.ok(!isPendingDiff());

            // A dirty buffer is never moved.
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
            await config.update('openPendingFilesAsDiff', false, vscode.ConfigurationTarget.Global);
            const editor = await vscode.window.showTextDocument(fileUri);
            await editor.edit(builder => builder.insert(new vscode.Position(0, 0), 'x'));
            await config.update('openPendingFilesAsDiff', true, vscode.ConfigurationTarget.Global);
            await vscode.window.showTextDocument(editor.document, vscode.ViewColumn.Beside);
            await new Promise(resolve => setTimeout(resolve, 300));
            assert.equal(plainTabs().length, 2);
            await vscode.commands.executeCommand('workbench.action.files.revert');
        } finally {
            await config.update('openPendingFilesAsDiff', false, vscode.ConfigurationTarget.Global);
            await vscode.workspace.fs.delete(otherUri);
        }
    });

    it('shows every editor save and outside write as its own History entry with a comparison', async () => {
        const historyUri = vscode.Uri.joinPath(vscode.Uri.file(path.dirname(fileUri.fsPath)), `history-${Date.now()}.md`);
        await resetBaselines(api, [[historyUri, 'p1\n\np2\n']]);
        try {
            const editor = await vscode.window.showTextDocument(historyUri);
            for (const text of ['p1 one', 'p1 one two']) {
                await editor.edit(builder => builder.replace(editor.document.lineAt(0).range, text));
                assert.equal(await editor.document.save(), true);
                await waitForTrackedFile(api, historyUri.fsPath, editor.document.getText());
            }
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
            await writeText(historyUri, 'p1 one two\n\np2 agent\n');
            await waitForTrackedFile(api, historyUri.fsPath, 'p1 one two\n\np2 agent\n');

            let timeline;
            await waitFor(async () => {
                timeline = await vscode.commands.executeCommand('secondGlance.provideHistoryTimeline', historyUri);
                return timeline.items.length === 3;
            }, 'three History entries');
            const [outside, secondSave, firstSave] = timeline.items;
            assert.equal(outside.iconPath.id, 'terminal');
            assert.equal(outside.label, 'p2 agent');
            assert.deepEqual([secondSave.iconPath.id, firstSave.iconPath.id], ['edit', 'edit']);
            assert.deepEqual([secondSave.label, firstSave.label], ['p1 one two', 'p1 one']);
            assert.equal(firstSave.description, '+1 −1');

            const texts = async item => Promise.all(item.command.arguments.slice(0, 2)
                .map(async uri => (await vscode.workspace.openTextDocument(uri)).getText()));
            assert.deepEqual(await texts(firstSave), ['p1\n\np2\n', 'p1 one\n\np2\n']);
            assert.deepEqual(await texts(secondSave), ['p1 one\n\np2\n', 'p1 one two\n\np2\n']);
            assert.deepEqual(await texts(outside), ['p1 one two\n\np2\n', 'p1 one two\n\np2 agent\n']);
        } finally {
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
            await vscode.workspace.fs.delete(historyUri);
        }
    });

    it('keeps only the selected word of a paragraph in the native diff', async () => {
        const baseline = 'We booked two rooms near the west gate.\n';
        const edited = 'We booked four rooms near the east gate.\n';
        await resetBaseline(api, fileUri, baseline);
        await writeText(fileUri, edited);
        await waitForTrackedFile(api, fileUri.fsPath, edited);
        const selected = baseline.replace('two', 'four');
        const selection = {
            originalUri: fileUri.with({ scheme: 'second-glance-original' }),
            modifiedUri: fileUri,
            originalWithModifiedChanges: selected
        };
        assert.equal(await vscode.commands.executeCommand('secondGlance.keepDiffHunk', selection), true);
        assert.equal(api.getTrackedChanges().find(file => file.filePath === fileUri.fsPath).originalContent, selected);
        assert.equal(await readText(fileUri), edited);
    });

    it('keeps one hunk from the native diff editor gutter without touching the working file', async () => {
        const baseline = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';
        const edited = 'ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n';
        await resetBaseline(api, fileUri, baseline);
        await writeText(fileUri, edited);
        await waitForTrackedFile(api, fileUri.fsPath, edited);
        assert.equal(api.getChangeBlocks(fileUri.fsPath).length, 2);

        // The gutter passes the baseline with only the clicked hunk applied.
        const originalUri = fileUri.with({ scheme: 'second-glance-original' });
        const copy = () => vscode.commands.executeCommand('secondGlance.copyDiffHunk', {
            originalUri,
            modifiedUri: fileUri,
            originalWithModifiedChanges: 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n'
        });
        // Windows can drop the write while another process has the clipboard open, even
        // though writeText resolves. Reading again alone cannot recover a dropped write.
        let copied, clipboard;
        await waitFor(async () => {
            copied = await copy();
            clipboard = await vscode.env.clipboard.readText();
            return clipboard !== '';
        }, 'the copied hunk to reach the system clipboard');
        assert.ok(copied.endsWith('@@ -7,1 +7,1 @@\n[-seven-]{+SEVEN+}'), copied);
        assert.doesNotMatch(copied, /ONE/, 'Only the clicked block is copied');
        assert.equal(clipboard, copied);
        assert.equal(api.getChangeBlocks(fileUri.fsPath).length, 2, 'Copying changes no review state');
        assert.equal(await vscode.commands.executeCommand('secondGlance.keepDiffHunk', {
            originalUri,
            modifiedUri: fileUri,
            originalWithModifiedChanges: 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n'
        }), true);
        const remaining = api.getChangeBlocks(fileUri.fsPath);
        assert.equal(remaining.length, 1);
        assert.equal(remaining[0].startLine, 7);
        assert.equal(await readText(fileUri), edited, 'Keep never rewrites the working file');

        // A context for another file or another diff is ignored.
        assert.equal(await vscode.commands.executeCommand('secondGlance.keepDiffHunk', {
            originalUri: fileUri.with({ scheme: 'git' }),
            modifiedUri: fileUri,
            originalWithModifiedChanges: edited
        }), false);
        assert.equal(api.getChangeBlocks(fileUri.fsPath).length, 1);
    });

    it('offers Keep and Reject as quick fixes, even for a deleted first line', async () => {
        // VS Code's diff editor shrinks the hunk toolbar of a block at the first line, so the
        // quick fix (Ctrl+.) is the entry that always reaches it.
        const baseline = '\none\ntwo\nthree\n';
        const edited = 'one\ntwo\nTHREE\n';
        await resetBaseline(api, fileUri, baseline);
        await writeText(fileUri, edited);
        await waitForTrackedFile(api, fileUri.fsPath, edited);
        assert.equal(api.getChangeBlocks(fileUri.fsPath).length, 2);
        try {
            const document = await vscode.workspace.openTextDocument(fileUri);
            await vscode.window.showTextDocument(document);
            // A document an earlier test opened catches up with the disk write asynchronously.
            await waitFor(() => document.getText() === edited, 'the open document to show the written text');
            const fixes = await vscode.commands.executeCommand(
                'vscode.executeCodeActionProvider', fileUri, new vscode.Range(0, 0, 0, 0), vscode.CodeActionKind.QuickFix.value
            );
            const ours = fixes.filter(fix => fix.command?.command?.startsWith('secondGlance.'));
            assert.deepEqual(ours.map(fix => fix.command.command), ['secondGlance.keepBlock', 'secondGlance.revertBlock']);
            await vscode.commands.executeCommand(ours[0].command.command, ...ours[0].command.arguments);
            const remaining = api.getChangeBlocks(fileUri.fsPath);
            assert.equal(remaining.length, 1, 'Only the deleted first line was kept');
            assert.equal(remaining[0].startLine, 3);
            assert.equal(await readText(fileUri), edited, 'Keep never rewrites the working file');
        } finally {
            await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        }
    });

    it('keeps an agent round, a human save, then partially reviews the next agent round', async () => {
        const agentRoundOne = originalContent.replace('Baseline text.', 'Agent draft.');
        await writeText(fileUri, agentRoundOne);
        await waitForTrackedFile(api, fileUri.fsPath, agentRoundOne);
        await keepAllCurrentBlocks(api, fileUri.fsPath);
        assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);

        const document = await vscode.workspace.openTextDocument(fileUri);
        const editor = await vscode.window.showTextDocument(document);
        await waitFor(
            () => document.getText() === agentRoundOne,
            'the reopened clean document to observe the first agent round'
        );
        // The cached model can hold the new text with an older disk timestamp after rapid
        // external writes; revert so VS Code does not reject the save as "File Modified Since".
        await vscode.commands.executeCommand('workbench.action.files.revert');
        assert.equal(await editor.edit(builder => {
            builder.insert(document.positionAt(document.getText().length), '\nHuman note.\n');
        }), true);
        assert.equal(await document.save(), true);
        await waitForTrackedFile(api, fileUri.fsPath, document.getText());
        await keepAllCurrentBlocks(api, fileUri.fsPath);
        const afterHuman = document.getText();
        assert.match(afterHuman, /Agent draft\./);
        assert.match(afterHuman, /Human note\./);

        const agentRoundTwo = `${afterHuman}\nAgent tail.\n`.replace('Agent draft.', 'Agent final.');
        await writeText(fileUri, agentRoundTwo);
        await waitFor(() => document.getText() === agentRoundTwo, 'open editor to reload the second agent round');
        await waitForTrackedFile(api, fileUri.fsPath, agentRoundTwo);
        const blocks = api.getChangeBlocks(fileUri.fsPath);
        assert.equal(blocks.length, 2);
        const modifiedDraft = blocks.find(block => block.changes.some(change => change.newText === 'Agent final.'));
        assert.ok(modifiedDraft);
        assert.equal(
            await vscode.commands.executeCommand('secondGlance.revertBlock', fileUri.fsPath, modifiedDraft.blockId),
            true
        );
        await keepAllCurrentBlocks(api, fileUri.fsPath);

        const finalContent = await readText(fileUri);
        assert.match(finalContent, /Agent draft\./);
        assert.doesNotMatch(finalContent, /Agent final\./);
        assert.match(finalContent, /Human note\./);
        assert.match(finalContent, /Agent tail\./);
        assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
    });

    it('selectively reviews distant and repeated hunks in a long file', async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder);
        const longFileUri = vscode.Uri.joinPath(workspaceFolder.uri, 'long-review.md');
        const baselineLines = Array.from({ length: 220 }, (_, index) => `line ${index + 1}`);
        baselineLines[29] = 'repeated template';
        baselineLines[169] = 'repeated template';
        const longBaseline = `${baselineLines.join('\n')}\n`;
        try {
            await resetBaseline(api, longFileUri, longBaseline);

            const resultLines = [...baselineLines];
            resultLines[19] = 'agent change 20';
            resultLines[29] = 'repeated changed';
            resultLines[79] = 'agent change 80';
            resultLines[139] = 'agent change 140';
            resultLines[169] = 'repeated changed';
            resultLines.splice(199, 0, 'agent inserted near 200');
            resultLines.splice(210, 1);
            const longResult = `${resultLines.join('\n')}\n`;
            await writeText(longFileUri, longResult);
            await waitForTrackedFile(api, longFileUri.fsPath, longResult);

            const [trackedLongChange] = (await api.getTrackedChangesAfterFlush())
                .filter(change => path.resolve(change.filePath) === path.resolve(longFileUri.fsPath));
            assert.ok(trackedLongChange);
            assert.equal(
                trackedLongChange.originalContent,
                longBaseline,
                'The long-file round must diff against the baseline captured after reset'
            );
            const blocks = api.getChangeBlocks(longFileUri.fsPath);
            assert.ok(
                blocks.length >= 6,
                `Expected at least six distant hunks, received ${blocks.length}: ${JSON.stringify(blocks)}`
            );
            assert.equal(
                blocks.filter(block => block.changes.some(change => change.newText === 'repeated changed')).length,
                2
            );
            const middleBlock = blocks.find(block => block.changes.some(change => change.newText === 'agent change 140'));
            assert.ok(middleBlock);
            assert.equal(
                await vscode.commands.executeCommand('secondGlance.revertBlock', longFileUri.fsPath, middleBlock.blockId),
                true
            );
            await keepAllCurrentBlocks(api, longFileUri.fsPath);

            const finalLines = (await readText(longFileUri)).split('\n');
            assert.equal(finalLines[19], 'agent change 20');
            assert.equal(finalLines[29], 'repeated changed');
            assert.equal(finalLines[79], 'agent change 80');
            assert.equal(finalLines[139], 'line 140');
            assert.equal(finalLines[169], 'repeated changed');
            assert.ok(finalLines.includes('agent inserted near 200'));
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
        } finally {
            await vscode.workspace.fs.delete(longFileUri, { useTrash: false });
        }
    });

    it('keeps multi-file baselines independent across mixed human and agent rounds', async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder);
        const multiRoot = vscode.Uri.joinPath(workspaceFolder.uri, 'multi-file-review');
        const fileA = vscode.Uri.joinPath(multiRoot, 'one', 'shared.md');
        const fileB = vscode.Uri.joinPath(multiRoot, 'two', 'shared.md');
        const fileC = vscode.Uri.joinPath(multiRoot, 'three', 'notes.md');

        const baselineA = 'A baseline\nA stable\n';
        const baselineBLines = Array.from({ length: 60 }, (_, index) => `B line ${index + 1}`);
        baselineBLines[9] = 'repeated marker';
        baselineBLines[39] = 'repeated marker';
        const baselineB = `${baselineBLines.join('\n')}\n`;
        const baselineCLines = Array.from({ length: 24 }, (_, index) => `C line ${index + 1}`);
        const baselineC = `${baselineCLines.join('\n')}\n`;

        try {
            await resetBaselines(api, [
                [fileA, baselineA],
                [fileB, baselineB],
                [fileC, baselineC]
            ]);

            const agentRoundOneA = baselineA.replace('A baseline', 'A agent round one');
            const agentRoundOneBLines = [...baselineBLines];
            agentRoundOneBLines[1] = 'B agent change to revert';
            agentRoundOneBLines[39] = 'repeated marker changed';
            const agentRoundOneB = `${agentRoundOneBLines.join('\n')}\n`;
            const agentRoundOneCLines = [...baselineCLines];
            agentRoundOneCLines[2] = 'C agent round one';
            const agentRoundOneC = `${agentRoundOneCLines.join('\n')}\n`;

            await Promise.all([
                writeText(fileA, agentRoundOneA),
                writeText(fileB, agentRoundOneB),
                writeText(fileC, agentRoundOneC)
            ]);
            await waitForTrackedFiles(api, new Map([
                [fileA.fsPath, agentRoundOneA],
                [fileB.fsPath, agentRoundOneB],
                [fileC.fsPath, agentRoundOneC]
            ]));

            await keepAllCurrentBlocks(api, fileA.fsPath);
            const blockToRevertInB = api.getChangeBlocks(fileB.fsPath)
                .find(block => block.changes.some(change => change.newText === 'B agent change to revert'));
            assert.ok(blockToRevertInB);
            assert.equal(
                await vscode.commands.executeCommand(
                    'secondGlance.revertBlock',
                    fileB.fsPath,
                    blockToRevertInB.blockId
                ),
                true
            );
            assert.equal((await api.getTrackedChangesAfterFlush()).length, 2, 'B and C must remain Pending');

            const documentB = await vscode.workspace.openTextDocument(fileB);
            const editorB = await vscode.window.showTextDocument(documentB);
            assert.equal(await editorB.edit(builder => {
                builder.insert(documentB.positionAt(documentB.getText().length), 'Human B note.\n');
            }), true);
            assert.equal(await documentB.save(), true);
            const afterHumanB = documentB.getText();
            await waitForTrackedFile(api, fileB.fsPath, afterHumanB);

            const agentRoundTwoA = `${agentRoundOneA}A agent round two\n`;
            const agentRoundTwoCLines = [...agentRoundOneCLines];
            agentRoundTwoCLines[20] = 'C agent round two';
            const agentRoundTwoC = `${agentRoundTwoCLines.join('\n')}\n`;
            await Promise.all([
                writeText(fileA, agentRoundTwoA),
                writeText(fileC, agentRoundTwoC)
            ]);
            await waitForTrackedFiles(api, new Map([
                [fileA.fsPath, agentRoundTwoA],
                [fileB.fsPath, afterHumanB],
                [fileC.fsPath, agentRoundTwoC]
            ]));

            await keepAllCurrentBlocks(api, fileA.fsPath);
            await keepAllCurrentBlocks(api, fileB.fsPath);
            const roundTwoBlockInC = api.getChangeBlocks(fileC.fsPath)
                .find(block => block.changes.some(change => change.newText === 'C agent round two'));
            assert.ok(roundTwoBlockInC);
            assert.equal(
                await vscode.commands.executeCommand(
                    'secondGlance.revertBlock',
                    fileC.fsPath,
                    roundTwoBlockInC.blockId
                ),
                true
            );
            await keepAllCurrentBlocks(api, fileC.fsPath);

            const finalB = await readText(fileB);
            const finalC = await readText(fileC);
            assert.equal(await readText(fileA), agentRoundTwoA);
            assert.equal(finalB.split('\n')[1], baselineBLines[1]);
            assert.match(finalB, /repeated marker changed/);
            assert.match(finalB, /Human B note\./);
            assert.match(finalC, /C agent round one/);
            assert.doesNotMatch(finalC, /C agent round two/);
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);

            const expectedBaselines = new Map([
                [fileA.fsPath, agentRoundTwoA],
                [fileB.fsPath, finalB],
                [fileC.fsPath, finalC]
            ]);
            await Promise.all([
                writeText(fileA, `${agentRoundTwoA}probe A\n`),
                writeText(fileB, `${finalB}probe B\n`),
                writeText(fileC, `${finalC}probe C\n`)
            ]);
            await waitForTrackedFiles(api, new Map([
                [fileA.fsPath, `${agentRoundTwoA}probe A\n`],
                [fileB.fsPath, `${finalB}probe B\n`],
                [fileC.fsPath, `${finalC}probe C\n`]
            ]));
            const probeChanges = await api.getTrackedChangesAfterFlush();
            for (const [filePath, expectedBaseline] of expectedBaselines) {
                const change = probeChanges.find(candidate =>
                    path.resolve(candidate.filePath) === path.resolve(filePath)
                );
                assert.ok(change, `Expected a probe change for ${filePath}`);
                assert.equal(change.originalContent, expectedBaseline, `Expected an independent baseline for ${filePath}`);
                await keepAllCurrentBlocks(api, filePath);
            }
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
        } finally {
            if (api.isRecording()) {
                await api.stopRecording();
            }
            await vscode.workspace.fs.delete(multiRoot, { recursive: true, useTrash: false });
            await vscode.commands.executeCommand('secondGlance.clearDiffs');
        }
    });

    it('keeps the original baseline through overlapping unreviewed human and agent rounds', async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder);
        const overlapRoot = vscode.Uri.joinPath(workspaceFolder.uri, 'overlapping-unreviewed-rounds');
        const fileA = vscode.Uri.joinPath(overlapRoot, 'document-a.md');
        const fileB = vscode.Uri.joinPath(overlapRoot, 'document-b.md');
        const fileC = vscode.Uri.joinPath(overlapRoot, 'document-c.md');

        const baselineALines = Array.from({ length: 100 }, (_, index) => `A line ${index + 1}`);
        baselineALines[9] = 'A state baseline';
        baselineALines[69] = 'A tail baseline';
        const baselineA = `${baselineALines.join('\n')}\n`;
        const baselineBLines = Array.from({ length: 60 }, (_, index) => `B line ${index + 1}`);
        baselineBLines[4] = 'B state baseline';
        const baselineB = `${baselineBLines.join('\n')}\n`;
        const baselineC = 'C baseline\n';

        try {
            await resetBaselines(api, [
                [fileA, baselineA],
                [fileB, baselineB],
                [fileC, baselineC]
            ]);

            const agentOneALines = [...baselineALines];
            agentOneALines[9] = 'A state agent one';
            agentOneALines[69] = 'A tail agent one';
            const agentOneA = `${agentOneALines.join('\n')}\n`;
            const agentOneBLines = [...baselineBLines];
            agentOneBLines[4] = 'B state agent one';
            const agentOneB = `${agentOneBLines.join('\n')}\n`;
            await Promise.all([
                writeText(fileA, agentOneA),
                writeText(fileB, agentOneB)
            ]);
            await waitForTrackedFiles(api, new Map([
                [fileA.fsPath, agentOneA],
                [fileB.fsPath, agentOneB]
            ]));

            const documentA = await vscode.workspace.openTextDocument(fileA);
            const editorA = await vscode.window.showTextDocument(documentA);
            assert.equal(await editorA.edit(builder => {
                builder.replace(documentA.lineAt(9).range, 'A state human refinement');
            }), true);
            assert.equal(await documentA.save(), true);
            const humanA = documentA.getText();

            const documentB = await vscode.workspace.openTextDocument(fileB);
            const editorB = await vscode.window.showTextDocument(documentB);
            assert.equal(await editorB.edit(builder => {
                builder.insert(documentB.positionAt(documentB.getText().length), 'B human note\n');
            }), true);
            assert.equal(await documentB.save(), true);
            const humanB = documentB.getText();
            await waitForTrackedFiles(api, new Map([
                [fileA.fsPath, humanA],
                [fileB.fsPath, humanB]
            ]));

            const agentTwoALines = humanA.trimEnd().split('\n');
            agentTwoALines[9] = 'A state agent two after human';
            agentTwoALines[89] = 'A distant agent two';
            const agentTwoA = `${agentTwoALines.join('\n')}\n`;
            const agentTwoBLines = humanB.trimEnd().split('\n');
            agentTwoBLines[39] = 'B distant agent two';
            const agentTwoB = `${agentTwoBLines.join('\n')}\n`;
            const agentTwoC = 'C agent two\n';
            await Promise.all([
                writeText(fileA, agentTwoA),
                writeText(fileB, agentTwoB),
                writeText(fileC, agentTwoC)
            ]);
            await waitFor(() => documentA.getText() === agentTwoA, 'file A to observe the second agent round');
            await waitFor(() => documentB.getText() === agentTwoB, 'file B to observe the second agent round');
            await waitForTrackedFiles(api, new Map([
                [fileA.fsPath, agentTwoA],
                [fileB.fsPath, agentTwoB],
                [fileC.fsPath, agentTwoC]
            ]));

            const pending = await api.getTrackedChangesAfterFlush();
            assert.equal(
                pending.find(change => path.resolve(change.filePath) === path.resolve(fileA.fsPath))?.originalContent,
                baselineA,
                'Unreviewed overlapping rounds must continue to compare with the original baseline'
            );
            assert.equal(
                pending.find(change => path.resolve(change.filePath) === path.resolve(fileB.fsPath))?.originalContent,
                baselineB
            );

            const overlappingBlock = api.getChangeBlocks(fileA.fsPath)
                .find(block => block.changes.some(change => change.newText === 'A state agent two after human'));
            assert.ok(overlappingBlock);
            assert.equal(
                await vscode.commands.executeCommand('secondGlance.revertBlock', fileA.fsPath, overlappingBlock.blockId),
                true
            );
            await keepAllCurrentBlocks(api, fileA.fsPath);
            await keepAllCurrentBlocks(api, fileB.fsPath);
            const fileCBlock = api.getChangeBlocks(fileC.fsPath)[0];
            assert.ok(fileCBlock);
            assert.equal(
                await vscode.commands.executeCommand('secondGlance.revertBlock', fileC.fsPath, fileCBlock.blockId),
                true
            );

            const finalA = await readText(fileA);
            const finalB = await readText(fileB);
            assert.match(finalA, /A state baseline/);
            assert.doesNotMatch(finalA, /A state agent two after human/);
            assert.match(finalA, /A tail agent one/);
            assert.match(finalA, /A distant agent two/);
            assert.match(finalB, /B state agent one/);
            assert.match(finalB, /B distant agent two/);
            assert.match(finalB, /B human note/);
            assert.equal(await readText(fileC), baselineC);
            assert.deepEqual(await api.getTrackedChangesAfterFlush(), []);
        } finally {
            if (api.isRecording()) {
                await api.stopRecording();
            }
            await vscode.workspace.fs.delete(overlapRoot, { recursive: true, useTrash: false });
            await vscode.commands.executeCommand('secondGlance.clearDiffs');
        }
    });

    it('tracks and safely converges a real external create then delete lifecycle', async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder);
        const lifecycleRoot = vscode.Uri.joinPath(workspaceFolder.uri, 'create-delete-review');
        const createdUri = vscode.Uri.joinPath(lifecycleRoot, 'created.md');
        const createdContent = '# Created\n\nExternal content.\n';

        try {
            await resetBaseline(api, fileUri, originalContent);
            await vscode.workspace.fs.createDirectory(lifecycleRoot);
            await writeText(createdUri, createdContent);
            await waitForTrackedFile(api, createdUri.fsPath, createdContent);
            const created = (await api.getTrackedChangesAfterFlush()).find(change =>
                path.resolve(change.filePath) === path.resolve(createdUri.fsPath)
            );
            assert.equal(created?.originalContent, '');
            assert.equal(created?.isDeleted, false);

            await vscode.workspace.fs.delete(createdUri, { recursive: false, useTrash: false });
            await waitFor(async () => !(await api.getTrackedChangesAfterFlush()).some(change =>
                path.resolve(change.filePath) === path.resolve(createdUri.fsPath)
            ), 'created then deleted file to converge out of Pending');
        } finally {
            if (api.isRecording()) {
                await api.stopRecording();
            }
            await vscode.workspace.fs.delete(lifecycleRoot, { recursive: true, useTrash: false });
            await vscode.commands.executeCommand('secondGlance.clearDiffs');
        }
    });

    it('rescans a real rename when VS Code omits the old-path delete event', async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder);
        const renameRoot = vscode.Uri.joinPath(workspaceFolder.uri, 'rename-rescan-review');
        const oldUri = vscode.Uri.joinPath(renameRoot, 'draft.md');
        const newUri = vscode.Uri.joinPath(renameRoot, 'final.md');
        const baseline = '# Draft\n\nOriginal body.\n';
        const movedAndEdited = '# Final\n\nEdited immediately after move.\n';

        try {
            await resetBaselines(api, [[oldUri, baseline]]);
            await vscode.workspace.fs.rename(oldUri, newUri, { overwrite: false });
            await writeText(newUri, movedAndEdited);
            await waitForTrackedFile(api, newUri.fsPath, movedAndEdited);

            const result = await vscode.commands.executeCommand('secondGlance.rescanPendingScope');
            assert.equal(result.status, 'completed');
            assert.ok(result.missingFilePaths.some(filePath =>
                path.resolve(filePath) === path.resolve(oldUri.fsPath)
            ));

            await waitFor(async () => {
                const changes = await api.getTrackedChangesAfterFlush();
                const deleted = changes.find(change => path.resolve(change.filePath) === path.resolve(oldUri.fsPath));
                const created = changes.find(change => path.resolve(change.filePath) === path.resolve(newUri.fsPath));
                return deleted?.isDeleted === true &&
                    deleted.originalContent === baseline &&
                    created?.isDeleted === false &&
                    created.originalContent === '' &&
                    created.currentContent === movedAndEdited;
            }, 'Rescan to recover both halves of the external rename');
        } finally {
            if (api.isRecording()) {
                await api.stopRecording();
            }
            await vscode.workspace.fs.delete(renameRoot, { recursive: true, useTrash: false });
            await vscode.commands.executeCommand('secondGlance.clearDiffs');
        }
    });

    it('restores Modified Created and Deleted Pending state through real VS Code storage APIs', async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder);
        if (api.isRecording()) {
            await api.stopRecording();
        }
        const fileRoot = vscode.Uri.joinPath(workspaceFolder.uri, 'restart-storage-review');
        const modifiedUri = vscode.Uri.joinPath(fileRoot, 'modified.md');
        const createdUri = vscode.Uri.joinPath(fileRoot, 'created.md');
        const deletedUri = vscode.Uri.joinPath(fileRoot, 'deleted.md');
        const storageUri = vscode.Uri.file(path.join(
            os.tmpdir(),
            `second-glance-integration-${process.pid}-${Date.now()}`
        ));
        let tracker;
        let restored;

        try {
            await vscode.workspace.fs.createDirectory(fileRoot);
            await writeText(modifiedUri, 'modified current\n');
            await writeText(createdUri, 'created current\n');
            tracker = new DiffTracker(storageUri);
            tracker.isRecording = true;
            tracker.snapshotInitialized = true;
            tracker.fileSnapshots.set(modifiedUri.fsPath, 'modified baseline\n');
            tracker.fileSnapshots.set(createdUri.fsPath, '');
            tracker.fileSnapshots.set(deletedUri.fsPath, 'deleted baseline\n');
            tracker.baselineExistingFiles.add(modifiedUri.fsPath);
            tracker.baselineExistingFiles.add(deletedUri.fsPath);
            await tracker.flushPersistState();
            await tracker.dispose();
            tracker = undefined;

            restored = new DiffTracker(storageUri);
            assert.equal(await restored.restorePersistedState(), true);
            const changes = restored.getTrackedChanges();
            assert.equal(
                changes.find(change => path.resolve(change.filePath) === path.resolve(modifiedUri.fsPath))?.currentContent,
                'modified current\n'
            );
            assert.equal(
                changes.find(change => path.resolve(change.filePath) === path.resolve(createdUri.fsPath))?.originalContent,
                ''
            );
            assert.equal(
                changes.find(change => path.resolve(change.filePath) === path.resolve(deletedUri.fsPath))?.isDeleted,
                true
            );
        } finally {
            await restored?.dispose();
            await tracker?.dispose();
            await vscode.workspace.fs.delete(fileRoot, { recursive: true, useTrash: false });
            await vscode.workspace.fs.delete(storageUri, { recursive: true, useTrash: false });
            await vscode.commands.executeCommand('secondGlance.clearDiffs');
        }
    });
});

async function resetBaseline(api, fileUri, content) {
    await resetBaselines(api, [[fileUri, content]]);
}

async function resetBaselines(api, files) {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    if (api.isRecording()) {
        await api.stopRecording();
    }
    await vscode.commands.executeCommand('secondGlance.clearDiffs');
    for (const [uri, content] of files) {
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
        await writeText(uri, content);
    }
    await api.startRecording();
    await waitFor(() => api.getBaselineState() === 'ready', 'baseline to become ready');
}

async function keepAllCurrentBlocks(api, filePath) {
    while (true) {
        const block = api.getChangeBlocks(filePath)[0];
        if (!block) {
            return;
        }
        assert.equal(
            await vscode.commands.executeCommand('secondGlance.keepBlock', filePath, block.blockId),
            true
        );
    }
}

/** Offsets where the editor soft-wraps a line, read by walking End/Right across its display rows. */
async function editorWrapOffsets(document, line) {
    // cursorEnd acts on the focused editor, so focus it first.
    const editor = await vscode.window.showTextDocument(document, { preserveFocus: false });
    const length = document.lineAt(line).text.length;
    editor.selection = new vscode.Selection(line, 0, line, 0);
    const offsets = [];
    for (let rowStart = 0; ;) {
        await vscode.commands.executeCommand('cursorEnd');
        const offset = editor.selection.active.character;
        assert.equal(editor.selection.active.line, line);
        assert.ok(offset > rowStart, `cursorEnd moved past the row start ${rowStart}`);
        if (offset >= length) {
            return offsets;
        }
        offsets.push(offset);
        rowStart = offset + 1;
        editor.selection = new vscode.Selection(line, offset + 1, line, offset + 1);
    }
}

async function writeText(uri, content) {
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
}

async function readText(uri) {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
}

async function waitForTrackedFile(api, filePath, expectedContent) {
    await waitFor(async () => {
        const changes = await api.getTrackedChangesAfterFlush();
        return changes.some(change =>
            path.resolve(change.filePath) === path.resolve(filePath) &&
            (expectedContent === undefined || change.currentContent === expectedContent)
        );
    }, `tracked change for ${filePath}`);
}

async function waitForTrackedFiles(api, expectedFiles) {
    await waitFor(async () => {
        const changes = await api.getTrackedChangesAfterFlush();
        return [...expectedFiles].every(([filePath, expectedContent]) => changes.some(change =>
            path.resolve(change.filePath) === path.resolve(filePath) &&
            change.currentContent === expectedContent
        ));
    }, `tracked changes for ${[...expectedFiles.keys()].join(', ')}`);
}

async function waitFor(predicate, description) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        if (await predicate()) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(`Timed out waiting for ${description}`);
}
