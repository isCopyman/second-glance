import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import * as vscode from 'vscode';

const require = createRequire(import.meta.url);
const { DiffTracker } = require('../../out/diffTracker.js');

const extensionId = 'highbro.second-glance';
const WARM_SAMPLES = 30;

// A long-form file: each paragraph is one long physical line (about 2-8 KB), as in LaTeX.
const sentence = 'The museum has opened a new reading room with tables for families, a rack of picture books, and a quiet corner for visitors who bring a sketchbook. ';
const paragraphs = [16, 24, 40, 56].map(repeats => sentence.repeat(repeats).trim());
const baseline = `\\section{Introduction}\n\n${paragraphs.join('\n\n')}\n`;

function variant(index) {
    // Change one word in one paragraph, cycling through paragraphs and positions.
    const target = paragraphs[index % paragraphs.length];
    const words = target.split(' ');
    words[(index * 7) % words.length] = `edit${index}`;
    return baseline.replace(target, words.join(' '));
}

function summarize(samples) {
    const sorted = [...samples].sort((a, b) => a - b);
    const at = fraction => sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
    return {
        samples: sorted.length,
        p50: Number(at(0.5).toFixed(1)),
        p95: Number(at(0.95).toFixed(1)),
        max: Number(sorted[sorted.length - 1].toFixed(1))
    };
}

describe('Second Glance review latency (benchmark, not part of npm test)', () => {
    let api;
    let fileUri;

    before(async () => {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        assert.ok(workspaceFolder);
        await vscode.workspace.getConfiguration('secondGlance').update(
            'confirmBaselineResets', false, vscode.ConfigurationTarget.Global
        );
        fileUri = vscode.Uri.file(path.join(workspaceFolder.uri.fsPath, 'latency-guide.tex'));
        await writeFile(fileUri.fsPath, baseline, 'utf8');
        api = await vscode.extensions.getExtension(extensionId).activate();
        if (api.isRecording()) {
            await api.stopRecording();
        }
        await vscode.commands.executeCommand('secondGlance.clearDiffs');
        await api.startRecording();
        await waitFor(() => api.getBaselineState() === 'ready');
    });

    after(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await writeFile(fileUri.fsPath, baseline, 'utf8');
        await vscode.workspace.getConfiguration('secondGlance').update(
            'confirmBaselineResets', undefined, vscode.ConfigurationTarget.Global
        );
    });

    it('measures disk write and editor save to Pending, and draft preview cost', async () => {
        const memoryBefore = process.memoryUsage();

        // External (agent-style) disk write until Pending reflects it.
        const external = [];
        for (let index = 0; index <= WARM_SAMPLES; index++) {
            const content = variant(index);
            const started = performance.now();
            await writeFile(fileUri.fsPath, content, 'utf8');
            await waitForPending(api, fileUri.fsPath, content);
            external.push(performance.now() - started);
        }

        // Editor edit plus save until Pending reflects it.
        // A normal open redirects a Pending file to the native diff and closes the plain tab.
        await vscode.commands.executeCommand('secondGlance.openOriginalFile', fileUri.fsPath);
        const editor = vscode.window.activeTextEditor;
        assert.equal(editor.document.uri.toString(), fileUri.toString());
        const document = editor.document;
        const saves = [];
        for (let index = 100; index <= 100 + WARM_SAMPLES; index++) {
            const content = variant(index);
            const started = performance.now();
            await editor.edit(builder => builder.replace(
                new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)),
                content
            ));
            await document.save();
            await waitForPending(api, fileUri.fsPath, content);
            saves.push(performance.now() - started);
        }

        // Draft preview computation: baseline versus an unsaved buffer, as on every typing pause.
        const tracker = new DiffTracker(undefined);
        tracker.isRecording = true;
        tracker.fileSnapshots.set(fileUri.fsPath, baseline);
        const drafts = [];
        for (let index = 0; index <= WARM_SAMPLES; index++) {
            const text = variant(200 + index);
            const fakeDocument = { uri: fileUri, isDirty: true, version: index + 1, getText: () => text };
            const started = performance.now();
            const preview = tracker.getDraftPreview(fakeDocument);
            drafts.push(performance.now() - started);
            assert.equal(preview.blocks.length, 1);
        }
        tracker.dispose?.();

        const memoryAfter = process.memoryUsage();
        const report = {
            file: {
                bytes: Buffer.byteLength(baseline),
                longestLineChars: Math.max(...baseline.split('\n').map(line => line.length)),
                paragraphs: paragraphs.length
            },
            externalWriteToPendingMs: { cold: Number(external[0].toFixed(1)), warm: summarize(external.slice(1)) },
            editorSaveToPendingMs: { cold: Number(saves[0].toFixed(1)), warm: summarize(saves.slice(1)) },
            draftPreviewComputeMs: { cold: Number(drafts[0].toFixed(2)), warm: summarize(drafts.slice(1)) },
            extensionHostMemoryMb: {
                heapUsedBefore: Math.round(memoryBefore.heapUsed / 1048576),
                heapUsedAfter: Math.round(memoryAfter.heapUsed / 1048576),
                rssAfter: Math.round(memoryAfter.rss / 1048576)
            }
        };
        console.log(`REVIEW-LATENCY ${JSON.stringify(report)}`);
    });
});

async function waitForPending(api, filePath, content) {
    await waitFor(() => api.getTrackedChanges().some(change =>
        path.resolve(change.filePath) === path.resolve(filePath) && change.currentContent === content
    ), 5);
}

async function waitFor(predicate, intervalMs = 20) {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        if (await predicate()) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
    assert.fail('timed out');
}
