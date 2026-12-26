import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { createHash } from 'node:crypto';
import Module from 'node:module';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const workspaceRoot = path.resolve('dummy_test', 'diff-tracker-regressions');
const documents = new Map();
const documentChangeListeners = new Set();
const configurationChangeListeners = new Set();
const configurationValues = new Map();
const statFaults = new Map();
const readHooks = new Map();
const failedSaves = new Set();
const rejectedSaves = new Map();
let applyEditHook;
let findFilesHook;
let openTextDocumentHook;
let renameHook;
const requestedContract = process.argv
    .find(argument => argument.startsWith('--contract='))
    ?.slice('--contract='.length);
const rescanBenchmark = process.argv.includes('--rescan-benchmark');
const persistBenchmark = process.argv.includes('--persist-benchmark');
const benchmarkOnly = rescanBenchmark || persistBenchmark;
const knownContracts = new Set([
    'observation',
    'baseline',
    'persistence',
    'scope',
    'safety',
    'review'
]);
let currentContract = 'observation';
let selectedCaseCount = 0;

if (requestedContract && !knownContracts.has(requestedContract)) {
    throw new Error(`Unknown core regression contract: ${requestedContract}`);
}

class EventEmitter {
    constructor() {
        this.listeners = new Set();
        this.event = listener => {
            this.listeners.add(listener);
            return { dispose: () => this.listeners.delete(listener) };
        };
    }

    fire(value) {
        for (const listener of this.listeners) {
            listener(value);
        }
    }

    dispose() {
        this.listeners.clear();
    }
}

class Uri {
    constructor(fsPath) {
        this.fsPath = path.resolve(fsPath);
        this.path = this.fsPath.replace(/\\/g, '/');
        this.scheme = 'file';
    }

    static file(filePath) {
        return new Uri(filePath);
    }

    static joinPath(base, ...segments) {
        return new Uri(path.join(base.fsPath, ...segments));
    }
}

class RelativePattern {
    constructor(base, pattern) {
        this.base = base;
        this.pattern = pattern;
    }
}

class WorkspaceEdit {
    replace(uri, _range, content) {
        this.replacement = { uri, content };
    }

    createFile(uri, options) {
        this.creation = { uri, contents: options?.contents ?? new Uint8Array() };
    }

    deleteFile(uri) {
        this.deletion = uri;
    }
}

class Range {
    constructor(...values) {
        this.values = values;
    }
}

function disposable() {
    return { dispose() { } };
}

function normalizeKey(filePath) {
    return path.resolve(filePath).toLowerCase();
}

function createDeferred() {
    let resolve;
    const promise = new Promise(promiseResolve => {
        resolve = promiseResolve;
    });
    return { promise, resolve };
}

function createDocument(filePath, initialContent, isDirty = false) {
    let content = initialContent;
    let version = 1;
    const uri = Uri.file(filePath);

    return {
        uri,
        isDirty,
        get version() {
            return version;
        },
        get lineCount() {
            return content.length === 0 ? 1 : content.split(/\r\n|\r|\n/).length;
        },
        getText() {
            return content;
        },
        lineAt(index) {
            const lines = content.split(/\r\n|\r|\n/);
            const line = lines[index] ?? '';
            const start = { line: index, character: 0 };
            const end = { line: index, character: line.length };
            return {
                range: { start, end },
                rangeIncludingLineBreak: { start, end }
            };
        },
        async save() {
            const key = normalizeKey(uri.fsPath);
            const rejection = rejectedSaves.get(key);
            if (rejection) {
                throw rejection;
            }
            if (failedSaves.has(key)) {
                return false;
            }
            await fs.writeFile(uri.fsPath, content, 'utf8');
            this.isDirty = false;
            return true;
        },
        setText(nextContent) {
            content = nextContent;
            version++;
        }
    };
}

function changeDocument(document, content) {
    document.setText(content);
    document.isDirty = true;
    for (const listener of documentChangeListeners) {
        listener({ document, contentChanges: [] });
    }
}

async function listFiles(root) {
    const entries = await fs.readdir(root, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const fullPath = path.join(root, entry.name);
        if (entry.isDirectory()) {
            files.push(...await listFiles(fullPath));
        } else if (entry.isFile()) {
            files.push(fullPath);
        }
    }
    return files;
}

const workspaceFolder = { uri: Uri.file(workspaceRoot), name: 'workspace', index: 0 };
const mockVscode = {
    EventEmitter,
    Uri,
    RelativePattern,
    WorkspaceEdit,
    Range,
    FileType: {
        Unknown: 0,
        File: 1,
        Directory: 2,
        SymbolicLink: 64
    },
    env: { language: 'en' },
    workspace: {
        workspaceFolders: [workspaceFolder],
        textDocuments: [],
        onDidChangeTextDocument(listener, thisArg) {
            const bound = listener.bind(thisArg);
            documentChangeListeners.add(bound);
            return { dispose: () => documentChangeListeners.delete(bound) };
        },
        onDidOpenTextDocument: () => disposable(),
        onWillSaveTextDocument: () => disposable(),
        onDidSaveTextDocument: () => disposable(),
        onDidChangeConfiguration(listener, thisArg) {
            const bound = listener.bind(thisArg);
            configurationChangeListeners.add(bound);
            return { dispose: () => configurationChangeListeners.delete(bound) };
        },
        createFileSystemWatcher: () => ({
            onDidChange: () => disposable(),
            onDidCreate: () => disposable(),
            onDidDelete: () => disposable(),
            dispose() { }
        }),
        getConfiguration: section => ({
            get(key, defaultValue) {
                const qualifiedKey = section ? `${section}.${key}` : key;
                return configurationValues.has(qualifiedKey)
                    ? configurationValues.get(qualifiedKey)
                    : defaultValue;
            },
            inspect(key) {
                const qualifiedKey = section ? `${section}.${key}` : key;
                return configurationValues.has(qualifiedKey)
                    ? { workspaceFolderValue: configurationValues.get(qualifiedKey) }
                    : undefined;
            }
        }),
        getWorkspaceFolder(uri) {
            const relative = path.relative(workspaceRoot, uri.fsPath);
            return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
                ? workspaceFolder
                : undefined;
        },
        async findFiles(include, exclude) {
            if (findFilesHook) {
                return findFilesHook(include, exclude);
            }
            const base = include?.base?.uri?.fsPath ?? include?.base?.fsPath ?? workspaceRoot;
            try {
                return (await listFiles(base)).map(Uri.file);
            } catch (error) {
                if (error?.code === 'ENOENT') {
                    return [];
                }
                throw error;
            }
        },
        fs: {
            async readDirectory(uri) {
                const entries = await fs.readdir(uri.fsPath, { withFileTypes: true });
                return entries.map(entry => [
                    entry.name,
                    entry.isDirectory() ? 2 : entry.isFile() ? 1 : 0
                ]);
            },
            async stat(uri) {
                const key = normalizeKey(uri.fsPath);
                const fault = statFaults.get(key);
                if (fault) {
                    statFaults.delete(key);
                    throw fault;
                }
                const stat = await fs.stat(uri.fsPath);
                return { type: 1, ctime: stat.ctimeMs, mtime: stat.mtimeMs, size: stat.size };
            },
            async readFile(uri) {
                const key = normalizeKey(uri.fsPath);
                const hook = readHooks.get(key);
                if (hook) {
                    readHooks.delete(key);
                    await hook();
                }
                return fs.readFile(uri.fsPath);
            },
            async writeFile(uri, content) {
                await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
                await fs.writeFile(uri.fsPath, content);
            },
            async copy(source, target, options = {}) {
                await fs.mkdir(path.dirname(target.fsPath), { recursive: true });
                await fs.copyFile(
                    source.fsPath,
                    target.fsPath,
                    options.overwrite === false ? fsConstants.COPYFILE_EXCL : 0
                );
            },
            async rename(source, target, options = {}) {
                if (renameHook) {
                    await renameHook(source, target, options);
                }
                await fs.mkdir(path.dirname(target.fsPath), { recursive: true });
                if (options.overwrite) {
                    await fs.rm(target.fsPath, { force: true });
                }
                await fs.rename(source.fsPath, target.fsPath);
            },
            createDirectory: uri => fs.mkdir(uri.fsPath, { recursive: true }),
            delete: uri => fs.rm(uri.fsPath, { force: true })
        },
        async openTextDocument(uri) {
            if (openTextDocumentHook) {
                await openTextDocumentHook(uri);
            }
            const key = normalizeKey(uri.fsPath);
            let document = documents.get(key);
            if (!document) {
                document = createDocument(uri.fsPath, await fs.readFile(uri.fsPath, 'utf8'));
                documents.set(key, document);
                this.textDocuments.push(document);
            }
            return document;
        },
        async applyEdit(edit) {
            if (applyEditHook) {
                await applyEditHook();
            }
            if (edit.deletion) {
                await fs.rm(edit.deletion.fsPath, { force: true });
                return true;
            }
            if (edit.creation) {
                try {
                    await fs.writeFile(edit.creation.uri.fsPath, edit.creation.contents, { flag: 'wx' });
                } catch (error) {
                    if (error?.code === 'EEXIST') {
                        return false;
                    }
                    throw error;
                }
                const document = documents.get(normalizeKey(edit.creation.uri.fsPath));
                if (document) {
                    changeDocument(document, new TextDecoder().decode(edit.creation.contents));
                }
                return true;
            }
            if (!edit.replacement) {
                return true;
            }

            const document = await this.openTextDocument(edit.replacement.uri);
            changeDocument(document, edit.replacement.content);
            return true;
        }
    },
    window: {
        showErrorMessage() { },
        showWarningMessage() { },
        showInformationMessage() { }
    }
};

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
    return request === 'vscode'
        ? mockVscode
        : originalLoad.call(this, request, parent, isMain);
};
const { DiffTracker } = require('../out/diffTracker.js');
Module._load = originalLoad;

function activate(tracker) {
    tracker.isRecording = true;
    tracker.externalWatcherEnabled = true;
    tracker.snapshotInitialized = true;
}

function seedTrackedFile(tracker, filePath, originalContent, currentContent, baselineExists = true) {
    tracker.fileSnapshots.set(filePath, originalContent);
    if (baselineExists) {
        tracker.baselineExistingFiles.add(filePath);
    }
    tracker.updateTrackedDiff(filePath, currentContent, { currentExists: true });
}

function getBlockByText(tracker, filePath, text, context = '') {
    const block = tracker.getChangeBlocks(filePath).find(candidate =>
        candidate.changes.some(change => change.newText === text || change.oldText === text)
    );
    assert.ok(block, `Expected a block containing ${JSON.stringify(text)}${context ? ` (${context})` : ''}`);
    return block;
}

function permutations(values) {
    if (values.length <= 1) {
        return [values];
    }

    const result = [];
    for (let index = 0; index < values.length; index++) {
        const head = values[index];
        const tail = [...values.slice(0, index), ...values.slice(index + 1)];
        for (const remainder of permutations(tail)) {
            result.push([head, ...remainder]);
        }
    }
    return result;
}

async function runHunkActionMatrix({ name, original, current, markers, expectedContent }) {
    const orders = permutations(markers);
    for (let actionMask = 0; actionMask < (1 << markers.length); actionMask++) {
        for (let orderIndex = 0; orderIndex < orders.length; orderIndex++) {
            const filePath = path.join(workspaceRoot, `${name}-${actionMask}-${orderIndex}.txt`);
            const document = createDocument(filePath, current);
            documents.set(normalizeKey(filePath), document);
            mockVscode.workspace.textDocuments.push(document);
            const tracker = new DiffTracker();
            activate(tracker);
            seedTrackedFile(tracker, filePath, original, current);

            for (const marker of orders[orderIndex]) {
                const markerIndex = markers.indexOf(marker);
                const stepContext = `${name}: mask ${actionMask}, order ${orders[orderIndex].join(', ')}, marker ${marker}`;
                const blockId = getBlockByText(tracker, filePath, marker, stepContext).blockId;
                const keep = (actionMask & (1 << markerIndex)) !== 0;
                const success = keep
                    ? await tracker.keepBlock(filePath, blockId)
                    : await tracker.revertBlock(filePath, blockId);
                assert.equal(success, true, `${name}: ${keep ? 'keep' : 'revert'} ${marker}`);
            }

            const expected = expectedContent(actionMask);
            const context = `${name}: mask ${actionMask}, order ${orders[orderIndex].join(', ')}`;
            assert.equal(document.getText(), expected, `${context} document`);
            assert.equal(tracker.getOriginalContent(filePath), expected, `${context} baseline`);
            assert.equal(tracker.getTrackedChange(filePath), undefined, `${context} tracked state`);
            tracker.dispose();
        }
    }
}

async function resetWorkspace() {
    await fs.rm(workspaceRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    await fs.mkdir(workspaceRoot, { recursive: true });
    documents.clear();
    mockVscode.workspace.textDocuments = [];
    configurationValues.clear();
    statFaults.clear();
    readHooks.clear();
    failedSaves.clear();
    rejectedSaves.clear();
    applyEditHook = undefined;
    findFilesHook = undefined;
    openTextDocumentHook = undefined;
    renameHook = undefined;
}

// Reads a persisted version 6 index and resolves its snapshot objects.
async function readPersistedSnapshots(statePath) {
    const index = JSON.parse(await fs.readFile(statePath, 'utf8'));
    const objects = path.join(path.dirname(statePath), 'baseline-objects');
    return Promise.all(index.files.map(async ([filePath, hash]) =>
        [filePath, await fs.readFile(path.join(objects, hash.slice(0, 2), hash.slice(2)), 'utf8')]
    ));
}

async function writeText(filePath, content) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
}

async function waitUntil(predicate, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (predicate()) {
            return;
        }
        await new Promise(resolve => setTimeout(resolve, 1));
    }
    assert.fail(message);
}

async function suppressExpectedError(operation) {
    const originalConsoleError = console.error;
    console.error = () => { };
    try {
        return await operation();
    } finally {
        console.error = originalConsoleError;
    }
}

async function runCase(name, test, options = {}) {
    const isBenchmark = options.benchmark === true;
    if (benchmarkOnly !== isBenchmark) {
        return;
    }
    if (!isBenchmark && requestedContract && requestedContract !== currentContract) {
        return;
    }
    selectedCaseCount++;
    await resetWorkspace();
    try {
        await test();
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        console.error(error);
        process.exitCode = 1;
    }
}

await runCase('transient read failure preserves the last tracked diff', async () => {
    const filePath = path.join(workspaceRoot, 'transient.txt');
    await writeText(filePath, 'latest');
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, 'baseline', 'previous');

    const error = new Error('busy');
    error.code = 'EBUSY';
    statFaults.set(normalizeKey(filePath), error);
    await tracker.readFileAndUpdate(filePath, Uri.file(filePath));

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'previous');
    tracker.dispose();
});

await runCase('delete watcher hint reads a recreated file instead of inventing a deletion', async () => {
    const filePath = path.join(workspaceRoot, 'recreated.txt');
    await writeText(filePath, 'recreated');
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, 'baseline', 'baseline');

    const timer = setTimeout(() => undefined, 60_000);
    await tracker.processPendingExternalChangeEntry(filePath, {
        timer,
        sequence: 1,
        uri: Uri.file(filePath)
    });
    clearTimeout(timer);

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'recreated');
    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, false);
    tracker.dispose();
});

await runCase('create watcher confirms that a newly observed file is revertible', async () => {
    const filePath = path.join(workspaceRoot, 'watcher-created.txt');
    await writeText(filePath, 'new content');
    const tracker = new DiffTracker();
    activate(tracker);

    await tracker.onExternalFileCreated(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'new content');
    assert.equal(await tracker.revertFile(filePath), true);
    await assert.rejects(fs.readFile(filePath), error => error?.code === 'ENOENT');
    tracker.dispose();
});

await runCase('create then delete before observation converges to no Pending state', async () => {
    const filePath = path.join(workspaceRoot, 'short-lived-create.txt');
    const tracker = new DiffTracker();
    activate(tracker);
    await writeText(filePath, 'temporary\n');

    await tracker.onExternalFileCreated(Uri.file(filePath));
    await fs.rm(filePath);
    await tracker.onExternalFileDeleted(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(tracker.getOriginalContent(filePath), undefined);
    assert.equal(tracker.baselineExistingFiles.has(filePath), false);
    await tracker.dispose();
});

await runCase('delete then recreate at the same path compares replacement to the original baseline', async () => {
    const filePath = path.join(workspaceRoot, 'recreated-path.txt');
    const tracker = new DiffTracker();
    activate(tracker);
    await writeText(filePath, 'original\n');
    tracker.fileSnapshots.set(filePath, 'original\n');
    tracker.baselineExistingFiles.add(filePath);

    await fs.rm(filePath);
    await tracker.onExternalFileDeleted(Uri.file(filePath));
    await writeText(filePath, 'replacement\n');
    await tracker.onExternalFileCreated(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);

    const change = tracker.getTrackedChange(filePath);
    assert.equal(change?.originalContent, 'original\n');
    assert.equal(change?.currentContent, 'replacement\n');
    assert.equal(change?.isDeleted, false);
    assert.equal(tracker.hasKnownBaseline(filePath), true);
    await tracker.dispose();
});

await runCase('folder rename degrades to independent deleted and created paths', async () => {
    const oldRoot = path.join(workspaceRoot, 'old-folder');
    const newRoot = path.join(workspaceRoot, 'new-folder');
    const oldPaths = [path.join(oldRoot, 'one.txt'), path.join(oldRoot, 'nested', 'two.txt')];
    const newPaths = [path.join(newRoot, 'one.txt'), path.join(newRoot, 'nested', 'two.txt')];
    const originals = ['one before\n', 'two before\n'];
    const movedContents = ['one after move\n', 'two after move\n'];
    const tracker = new DiffTracker();
    activate(tracker);
    for (let index = 0; index < oldPaths.length; index++) {
        await writeText(oldPaths[index], originals[index]);
        tracker.fileSnapshots.set(oldPaths[index], originals[index]);
        tracker.baselineExistingFiles.add(oldPaths[index]);
    }

    await fs.rename(oldRoot, newRoot);
    for (let index = 0; index < newPaths.length; index++) {
        await writeText(newPaths[index], movedContents[index]);
        await tracker.onExternalFileDeleted(Uri.file(oldPaths[index]));
        await tracker.onExternalFileCreated(Uri.file(newPaths[index]));
    }
    await tracker.flushPendingChangesForFiles([...oldPaths, ...newPaths]);

    for (let index = 0; index < oldPaths.length; index++) {
        const deleted = tracker.getTrackedChange(oldPaths[index]);
        const created = tracker.getTrackedChange(newPaths[index]);
        assert.equal(deleted?.isDeleted, true);
        assert.equal(deleted?.originalContent, originals[index]);
        assert.equal(created?.isDeleted, false);
        assert.equal(created?.originalContent, '');
        assert.equal(created?.currentContent, movedContents[index]);
        assert.equal(tracker.hasKnownBaseline(newPaths[index]), true);
    }
    await tracker.dispose();
});

await runCase('move across a tracking boundary retains only the in-scope deletion', async () => {
    const oldPath = path.join(workspaceRoot, 'included', 'source.txt');
    const ignoredPath = path.join(workspaceRoot, 'ignored', 'source.txt');
    const tracker = new DiffTracker();
    activate(tracker);
    await writeText(oldPath, 'before move\n');
    tracker.fileSnapshots.set(oldPath, 'before move\n');
    tracker.baselineExistingFiles.add(oldPath);
    tracker.isPathIgnored = uri => normalizeKey(uri.fsPath).includes(`${path.sep}ignored${path.sep}`);

    await fs.mkdir(path.dirname(ignoredPath), { recursive: true });
    await fs.rename(oldPath, ignoredPath);
    await tracker.onExternalFileDeleted(Uri.file(oldPath));
    await tracker.onExternalFileCreated(Uri.file(ignoredPath));
    await tracker.flushPendingChangesForFiles([oldPath, ignoredPath]);

    assert.equal(tracker.getTrackedChange(oldPath)?.isDeleted, true);
    assert.equal(tracker.getTrackedChange(ignoredPath), undefined);
    assert.equal(tracker.getOriginalContent(ignoredPath), undefined);
    await tracker.dispose();
});

await runCase('Windows case-only rename events preserve one logical path identity', async () => {
    if (process.platform !== 'win32') {
        return;
    }
    const lowerPath = path.join(workspaceRoot, 'case-only.txt');
    const upperPath = path.join(workspaceRoot, 'CASE-ONLY.txt');
    const tracker = new DiffTracker();
    activate(tracker);
    await writeText(lowerPath, 'same content\n');
    tracker.fileSnapshots.set(lowerPath, 'same content\n');
    tracker.baselineExistingFiles.add(lowerPath);

    await tracker.onExternalFileDeleted(Uri.file(lowerPath));
    await tracker.onExternalFileCreated(Uri.file(upperPath));
    await tracker.flushPendingChangesForFiles([lowerPath, upperPath]);

    assert.equal(tracker.getTrackedChange(lowerPath), undefined);
    assert.equal(tracker.getTrackedChange(upperPath), undefined);
    assert.equal(tracker.fileSnapshots.size, 1);
    await tracker.dispose();
});

await runCase('transient create read failure is recovered by known-file reconciliation', async () => {
    const filePath = path.join(workspaceRoot, 'temporarily-unavailable-create.txt');
    await writeText(filePath, 'new content');
    const tracker = new DiffTracker();
    activate(tracker);

    const error = new Error('busy');
    error.code = 'EBUSY';
    readHooks.set(normalizeKey(filePath), async () => {
        throw error;
    });
    await tracker.onExternalFileCreated(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getOriginalContent(filePath), '');
    assert.equal(tracker.baselineExistingFiles.has(filePath), false);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), false);
    assert.equal(tracker.reconciliationPaths.has(filePath), true);
    assert.equal(tracker.getTrackedChange(filePath), undefined);

    await tracker.reconcileWorkspaceChanges();

    assert.equal(tracker.getTrackedChange(filePath)?.originalContent, '');
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'new content');
    assert.equal(await tracker.revertFile(filePath), true);
    await assert.rejects(fs.readFile(filePath), error => error?.code === 'ENOENT');
    await tracker.dispose();
});

await runCase('first save records a new editor file against a known absent disk baseline', async () => {
    const filePath = path.join(workspaceRoot, 'editor-created.txt');
    const document = createDocument(filePath, 'new editor content', true);
    const tracker = new DiffTracker();
    activate(tracker);

    tracker.captureSnapshotBeforeDocumentSave(document);
    assert.equal(tracker.getOriginalContent(filePath), '');
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), false);
    assert.equal(tracker.getTrackedChange(filePath), undefined);

    await writeText(filePath, document.getText());
    document.isDirty = false;
    tracker.trackSavedDocument(document);

    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), false);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'new editor content');
    assert.equal(await tracker.revertFile(filePath), true);
    await assert.rejects(fs.readFile(filePath), error => error?.code === 'ENOENT');
    tracker.dispose();
});

await runCase('existing file cleared to empty is not classified as deleted', async () => {
    const filePath = path.join(workspaceRoot, 'cleared.txt');
    await writeText(filePath, '');
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, 'baseline', 'baseline');

    await tracker.readFileAndUpdate(filePath, Uri.file(filePath));

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, '');
    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, false);
    tracker.dispose();
});

await runCase('missing baseline empty file is tracked as a deletion', async () => {
    const filePath = path.join(workspaceRoot, 'empty-deleted.txt');
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, '');
    tracker.baselineExistingFiles.add(filePath);

    await tracker.readFileAndUpdate(filePath, Uri.file(filePath));

    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, true);
    tracker.dispose();
});

await runCase('reconciliation recovers an existing-file edit when no watcher event arrives', async () => {
    const filePath = path.join(workspaceRoot, 'missed.txt');
    await writeText(filePath, 'after');
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'before');
    tracker.baselineExistingFiles.add(filePath);

    await tracker.reconcileWorkspaceChanges();

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'after');
    tracker.dispose();
});

await runCase('rolling audit recovers a same-fingerprint edit', async () => {
    const filePath = path.join(workspaceRoot, 'same-fingerprint.txt');
    await writeText(filePath, 'after');
    const stat = await mockVscode.workspace.fs.stat(Uri.file(filePath));
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'before');
    tracker.baselineExistingFiles.add(filePath);
    tracker.observedFileFingerprints.set(filePath, tracker.getFileFingerprint(stat));

    await tracker.reconcileWorkspaceChanges();

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'after');
    tracker.dispose();
});

await runCase('manual rescan recovers missed creates deletes and modifications after membership discovery', async () => {
    const deletedPath = path.join(workspaceRoot, 'rescan-deleted.txt');
    const modifiedPath = path.join(workspaceRoot, 'rescan-modified.txt');
    const createdPath = path.join(workspaceRoot, 'rescan-created.txt');
    await writeText(deletedPath, 'deleted baseline\n');
    await writeText(modifiedPath, 'modified baseline\n');
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(deletedPath, 'deleted baseline\n');
    tracker.fileSnapshots.set(modifiedPath, 'modified baseline\n');
    tracker.baselineExistingFiles.add(deletedPath);
    tracker.baselineExistingFiles.add(modifiedPath);
    tracker.refreshIgnoreMatchers = async () => { };
    tracker.isPathIgnored = () => false;

    await fs.rm(deletedPath);
    await writeText(modifiedPath, 'modified after missed event\n');
    await writeText(createdPath, 'created after baseline\n');
    findFilesHook = async () => [Uri.file(modifiedPath), Uri.file(createdPath)];

    const result = await tracker.rescanPendingScope();

    assert.deepEqual(result, {
        status: 'completed',
        scannedFileCount: 2,
        discoveredFilePaths: [createdPath],
        missingFilePaths: [deletedPath],
        refreshedFilePaths: [modifiedPath]
    });
    assert.equal(tracker.getTrackedChange(deletedPath)?.isDeleted, true);
    assert.equal(tracker.getTrackedChange(modifiedPath)?.currentContent, 'modified after missed event\n');
    assert.equal(tracker.getTrackedChange(createdPath)?.originalContent, '');
    assert.equal(tracker.getPendingFileStatus(createdPath), 'unknown');
    assert.equal(tracker.hasKnownBaseline(createdPath), false);
    await tracker.dispose();
});

await runCase('resume cannot delete an existing file newly included after a gitignore change', async () => {
    const ignore = path.join(workspaceRoot, '.gitignore');
    const notes = path.join(workspaceRoot, 'notes.txt');
    const known = path.join(workspaceRoot, 'known.txt');
    const storage = Uri.file(path.join(workspaceRoot, 'resume-storage'));
    await writeText(ignore, 'notes.txt\n');
    await writeText(notes, 'keep my notes\n');
    await writeText(known, 'baseline\n');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', true);
    findFilesHook = async include => include.pattern === '**/.gitignore'
        ? [Uri.file(ignore)] : [Uri.file(known), Uri.file(notes)];
    const tracker = new DiffTracker(storage);
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
    assert.equal(tracker.hasKnownBaseline(known), true);
    assert.equal(tracker.getOriginalContent(notes), undefined);
    tracker.stopRecording();
    await writeText(ignore, '');
    await tracker.resumeRecording();
    assert.equal(tracker.getTrackedChange(notes)?.currentContent, 'keep my notes\n');
    assert.equal(await tracker.revertFile(notes), false);
    assert.equal(tracker.getPendingFileStatus(notes), 'unknown');
    await tracker.dispose();

    const restored = new DiffTracker(storage);
    assert.equal(await restored.restorePersistedState(), true);
    assert.equal(restored.getPendingFileStatus(notes), 'unknown');
    assert.equal(await restored.revertAllChanges(), 0);
    assert.equal(await fs.readFile(notes, 'utf8'), 'keep my notes\n');
    assert.equal(await restored.keepAllChangesInFile(notes), true);
    assert.equal(restored.getOriginalContent(notes), 'keep my notes\n');
    assert.equal(restored.hasKnownBaseline(notes), true);
    await restored.dispose();
});

await runCase('manual rescan respects scope and reads content only after membership is known', async () => {
    const includedPath = path.join(workspaceRoot, 'included-rescan.txt');
    const ignoredPath = path.join(workspaceRoot, 'ignored-rescan.txt');
    await writeText(includedPath, 'first observed content\n');
    await writeText(ignoredPath, 'must not be read\n');
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.refreshIgnoreMatchers = async () => { };
    tracker.isPathIgnored = uri => normalizeKey(uri.fsPath) === normalizeKey(ignoredPath);
    const membershipReady = createDeferred();
    const releaseMembership = createDeferred();
    findFilesHook = async () => {
        membershipReady.resolve();
        await releaseMembership.promise;
        return [Uri.file(includedPath), Uri.file(ignoredPath)];
    };
    readHooks.set(normalizeKey(ignoredPath), async () => {
        assert.fail('Ignored content must not be read');
    });

    const rescan = tracker.rescanPendingScope();
    await membershipReady.promise;
    await writeText(includedPath, 'latest content during discovery\n');
    releaseMembership.resolve();
    const result = await rescan;

    assert.equal(result.status, 'completed');
    assert.deepEqual(result.discoveredFilePaths, [includedPath]);
    assert.equal(result.scannedFileCount, 1);
    assert.equal(tracker.getTrackedChange(includedPath)?.currentContent, 'latest content during discovery\n');
    assert.equal(tracker.getTrackedChange(ignoredPath), undefined);
    assert.equal(readHooks.has(normalizeKey(ignoredPath)), true);
    await tracker.dispose();
});

await runCase('manual rescan discards discovery when recording stops', async () => {
    const createdPath = path.join(workspaceRoot, 'cancelled-rescan.txt');
    await writeText(createdPath, 'created\n');
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.refreshIgnoreMatchers = async () => { };
    tracker.isPathIgnored = () => false;
    const discoveryStarted = createDeferred();
    const releaseDiscovery = createDeferred();
    findFilesHook = async () => {
        discoveryStarted.resolve();
        await releaseDiscovery.promise;
        return [Uri.file(createdPath)];
    };

    const rescan = tracker.rescanPendingScope();
    await discoveryStarted.promise;
    tracker.stopRecording();
    releaseDiscovery.resolve();
    const result = await rescan;

    assert.equal(result.status, 'cancelled');
    assert.equal(tracker.getOriginalContent(createdPath), undefined);
    assert.equal(tracker.getTrackedChange(createdPath), undefined);
    await tracker.dispose();
});

await runCase('manual rescan is cancelled when tracking settings change', async () => {
    const createdPath = path.join(workspaceRoot, 'scope-changed-rescan.txt');
    await writeText(createdPath, 'created\n');
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.refreshIgnoreMatchers = async () => { };
    tracker.isPathIgnored = () => false;
    const discoveryStarted = createDeferred();
    const releaseDiscovery = createDeferred();
    findFilesHook = async () => {
        discoveryStarted.resolve();
        await releaseDiscovery.promise;
        return [Uri.file(createdPath)];
    };

    const rescan = tracker.rescanPendingScope();
    await discoveryStarted.promise;
    for (const listener of configurationChangeListeners) {
        listener({ affectsConfiguration: key => key === 'secondGlance.trackInclude' });
    }
    releaseDiscovery.resolve();
    const result = await rescan;

    assert.equal(result.status, 'cancelled');
    assert.equal(tracker.getOriginalContent(createdPath), undefined);
    assert.equal(tracker.getTrackedChange(createdPath), undefined);
    await tracker.dispose();
});

await runCase('reconciliation does not re-emit an unchanged tracked diff', async () => {
    const filePath = path.join(workspaceRoot, 'unchanged-tracked.txt');
    await writeText(filePath, 'after');
    const stat = await mockVscode.workspace.fs.stat(Uri.file(filePath));
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, 'before', 'after');
    tracker.observedFileFingerprints.set(filePath, tracker.getFileFingerprint(stat));

    const events = [];
    const subscription = tracker.onDidTrackChanges(event => events.push(event));
    await tracker.reconcileWorkspaceChanges();

    assert.deepEqual(events, []);
    subscription.dispose();
    tracker.dispose();
});

await runCase('reconciliation never admits files outside authoritative membership', async () => {
    const filePath = path.join(workspaceRoot, 'new-empty.txt');
    await writeText(filePath, '');
    const tracker = new DiffTracker();
    activate(tracker);

    const originalReadDirectory = mockVscode.workspace.fs.readDirectory;
    let directoryReads = 0;
    mockVscode.workspace.fs.readDirectory = async () => {
        directoryReads++;
        return [];
    };

    try {
        await tracker.reconcileWorkspaceChanges();

        assert.equal(directoryReads, 0);
        assert.equal(tracker.getOriginalContent(filePath), undefined);
        assert.equal(tracker.getTrackedChange(filePath), undefined);
        assert.equal(tracker.filesWithUnknownBaseline.has(filePath), false);
    } finally {
        mockVscode.workspace.fs.readDirectory = originalReadDirectory;
        tracker.dispose();
    }
});

await runCase('reconciliation work is bounded per pass', async () => {
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.metadataAuditBudget = 5;
    tracker.contentAuditBudget = 2;

    for (let index = 0; index < 12; index++) {
        const filePath = path.join(workspaceRoot, `known-${index}.txt`);
        await writeText(filePath, 'content');
        const stat = await fs.stat(filePath);
        tracker.fileSnapshots.set(filePath, 'content');
        tracker.baselineExistingFiles.add(filePath);
        tracker.observedFileFingerprints.set(filePath, {
            size: stat.size,
            mtime: stat.mtimeMs
        });
    }

    const originalFindFiles = mockVscode.workspace.findFiles;
    const originalReadDirectory = mockVscode.workspace.fs.readDirectory;
    const originalStat = mockVscode.workspace.fs.stat;
    let directoryReads = 0;
    let stats = 0;
    mockVscode.workspace.findFiles = async () => {
        throw new Error('periodic reconciliation must not enumerate the whole workspace');
    };
    mockVscode.workspace.fs.readDirectory = async uri => {
        directoryReads++;
        return originalReadDirectory(uri);
    };
    mockVscode.workspace.fs.stat = async uri => {
        stats++;
        return originalStat(uri);
    };

    try {
        await tracker.reconcileWorkspaceChanges();
        assert.equal(directoryReads, 0);
        assert.equal(stats, 7);
    } finally {
        mockVscode.workspace.findFiles = originalFindFiles;
        mockVscode.workspace.fs.readDirectory = originalReadDirectory;
        mockVscode.workspace.fs.stat = originalStat;
        tracker.dispose();
    }
});

await runCase('unsaved editor text enters Pending only after save', async () => {
    const filePath = path.join(workspaceRoot, 'saved-boundary.txt');
    const before = 'saved before\n';
    const after = 'saved after\n';
    await writeText(filePath, before);
    const document = createDocument(filePath, before);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, before);
    tracker.baselineExistingFiles.add(filePath);

    changeDocument(document, after);
    await tracker.getTrackedChangesAfterFlush();

    assert.equal(await fs.readFile(filePath, 'utf8'), before);
    assert.equal(tracker.getTrackedChange(filePath), undefined);

    assert.equal(await document.save(), true);
    tracker.trackSavedDocument(document);

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, after);
    tracker.dispose();
});

await runCase('external disk edits remain authoritative while an editor is dirty', async () => {
    const filePath = path.join(workspaceRoot, 'dirty-versus-disk.txt');
    const before = 'before\n';
    const unsaved = 'unsaved human text\n';
    const external = 'saved external text\n';
    await writeText(filePath, before);
    const document = createDocument(filePath, before);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, before);
    tracker.baselineExistingFiles.add(filePath);

    changeDocument(document, unsaved);
    await writeText(filePath, external);
    await tracker.onExternalFileChanged(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, external);
    assert.deepEqual(tracker.getDirtyOutOfSyncFiles([filePath]), [filePath]);
    assert.equal(document.getText(), unsaved);
    tracker.dispose();
});

currentContract = 'baseline';

await runCase('baseline absorbs a watcher change that occurs before file capture', async () => {
    const filePath = path.join(workspaceRoot, 'baseline-race.txt');
    await writeText(filePath, 'before');
    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });

    const tracker = new DiffTracker();
    activate(tracker);
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    tracker.externalWatcherEnabled = true;

    const baselineBuild = tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
    await readStarted.promise;
    await writeText(filePath, 'after');
    await tracker.onExternalFileChanged(Uri.file(filePath));
    releaseRead.resolve();
    await baselineBuild;
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getIsRecording(), true);
    assert.equal(tracker.getBaselineState(), 'ready');
    assert.equal(tracker.getOriginalContent(filePath), 'after');
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    await tracker.dispose();
});

await runCase('baseline omits an enumerated file deleted before capture', async () => {
    const filePath = path.join(workspaceRoot, 'deleted-before-baseline-read.txt');
    await writeText(filePath, 'temporary');
    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });

    const tracker = new DiffTracker();
    activate(tracker);
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    tracker.externalWatcherEnabled = true;

    const baselineBuild = tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
    await readStarted.promise;
    await fs.rm(filePath);
    await tracker.onExternalFileDeleted(Uri.file(filePath));
    releaseRead.resolve();
    await baselineBuild;
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getIsRecording(), true);
    assert.equal(tracker.getBaselineState(), 'ready');
    assert.equal(tracker.getOriginalContent(filePath), undefined);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    await tracker.dispose();
});

await runCase('temporarily unavailable baseline files recover into conservative tracking', async () => {
    const statUnavailablePath = path.join(workspaceRoot, 'stat-unavailable.txt');
    const readUnavailablePath = path.join(workspaceRoot, 'read-unavailable.txt');
    const healthyPath = path.join(workspaceRoot, 'healthy.txt');
    await writeText(statUnavailablePath, 'stat content');
    await writeText(readUnavailablePath, 'read content');
    await writeText(healthyPath, 'healthy content');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);

    const statError = new Error('temporarily locked');
    statError.code = 'EBUSY';
    statFaults.set(normalizeKey(statUnavailablePath), statError);
    readHooks.set(normalizeKey(readUnavailablePath), async () => {
        const readError = new Error('temporarily inaccessible');
        readError.code = 'EACCES';
        throw readError;
    });

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;

    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.equal(tracker.getIsRecording(), true);
    assert.equal(tracker.getBaselineState(), 'ready');
    assert.equal(tracker.getOriginalContent(healthyPath), 'healthy content');
    assert.equal(tracker.getOriginalContent(statUnavailablePath), undefined);
    assert.equal(tracker.getOriginalContent(readUnavailablePath), undefined);
    assert.equal(tracker.filesWithoutTextBaseline.has(statUnavailablePath), true);
    assert.equal(tracker.filesWithoutTextBaseline.has(readUnavailablePath), true);
    assert.equal(tracker.getTrackedChange(statUnavailablePath), undefined);
    assert.equal(tracker.getTrackedChange(readUnavailablePath), undefined);

    await tracker.reconcileWorkspaceChanges();

    assert.equal(tracker.filesWithoutTextBaseline.has(statUnavailablePath), false);
    assert.equal(tracker.filesWithoutTextBaseline.has(readUnavailablePath), false);
    assert.equal(tracker.filesWithUnknownBaseline.has(statUnavailablePath), true);
    assert.equal(tracker.filesWithUnknownBaseline.has(readUnavailablePath), true);
    assert.equal(tracker.getOriginalContent(statUnavailablePath), 'stat content');
    assert.equal(tracker.getOriginalContent(readUnavailablePath), 'read content');
    assert.equal(tracker.getTrackedChange(statUnavailablePath), undefined);
    assert.equal(tracker.getTrackedChange(readUnavailablePath), undefined);
    assert.equal(tracker.reconciliationPaths.has(statUnavailablePath), true);
    assert.equal(tracker.reconciliationPaths.has(readUnavailablePath), true);

    await writeText(readUnavailablePath, 'later edit');
    await tracker.reconcileWorkspaceChanges();
    assert.equal(tracker.getTrackedChange(readUnavailablePath)?.currentContent, 'later edit');
    assert.equal(tracker.hasKnownBaseline(readUnavailablePath), false);
    assert.equal(await tracker.revertFile(readUnavailablePath), false);
    assert.equal(await fs.readFile(readUnavailablePath, 'utf8'), 'later edit');
    await tracker.dispose();
});

await runCase('deleting a recovered empty baseline member remains visible and unrevertable', async () => {
    const filePath = path.join(workspaceRoot, 'recovered-empty.txt');
    await writeText(filePath, '');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    const readError = new Error('temporarily inaccessible');
    readError.code = 'EACCES';
    readHooks.set(normalizeKey(filePath), async () => {
        throw readError;
    });

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.equal(tracker.filesWithoutTextBaseline.has(filePath), true);
    await tracker.reconcileWorkspaceChanges();
    assert.equal(tracker.baselineExistingFiles.has(filePath), true);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(tracker.getOriginalContent(filePath), '');
    assert.equal(tracker.getTrackedChange(filePath), undefined);

    await fs.rm(filePath);
    await tracker.reconcileWorkspaceChanges();

    const tracked = tracker.getTrackedChange(filePath);
    assert.equal(tracked?.originalContent, '');
    assert.equal(tracked?.currentContent, '');
    assert.equal(tracked?.isDeleted, true);
    assert.equal(tracker.hasKnownBaseline(filePath), false);
    assert.equal(await tracker.revertFile(filePath), false);
    await assert.rejects(fs.stat(filePath));
    await tracker.dispose();
});

await runCase('recovered baseline provenance remains unknown after session restore', async () => {
    const storagePath = path.join(workspaceRoot, 'recovered-baseline-storage');
    const filePath = path.join(workspaceRoot, 'recovered-baseline.txt');
    await writeText(filePath, 'observed content');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    const readError = new Error('temporarily inaccessible');
    readError.code = 'EACCES';
    readHooks.set(normalizeKey(filePath), async () => {
        throw readError;
    });

    const tracker = new DiffTracker(Uri.file(storagePath));
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
    await tracker.reconcileWorkspaceChanges();

    assert.equal(tracker.baselineExistingFiles.has(filePath), true);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    await tracker.flushPersistState();
    await tracker.dispose();

    await writeText(filePath, 'changed while inactive');
    const restoredTracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restoredTracker.restorePersistedState(), true);
    assert.equal(restoredTracker.baselineExistingFiles.has(filePath), true);
    assert.equal(restoredTracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(restoredTracker.hasKnownBaseline(filePath), false);
    assert.equal(restoredTracker.getTrackedChange(filePath)?.currentContent, 'changed while inactive');
    assert.equal(await restoredTracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'changed while inactive');
    await restoredTracker.dispose();
});

await runCase('a rewrite beyond the edit budget stays one complete review and history hunk', async () => {
    const { buildActivityEntry } = require('../out/activityJournal.js');
    const { getDiffStats } = require('../out/diffTreeModel.js');
    const lines = prefix => Array.from({ length: 601 }, (_, i) => i === 300 ? 'shared' : prefix + i).join('\n');
    const original = lines('a');
    const current = lines('b');
    const tracker = new DiffTracker();
    activate(tracker);
    const file = path.join(workspaceRoot, 'rewrite.csv');
    await writeText(file, current);
    seedTrackedFile(tracker, file, original, current);
    const blocks = tracker.getChangeBlocks(file);
    assert.equal(blocks.length, 1);
    assert.deepEqual(getDiffStats(tracker.getTrackedChange(file)), { added: 601, deleted: 601 });
    assert.equal(tracker.revertBlockText(current, original, blocks[0]), original);
    const entry = buildActivityEntry(file, original, current, new Date());
    assert.deepEqual(entry.edits, [{ o: 1, n: 1, del: original.split('\n'), ins: current.split('\n') }]);
    assert.ok(await tracker.keepBlock(file, blocks[0].blockId));
    assert.equal(tracker.getOriginalContent(file), current);
    assert.deepEqual(tracker.getTrackedChanges(), []);
    await tracker.dispose();
});

await runCase('a single rewrite larger than the JS argument limit can be reviewed', async () => {
    const tracker = new DiffTracker();
    activate(tracker);
    const file = path.join(workspaceRoot, 'many-lines.txt');
    const oldText = 'a\n'.repeat(130000);
    const newText = 'b\n'.repeat(130000);
    await writeText(file, newText);
    seedTrackedFile(tracker, file, oldText, newText);
    const blocks = tracker.getChangeBlocks(file);
    assert.equal(blocks.length, 1);
    assert.equal(tracker.revertBlockText(newText, oldText, blocks[0]), oldText);
    assert.ok(await tracker.keepBlock(file, blocks[0].blockId));
    assert.equal(tracker.getOriginalContent(file), newText);
    await tracker.dispose();
});

await runCase('file statistics and public changes follow review lines including a final newline', async () => {
    const { getDiffStats } = require('../out/diffTreeModel.js');
    const tracker = new DiffTracker();
    activate(tracker);
    const file = path.join(workspaceRoot, 'end.txt');
    for (const [a, b] of [['a', 'a\n'], ['a', 'a\nb'], ['a', 'b\na'], ['a\nb', 'a\nx\nb']]) {
        for (const [oldText, newText] of [[a, b], [b, a]]) {
            seedTrackedFile(tracker, file, oldText, newText);
            const diff = tracker.getTrackedChange(file);
            assert.deepEqual(getDiffStats(diff), { added: +(oldText === a), deleted: +(oldText === b) });
            assert.equal(diff.changes.filter(c => !c.added).map(c => c.value).join(''), oldText);
            assert.equal(diff.changes.filter(c => !c.removed).map(c => c.value).join(''), newText);
        }
    }
    await tracker.dispose();
});

await runCase('the activity log records each observed change but not a restored Pending', async () => {
    const storagePath = path.join(workspaceRoot, 'activity-log-storage');
    const filePath = path.join(workspaceRoot, 'activity-log.txt');
    await writeText(filePath, 'A\nB\n');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    seedTrackedFile(tracker, filePath, 'a\nb\n', 'a\nB\n');
    tracker.updateTrackedDiff(filePath, 'A\nB\n', { currentExists: true });
    // Keep moves only the baseline; the saved text is unchanged, so nothing is logged.
    assert.equal(await tracker.keepAllChangesInFile(filePath), true);
    // A save from a VS Code editor is told apart from other writers.
    tracker.onWillSaveDocument({ document: createDocument(filePath, 'A\nB\nC\n') });
    tracker.updateTrackedDiff(filePath, 'A\nB\nC\n', { currentExists: true });
    await tracker.flushPersistState();
    await tracker.dispose();

    await writeText(filePath, 'A\nB\nc\n');
    const restoredTracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restoredTracker.restorePersistedState(), true);
    assert.equal(restoredTracker.getTrackedChange(filePath)?.currentContent, 'A\nB\nc\n');
    await restoredTracker.dispose();

    const days = await fs.readdir(path.join(storagePath, 'activity'));
    const entries = (await Promise.all(days.map(day => fs.readFile(path.join(storagePath, 'activity', day), 'utf8'))))
        .join('').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(entries.map(entry => [entry.kind, entry.src, entry.edits]), [
        ['edit', 'disk', [{ o: 2, n: 2, del: ['b'], ins: ['B'] }]],
        ['edit', 'disk', [{ o: 1, n: 1, del: ['a'], ins: ['A'] }]],
        ['edit', 'vscode', [{ o: 3, n: 3, del: [], ins: ['C'] }]]
    ]);
});

await runCase('baseline replays a watcher change that occurs after file capture', async () => {
    const filePath = path.join(workspaceRoot, 'captured-baseline-race.txt');
    const blockingPath = path.join(workspaceRoot, 'captured-baseline-blocker.txt');
    await writeText(filePath, 'before');
    await writeText(blockingPath, 'blocking');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    const blockingReadStarted = createDeferred();
    const releaseBlockingRead = createDeferred();
    readHooks.set(normalizeKey(blockingPath), async () => {
        blockingReadStarted.resolve();
        await releaseBlockingRead.promise;
    });

    const tracker = new DiffTracker();
    activate(tracker);
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    tracker.externalWatcherEnabled = true;

    const baselineBuild = tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
    await blockingReadStarted.promise;
    await waitUntil(
        () => tracker.getOriginalContent(filePath) === 'before',
        'Expected the first file to be captured while the other read remained blocked'
    );
    await writeText(filePath, 'after');
    await tracker.onExternalFileChanged(Uri.file(filePath));
    releaseBlockingRead.resolve();
    await baselineBuild;
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getIsRecording(), true);
    assert.equal(tracker.getBaselineState(), 'ready');
    assert.equal(tracker.getOriginalContent(filePath), 'before');
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'after');
    await tracker.dispose();
});

await runCase('baseline watcher retains included events through ignore preparation', async () => {
    const filePath = path.join(workspaceRoot, 'ignore-refresh-race.txt');
    await writeText(filePath, 'baseline');
    const refreshStarted = createDeferred();
    const releaseRefresh = createDeferred();
    const tracker = new DiffTracker();
    tracker.refreshIgnoreMatchers = async () => {
        refreshStarted.resolve();
        await releaseRefresh.promise;
    };

    tracker.startRecording();
    await refreshStarted.promise;
    assert.equal(tracker.externalWatcherEnabled, true);

    await tracker.onExternalFileChanged(Uri.file(filePath));
    assert.equal(tracker.getIsRecording(), true);

    releaseRefresh.resolve();
    await waitUntil(
        () => tracker.getBaselineState() === 'ready',
        'Expected the buffered included path to allow the baseline to finish'
    );
    await tracker.flushPendingChangesForFile(filePath);
    assert.equal(tracker.getIsRecording(), true);
    assert.equal(tracker.getOriginalContent(filePath), 'baseline');
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    await tracker.dispose();
});

await runCase('baseline watcher discards buffered built-in ignored events', async () => {
    const ignoredPath = path.join(workspaceRoot, 'dist', 'generated.js');
    const refreshStarted = createDeferred();
    const releaseRefresh = createDeferred();
    const tracker = new DiffTracker();
    const refreshIgnoreMatchers = tracker.refreshIgnoreMatchers.bind(tracker);
    tracker.refreshIgnoreMatchers = async () => {
        refreshStarted.resolve();
        await releaseRefresh.promise;
        await refreshIgnoreMatchers();
    };

    tracker.startRecording();
    await refreshStarted.promise;
    await tracker.onExternalFileChanged(Uri.file(ignoredPath));
    assert.equal(tracker.getIsRecording(), true);

    releaseRefresh.resolve();
    await waitUntil(
        () => tracker.getBaselineState() === 'ready',
        'Expected the ignored buffered path to allow the baseline to finish'
    );
    assert.equal(tracker.getIsRecording(), true);
    tracker.dispose();
});

await runCase('baseline preserves confirmed-create provenance after enumeration starts', async () => {
    const filePath = path.join(workspaceRoot, 'created-during-baseline.txt');
    const enumerationStarted = createDeferred();
    const releaseEnumeration = createDeferred();
    findFilesHook = async include => {
        if (include?.pattern === '**/.gitignore') {
            return [];
        }
        enumerationStarted.resolve();
        await releaseEnumeration.promise;
        return [];
    };

    const tracker = new DiffTracker();
    tracker.startRecording();
    await enumerationStarted.promise;
    await writeText(filePath, 'created');
    await tracker.onExternalFileCreated(Uri.file(filePath));
    await writeText(filePath, 'created and changed');
    await tracker.onExternalFileChanged(Uri.file(filePath));
    releaseEnumeration.resolve();
    await waitUntil(
        () => tracker.getBaselineState() === 'ready',
        'Expected the baseline to finish after the deferred enumeration'
    );
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getOriginalContent(filePath), '');
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'created and changed');
    assert.equal(tracker.hasKnownBaseline(filePath), true);
    assert.equal(tracker.baselineExistingFiles.has(filePath), false);
    assert.equal(await tracker.revertFile(filePath), true);
    await assert.rejects(fs.stat(filePath));
    await tracker.dispose();
});

await runCase('tracking setting changes abort an in-progress baseline', async () => {
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    const enumerationStarted = createDeferred();
    const releaseEnumeration = createDeferred();
    let receivedExclude;
    findFilesHook = async (_include, exclude) => {
        receivedExclude = exclude;
        enumerationStarted.resolve();
        await releaseEnumeration.promise;
        return [];
    };

    const tracker = new DiffTracker();
    activate(tracker);
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    const baselineStates = [];
    const subscription = tracker.onDidChangeBaselineState(state => baselineStates.push(state));
    const baseline = tracker.prepareWorkspaceBaseline(tracker.recordingGeneration);

    try {
        await enumerationStarted.promise;
        assert.notEqual(receivedExclude, null);
        configurationValues.set('secondGlance.useBuiltInExcludes', false);
        for (const listener of configurationChangeListeners) {
            listener({
                affectsConfiguration: key => key === 'secondGlance.useBuiltInExcludes'
            });
        }
        releaseEnumeration.resolve();
        await baseline;

        assert.equal(tracker.getIsRecording(), false);
        assert.equal(tracker.getBaselineState(), 'idle');
        assert.equal(baselineStates.includes('ready'), false);
    } finally {
        releaseEnumeration.resolve();
        await baseline.catch(() => undefined);
        subscription.dispose();
        await tracker.dispose();
    }
});

await runCase('ignore refresh keeps the previous rules until atomic publication', async () => {
    const filePath = path.join(workspaceRoot, 'atomic-ignore-refresh.txt');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.watchExclude', ['atomic-ignore-refresh.txt']);
    const tracker = new DiffTracker();
    await tracker.refreshIgnoreMatchers();
    assert.equal(tracker.isPathIgnored(Uri.file(filePath)), true);

    configurationValues.set('secondGlance.watchExclude', []);
    const matcherBuilt = createDeferred();
    const releaseMatcher = createDeferred();
    const buildIgnoreMatcher = tracker.buildIgnoreMatcher.bind(tracker);
    tracker.buildIgnoreMatcher = async folder => {
        const matcher = await buildIgnoreMatcher(folder);
        matcherBuilt.resolve();
        await releaseMatcher.promise;
        return matcher;
    };

    const refresh = tracker.refreshIgnoreMatchers();
    await matcherBuilt.promise;
    assert.equal(tracker.isPathIgnored(Uri.file(filePath)), true);

    releaseMatcher.resolve();
    await refresh;
    assert.equal(tracker.isPathIgnored(Uri.file(filePath)), false);
    tracker.dispose();
});

await runCase('overlapping ignore refreshes publish only the latest requested rules', async () => {
    const filePath = path.join(workspaceRoot, 'latest-ignore-refresh.txt');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.watchExclude', ['latest-ignore-refresh.txt']);
    const firstMatcherBuilt = createDeferred();
    const releaseFirstMatcher = createDeferred();
    const tracker = new DiffTracker();
    const buildIgnoreMatcher = tracker.buildIgnoreMatcher.bind(tracker);
    let buildCount = 0;
    tracker.buildIgnoreMatcher = async folder => {
        const matcher = await buildIgnoreMatcher(folder);
        buildCount++;
        if (buildCount === 1) {
            firstMatcherBuilt.resolve();
            await releaseFirstMatcher.promise;
        }
        return matcher;
    };

    const firstRefresh = tracker.refreshIgnoreMatchers();
    await firstMatcherBuilt.promise;
    configurationValues.set('secondGlance.watchExclude', []);
    const secondRefresh = tracker.refreshIgnoreMatchers();
    releaseFirstMatcher.resolve();
    await Promise.all([firstRefresh, secondRefresh]);

    assert.equal(tracker.testIgnorePath(filePath).ignored, false);
    tracker.dispose();
});

await runCase('in-flight reads cannot republish newly ignored files', async () => {
    const filePath = path.join(workspaceRoot, 'ignored-during-read.txt');
    await writeText(filePath, 'after');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.watchExclude', []);
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'before');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.refreshIgnoreMatchers();

    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });
    const read = tracker.readFileAndUpdate(filePath, Uri.file(filePath));

    try {
        await readStarted.promise;
        configurationValues.set('secondGlance.watchExclude', ['ignored-during-read.txt']);
        await tracker.refreshIgnoreMatchers();
        releaseRead.resolve();
        await read;

        assert.equal(tracker.isPathIgnored(Uri.file(filePath)), true);
        assert.equal(tracker.getTrackedChange(filePath), undefined);
        assert.equal(tracker.getOriginalContent(filePath), 'before');
    } finally {
        releaseRead.resolve();
        await read;
        await tracker.dispose();
    }
});

await runCase('reads released after an ignore refresh cannot publish newly ignored disk state', async () => {
    const filePath = path.join(workspaceRoot, 'ignored-dirty-read.txt');
    await writeText(filePath, 'after');
    const document = createDocument(filePath, 'after', true);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.watchExclude', []);
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'before');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.refreshIgnoreMatchers();

    const releaseMutation = tracker.reserveFileMutations([filePath]);
    const read = tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    configurationValues.set('secondGlance.watchExclude', ['ignored-dirty-read.txt']);
    await tracker.refreshIgnoreMatchers();
    releaseMutation();
    await read;

    assert.equal(tracker.isPathIgnored(Uri.file(filePath)), true);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(tracker.getOriginalContent(filePath), 'before');
    await tracker.dispose();
});

await runCase('restored session reads cannot republish newly ignored files', async () => {
    const storagePath = path.join(workspaceRoot, 'restore-ignore-race-storage');
    const filePath = path.join(workspaceRoot, 'ignored-during-restore.txt');
    await writeText(filePath, 'after');
    await fs.mkdir(storagePath, { recursive: true });
    await fs.writeFile(
        path.join(storagePath, 'session-state.json'),
        JSON.stringify({
            version: 3,
            isRecording: true,
            fileSnapshots: [[filePath, 'before']],
            baselineExistingFiles: [filePath],
            filesWithoutTextBaseline: [],
            filesWithUnknownBaseline: []
        })
    );
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.watchExclude', []);

    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });

    const tracker = new DiffTracker(Uri.file(storagePath));
    const restore = tracker.restorePersistedState();
    try {
        await readStarted.promise;
        configurationValues.set('secondGlance.watchExclude', ['ignored-during-restore.txt']);
        for (const listener of configurationChangeListeners) {
            listener({
                affectsConfiguration: key => key === 'secondGlance.watchExclude'
            });
        }
        await waitUntil(
            () => tracker.isPathIgnored(Uri.file(filePath)),
            'Expected the refreshed ignore rule to be published'
        );

        releaseRead.resolve();
        assert.equal(await restore, true);
        assert.equal(tracker.isPathIgnored(Uri.file(filePath)), true);
        assert.equal(tracker.getTrackedChange(filePath), undefined);
        assert.equal(tracker.getOriginalContent(filePath), 'before');
    } finally {
        releaseRead.resolve();
        await restore.catch(() => undefined);
        await tracker.dispose();
    }
});

await runCase('baseline captures saved disk while a newly included editor is dirty', async () => {
    const filePath = path.join(workspaceRoot, 'newly-included-dirty-editor.txt');
    const diskContent = 'saved content\n';
    const editorContent = 'unsaved content\n';
    await writeText(filePath, diskContent);
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.watchExclude', ['newly-included-dirty-editor.txt']);
    const tracker = new DiffTracker();
    await tracker.refreshIgnoreMatchers();

    configurationValues.set('secondGlance.watchExclude', []);
    const document = createDocument(filePath, editorContent, true);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    tracker.startRecording();
    await waitUntil(
        () => tracker.getBaselineState() === 'ready',
        'Expected the refreshed baseline to finish'
    );

    assert.equal(tracker.getOriginalContent(filePath), diskContent);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('baseline ignores a stale clean document after an external rewrite', async () => {
    const filePath = path.join(workspaceRoot, 'stale-clean-document.txt');
    const staleEditorContent = 'content from the previous recording round\n';
    const diskContent = 'content rewritten by an external agent\n';
    await writeText(filePath, diskContent);
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);

    const document = createDocument(filePath, staleEditorContent, false);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);

    const tracker = new DiffTracker();
    tracker.startRecording();
    await waitUntil(
        () => tracker.getBaselineState() === 'ready',
        'Expected the disk-backed baseline to finish'
    );

    assert.equal(tracker.getOriginalContent(filePath), diskContent);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

currentContract = 'persistence';

await runCase('incomplete baselines are never persisted', async () => {
    const storagePath = path.join(workspaceRoot, 'storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const filePath = path.join(workspaceRoot, 'partial.txt');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);

    tracker.isRecording = true;
    tracker.fileSnapshots.set(filePath, 'complete');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.flushPersistState();
    assert.equal((await readPersistedSnapshots(statePath)).length, 1);

    tracker.baselineBuilding = true;
    tracker.fileSnapshots.set(filePath, 'partial');
    await tracker.flushPersistState();
    await assert.rejects(fs.readFile(statePath), error => error?.code === 'ENOENT');

    tracker.stopRecording();
    assert.equal(tracker.getOriginalContent(filePath), undefined);
    tracker.dispose();
    await tracker.persistStateWriteQueue;
});

await runCase('dispose waits for an active accept before its final persistence flush', async () => {
    const storagePath = path.join(workspaceRoot, 'dispose-active-accept-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const filePath = path.join(workspaceRoot, 'dispose-active-accept.txt');
    await writeText(filePath, 'after');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.persistDebounceMs = 60_000;
    seedTrackedFile(tracker, filePath, 'before', 'after');
    await tracker.flushPersistState();

    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });
    const read = tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    await readStarted.promise;
    const accept = tracker.keepAllChangesInFile(filePath);
    let disposalFinished = false;
    const disposal = tracker.dispose().then(() => {
        disposalFinished = true;
    });

    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(disposalFinished, false);
        releaseRead.resolve();
        assert.equal(await accept, true);
        await read;
        await disposal;

        const persisted = JSON.parse(await fs.readFile(statePath, 'utf8'));
        assert.deepEqual(await readPersistedSnapshots(statePath), [[filePath, 'after']]);
        assert.deepEqual(persisted.baselineExistingFiles, [filePath]);
        assert.equal(tracker.persistTimer, undefined);
    } finally {
        releaseRead.resolve();
        await Promise.allSettled([read, accept, disposal]);
    }

    const restoredTracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restoredTracker.restorePersistedState(), true);
    assert.equal(restoredTracker.getOriginalContent(filePath), 'after');
    assert.equal(restoredTracker.getTrackedChange(filePath), undefined);
    await restoredTracker.dispose();
});

await runCase('baseline replacement persists old write then invalidation then new state', async () => {
    const verifyReplacement = async action => {
        const storagePath = path.join(workspaceRoot, `${action}-ordered-storage`);
        const statePath = path.join(storagePath, 'session-state.json');
        const temporaryStatePath = `${statePath}.tmp`;
        const filePath = path.join(workspaceRoot, `${action}-ordered-baseline.txt`);
        await writeText(filePath, 'current baseline');
        const tracker = new DiffTracker(Uri.file(storagePath));
        activate(tracker);
        tracker.persistDebounceMs = 60_000;
        tracker.fileSnapshots.set(filePath, 'old baseline');
        tracker.baselineExistingFiles.add(filePath);

        const writeStarted = createDeferred();
        const releaseWrite = createDeferred();
        const originalWriteFile = mockVscode.workspace.fs.writeFile;
        let blockFirstWrite = true;
        mockVscode.workspace.fs.writeFile = async (uri, content) => {
            if (normalizeKey(uri.fsPath) === normalizeKey(temporaryStatePath)) {
                if (blockFirstWrite) {
                    blockFirstWrite = false;
                    writeStarted.resolve();
                    await releaseWrite.promise;
                }
            }
            await originalWriteFile(uri, content);
        };

        let firstPersist;
        try {
            firstPersist = tracker.flushPersistState();
            await writeStarted.promise;

            if (action === 'start') {
                tracker.startRecording();
                await waitUntil(
                    () => tracker.getBaselineState() === 'ready',
                    'Expected Start to finish its replacement baseline'
                );
            } else {
                assert.equal(await tracker.resetBaselineToCurrentState(), true);
            }

            releaseWrite.resolve();
            await firstPersist;
            await tracker.persistStateWriteQueue;
            await assert.rejects(fs.readFile(statePath), error => error?.code === 'ENOENT');

            await tracker.flushPersistState();
            const persisted = JSON.parse(await fs.readFile(statePath, 'utf8'));
            assert.ok((await readPersistedSnapshots(statePath)).some(([persistedPath, content]) =>
                normalizeKey(persistedPath) === normalizeKey(filePath) && content === 'current baseline'
            ));
            assert.equal(typeof persisted.checksum, 'string');
        } finally {
            releaseWrite.resolve();
            await firstPersist?.catch(() => undefined);
            await tracker.persistStateWriteQueue.catch(() => undefined);
            mockVscode.workspace.fs.writeFile = originalWriteFile;
            tracker.dispose();
            await tracker.persistStateWriteQueue;
        }
    };

    await verifyReplacement('start');
    await verifyReplacement('reset');
});

for (const version of [5, 6]) {
    await runCase('resume keeps 77 pending files from a stopped v' + version + ' baseline and catches up from disk', async () => {
        const dir = path.join(workspaceRoot, 'resume-' + version);
        const storage = path.join(dir, 'storage');
        const snapshots = Array.from({ length: 77 }, (_, i) => [path.join(dir, i + '.txt'), 'original\n']);
        const paths = snapshots.map(([file]) => file);
        for (const file of paths) await writeText(file, 'pending\n');
        const statePath = path.join(storage, 'session-state.json');
        if (version === 5) {
            const state = { version, isRecording: false, fileSnapshots: snapshots, baselineExistingFiles: paths,
                filesWithoutTextBaseline: [], filesWithUnknownBaseline: [] };
            const checksum = createHash('sha256').update(JSON.stringify(state), 'utf8').digest('hex');
            await fs.mkdir(storage, { recursive: true });
            await fs.writeFile(statePath, JSON.stringify({ ...state, checksum }));
        } else {
            const writer = new DiffTracker(Uri.file(storage));
            activate(writer);
            for (const file of paths) seedTrackedFile(writer, file, 'original\n', 'pending\n');
            writer.stopRecording();
            await writer.dispose();
        }
        assert.equal(JSON.parse(await fs.readFile(statePath, 'utf8')).version, version);
        const tracker = new DiffTracker(Uri.file(storage));
        assert.equal(await tracker.restorePersistedState(), true);
        assert.equal(tracker.getIsRecording(), false);
        assert.equal(tracker.getTrackedChanges().length, 77);
        const added = path.join(dir, 'new.txt');
        await writeText(added, 'new\n');
        await writeText(paths[0], 'more edits\n');
        await fs.unlink(paths[1]);
        findFilesHook = async () => [...paths.slice(2), paths[0], added].map(file => Uri.file(file));
        await tracker.resumeRecording();
        assert.equal(tracker.getBaselineState(), 'ready');
        assert.equal(tracker.getTrackedChanges().length, 78);
        assert.equal(tracker.getTrackedChange(paths[0]).currentContent, 'more edits\n');
        assert.equal(tracker.getTrackedChange(paths[1]).isDeleted, true);
        for (const file of paths) assert.equal(tracker.getOriginalContent(file), 'original\n');
        await tracker.dispose();
        assert.equal(JSON.parse(await fs.readFile(statePath, 'utf8')).isRecording, true);
    });
}

await runCase('clearing a stopped session removes its persisted baseline', async () => {
    const storagePath = path.join(workspaceRoot, 'cleared-stopped-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const filePath = path.join(workspaceRoot, 'cleared-stopped.txt');
    await writeText(filePath, 'after');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    seedTrackedFile(tracker, filePath, 'before', 'after');

    tracker.stopRecording();
    await tracker.flushPersistState();
    assert.equal(JSON.parse(await fs.readFile(statePath, 'utf8')).isRecording, false);

    assert.equal(await tracker.resetBaselineToCurrentState(), true);
    await tracker.flushPersistState();
    assert.equal(tracker.getOriginalContent(filePath), undefined);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    await assert.rejects(fs.readFile(statePath), error => error?.code === 'ENOENT');

    const restoredTracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restoredTracker.restorePersistedState(), false);
    restoredTracker.dispose();
    tracker.dispose();
    await tracker.persistStateWriteQueue;
});

await runCase('baseline initialization failure stops recording', async () => {
    const filePath = path.join(workspaceRoot, 'failed-baseline.txt');
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.initializeWorkspaceSnapshots = async () => {
        tracker.fileSnapshots.set(filePath, 'partial');
        throw new Error('enumeration failed');
    };

    const originalConsoleError = console.error;
    console.error = () => { };
    try {
        await tracker.initializeRecording(tracker.recordingGeneration);
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(tracker.getIsRecording(), false);
    assert.equal(tracker.getBaselineState(), 'idle');
    assert.equal(tracker.getOriginalContent(filePath), undefined);
    tracker.dispose();
});

await runCase('baseline initialization refuses an unavailable watcher', async () => {
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    tracker.refreshIgnoreMatchers = async () => { };

    const originalCreateWatcher = mockVscode.workspace.createFileSystemWatcher;
    const originalConsoleError = console.error;
    mockVscode.workspace.createFileSystemWatcher = () => {
        const error = new Error('watcher limit');
        error.code = 'ENOSPC';
        throw error;
    };
    console.error = () => { };
    try {
        await tracker.initializeRecording(tracker.recordingGeneration);
    } finally {
        mockVscode.workspace.createFileSystemWatcher = originalCreateWatcher;
        console.error = originalConsoleError;
    }

    assert.equal(tracker.getIsRecording(), false);
    assert.equal(tracker.getBaselineState(), 'idle');
    tracker.dispose();
});

currentContract = 'scope';

await runCase('even explicit tracking cannot review or reject Git metadata', async () => {
    const tracker = new DiffTracker();
    const paths = ['.git/HEAD', '.git/refs/heads/main', 'submodule/.git', 'nested/.git/config']
        .map(file => path.join(workspaceRoot, file));
    for (const file of paths) await writeText(file, 'first');
    findFilesHook = async () => paths.map(Uri.file);
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    tracker.workspace.projectRules = () => [{ kind: 'track', pattern: '**/*', author: 'bot', time: new Date().toISOString() }];
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    try {
        await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
        for (const file of paths) {
            await writeText(file, 'second');
            await tracker.readFileAndUpdate(file, Uri.file(file));
            assert.equal(await tracker.revertFile(file), false);
            assert.equal(await fs.readFile(file, 'utf8'), 'second');
            assert.equal(tracker.getOriginalContent(file), undefined);
            assert.equal(tracker.testIgnorePath(file).ignored, true);
        }
    } finally { await tracker.dispose(); }
});

await runCase('an offline exclusion retains the last Pending membership and offers a fresh start', async () => {
    const { changeRules } = require('../out/projectScope.js');
    process.env.SECOND_GLANCE_SCOPE = path.join(workspaceRoot, '.private');
    const file = path.join(workspaceRoot, 'notes.md');
    const reverted = path.join(workspaceRoot, 'clean.md');
    const storage = Uri.file(path.join(workspaceRoot, '.store'));
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    findFilesHook = async () => [file, reverted].map(Uri.file);
    let tracker = new DiffTracker(storage);
    try {
        for (const item of [file, reverted]) await writeText(item, 'first');
        tracker.isRecording = true;
        tracker.baselineBuilding = true;
        await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
        const flush = async () => {
            clearTimeout(tracker.persistTimer);
            tracker.persistTimer = undefined;
            await tracker.flushPersistState(true);
        };
        await flush();
        await writeText(reverted, 'second');
        await tracker.readFileAndUpdate(reverted, Uri.file(reverted));
        await flush();
        await writeText(reverted, 'first');
        await tracker.readFileAndUpdate(reverted, Uri.file(reverted));
        await tracker.dispose();
        const index = path.join(storage.fsPath, 'session-state.json');
        assert.deepEqual(JSON.parse(await fs.readFile(index, 'utf8')).pendingPaths, []);
        tracker = new DiffTracker(storage);
        assert.ok(await tracker.restorePersistedState());
        await flush();
        await writeText(file, 'second');
        await tracker.readFileAndUpdate(file, Uri.file(file));
        assert.ok(tracker.getTrackedChange(file));
        await tracker.dispose();
        changeRules(workspaceRoot, 'ignore', ['*.md'], 'helper', 'scratch');
        tracker = new DiffTracker(storage);
        assert.ok(await tracker.restorePersistedState());
        assert.equal(tracker.scopeHistory.get(file).pending, true);
        assert.equal(tracker.scopeHistory.get(file).decision.rule.author, 'helper');
        assert.equal(tracker.scopeHistory.get(reverted).pending, false);
        assert.equal(tracker.getTrackedChanges().length, 0);
        changeRules(workspaceRoot, 'track', ['/notes.md'], 'user');
        await tracker.reloadIgnoreRules();
        assert.equal(tracker.getOriginalContent(file), 'second');
    } finally {
        await tracker.dispose();
        delete process.env.SECOND_GLANCE_SCOPE;
    }
});

await runCase('project rules retire Pending and rejoin from disk without advancing adjacent files', async () => {
    const { changeRules } = require('../out/projectScope.js');
    const root = workspaceRoot;
    process.env.SECOND_GLANCE_SCOPE = path.join(root, '.private');
    const notes = path.join(root, 'notes.md');
    const other = path.join(root, 'other.md');
    const privateNote = path.join(root, 'private.txt');
    await writeText(notes, 'old');
    await writeText(other, 'other');
    await writeText(privateNote, 'scratch');
    configurationValues.set('secondGlance.trackInclude', ['**/*.md']);
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    findFilesHook = async () => [notes, other, privateNote].map(file => Uri.file(file));
    const storage = Uri.file(path.join(root, '.store'));
    let tracker = new DiffTracker(storage);
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    try {
        await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
        assert.equal(tracker.getOriginalContent(privateNote), undefined);
        for (const file of [notes, other]) {
            await writeText(file, 'edited');
            await tracker.readFileAndUpdate(file, Uri.file(file));
        }
        changeRules(root, 'ignore', ['/notes.md'], 'helper', 'test');
        await tracker.reloadIgnoreRules();
        assert.equal(tracker.getTrackedChange(notes), undefined);
        assert.equal(tracker.scopeHistory.get(notes).decision.rule.author, 'helper');
        assert.equal(tracker.getDraftPreview({
            isDirty: true, uri: Uri.file(notes), version: 1, getText: () => 'unsaved'
        }), undefined, 'ignored drafts have no review actions');
        await tracker.dispose();
        await writeText(notes, 'while away');
        tracker = new DiffTracker(storage);
        assert.equal(await tracker.restorePersistedState(), true);
        assert.equal(tracker.scopeHistory.get(notes).pending, true);
        let listings = 0;
        findFilesHook = async () => {
            listings++;
            return [notes, other, privateNote].map(file => Uri.file(file));
        };
        changeRules(root, 'track', ['/notes.md'], 'user');
        await tracker.reloadIgnoreRules();
        assert.equal(listings, 0, 'returning a known file must not enumerate the project');
        changeRules(root, 'track', ['/private.txt'], 'user');
        await tracker.reloadIgnoreRules();
        assert.equal(tracker.getOriginalContent(privateNote), 'scratch');
        assert.equal(tracker.getOriginalContent(notes), 'while away');
        assert.equal(tracker.getTrackedChange(notes), undefined);
        assert.ok(tracker.scopeHistory.get(notes).since);
        assert.equal(tracker.getOriginalContent(other), 'other');
        assert.equal(tracker.getTrackedChange(other).currentContent, 'edited');
        await writeText(notes, 'new');
        await tracker.readFileAndUpdate(notes, Uri.file(notes));
        assert.equal(tracker.getTrackedChange(notes).currentContent, 'new');
        changeRules(root, 'only', ['*.md', '*.txt'], 'helper');
        await tracker.reloadIgnoreRules();
        assert.equal(tracker.testIgnorePath(privateNote).ignored, false, 'later whitelist member still has its exception');
    } finally {
        await tracker.dispose();
        delete process.env.SECOND_GLANCE_SCOPE;
    }
});

await runCase('enabled VS Code watcher exclusions omit matching paths from baseline', async () => {
    const filePath = path.join(workspaceRoot, 'watcher-suppressed', 'captured.txt');
    await writeText(filePath, 'baseline');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeWatcherExcludes', true);
    configurationValues.set('files.watcherExclude', {
        '**/watcher-suppressed/**': true
    });

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    try {
        await tracker.prepareWorkspaceBaseline(tracker.recordingGeneration);
        assert.equal(tracker.getOriginalContent(filePath), undefined);
        assert.equal(tracker.getTrackedChange(filePath), undefined);
    } finally {
        tracker.dispose();
    }
});

await runCase('positive track include narrows enumeration and baseline membership', async () => {
    const markdownPath = path.join(workspaceRoot, 'notes', 'included.md');
    const sourcePath = path.join(workspaceRoot, 'src', 'excluded.ts');
    await writeText(markdownPath, 'markdown baseline');
    await writeText(sourcePath, 'source baseline');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', false);
    configurationValues.set('secondGlance.trackInclude', ['**/*.md']);
    let receivedInclude;
    findFilesHook = async include => {
        receivedInclude = include;
        // Return both paths to prove membership is still enforced after enumeration.
        return [Uri.file(markdownPath), Uri.file(sourcePath)];
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    try {
        await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
        assert.equal(receivedInclude.pattern, '**/*.md');
        assert.equal(tracker.getOriginalContent(markdownPath), 'markdown baseline');
        assert.equal(tracker.getOriginalContent(sourcePath), undefined);
        assert.deepEqual(tracker.testIgnorePath('src/excluded.ts'), {
            ignored: true,
            reason: 'Outside trackInclude scope'
        });
    } finally {
        tracker.dispose();
    }

});

await runCase('complex track include lists fall back to broad discovery without losing membership precision', async () => {
    const markdownPath = path.join(workspaceRoot, 'notes', 'included.md');
    const commaPath = path.join(workspaceRoot, 'data', 'foo,bar.txt');
    const sourcePath = path.join(workspaceRoot, 'src', 'excluded.ts');
    await writeText(markdownPath, 'markdown baseline');
    await writeText(commaPath, 'comma baseline');
    await writeText(sourcePath, 'source baseline');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', false);
    configurationValues.set('secondGlance.trackInclude', ['**/*.{md,txt}', '**/foo,bar.txt']);
    let receivedInclude;
    findFilesHook = async include => {
        receivedInclude = include;
        return [Uri.file(markdownPath), Uri.file(commaPath), Uri.file(sourcePath)];
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    try {
        await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
        assert.equal(receivedInclude.pattern, '**/*');
        assert.equal(tracker.getOriginalContent(markdownPath), 'markdown baseline');
        assert.equal(tracker.getOriginalContent(commaPath), 'comma baseline');
        assert.equal(tracker.getOriginalContent(sourcePath), undefined);
    } finally {
        tracker.dispose();
    }
});

await runCase('known binary extensions are rejected before file contents are read', async () => {
    const pdfPath = path.join(workspaceRoot, 'papers', 'large.pdf');
    await writeText(pdfPath, 'not actually binary, so the extension is the only early signal');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', false);
    configurationValues.set('secondGlance.skipKnownBinaryFiles', true);
    let contentReads = 0;
    readHooks.set(normalizeKey(pdfPath), async () => {
        contentReads++;
    });
    findFilesHook = async () => [Uri.file(pdfPath)];

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    try {
        await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
        assert.equal(contentReads, 0);
        assert.equal(tracker.getOriginalContent(pdfPath), undefined);
        assert.equal(tracker.filesWithoutTextBaseline.has(pdfPath), false);
        assert.deepEqual(tracker.testIgnorePath('papers/large.pdf'), {
            ignored: true,
            reason: 'Known binary file extension'
        });
    } finally {
        tracker.dispose();
    }

    configurationValues.set('secondGlance.skipKnownBinaryFiles', false);
    const optOutTracker = new DiffTracker();
    optOutTracker.isRecording = true;
    optOutTracker.baselineBuilding = true;
    try {
        await optOutTracker.initializeWorkspaceSnapshots(optOutTracker.recordingGeneration);
        assert.equal(contentReads, 1);
        assert.equal(
            optOutTracker.getOriginalContent(pdfPath),
            'not actually binary, so the extension is the only early signal'
        );
    } finally {
        optOutTracker.dispose();
    }
});

await runCase('unsaved open documents cannot enlarge findFiles baseline membership', async () => {
    const filePath = path.join(workspaceRoot, 'conditionally-hidden.generated');
    await writeText(filePath, 'open content');
    const document = createDocument(filePath, 'unsaved open content', true);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', true);
    configurationValues.set('files.exclude', {
        '**/*.generated': { when: '$(basename).source' }
    });
    const enumerationStarted = createDeferred();
    const enumeration = createDeferred();
    findFilesHook = async () => {
        enumerationStarted.resolve();
        return enumeration.promise;
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    const baseline = tracker.prepareWorkspaceBaseline(tracker.recordingGeneration);
    try {
        await enumerationStarted.promise;
        changeDocument(document, 'edited during enumeration');
        await tracker.flushPendingChangesForFile(filePath);
        assert.equal(tracker.getTrackedChange(filePath), undefined);

        changeDocument(document, 'pending edit during enumeration');
        enumeration.resolve([]);
        await baseline;

        assert.equal(tracker.getOriginalContent(filePath), undefined);
        assert.equal(tracker.baselineExistingFiles.has(filePath), false);
        assert.equal(tracker.filesWithUnknownBaseline.has(filePath), false);
        assert.equal(tracker.getTrackedChange(filePath), undefined);
        assert.equal(tracker.lineChanges.has(filePath), false);
        assert.equal(tracker.inlineViews.has(filePath), false);
        assert.equal(tracker.changeBlocksCache.has(filePath), false);

        await tracker.flushPendingChangesForFile(filePath);
        assert.equal(tracker.getOriginalContent(filePath), undefined);
    } finally {
        enumeration.resolve([]);
        await tracker.dispose();
    }
});

await runCase('disabled built-in and files excludes bypass VS Code default files.exclude', async () => {
    const filePath = path.join(workspaceRoot, 'normally-hidden', 'captured.txt');
    await writeText(filePath, 'baseline');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', false);
    configurationValues.set('files.exclude', {
        '**/normally-hidden/**': true
    });
    let receivedExclude;
    findFilesHook = async (_include, exclude) => {
        receivedExclude = exclude;
        return exclude === undefined ? [] : [Uri.file(filePath)];
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.equal(receivedExclude, null);
    assert.equal(tracker.getOriginalContent(filePath), 'baseline');
    tracker.dispose();
});

await runCase('baseline enumeration selects the exact files.exclude API mode', async () => {
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    const tracker = new DiffTracker();

    configurationValues.set('secondGlance.useVSCodeFilesExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    const builtInOnlyExclude = tracker.getBaselineFindFilesExclude(workspaceFolder);
    assert.ok(builtInOnlyExclude instanceof RelativePattern);
    assert.match(builtInOnlyExclude.pattern, /node_modules/);
    // Workspace settings change with every setting toggle; they are configuration, not reviewable work.
    assert.ok(builtInOnlyExclude.pattern.includes('**/.vscode/'));

    configurationValues.set('secondGlance.useVSCodeFilesExcludes', true);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    assert.equal(tracker.getBaselineFindFilesExclude(workspaceFolder), undefined);

    configurationValues.set('files.exclude', {
        '**/valid-files-rule/**': true,
        '**/broken{': true,
        '**/*.js': { when: '$(basename).ts' }
    });
    const sanitizedFilesExclude = tracker.getBaselineFindFilesExclude(workspaceFolder);
    assert.ok(sanitizedFilesExclude instanceof RelativePattern);
    assert.match(sanitizedFilesExclude.pattern, /valid-files-rule/);
    assert.ok(!sanitizedFilesExclude.pattern.includes('broken'));
    assert.ok(!sanitizedFilesExclude.pattern.includes('*.js'));

    configurationValues.set('secondGlance.useVSCodeSearchExcludes', true);
    configurationValues.set('secondGlance.useVSCodeWatcherExcludes', true);
    configurationValues.set('files.exclude', {
        '**/files-only/**': true,
        '**/*.js': { when: '$(basename).ts' }
    });
    configurationValues.set('search.exclude', { '**/search-only/**': true });
    configurationValues.set('files.watcherExclude', { '**/watcher-only/**': true });
    const combinedExplicitExclude = tracker.getBaselineFindFilesExclude(workspaceFolder);
    assert.ok(combinedExplicitExclude instanceof RelativePattern);
    assert.match(combinedExplicitExclude.pattern, /files-only/);
    assert.match(combinedExplicitExclude.pattern, /search-only/);
    assert.match(combinedExplicitExclude.pattern, /watcher-only/);
    assert.ok(!combinedExplicitExclude.pattern.includes('*.js'));

    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    configurationValues.set('secondGlance.useVSCodeSearchExcludes', false);
    configurationValues.set('secondGlance.useVSCodeWatcherExcludes', false);
    configurationValues.set('files.exclude', {
        '**/generated/**': true,
        '**/[]{}]/file': true,
        '[z-a]': true
    });
    const explicitBuiltInExclude = tracker.getBaselineFindFilesExclude(workspaceFolder);
    assert.ok(explicitBuiltInExclude instanceof RelativePattern);
    assert.match(explicitBuiltInExclude.pattern, /node_modules/);
    assert.match(explicitBuiltInExclude.pattern, /generated/);
    assert.ok(!explicitBuiltInExclude.pattern.includes('[]{}]'));
    assert.ok(!explicitBuiltInExclude.pattern.includes('[z-a]'));
    await tracker.refreshIgnoreMatchers();
    assert.equal(tracker.testIgnorePath('src/]/file').ignored, true);
    assert.equal(tracker.testIgnorePath('src/{/file').ignored, true);
    assert.equal(tracker.testIgnorePath('src/}/file').ignored, true);
    tracker.dispose();
});

await runCase('search and watcher excludes remain explicit without built-in exclusions', async () => {
    const normalPath = path.join(workspaceRoot, 'src', 'tracked.txt');
    const searchIgnoredPath = path.join(workspaceRoot, 'search-only', 'ignored.txt');
    const watcherIgnoredPath = path.join(workspaceRoot, 'watcher-only', 'ignored.txt');
    await writeText(normalPath, 'tracked');
    await writeText(searchIgnoredPath, 'search');
    await writeText(watcherIgnoredPath, 'watcher');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', true);
    configurationValues.set('secondGlance.useVSCodeSearchExcludes', true);
    configurationValues.set('secondGlance.useVSCodeWatcherExcludes', true);
    configurationValues.set('files.exclude', {
        '**/*.js': { when: '$(basename).ts' }
    });
    configurationValues.set('search.exclude', { '**/search-only/**': true });
    configurationValues.set('files.watcherExclude', { '**/watcher-only/**': true });
    let receivedExclude;
    findFilesHook = async (_include, exclude) => {
        receivedExclude = exclude;
        return [Uri.file(normalPath), Uri.file(searchIgnoredPath), Uri.file(watcherIgnoredPath)];
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.ok(receivedExclude instanceof RelativePattern);
    assert.match(receivedExclude.pattern, /search-only/);
    assert.match(receivedExclude.pattern, /watcher-only/);
    assert.ok(!receivedExclude.pattern.includes('*.js'));
    assert.equal(tracker.getOriginalContent(normalPath), 'tracked');
    assert.equal(tracker.getOriginalContent(searchIgnoredPath), undefined);
    assert.equal(tracker.getOriginalContent(watcherIgnoredPath), undefined);
    await tracker.dispose();
});

await runCase('comma-containing excludes cannot suppress unrelated baseline files', async () => {
    const intendedIgnoredPath = path.join(workspaceRoot, 'src', 'foo,bar', 'ignored.txt');
    const unrelatedFooPath = path.join(workspaceRoot, 'src', 'foo', 'tracked.txt');
    const unrelatedBarPath = path.join(workspaceRoot, 'bar', 'tracked.txt');
    await writeText(intendedIgnoredPath, 'ignored');
    await writeText(unrelatedFooPath, 'foo');
    await writeText(unrelatedBarPath, 'bar');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', true);
    configurationValues.set('files.exclude', { '**/foo,bar/**': true });
    let receivedExclude;
    findFilesHook = async (_include, exclude) => {
        receivedExclude = exclude;
        return [
            Uri.file(intendedIgnoredPath),
            Uri.file(unrelatedFooPath),
            Uri.file(unrelatedBarPath)
        ];
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.ok(receivedExclude instanceof RelativePattern);
    assert.ok(!receivedExclude.pattern.includes('foo,bar'));
    assert.equal(tracker.getOriginalContent(intendedIgnoredPath), undefined);
    assert.equal(tracker.getOriginalContent(unrelatedFooPath), 'foo');
    assert.equal(tracker.getOriginalContent(unrelatedBarPath), 'bar');
    assert.equal(tracker.testIgnorePath('src/foo,bar/ignored.txt').ignored, true);
    assert.equal(tracker.testIgnorePath('src/foo/tracked.txt').ignored, false);
    assert.equal(tracker.testIgnorePath('bar/tracked.txt').ignored, false);
    await tracker.dispose();
});

await runCase('baseline preserves nonmatching VS Code glob path syntax', async () => {
    const trackedPaths = [
        path.join(workspaceRoot, 'src', 'tracked.txt'),
        path.join(workspaceRoot, 'lib', 'tracked.txt'),
        path.join(workspaceRoot, 'foo', 'bar'),
        path.join(workspaceRoot, 'trailing', 'tracked.txt')
    ];
    const ignoredPath = path.join(workspaceRoot, 'actually-ignored', 'hidden.txt');
    for (const filePath of [...trackedPaths, ignoredPath]) {
        await writeText(filePath, 'content');
    }
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', true);
    configurationValues.set('files.exclude', {
        '/src/**': true,
        './lib/**': true,
        'foo//bar': true,
        'trailing/': true,
        '**/actually-ignored/**': true
    });
    let receivedExclude;
    findFilesHook = async (_include, exclude) => {
        receivedExclude = exclude;
        return [...trackedPaths, ignoredPath].map(Uri.file);
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.ok(receivedExclude instanceof RelativePattern);
    assert.ok(receivedExclude.pattern.includes('/src/**'));
    assert.ok(receivedExclude.pattern.includes('./lib/**'));
    assert.ok(receivedExclude.pattern.includes('foo//bar'));
    assert.ok(receivedExclude.pattern.includes('trailing/'));
    for (const filePath of trackedPaths) {
        assert.equal(tracker.getOriginalContent(filePath), 'content');
    }
    assert.equal(tracker.getOriginalContent(ignoredPath), undefined);
    await tracker.dispose();
});

await runCase('baseline applies VS Code caret character classes exactly', async () => {
    const trackedPaths = [
        path.join(workspaceRoot, 'literal.a'),
        path.join(workspaceRoot, 'middle.b'),
        path.join(workspaceRoot, 'negated.^'),
        path.join(workspaceRoot, 'negated.c')
    ];
    const ignoredPaths = [
        path.join(workspaceRoot, 'literal.^'),
        path.join(workspaceRoot, 'literal.c'),
        path.join(workspaceRoot, 'middle.a'),
        path.join(workspaceRoot, 'middle.^'),
        path.join(workspaceRoot, 'negated.a')
    ];
    const allPaths = [...trackedPaths, ...ignoredPaths];
    for (const filePath of allPaths) {
        await writeText(filePath, 'content');
    }
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', true);
    configurationValues.set('files.exclude', {
        '**/literal.[^c]': true,
        '**/middle.[a^]': true,
        '**/negated.[!^c]': true
    });
    let receivedExclude;
    findFilesHook = async (_include, exclude) => {
        receivedExclude = exclude;
        return allPaths.map(Uri.file);
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.ok(receivedExclude instanceof RelativePattern);
    assert.ok(receivedExclude.pattern.includes('[^c]'));
    assert.ok(receivedExclude.pattern.includes('[a^]'));
    assert.ok(receivedExclude.pattern.includes('[!^c]'));
    for (const filePath of trackedPaths) {
        assert.equal(tracker.getOriginalContent(filePath), 'content');
    }
    for (const filePath of ignoredPaths) {
        assert.equal(tracker.getOriginalContent(filePath), undefined);
    }
    await tracker.dispose();
});

await runCase('LaTeX outputs leave Pending on upgrade and subsequent saves stay out of activity', async () => {
    const storage = Uri.file(path.join(workspaceRoot, 'latex-storage'));
    const base = path.join(workspaceRoot, 'notes', 'chapter.one');
    const aux = base + '.aux';
    const log = base + '.log';
    await writeText(base + '.tex', 'source');
    await writeText(log, 'compiler output');
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    configurationValues.set('secondGlance.useLatexExcludes', false);
    const old = new DiffTracker(storage);
    activate(old);
    await old.refreshIgnoreMatchers();
    seedTrackedFile(old, aux, 'old', 'new');
    seedTrackedFile(old, log, 'initial', 'compiler output');
    assert.equal(old.getTrackedChanges().length, 2);
    await old.flushPersistState();
    configurationValues.delete('secondGlance.useLatexExcludes');
    await old.refreshIgnoreMatchers();
    assert.equal(old.getTrackedChanges().length, 0);
    await old.dispose();

    const tracker = new DiffTracker(storage);
    assert.equal(await tracker.restorePersistedState(), true);
    assert.equal(tracker.getOriginalContent(aux), 'old');
    assert.deepEqual(tracker.getTrackedChanges(), [], 'missing ignored baseline member is not deleted');
    const entries = [];
    tracker.activity.record = file => entries.push(file);
    tracker.onDidSaveDocument(createDocument(log, 'second run'));
    tracker.onDidSaveDocument(createDocument(aux, 'rebuilt'));
    await tracker.onExternalFileCreated(Uri.file(aux));
    await tracker.onExternalFileDeleted(Uri.file(aux));
    await tracker.reconcileWorkspaceChanges();
    assert.deepEqual(entries, []);
    assert.deepEqual(tracker.getTrackedChanges(), []);
    for (const suffix of ['aux', 'fls', 'fdb_latexmk', 'synctex', 'synctex.gz', 'bbl', 'blg',
        'bcf', 'run.xml', 'out', 'toc', 'lof', 'lot', 'xdv', 'nav', 'snm', 'vrb', 'log']) {
        assert.ok(tracker.testIgnorePath(base + '.' + suffix).ignored, suffix);
    }
    assert.equal(tracker.testIgnorePath(base + '.tex').ignored, false);
    assert.equal(tracker.testIgnorePath('chapter.one.log').ignored, false);
    assert.equal(tracker.testIgnorePath('notes/other.log').ignored, false);
    for (const ext of ['aux', 'fls']) {
        const companion = path.join(workspaceRoot, 'other.' + ext);
        const other = Uri.file(path.join(workspaceRoot, 'other.log'));
        assert.equal(tracker.isPathIgnored(other), false);
        await writeText(companion, 'generated');
        assert.equal(tracker.isPathIgnored(other), true);
        await fs.unlink(companion);
    }
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    await tracker.refreshIgnoreMatchers();
    assert.equal(tracker.testIgnorePath(log).ignored, false);
    assert.equal(tracker.testIgnorePath(aux).ignored, false);
    await tracker.dispose();
});

await runCase('Unity exclusions apply only to generated workspace-root directories', async () => {
    await writeText(
        path.join(workspaceRoot, 'ProjectSettings', 'ProjectVersion.txt'),
        'm_EditorVersion: test'
    );
    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    configurationValues.set('secondGlance.useUnityExcludes', true);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', false);
    configurationValues.set('secondGlance.skipKnownBinaryFiles', false);
    const tracker = new DiffTracker();

    const exclude = tracker.getBaselineFindFilesExclude(workspaceFolder);
    await tracker.refreshIgnoreMatchers();

    assert.ok(exclude instanceof RelativePattern);
    for (const directory of ['Library', 'Temp', 'Logs', 'obj', 'UserSettings', 'MemoryCaptures']) {
        assert.ok(exclude.pattern.includes(`${directory}/**`));
        assert.ok(!exclude.pattern.includes(`**/${directory}/**`));
    }
    assert.equal(tracker.testIgnorePath('Library/cache.bin').ignored, true);
    assert.equal(tracker.testIgnorePath('Assets/Tools/Library/Tracked.cs').ignored, false);
    assert.equal(tracker.testIgnorePath('obj/generated.cs').ignored, true);
    assert.equal(tracker.testIgnorePath('Assets/Plugin/obj/source.cs').ignored, false);

    configurationValues.set('secondGlance.useUnityExcludes', false);
    await tracker.refreshIgnoreMatchers();
    const optedOutExclude = tracker.getBaselineFindFilesExclude(workspaceFolder);
    assert.ok(optedOutExclude instanceof RelativePattern);
    assert.ok(!optedOutExclude.pattern.includes('Library'));
    assert.equal(tracker.testIgnorePath('Library/cache.bin').ignored, false);
    tracker.dispose();
});

await runCase('nested gitignore rules apply throughout their own subtree', async () => {
    const rootIgnore = path.join(workspaceRoot, '.gitignore');
    const nestedIgnore = path.join(workspaceRoot, 'nested', '.gitignore');
    await writeText(rootIgnore, '*.tmp\n');
    await writeText(nestedIgnore, '!keep.tmp\n/local.log\nbuild/\n');
    configurationValues.set('secondGlance.useBuiltInExcludes', true);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', true);
    configurationValues.set('files.exclude', { '**/.gitignore': true });
    configurationValues.set('secondGlance.useGitIgnoreExcludes', true);
    let gitignoreDiscoveryCount = 0;
    let baselineEnumerationCount = 0;
    let gitignoreDiscoveryExclude;
    let baselineExclude;
    findFilesHook = async (include, exclude) => {
        if (include?.pattern === '**/.gitignore') {
            gitignoreDiscoveryCount++;
            gitignoreDiscoveryExclude = exclude;
            return [Uri.file(nestedIgnore), Uri.file(rootIgnore)];
        }
        baselineEnumerationCount++;
        baselineExclude = exclude;
        return [Uri.file(nestedIgnore), Uri.file(rootIgnore)];
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.equal(gitignoreDiscoveryCount, 1);
    assert.equal(baselineEnumerationCount, 1);
    assert.ok(gitignoreDiscoveryExclude instanceof RelativePattern);
    assert.ok(!gitignoreDiscoveryExclude.pattern.includes('.gitignore'));
    assert.ok(baselineExclude instanceof RelativePattern);
    assert.ok(baselineExclude.pattern.includes('.gitignore'));
    assert.equal(tracker.testIgnorePath('nested/a.tmp').ignored, true);
    assert.equal(tracker.testIgnorePath('nested/deeper/a.tmp').ignored, true);
    assert.equal(tracker.testIgnorePath('nested/keep.tmp').ignored, false);
    assert.equal(tracker.testIgnorePath('nested/deeper/keep.tmp').ignored, false);
    assert.equal(tracker.testIgnorePath('sibling/keep.tmp').ignored, true);
    assert.equal(tracker.testIgnorePath('nested/local.log').ignored, true);
    assert.equal(tracker.testIgnorePath('nested/deeper/local.log').ignored, false);
    assert.equal(tracker.testIgnorePath('nested/build/output.js').ignored, true);
    tracker.dispose();
});

await runCase('disabled gitignore rules do not perform a discovery sweep', async () => {
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
    const includes = [];
    findFilesHook = async include => {
        includes.push(include?.pattern);
        return [];
    };

    const tracker = new DiffTracker();
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);

    assert.deepEqual(includes, ['**/*']);
    await tracker.dispose();
});

await runCase('session restore discovers gitignore sources outside tracked membership', async () => {
    const storagePath = path.join(workspaceRoot, 'gitignore-restore-storage');
    const ignorePath = path.join(workspaceRoot, '.gitignore');
    const ignoredPath = path.join(workspaceRoot, 'generated.tmp');
    await writeText(ignorePath, '*.tmp\n');
    await writeText(ignoredPath, 'generated');
    await fs.mkdir(storagePath, { recursive: true });
    await fs.writeFile(
        path.join(storagePath, 'session-state.json'),
        JSON.stringify({
            version: 3,
            isRecording: true,
            fileSnapshots: [[ignoredPath, 'generated']],
            baselineExistingFiles: [ignoredPath],
            filesWithoutTextBaseline: [],
            filesWithUnknownBaseline: []
        })
    );
    configurationValues.set('secondGlance.useGitIgnoreExcludes', true);
    configurationValues.set('secondGlance.useBuiltInExcludes', false);
    configurationValues.set('secondGlance.useVSCodeFilesExcludes', false);
    let enumerationCount = 0;
    findFilesHook = async include => {
        enumerationCount++;
        assert.equal(include?.pattern, '**/.gitignore');
        return [Uri.file(ignorePath)];
    };

    const tracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await tracker.restorePersistedState(), true);

    assert.equal(enumerationCount, 1);
    assert.equal(tracker.testIgnorePath('generated.tmp').ignored, true);
    await tracker.dispose();
});

currentContract = 'safety';

await runCase('pre-existing files without text baselines remain protected after delete and recreation', async () => {
    const filePath = path.join(workspaceRoot, 'binary-at-baseline.dat');
    await fs.writeFile(filePath, new Uint8Array([0, 1, 2, 3]));
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.isRecording = true;
    tracker.baselineBuilding = true;

    await tracker.initializeWorkspaceSnapshots(tracker.recordingGeneration);
    assert.equal(tracker.filesWithoutTextBaseline.has(filePath), true);

    await writeText(filePath, 'now text');
    await tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(tracker.getOriginalContent(filePath), 'now text');
    assert.equal(tracker.filesWithoutTextBaseline.has(filePath), false);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'now text');

    await fs.rm(filePath);
    await tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    assert.equal(tracker.filesWithoutTextBaseline.has(filePath), false);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);

    await writeText(filePath, 'new file');
    await tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'new file');
    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'new file');
    tracker.dispose();
});

await runCase('dirty text cannot replace a pre-existing non-text baseline identity', async () => {
    const filePath = path.join(workspaceRoot, 'dirty-binary.dat');
    const originalBytes = new Uint8Array([0, 1, 2, 3]);
    await fs.writeFile(filePath, originalBytes);
    const document = createDocument(filePath, 'unsaved text', true);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);

    const tracker = new DiffTracker();
    activate(tracker);
    tracker.filesWithoutTextBaseline.add(filePath);
    await tracker.readFileAndUpdate(filePath, Uri.file(filePath));

    assert.equal(tracker.filesWithoutTextBaseline.has(filePath), true);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(await tracker.revertFile(filePath), false);
    assert.deepEqual(new Uint8Array(await fs.readFile(filePath)), originalBytes);
    tracker.dispose();
});

await runCase('in-flight file read cannot mutate tracking after stop', async () => {
    const filePath = path.join(workspaceRoot, 'in-flight.txt');
    await writeText(filePath, 'after');
    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'before');
    tracker.baselineExistingFiles.add(filePath);

    const read = tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    await readStarted.promise;
    tracker.stopRecording();
    releaseRead.resolve();
    await read;

    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('filesystem reads for one file are serialized', async () => {
    const filePath = path.join(workspaceRoot, 'serialized-reads.txt');
    await writeText(filePath, 'after');
    const firstReadStarted = createDeferred();
    const releaseFirstRead = createDeferred();
    let secondReadStarted = false;
    readHooks.set(normalizeKey(filePath), async () => {
        firstReadStarted.resolve();
        readHooks.set(normalizeKey(filePath), async () => {
            secondReadStarted = true;
        });
        await releaseFirstRead.promise;
    });
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'before');
    tracker.baselineExistingFiles.add(filePath);

    const firstRead = tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    await firstReadStarted.promise;
    const secondRead = tracker.readFileAndUpdate(filePath, Uri.file(filePath));
    await Promise.resolve();

    assert.equal(secondReadStarted, false);
    releaseFirstRead.resolve();
    await Promise.all([firstRead, secondRead]);
    assert.equal(secondReadStarted, true);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'after');
    tracker.dispose();
});

await runCase('hunk revert waits for an in-flight external read and preserves its other hunk', async () => {
    const filePath = path.join(workspaceRoot, 'external-read-versus-hunk.txt');
    const original = 'A\nB\nC\nD\n';
    const trackedContent = 'A\nB2\nC\nD\n';
    const externalContent = 'A\nB2\nC\nD2\n';
    await writeText(filePath, externalContent);
    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, trackedContent);

    tracker.schedulePendingExternalChange(Uri.file(filePath));
    await readStarted.promise;
    assert.equal(tracker.pendingExternalChangeEntries.has(filePath), false);

    let revertSettled = false;
    const revert = tracker.revertBlock(filePath, 0).then(result => {
        revertSettled = true;
        return result;
    });
    await Promise.resolve();

    assert.equal(revertSettled, false);
    assert.equal(documents.has(normalizeKey(filePath)), false);
    releaseRead.resolve();

    assert.equal(await revert, true);
    assert.equal(documents.get(normalizeKey(filePath))?.getText(), 'A\nB\nC\nD2\n');
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'A\nB\nC\nD2\n');
    tracker.dispose();
});

await runCase('hunk revert rejects an editor change made while the document is opening', async () => {
    const filePath = path.join(workspaceRoot, 'editor-change-versus-hunk.txt');
    const original = 'A\nB\n';
    const current = 'A\nB2\n';
    const newer = 'A\nB3\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const openStarted = createDeferred();
    const releaseOpen = createDeferred();
    openTextDocumentHook = async uri => {
        if (normalizeKey(uri.fsPath) === normalizeKey(filePath)) {
            openStarted.resolve();
            await releaseOpen.promise;
        }
    };
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const revert = tracker.revertBlock(
        filePath,
        getBlockByText(tracker, filePath, 'B2').blockId
    );
    await openStarted.promise;
    changeDocument(document, newer);
    releaseOpen.resolve();

    assert.equal(await revert, false);
    assert.equal(document.getText(), newer);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    await tracker.flushPendingChangesForFile(filePath);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    tracker.dispose();
});

await runCase('hunk revert uses verified disk content when a clean editor cache is stale', async () => {
    const filePath = path.join(workspaceRoot, 'stale-clean-cache-versus-hunk.txt');
    const original = 'A\nB\nC\nD\n';
    const current = 'A\nB2\nC\nD2\n';
    const expected = 'A\nB\nC\nD2\n';
    await writeText(filePath, current);
    const staleDocument = createDocument(filePath, original);
    documents.set(normalizeKey(filePath), staleDocument);
    mockVscode.workspace.textDocuments.push(staleDocument);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const block = getBlockByText(tracker, filePath, 'B2');
    assert.equal(await tracker.revertBlock(filePath, block.blockId), true);
    assert.equal(await fs.readFile(filePath, 'utf8'), expected);
    assert.equal(staleDocument.getText(), original);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, expected);
    tracker.dispose();
});

await runCase('whole-file revert rejects an editor change made while the document is opening', async () => {
    const filePath = path.join(workspaceRoot, 'editor-change-versus-file-revert.txt');
    const original = 'before\n';
    const current = 'after\n';
    const newer = 'newer unsaved text\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const openStarted = createDeferred();
    const releaseOpen = createDeferred();
    openTextDocumentHook = async uri => {
        if (normalizeKey(uri.fsPath) === normalizeKey(filePath)) {
            openStarted.resolve();
            await releaseOpen.promise;
        }
    };
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const revert = tracker.revertFile(filePath);
    await openStarted.promise;
    changeDocument(document, newer);
    releaseOpen.resolve();

    assert.equal(await revert, false);
    assert.equal(document.getText(), newer);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    await tracker.flushPendingChangesForFile(filePath);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    tracker.dispose();
});

await runCase('whole-file revert fails when the edited document cannot be saved', async () => {
    const filePath = path.join(workspaceRoot, 'failed-save-revert.txt');
    const original = 'before\n';
    const current = 'after\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    failedSaves.add(normalizeKey(filePath));
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    assert.equal(document.getText(), original);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    tracker.dispose();
});

await runCase('hunk revert persists the edit and fails when the document cannot be saved', async () => {
    const filePath = path.join(workspaceRoot, 'failed-save-hunk-revert.txt');
    const original = 'A\nB\nC\n';
    const current = 'A\nB changed\nC\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    failedSaves.add(normalizeKey(filePath));
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);
    const block = getBlockByText(tracker, filePath, 'B changed');

    assert.equal(await tracker.revertBlock(filePath, block.blockId), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    assert.equal(document.getText(), original);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    tracker.dispose();

    const successPath = path.join(workspaceRoot, 'saved-hunk-revert.txt');
    await writeText(successPath, current);
    const successDocument = createDocument(successPath, current);
    documents.set(normalizeKey(successPath), successDocument);
    mockVscode.workspace.textDocuments.push(successDocument);
    const successTracker = new DiffTracker();
    activate(successTracker);
    seedTrackedFile(successTracker, successPath, original, current);
    const successBlock = getBlockByText(successTracker, successPath, 'B changed');

    assert.equal(await successTracker.revertBlock(successPath, successBlock.blockId), true);
    assert.equal(await fs.readFile(successPath, 'utf8'), original);
    assert.equal(successTracker.getTrackedChange(successPath), undefined);
    successTracker.dispose();
});

await runCase('whole-file revert does not bypass a rejected save with a filesystem write', async () => {
    const filePath = path.join(workspaceRoot, 'rejected-save-revert.txt');
    const original = 'before\n';
    const current = 'after\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    rejectedSaves.set(normalizeKey(filePath), new Error('save rejected'));
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await suppressExpectedError(() => tracker.revertFile(filePath)), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    assert.equal(document.getText(), original);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    tracker.dispose();
});

await runCase('whole-file revert does not bypass a rejected edit with a filesystem write', async () => {
    const filePath = path.join(workspaceRoot, 'rejected-edit-revert.txt');
    const original = 'before\n';
    const current = 'after\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    applyEditHook = async () => {
        throw new Error('edit rejected');
    };
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await suppressExpectedError(() => tracker.revertFile(filePath)), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    assert.equal(document.getText(), current);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    tracker.dispose();
});

await runCase('stale reset completion cannot finish a newer baseline', async () => {
    const filePath = path.join(workspaceRoot, 'reset-generation.txt');
    await writeText(filePath, 'baseline');
    const readStarted = createDeferred();
    const releaseRead = createDeferred();
    readHooks.set(normalizeKey(filePath), async () => {
        readStarted.resolve();
        await releaseRead.promise;
    });
    const tracker = new DiffTracker();
    activate(tracker);

    const reset = tracker.resetBaselineToCurrentState();
    await readStarted.promise;
    tracker.recordingGeneration++;
    tracker.isRecording = true;
    tracker.baselineBuilding = true;
    tracker.snapshotInitialized = false;
    releaseRead.resolve();
    await reset;

    assert.equal(tracker.baselineBuilding, true);
    assert.equal(tracker.snapshotInitialized, false);
    tracker.dispose();
});

await runCase('reset owns watchers after superseding startup initialization', async () => {
    const refreshStarted = createDeferred();
    const releaseRefresh = createDeferred();
    let refreshCount = 0;
    const tracker = new DiffTracker();
    tracker.refreshIgnoreMatchers = async () => {
        refreshCount++;
        if (refreshCount === 1) {
            refreshStarted.resolve();
            await releaseRefresh.promise;
        }
    };

    tracker.startRecording();
    await refreshStarted.promise;
    await tracker.resetBaselineToCurrentState();

    assert.equal(tracker.externalWatcherEnabled, true);
    assert.equal(tracker.fileWatchers.length > 0, true);
    assert.notEqual(tracker.reconciliationTimer, undefined);

    releaseRefresh.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tracker.externalWatcherEnabled, true);
    assert.equal(tracker.fileWatchers.length > 0, true);
    tracker.dispose();
});

await runCase('dispose invalidates pending baseline initialization', async () => {
    const refreshStarted = createDeferred();
    const releaseRefresh = createDeferred();
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.baselineBuilding = true;
    tracker.refreshIgnoreMatchers = async () => {
        refreshStarted.resolve();
        await releaseRefresh.promise;
    };

    const initialization = tracker.initializeRecording(tracker.recordingGeneration);
    await refreshStarted.promise;
    tracker.dispose();
    releaseRefresh.resolve();
    await initialization;

    assert.equal(tracker.fileWatchers.length, 0);
    assert.equal(tracker.reconciliationTimer, undefined);
});

await runCase('Windows path casing cannot split a known baseline identity', async () => {
    if (process.platform !== 'win32') {
        return;
    }

    const filePath = path.join(workspaceRoot, 'Folder', 'Known.ts');
    const alternatePath = filePath.toUpperCase();
    await writeText(filePath, 'before');
    const tracker = new DiffTracker();
    activate(tracker);
    const preferredPath = tracker.rememberFilePath(filePath);
    tracker.fileSnapshots.set(preferredPath, 'before');
    tracker.baselineExistingFiles.add(preferredPath);
    tracker.rememberReconciliationPath(preferredPath);

    await writeText(filePath, 'after');
    await tracker.onExternalFileChanged(Uri.file(alternatePath));
    await tracker.flushPendingChangesForFile(alternatePath);

    assert.equal(tracker.fileSnapshots.size, 1);
    assert.equal(tracker.filesWithUnknownBaseline.size, 0);
    assert.equal(tracker.getTrackedChange(filePath)?.originalContent, 'before');
    assert.equal(tracker.getTrackedChange(alternatePath)?.currentContent, 'after');
    assert.equal(tracker.getTrackedChanges()[0]?.filePath, preferredPath);
    tracker.dispose();
});

await runCase('opening an unsaved post-baseline file does not enter Pending or baseline', async () => {
    const filePath = path.join(workspaceRoot, 'opened-new.txt');
    const document = createDocument(filePath, 'new content');
    const tracker = new DiffTracker();
    activate(tracker);

    tracker.ensureSnapshotForDocument(document);

    assert.equal(tracker.getOriginalContent(filePath), undefined);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), false);
    assert.equal(tracker.reconciliationPaths.has(filePath), false);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('opening an unknown file that already exists cannot make it destructively revertible', async () => {
    const filePath = path.join(workspaceRoot, 'opened-existing.txt');
    await writeText(filePath, 'existing content');
    const document = createDocument(filePath, 'existing content');
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);

    tracker.ensureSnapshotForDocument(document);

    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'existing content');
    tracker.dispose();
});

await runCase('unknown change events establish observation without fabricating a new file', async () => {
    const filePath = path.join(workspaceRoot, 'changed-outside-baseline.txt');
    const uri = Uri.file(filePath);
    await writeText(filePath, 'first observed state');
    const tracker = new DiffTracker();
    activate(tracker);

    await tracker.onExternalFileChanged(uri);
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(tracker.getOriginalContent(filePath), 'first observed state');
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(tracker.reconciliationPaths.has(filePath), false);

    await writeText(filePath, 'specific later edit');
    await tracker.onExternalFileChanged(uri);
    await tracker.flushPendingChangesForFile(filePath);

    const tracked = tracker.getTrackedChange(filePath);
    assert.equal(tracked?.originalContent, 'first observed state');
    assert.equal(tracked?.currentContent, 'specific later edit');
    assert.equal(await tracker.revertFile(filePath), false);
    tracker.dispose();
});

await runCase('reconciliation cannot classify an unknown existing file as newly created', async () => {
    const filePath = path.join(workspaceRoot, 'discovered-existing.txt');
    await writeText(filePath, 'existing content');
    const tracker = new DiffTracker();
    activate(tracker);

    await tracker.reconcileWorkspaceChanges();

    assert.equal(tracker.getOriginalContent(filePath), undefined);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), false);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'existing content');
    tracker.dispose();
});

await runCase('unknown baseline provenance survives deletion and recreation', async () => {
    const filePath = path.join(workspaceRoot, 'recreated-unknown.txt');
    const uri = Uri.file(filePath);
    await writeText(filePath, 'existing content');
    const tracker = new DiffTracker();
    activate(tracker);

    await tracker.onExternalFileChanged(uri);
    await tracker.flushPendingChangesForFile(filePath);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(tracker.getTrackedChange(filePath), undefined);

    await fs.rm(filePath);
    await tracker.onExternalFileDeleted(uri);
    await tracker.flushPendingChangesForFile(filePath);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);

    await writeText(filePath, 'recreated content');
    await tracker.onExternalFileCreated(uri);
    await tracker.flushPendingChangesForFile(filePath);

    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'recreated content');
    tracker.dispose();
});

await runCase('unknown baseline provenance remains unrevertable after session restore', async () => {
    const storagePath = path.join(workspaceRoot, 'unknown-storage');
    const filePath = path.join(workspaceRoot, 'restored-unknown.txt');
    await writeText(filePath, 'existing content');

    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    await tracker.onExternalFileChanged(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);
    await tracker.flushPersistState();
    tracker.dispose();
    await tracker.persistStateWriteQueue;

    const restoredTracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restoredTracker.restorePersistedState(), true);
    assert.equal(restoredTracker.getOriginalContent(filePath), 'existing content');
    assert.equal(restoredTracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(restoredTracker.getTrackedChange(filePath), undefined);

    await writeText(filePath, 'changed later');
    await restoredTracker.onExternalFileChanged(Uri.file(filePath));
    await restoredTracker.flushPendingChangesForFile(filePath);
    assert.equal(restoredTracker.getTrackedChange(filePath)?.currentContent, 'changed later');
    assert.equal(await restoredTracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'changed later');
    restoredTracker.dispose();
    await restoredTracker.persistStateWriteQueue;
});

await runCase('session restore reports an unknown observed file deleted while inactive', async () => {
    const storagePath = path.join(workspaceRoot, 'deleted-unknown-storage');
    const filePath = path.join(workspaceRoot, 'deleted-restored-unknown.txt');
    await writeText(filePath, 'observed content');

    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    await tracker.onExternalFileChanged(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    await tracker.flushPersistState();
    tracker.dispose();
    await tracker.persistStateWriteQueue;

    await fs.rm(filePath);

    const restoredTracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restoredTracker.restorePersistedState(), true);
    const restoredChange = restoredTracker.getTrackedChange(filePath);
    assert.equal(restoredChange?.originalContent, 'observed content');
    assert.equal(restoredChange?.currentContent, '');
    assert.equal(restoredChange?.isDeleted, true);
    assert.equal(restoredTracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(restoredTracker.hasKnownBaseline(filePath), false);
    assert.equal(await restoredTracker.revertFile(filePath), false);
    await assert.rejects(fs.stat(filePath));
    restoredTracker.dispose();
    await restoredTracker.persistStateWriteQueue;
});

await runCase('version 1 sessions migrate unknown absence conservatively', async () => {
    const storagePath = path.join(workspaceRoot, 'legacy-storage');
    const filePath = path.join(workspaceRoot, 'legacy-unknown.txt');
    await writeText(filePath, 'existing content');
    await fs.mkdir(storagePath, { recursive: true });
    await fs.writeFile(
        path.join(storagePath, 'session-state.json'),
        JSON.stringify({
            version: 1,
            isRecording: true,
            fileSnapshots: [[filePath, '']],
            baselineExistingFiles: []
        })
    );

    const tracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await tracker.restorePersistedState(), true);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'existing content');
    tracker.dispose();
    await tracker.persistStateWriteQueue;
});

await runCase('version 3 sessions preserve explicit unknown text provenance', async () => {
    const storagePath = path.join(workspaceRoot, 'version-3-overlap-storage');
    const filePath = path.join(workspaceRoot, 'version-3-overlap.txt');
    await writeText(filePath, 'changed while inactive');
    await fs.mkdir(storagePath, { recursive: true });
    await fs.writeFile(
        path.join(storagePath, 'session-state.json'),
        JSON.stringify({
            version: 3,
            isRecording: true,
            fileSnapshots: [[filePath, 'observed content']],
            baselineExistingFiles: [filePath],
            filesWithoutTextBaseline: [],
            filesWithUnknownBaseline: [filePath]
        })
    );
    configurationValues.set('secondGlance.useGitIgnoreExcludes', false);

    const tracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await tracker.restorePersistedState(), true);
    assert.equal(tracker.baselineExistingFiles.has(filePath), true);
    assert.equal(tracker.filesWithUnknownBaseline.has(filePath), true);
    assert.equal(tracker.hasKnownBaseline(filePath), false);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'changed while inactive');
    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'changed while inactive');
    await tracker.dispose();
});

await runCase('schema version 2 sessions are discarded instead of restoring discovery pollution', async () => {
    const storagePath = path.join(workspaceRoot, 'obsolete-version-2-storage');
    const filePath = path.join(workspaceRoot, 'obsolete-discovered-file.txt');
    await writeText(filePath, 'existing content');
    await fs.mkdir(storagePath, { recursive: true });
    await fs.writeFile(
        path.join(storagePath, 'session-state.json'),
        JSON.stringify({
            version: 2,
            isRecording: true,
            fileSnapshots: [[filePath, '']],
            baselineExistingFiles: [],
            filesWithoutTextBaseline: [],
            filesWithUnknownBaseline: [filePath]
        })
    );

    const tracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await tracker.restorePersistedState(), false);
    assert.equal(tracker.getOriginalContent(filePath), undefined);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(await fs.readFile(filePath, 'utf8'), 'existing content');
    tracker.dispose();
    await tracker.persistStateWriteQueue;
});

currentContract = 'persistence';

await runCase('corrupt primary state recovers the previous verified baseline with a warning', async () => {
    const storagePath = path.join(workspaceRoot, 'previous-recovery-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const previousPath = `${statePath}.previous`;
    const filePath = path.join(workspaceRoot, 'previous-recovery.txt');
    await writeText(filePath, 'second baseline\n');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'first baseline\n');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.flushPersistState();
    tracker.fileSnapshots.set(filePath, 'second baseline\n');
    await tracker.flushPersistState();
    assert.equal((await readPersistedSnapshots(previousPath))[0][1], 'first baseline\n');
    await fs.writeFile(statePath, '{"version":5,"truncated":', 'utf8');

    const warnings = [];
    const originalShowWarningMessage = mockVscode.window.showWarningMessage;
    mockVscode.window.showWarningMessage = message => warnings.push(message);
    try {
        const restored = new DiffTracker(Uri.file(storagePath));
        assert.equal(await restored.restorePersistedState(), true);
        assert.equal(restored.getPersistedStateLoadStatus(), 'recovered');
        assert.equal(restored.getOriginalContent(filePath), 'first baseline\n');
        assert.equal(restored.getTrackedChange(filePath)?.currentContent, 'second baseline\n');
        assert.equal(warnings.some(message => message.includes('previous verified baseline')), true);
        await restored.dispose();
    } finally {
        mockVscode.window.showWarningMessage = originalShowWarningMessage;
        await tracker.dispose();
    }
});

await runCase('checksum corruption without recovery state is rejected explicitly', async () => {
    const storagePath = path.join(workspaceRoot, 'checksum-corruption-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const filePath = path.join(workspaceRoot, 'checksum-corruption.txt');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'verified baseline\n');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.flushPersistState();
    const tampered = JSON.parse(await fs.readFile(statePath, 'utf8'));
    tampered.files[0][1] = '0'.repeat(64);
    await fs.writeFile(statePath, JSON.stringify(tampered), 'utf8');

    const errors = [];
    const originalShowErrorMessage = mockVscode.window.showErrorMessage;
    mockVscode.window.showErrorMessage = message => errors.push(message);
    try {
        const restored = new DiffTracker(Uri.file(storagePath));
        assert.equal(await restored.restorePersistedState(), false);
        assert.equal(restored.getPersistedStateLoadStatus(), 'corrupt');
        assert.equal(restored.getIsRecording(), false);
        assert.equal(errors.some(message => message.includes('no verified recovery copy')), true);
        await restored.dispose();
    } finally {
        mockVscode.window.showErrorMessage = originalShowErrorMessage;
        await tracker.dispose();
    }
});

await runCase('interrupted atomic replacement preserves a recoverable prior state', async () => {
    const storagePath = path.join(workspaceRoot, 'interrupted-replacement-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const temporaryPath = `${statePath}.tmp`;
    const previousPath = `${statePath}.previous`;
    const filePath = path.join(workspaceRoot, 'interrupted-replacement.txt');
    await writeText(filePath, 'new baseline\n');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'old baseline\n');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.flushPersistState();
    tracker.fileSnapshots.set(filePath, 'new baseline\n');
    const originalRename = mockVscode.workspace.fs.rename;
    mockVscode.workspace.fs.rename = async (source, target, options) => {
        if (normalizeKey(target.fsPath) === normalizeKey(statePath)) {
            throw new Error('simulated interrupted replacement');
        }
        await originalRename(source, target, options);
    };
    try {
        await suppressExpectedError(() => tracker.flushPersistState());
    } finally {
        mockVscode.workspace.fs.rename = originalRename;
    }
    await assert.rejects(fs.readFile(statePath), error => error?.code === 'ENOENT');
    assert.equal((await readPersistedSnapshots(previousPath))[0][1], 'old baseline\n');
    assert.equal((await readPersistedSnapshots(temporaryPath))[0][1], 'new baseline\n');

    const restored = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restored.restorePersistedState(), true);
    assert.equal(restored.getPersistedStateLoadStatus(), 'recovered');
    assert.equal(restored.getOriginalContent(filePath), 'old baseline\n');
    assert.equal((await readPersistedSnapshots(temporaryPath))[0][1], 'new baseline\n');
    await restored.dispose();
    await tracker.dispose();
});

await runCase('valid primary state ignores and removes a stale temporary candidate', async () => {
    const storagePath = path.join(workspaceRoot, 'stale-temporary-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const temporaryPath = `${statePath}.tmp`;
    const filePath = path.join(workspaceRoot, 'stale-temporary.txt');
    await writeText(filePath, 'current\n');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'authoritative\n');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.flushPersistState();
    await fs.copyFile(statePath, temporaryPath);

    const restored = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restored.restorePersistedState(), true);
    assert.equal(restored.getPersistedStateLoadStatus(), 'restored');
    assert.equal(restored.getOriginalContent(filePath), 'authoritative\n');
    await assert.rejects(fs.readFile(temporaryPath), error => error?.code === 'ENOENT');
    await restored.dispose();
    await tracker.dispose();
});

await runCase('persisted state replacement never depends on overwrite rename', async () => {
    const storagePath = path.join(workspaceRoot, 'non-overwrite-state-storage');
    const filePath = path.join(workspaceRoot, 'non-overwrite-state.txt');
    await writeText(filePath, 'current\n');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    seedTrackedFile(tracker, filePath, 'baseline\n', 'current\n');

    renameHook = async (_source, _target, options) => {
        assert.equal(options.overwrite, false, 'state replacement must use non-overwrite moves');
    };

    assert.equal(await tracker.keepFiles([filePath]), 1);
    seedTrackedFile(tracker, filePath, 'current\n', 'next\n');
    assert.equal(await tracker.keepFiles([filePath]), 1);
    assert.equal(
        (await readPersistedSnapshots(path.join(storagePath, 'session-state.json')))[0][1],
        'next\n'
    );
    await tracker.dispose();
});

await runCase('a legacy single-document state loads and converts to the object store', async () => {
    const storagePath = path.join(workspaceRoot, 'legacy-conversion-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const filePath = path.join(workspaceRoot, 'legacy-conversion.txt');
    await writeText(filePath, 'current\n');
    const legacy = {
        version: 5,
        isRecording: true,
        fileSnapshots: [[filePath, 'legacy baseline\n']],
        baselineExistingFiles: [filePath],
        filesWithoutTextBaseline: [],
        filesWithUnknownBaseline: []
    };
    const checksum = createHash('sha256').update(JSON.stringify(legacy), 'utf8').digest('hex');
    await fs.mkdir(storagePath, { recursive: true });
    await fs.writeFile(statePath, JSON.stringify({ ...legacy, checksum }), 'utf8');

    const restored = new DiffTracker(Uri.file(storagePath));
    restored.persistDebounceMs = 0;
    assert.equal(await restored.restorePersistedState(), true);
    assert.equal(restored.getOriginalContent(filePath), 'legacy baseline\n');
    assert.equal(restored.getTrackedChange(filePath)?.currentContent, 'current\n');
    await new Promise(resolve => setTimeout(resolve, 20));
    await restored.persistStateWriteQueue;
    assert.equal(JSON.parse(await fs.readFile(statePath, 'utf8')).version, 6);
    assert.deepEqual(await readPersistedSnapshots(statePath), [[filePath, 'legacy baseline\n']]);
    await restored.dispose();
});

await runCase('a persist writes objects only for changed snapshots and shares identical content', async () => {
    const storagePath = path.join(workspaceRoot, 'object-reuse-storage');
    const objectsPath = path.join(storagePath, 'baseline-objects');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    const files = ['a', 'b', 'c'].map(name => path.join(workspaceRoot, `object-reuse-${name}.txt`));
    tracker.fileSnapshots.set(files[0], 'same\n');
    tracker.fileSnapshots.set(files[1], 'same\n');
    tracker.fileSnapshots.set(files[2], 'other\n');
    files.forEach(filePath => tracker.baselineExistingFiles.add(filePath));
    await tracker.flushPersistState();
    const countObjects = async () => {
        let count = 0;
        for (const prefix of await fs.readdir(objectsPath)) {
            count += (await fs.readdir(path.join(objectsPath, prefix))).length;
        }
        return count;
    };
    assert.equal(await countObjects(), 2);

    const writes = [];
    const originalWriteFile = mockVscode.workspace.fs.writeFile;
    mockVscode.workspace.fs.writeFile = async (uri, content) => {
        writes.push(uri.fsPath);
        await originalWriteFile(uri, content);
    };
    try {
        tracker.fileSnapshots.set(files[2], 'changed\n');
        await tracker.flushPersistState();
    } finally {
        mockVscode.workspace.fs.writeFile = originalWriteFile;
    }
    // One new object plus the index; unchanged snapshots are neither hashed nor rewritten.
    assert.equal(writes.length, 2);
    assert.equal(writes.filter(written => written.startsWith(objectsPath)).length, 1);
    await tracker.dispose();
});

await runCase('garbage collection keeps objects that the previous index references', async () => {
    const storagePath = path.join(workspaceRoot, 'object-gc-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const filePath = path.join(workspaceRoot, 'object-gc.txt');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.fileSnapshots.set(filePath, 'first\n');
    tracker.baselineExistingFiles.add(filePath);
    await tracker.flushPersistState();
    tracker.fileSnapshots.set(filePath, 'second\n');
    await tracker.flushPersistState();
    tracker.fileSnapshots.set(filePath, 'third\n');
    await tracker.flushPersistState();

    // 'first' is referenced by neither index any more; 'second' is the previous index.
    assert.deepEqual(await readPersistedSnapshots(`${statePath}.previous`), [[filePath, 'second\n']]);
    assert.deepEqual(await readPersistedSnapshots(statePath), [[filePath, 'third\n']]);
    const firstHash = createHash('sha256').update('first\n', 'utf8').digest('hex');
    await assert.rejects(
        fs.readFile(path.join(storagePath, 'baseline-objects', firstHash.slice(0, 2), firstHash.slice(2))),
        error => error?.code === 'ENOENT'
    );
    await tracker.dispose();
});

await runCase('repeated changes keep only the objects of the current and previous index', async () => {
    const storagePath = path.join(workspaceRoot, 'object-churn-storage');
    const objectsPath = path.join(storagePath, 'baseline-objects');
    const filePath = path.join(workspaceRoot, 'object-churn.txt');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.baselineExistingFiles.add(filePath);
    for (let version = 1; version <= 5; version++) {
        tracker.fileSnapshots.set(filePath, `version ${version}\n`);
        await tracker.flushPersistState();
    }
    let count = 0;
    for (const prefix of await fs.readdir(objectsPath)) {
        count += (await fs.readdir(path.join(objectsPath, prefix))).length;
    }
    assert.equal(count, 2);
    await tracker.dispose();
});

await runCase('an unreadable baseline object drops only that file with a warning', async () => {
    const storagePath = path.join(workspaceRoot, 'object-missing-storage');
    const keptPath = path.join(workspaceRoot, 'object-missing-kept.txt');
    const lostPath = path.join(workspaceRoot, 'object-missing-lost.txt');
    await writeText(keptPath, 'kept\n');
    await writeText(lostPath, 'lost current\n');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.fileSnapshots.set(keptPath, 'kept\n');
    tracker.fileSnapshots.set(lostPath, 'lost baseline\n');
    tracker.baselineExistingFiles.add(keptPath);
    tracker.baselineExistingFiles.add(lostPath);
    await tracker.flushPersistState();
    await tracker.dispose();
    const lostHash = createHash('sha256').update('lost baseline\n', 'utf8').digest('hex');
    await fs.writeFile(
        path.join(storagePath, 'baseline-objects', lostHash.slice(0, 2), lostHash.slice(2)),
        'corrupted\n',
        'utf8'
    );

    const warnings = [];
    const originalShowWarningMessage = mockVscode.window.showWarningMessage;
    mockVscode.window.showWarningMessage = message => warnings.push(message);
    try {
        const restored = new DiffTracker(Uri.file(storagePath));
        assert.equal(await restored.restorePersistedState(), true);
        assert.equal(restored.getOriginalContent(keptPath), 'kept\n');
        assert.equal(restored.getOriginalContent(lostPath), undefined);
        assert.equal(restored.getTrackedChange(lostPath), undefined);
        assert.equal(warnings.some(message => message.includes('1 baseline snapshot(s) could not be read')), true);
        await restored.dispose();
    } finally {
        mockVscode.window.showWarningMessage = originalShowWarningMessage;
    }
});

await runCase('restart rebuilds multi-file Modified Created and Deleted Pending states', async () => {
    const storagePath = path.join(workspaceRoot, 'multi-state-restart-storage');
    const modifiedPath = path.join(workspaceRoot, 'restart-modified.txt');
    const createdPath = path.join(workspaceRoot, 'restart-created.txt');
    const deletedPath = path.join(workspaceRoot, 'restart-deleted.txt');
    await writeText(modifiedPath, 'modified current\n');
    await writeText(createdPath, 'created current\n');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    tracker.fileSnapshots.set(modifiedPath, 'modified baseline\n');
    tracker.fileSnapshots.set(createdPath, '');
    tracker.fileSnapshots.set(deletedPath, 'deleted baseline\n');
    tracker.baselineExistingFiles.add(modifiedPath);
    tracker.baselineExistingFiles.add(deletedPath);
    await tracker.flushPersistState();
    await tracker.dispose();

    const restored = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restored.restorePersistedState(), true);
    const changes = restored.getTrackedChanges();
    assert.equal(changes.find(change => change.filePath === modifiedPath)?.currentContent, 'modified current\n');
    assert.equal(changes.find(change => change.filePath === createdPath)?.originalContent, '');
    assert.equal(changes.find(change => change.filePath === deletedPath)?.isDeleted, true);
    await restored.dispose();
});

await runCase('persisted provenance sessions use a checksummed version 6 index', async () => {
    const storagePath = path.join(workspaceRoot, 'version-4-storage');
    const filePath = path.join(workspaceRoot, 'version-4-unknown.txt');
    await writeText(filePath, 'existing content');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);

    await tracker.onExternalFileChanged(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);
    await tracker.flushPersistState();

    const state = JSON.parse(await fs.readFile(
        path.join(storagePath, 'session-state.json'),
        'utf8'
    ));
    assert.equal(state.version, 6);
    assert.equal(typeof state.checksum, 'string');
    assert.deepEqual(state.filesWithUnknownBaseline, [filePath]);
    tracker.dispose();
    await tracker.persistStateWriteQueue;
});

await runCase('confirmed new-file provenance remains revertible after session restore', async () => {
    const storagePath = path.join(workspaceRoot, 'new-file-storage');
    const filePath = path.join(workspaceRoot, 'restored-new.txt');
    await writeText(filePath, 'new content');

    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    await tracker.onExternalFileCreated(Uri.file(filePath));
    await tracker.flushPendingChangesForFile(filePath);
    await tracker.flushPersistState();
    tracker.dispose();
    await tracker.persistStateWriteQueue;

    const restoredTracker = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restoredTracker.restorePersistedState(), true);
    assert.equal(await restoredTracker.revertFile(filePath), true);
    await assert.rejects(fs.readFile(filePath), error => error?.code === 'ENOENT');
    restoredTracker.dispose();
    await restoredTracker.persistStateWriteQueue;
});

currentContract = 'review';

await runCase('accepting separated additions bottom-first uses baseline coordinates', async () => {
    const filePath = path.join(workspaceRoot, 'additions.txt');
    const original = 'A\nC\nE\n';
    const current = 'A\nB\nC\nD\nE\n';
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.keepBlock(filePath, getBlockByText(tracker, filePath, 'D').blockId), true);
    assert.equal(tracker.getOriginalContent(filePath), 'A\nC\nD\nE\n');
    assert.equal(await tracker.keepBlock(filePath, getBlockByText(tracker, filePath, 'B').blockId), true);
    assert.equal(tracker.getOriginalContent(filePath), current);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('Undo Keep restores the immediately previous baseline without rewriting the workspace', async () => {
    const filePath = path.join(workspaceRoot, 'undo-keep-hunk.txt');
    const original = 'alpha\nstable\nomega\n';
    const current = 'alpha kept\nstable\nomega pending\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const keptBlock = getBlockByText(tracker, filePath, 'alpha kept');
    assert.equal(await tracker.keepBlock(filePath, keptBlock.blockId), true);
    assert.equal(tracker.getOriginalContent(filePath), 'alpha kept\nstable\nomega\n');
    const decision = tracker.getLastReviewDecision();
    assert.deepEqual(decision && { kind: decision.kind, filePath: decision.filePath }, {
        kind: 'keep',
        filePath
    });

    assert.equal(await tracker.reverseReviewDecision(decision.id), 'undone-keep');
    assert.equal(tracker.getOriginalContent(filePath), original);
    assert.equal(document.getText(), current);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    assert.equal(tracker.getChangeBlocks(filePath).length, 2);
    assert.equal(tracker.getLastReviewDecision(), undefined);
    await tracker.dispose();
});

await runCase('Undo Keep persists the restored baseline through the object store', async () => {
    const storagePath = path.join(workspaceRoot, 'undo-keep-storage');
    const filePath = path.join(workspaceRoot, 'undo-keep-persisted.txt');
    const original = 'alpha\nstable\nomega\n';
    const current = 'alpha kept\nstable\nomega pending\n';
    await writeText(filePath, current);
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);
    await tracker.flushPersistState();

    const keptBlock = getBlockByText(tracker, filePath, 'alpha kept');
    assert.equal(await tracker.keepBlock(filePath, keptBlock.blockId), true);
    assert.equal(await tracker.reverseReviewDecision(tracker.getLastReviewDecision().id), 'undone-keep');
    assert.equal(tracker.getChangeBlocks(filePath).length, 2);
    await tracker.dispose();

    const restored = new DiffTracker(Uri.file(storagePath));
    assert.equal(await restored.restorePersistedState(), true);
    assert.equal(restored.getOriginalContent(filePath), original);
    assert.equal(restored.getChangeBlocks(filePath).length, 2);
    await restored.dispose();
});

await runCase('Undo Keep prefers disk over a stale clean editor projection', async () => {
    const filePath = path.join(workspaceRoot, 'undo-keep-stale-clean-editor.txt');
    const original = 'alpha\nstable\nomega\n';
    const current = 'alpha kept\nstable\nomega pending\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.keepBlock(
        filePath,
        getBlockByText(tracker, filePath, 'alpha kept').blockId
    ), true);
    const decision = tracker.getLastReviewDecision();
    document.setText(`${current}${current}`);
    document.isDirty = false;

    assert.equal(await tracker.reverseReviewDecision(decision.id), 'undone-keep');
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    assert.equal(tracker.getChangeBlocks(filePath).length, 2);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    await tracker.dispose();
});

await runCase('Undo Keep preserves a newer human edit and makes the combined result Pending', async () => {
    const filePath = path.join(workspaceRoot, 'undo-keep-after-human-edit.txt');
    const original = 'baseline\n';
    const agentContent = 'agent draft\n';
    const humanContent = 'agent draft with human note\n';
    await writeText(filePath, agentContent);
    const document = createDocument(filePath, agentContent);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, agentContent);

    assert.equal(await tracker.keepAllChangesInFile(filePath), true);
    const decision = tracker.getLastReviewDecision();
    changeDocument(document, humanContent);
    assert.equal(await document.save(), true);
    tracker.trackSavedDocument(document);

    assert.equal(await tracker.reverseReviewDecision(decision.id), 'undone-keep');
    assert.equal(tracker.getOriginalContent(filePath), original);
    assert.equal(document.getText(), humanContent);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, humanContent);
    assert.equal(tracker.getChangeBlocks(filePath).length, 1);
    await tracker.dispose();
});

await runCase('created files support Keep correction and Reject restoration without losing bytes', async () => {
    const filePath = path.join(workspaceRoot, 'review-created-file.txt');
    const createdContent = 'new file from agent\nwith a second line\n';
    await writeText(filePath, createdContent);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, '', createdContent, false);

    assert.equal(await tracker.keepAllChangesInFile(filePath), true);
    assert.equal(tracker.baselineExistingFiles.has(filePath), true);
    assert.equal(await tracker.reverseReviewDecision(tracker.getLastReviewDecision().id), 'undone-keep');
    assert.equal(tracker.baselineExistingFiles.has(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), createdContent);
    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, false);

    assert.equal(await tracker.revertFile(filePath), true);
    await assert.rejects(fs.stat(filePath), error => error?.code === 'ENOENT');
    assert.equal(await tracker.reverseReviewDecision(tracker.getLastReviewDecision().id), 'restored-reject');
    assert.equal(await fs.readFile(filePath, 'utf8'), createdContent);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, createdContent);
    await tracker.dispose();
});

await runCase('deleted files support Reject restoration and correction back to deleted Pending', async () => {
    const filePath = path.join(workspaceRoot, 'review-deleted-file.txt');
    const original = 'content removed by an edit\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });

    assert.equal(await tracker.revertFile(filePath), true);
    assert.equal(await fs.readFile(filePath, 'utf8'), original);
    assert.equal(await tracker.reverseReviewDecision(tracker.getLastReviewDecision().id), 'restored-reject');
    await assert.rejects(fs.stat(filePath), error => error?.code === 'ENOENT');
    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, true);
    assert.equal(tracker.getOriginalContent(filePath), original);
    await tracker.dispose();
});

await runCase('Restore brings back rejected hunk content as Pending without moving the baseline', async () => {
    const filePath = path.join(workspaceRoot, 'restore-rejected-hunk.txt');
    const original = 'alpha\nstable\nomega\n';
    const current = 'alpha rejected\nstable\nomega pending\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const rejectedBlock = getBlockByText(tracker, filePath, 'alpha rejected');
    assert.equal(await tracker.revertBlock(filePath, rejectedBlock.blockId), true);
    assert.equal(document.getText(), 'alpha\nstable\nomega pending\n');
    const decision = tracker.getLastReviewDecision();
    assert.equal(decision.kind, 'reject');

    assert.equal(await tracker.reverseReviewDecision(decision.id), 'restored-reject');
    assert.equal(tracker.getOriginalContent(filePath), original);
    assert.equal(document.getText(), current);
    assert.equal(await fs.readFile(filePath, 'utf8'), current);
    assert.equal(tracker.getChangeBlocks(filePath).length, 2);
    await tracker.dispose();
});

await runCase('Keep and Reject corrections remain stable when repeated in one review session', async () => {
    const filePath = path.join(workspaceRoot, 'repeat-review-corrections.txt');
    const original = 'heading\nalpha baseline\nstable 1\nstable 2\nomega baseline\n';
    const current = 'heading\nalpha changed\nstable 1\nstable 2\nomega changed\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.keepBlock(
        filePath,
        getBlockByText(tracker, filePath, 'alpha changed').blockId
    ), true);
    assert.equal(await tracker.reverseReviewDecision(tracker.getLastReviewDecision().id), 'undone-keep');
    assert.equal(await tracker.keepBlock(
        filePath,
        getBlockByText(tracker, filePath, 'alpha changed').blockId
    ), true);
    assert.equal(await tracker.revertBlock(
        filePath,
        getBlockByText(tracker, filePath, 'omega changed').blockId
    ), true);
    assert.equal(document.getText(), 'heading\nalpha changed\nstable 1\nstable 2\nomega baseline\n');

    assert.equal(await tracker.reverseReviewDecision(tracker.getLastReviewDecision().id), 'restored-reject');
    assert.equal(document.getText(), current);
    assert.equal(tracker.getOriginalContent(filePath), 'heading\nalpha changed\nstable 1\nstable 2\nomega baseline\n');
    assert.equal(tracker.getChangeBlocks(filePath).length, 1);
    await tracker.dispose();
});

await runCase('Restore refuses to overwrite a human edit made after Reject', async () => {
    const filePath = path.join(workspaceRoot, 'stale-rejected-hunk.txt');
    const original = 'baseline\n';
    const rejectedContent = 'agent edit\n';
    await writeText(filePath, rejectedContent);
    const document = createDocument(filePath, rejectedContent);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, rejectedContent);

    assert.equal(await tracker.revertBlock(
        filePath,
        getBlockByText(tracker, filePath, 'agent edit').blockId
    ), true);
    const decision = tracker.getLastReviewDecision();
    changeDocument(document, 'human edit after reject\n');
    assert.equal(await document.save(), true);
    tracker.trackSavedDocument(document);

    assert.equal(await tracker.reverseReviewDecision(decision.id), 'stale');
    assert.equal(document.getText(), 'human edit after reject\n');
    assert.equal(tracker.getOriginalContent(filePath), original);
    await tracker.dispose();
});

await runCase('only the newest review decision can be reversed', async () => {
    const filePath = path.join(workspaceRoot, 'linear-review-undo.txt');
    const original = 'first\nstable\nsecond\n';
    const current = 'first kept\nstable\nsecond kept\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.keepBlock(
        filePath,
        getBlockByText(tracker, filePath, 'first kept').blockId
    ), true);
    const firstDecision = tracker.getLastReviewDecision();
    assert.equal(await tracker.keepBlock(
        filePath,
        getBlockByText(tracker, filePath, 'second kept').blockId
    ), true);
    const secondDecision = tracker.getLastReviewDecision();

    assert.notEqual(firstDecision.id, secondDecision.id);
    assert.equal(await tracker.reverseReviewDecision(firstDecision.id), 'stale');
    assert.equal(await tracker.reverseReviewDecision(secondDecision.id), 'undone-keep');
    assert.equal(tracker.getOriginalContent(filePath), 'first kept\nstable\nsecond\n');
    assert.equal(document.getText(), current);
    await tracker.dispose();
});

await runCase('recording boundaries and batch review invalidate the correction slot', async () => {
    const filePath = path.join(workspaceRoot, 'review-correction-boundary.txt');
    const original = 'before\n';
    const current = 'after\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.keepBlock(filePath, tracker.getChangeBlocks(filePath)[0].blockId), true);
    const firstDecision = tracker.getLastReviewDecision();
    tracker.stopRecording();
    assert.equal(tracker.getLastReviewDecision(), undefined);
    assert.equal(await tracker.reverseReviewDecision(firstDecision.id), 'stale');

    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);
    assert.equal(await tracker.revertBlock(filePath, tracker.getChangeBlocks(filePath)[0].blockId), true);
    const secondDecision = tracker.getLastReviewDecision();
    changeDocument(document, current);
    document.isDirty = false;
    await document.save();
    tracker.updateTrackedDiff(filePath, current, { currentExists: true });
    const batchResult = await tracker.keepFilesDetailed([filePath]);
    assert.deepEqual(batchResult.successfulFilePaths, [filePath]);
    assert.equal(tracker.getLastReviewDecision(), undefined);
    assert.equal(await tracker.reverseReviewDecision(secondDecision.id), 'stale');
    await tracker.dispose();
});

await runCase('Undo Keep persistence failure leaves the kept baseline authoritative', async () => {
    const storagePath = path.join(workspaceRoot, 'undo-keep-storage');
    const temporaryStatePath = path.join(storagePath, 'session-state.json.tmp');
    const filePath = path.join(workspaceRoot, 'undo-keep-persist-failure.txt');
    const original = 'before\n';
    const current = 'after\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.keepAllChangesInFile(filePath), true);
    const decision = tracker.getLastReviewDecision();
    const originalWriteFile = mockVscode.workspace.fs.writeFile;
    mockVscode.workspace.fs.writeFile = async (uri, content) => {
        if (normalizeKey(uri.fsPath) === normalizeKey(temporaryStatePath)) {
            throw new Error('simulated correction persistence failure');
        }
        await originalWriteFile(uri, content);
    };

    assert.equal(
        await suppressExpectedError(() => tracker.reverseReviewDecision(decision.id)),
        'failed'
    );
    assert.equal(tracker.getOriginalContent(filePath), current);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    assert.equal(tracker.getLastReviewDecision()?.id, decision.id);

    mockVscode.workspace.fs.writeFile = originalWriteFile;
    await tracker.dispose();
});

await runCase('alternating bottom accept and top reject converges without desync', async () => {
    const filePath = path.join(workspaceRoot, 'alternating.txt');
    const original = 'A\nC\nE\nG\n';
    const current = 'A\nB\nC\nE\nF\nG\n';
    const expected = 'A\nC\nE\nF\nG\n';
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    assert.equal(await tracker.keepBlock(filePath, getBlockByText(tracker, filePath, 'F').blockId), true);
    assert.equal(await tracker.revertBlock(filePath, getBlockByText(tracker, filePath, 'B').blockId), true);
    assert.equal(document.getText(), expected);
    assert.equal(tracker.getOriginalContent(filePath), expected);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('all keep/revert orders for three additions converge', async () => {
    await runHunkActionMatrix({
        name: 'addition-matrix',
        original: 'A\nC\nE\nG\n',
        current: 'A\nB\nC\nD\nE\nF\nG\n',
        markers: ['B', 'D', 'F'],
        expectedContent(actionMask) {
            return [
                'A',
                ...(actionMask & 1 ? ['B'] : []),
                'C',
                ...(actionMask & 2 ? ['D'] : []),
                'E',
                ...(actionMask & 4 ? ['F'] : []),
                'G',
                ''
            ].join('\n');
        }
    });
});

await runCase('all keep/revert orders for mixed hunk types converge', async () => {
    await runHunkActionMatrix({
        name: 'mixed-matrix',
        original: 'A\nB\nC\nD\nE\nF\nG\n',
        current: 'A\nB2\nC\nE\nX\nF\nG\n',
        markers: ['B2', 'D', 'X'],
        expectedContent(actionMask) {
            return [
                'A',
                actionMask & 1 ? 'B2' : 'B',
                'C',
                ...(actionMask & 2 ? [] : ['D']),
                'E',
                ...(actionMask & 4 ? ['X'] : []),
                'F',
                'G',
                ''
            ].join('\n');
        }
    });
});

await runCase('identical repeated hunks remain independently addressable', async () => {
    const filePath = path.join(workspaceRoot, 'repeated-identical-hunks.txt');
    const original = 'header\nrepeat\nseparator\nrepeat\nfooter\n';
    const current = 'header\nchanged\nseparator\nchanged\nfooter\n';
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const blocks = tracker.getChangeBlocks(filePath);
    assert.equal(blocks.length, 2);
    assert.deepEqual(blocks.map(block => block.startLine), [2, 4]);
    assert.notEqual(blocks[0].blockId, blocks[1].blockId);

    assert.equal(await tracker.revertBlock(filePath, blocks[1].blockId), true);
    assert.equal(document.getText(), 'header\nchanged\nseparator\nrepeat\nfooter\n');
    assert.equal(await fs.readFile(filePath, 'utf8'), document.getText());
    assert.equal(tracker.getChangeBlocks(filePath).length, 1);

    const remaining = tracker.getChangeBlocks(filePath)[0];
    assert.equal(remaining.startLine, 2);
    assert.equal(await tracker.keepBlock(filePath, remaining.blockId), true);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('a stale hunk identity never moves to an identical-looking later location', async () => {
    const filePath = path.join(workspaceRoot, 'stale-repeated-hunk.txt');
    const original = 'A\nrepeat\nB\nrepeat\nC\n';
    const current = 'A\nchanged\nB\nchanged\nC\n';
    const drifted = `human preface\n${current}`;
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);
    const staleBlockId = tracker.getChangeBlocks(filePath)[1].blockId;

    changeDocument(document, drifted);
    assert.equal(await document.save(), true);
    tracker.trackSavedDocument(document);
    assert.equal(await tracker.revertBlock(filePath, staleBlockId), false);
    assert.equal(document.getText(), drifted);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, drifted);
    tracker.dispose();
});

await runCase('beginning/end additions without a final newline converge in every order', async () => {
    await runHunkActionMatrix({
        name: 'edge-addition-matrix',
        original: 'A\nC',
        current: 'X\nA\nC\nY',
        markers: ['X', 'Y'],
        expectedContent(actionMask) {
            return [
                ...(actionMask & 1 ? ['X'] : []),
                'A',
                'C',
                ...(actionMask & 2 ? ['Y'] : [])
            ].join('\n');
        }
    });
});

await runCase('removing the final newline is a visible change that Reject and Keep both resolve', async () => {
    const filePath = path.join(workspaceRoot, 'final-newline-removed.txt');
    const original = 'A\nB\n';
    const current = 'A\nB';
    for (const action of ['reject', 'keep']) {
        const tracker = new DiffTracker();
        activate(tracker);
        tracker.fileSnapshots.set(filePath, original);
        tracker.baselineExistingFiles.add(filePath);
        await fs.writeFile(filePath, current, 'utf8');
        tracker.updateTrackedDiff(filePath, current);

        // The editor shows the final newline as an empty last line; removing it deletes that line.
        const blocks = tracker.getChangeBlocks(filePath);
        assert.equal(blocks.length, 1);
        assert.equal(blocks[0].type, 'deleted');
        assert.deepEqual(blocks[0].changes.map(change => change.oldText), ['']);

        if (action === 'reject') {
            assert.equal(await tracker.revertBlock(filePath, blocks[0].blockId), true);
            assert.equal(await fs.readFile(filePath, 'utf8'), original);
        } else {
            assert.equal(await tracker.keepBlock(filePath, blocks[0].blockId), true);
            assert.equal(tracker.fileSnapshots.get(filePath), current);
            assert.equal(await fs.readFile(filePath, 'utf8'), current, 'Keep never rewrites the file');
        }
        assert.equal(tracker.getTrackedChange(filePath), undefined);
        tracker.dispose();
    }
});

await runCase('rejecting the deletion hunk recreates a fully deleted file', async () => {
    const filePath = path.join(workspaceRoot, 'fully-deleted.txt');
    const original = 'A\nB\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });

    const block = getBlockByText(tracker, filePath, 'A');
    assert.equal(await tracker.revertBlock(filePath, block.blockId), true);
    assert.equal(await fs.readFile(filePath, 'utf8'), original);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('whole-file revert recreates a fully deleted file', async () => {
    const filePath = path.join(workspaceRoot, 'fully-deleted-whole-file.txt');
    const original = 'A\nB\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });

    assert.equal(await tracker.revertFile(filePath), true);
    assert.equal(await fs.readFile(filePath, 'utf8'), original);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('whole-file revert preserves an externally recreated empty file', async () => {
    const filePath = path.join(workspaceRoot, 'recreated-empty-before-whole-file-revert.txt');
    const original = 'A\nB\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });
    await writeText(filePath, '');

    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), '');
    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, true);
    tracker.dispose();
});

await runCase('whole-file revert preserves a file recreated during restoration', async () => {
    const filePath = path.join(workspaceRoot, 'recreated-during-whole-file-revert.txt');
    const original = 'A\nB\n';
    const recreated = 'external recreation\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });
    applyEditHook = () => writeText(filePath, recreated);

    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), recreated);
    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, true);
    tracker.dispose();
});

await runCase('hunk revert preserves a file recreated during restoration', async () => {
    const filePath = path.join(workspaceRoot, 'recreated-during-hunk-revert.txt');
    const original = 'A\nB\n';
    const recreated = 'external recreation\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });
    const block = getBlockByText(tracker, filePath, 'A');
    applyEditHook = () => writeText(filePath, recreated);

    assert.equal(await tracker.revertBlock(filePath, block.blockId), false);
    assert.equal(await fs.readFile(filePath, 'utf8'), recreated);
    assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, true);
    tracker.dispose();
});

await runCase('rejecting a full-file deletion preserves original CRLF', async () => {
    const filePath = path.join(workspaceRoot, 'fully-deleted-crlf.txt');
    const original = 'A\r\nB\r\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });

    const block = getBlockByText(tracker, filePath, 'A');
    assert.equal(await tracker.revertBlock(filePath, block.blockId), true);
    assert.equal(await fs.readFile(filePath, 'utf8'), original);
    tracker.dispose();
});

await runCase('accepting a full-file deletion records a missing baseline', async () => {
    const filePath = path.join(workspaceRoot, 'accepted-deletion.txt');
    const original = 'A\nB\n';
    const tracker = new DiffTracker();
    activate(tracker);
    tracker.fileSnapshots.set(filePath, original);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });

    const block = getBlockByText(tracker, filePath, 'A');
    assert.equal(await tracker.keepBlock(filePath, block.blockId), true);
    assert.equal(tracker.baselineExistingFiles.has(filePath), false);
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    await tracker.reconcileWorkspaceChanges();
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    tracker.dispose();
});

await runCase('overlapping hunk commands cannot apply against the same stale state', async () => {
    const filePath = path.join(workspaceRoot, 'concurrent.txt');
    const original = 'A\nB\nC\nD\n';
    const current = 'A\nB2\nC\nD2\n';
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const editStarted = createDeferred();
    const releaseEdit = createDeferred();
    let firstEdit = true;
    applyEditHook = async () => {
        if (!firstEdit) {
            return;
        }
        firstEdit = false;
        editStarted.resolve();
        await releaseEdit.promise;
    };
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const first = tracker.revertBlock(filePath, getBlockByText(tracker, filePath, 'B2').blockId);
    await editStarted.promise;
    const second = tracker.revertBlock(filePath, getBlockByText(tracker, filePath, 'D2').blockId);
    releaseEdit.resolve();

    assert.equal(await first, true);
    assert.equal(await second, false);
    assert.equal(document.getText(), 'A\nB\nC\nD2\n');
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'A\nB\nC\nD2\n');
    tracker.dispose();
});

await runCase('whole-file accept cannot overlap an active hunk mutation', async () => {
    const filePath = path.join(workspaceRoot, 'concurrent-whole-file.txt');
    const original = 'A\nB\nC\nD\n';
    const current = 'A\nB2\nC\nD2\n';
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const editStarted = createDeferred();
    const releaseEdit = createDeferred();
    applyEditHook = async () => {
        editStarted.resolve();
        await releaseEdit.promise;
    };
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const hunkMutation = tracker.revertBlock(
        filePath,
        getBlockByText(tracker, filePath, 'B2').blockId
    );
    await editStarted.promise;
    const wholeFileMutation = tracker.keepAllChangesInFile(filePath);
    releaseEdit.resolve();

    assert.equal(await hunkMutation, true);
    assert.equal(await wholeFileMutation, false);
    assert.equal(document.getText(), 'A\nB\nC\nD2\n');
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, 'A\nB\nC\nD2\n');
    tracker.dispose();
});

await runCase('batch accept skips a file with an active hunk mutation', async () => {
    const activePath = path.join(workspaceRoot, 'batch-active.txt');
    const availablePath = path.join(workspaceRoot, 'batch-available.txt');
    const original = 'A\nB\n';
    const current = 'A\nB2\n';
    const document = createDocument(activePath, current);
    documents.set(normalizeKey(activePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const editStarted = createDeferred();
    const releaseEdit = createDeferred();
    applyEditHook = async () => {
        editStarted.resolve();
        await releaseEdit.promise;
    };
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, activePath, original, current);
    seedTrackedFile(tracker, availablePath, 'before', 'after');

    const hunkMutation = tracker.revertBlock(
        activePath,
        getBlockByText(tracker, activePath, 'B2').blockId
    );
    await editStarted.promise;
    const result = await tracker.keepFilesDetailed([activePath, availablePath]);
    releaseEdit.resolve();

    assert.equal(await hunkMutation, true);
    assert.deepEqual(result, {
        successfulFilePaths: [availablePath],
        skippedFilePaths: [activePath],
        failedFilePaths: []
    });
    assert.equal(tracker.getTrackedChange(availablePath), undefined);
    assert.equal(tracker.getTrackedChange(activePath), undefined);
    assert.equal(tracker.getOriginalContent(activePath), original);
    tracker.dispose();
});

await runCase('batch revert reports successful and failed files without clearing failures', async () => {
    const successfulPath = path.join(workspaceRoot, 'batch-revert-success.txt');
    const failedPath = path.join(workspaceRoot, 'batch-revert-failure.txt');
    await writeText(successfulPath, 'after success\n');
    await writeText(failedPath, 'after failure\n');
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, successfulPath, 'before success\n', 'after success\n');
    seedTrackedFile(tracker, failedPath, 'before failure\n', 'after failure\n');
    openTextDocumentHook = async uri => {
        if (normalizeKey(uri.fsPath) === normalizeKey(failedPath)) {
            throw new Error('simulated open failure');
        }
    };

    const result = await suppressExpectedError(() =>
        tracker.revertFilesDetailed([successfulPath, failedPath])
    );

    assert.deepEqual(result, {
        successfulFilePaths: [successfulPath],
        skippedFilePaths: [],
        failedFilePaths: [failedPath]
    });
    assert.equal(await fs.readFile(successfulPath, 'utf8'), 'before success\n');
    assert.equal(await fs.readFile(failedPath, 'utf8'), 'after failure\n');
    assert.equal(tracker.getTrackedChange(successfulPath), undefined);
    assert.equal(tracker.getTrackedChange(failedPath)?.currentContent, 'after failure\n');
    await tracker.dispose();
});

await runCase('batch accept keeps Pending intact until durable baseline persistence succeeds', async () => {
    const storagePath = path.join(workspaceRoot, 'batch-accept-storage');
    const statePath = path.join(storagePath, 'session-state.json');
    const temporaryStatePath = `${statePath}.tmp`;
    const firstPath = path.join(workspaceRoot, 'batch-accept-first.txt');
    const secondPath = path.join(workspaceRoot, 'batch-accept-second.txt');
    const tracker = new DiffTracker(Uri.file(storagePath));
    activate(tracker);
    seedTrackedFile(tracker, firstPath, 'first before\n', 'first after\n');
    seedTrackedFile(tracker, secondPath, 'second before\n', 'second after\n');
    const originalWriteFile = mockVscode.workspace.fs.writeFile;
    mockVscode.workspace.fs.writeFile = async (uri, content) => {
        if (normalizeKey(uri.fsPath) === normalizeKey(temporaryStatePath)) {
            throw new Error('simulated persistence failure');
        }
        await originalWriteFile(uri, content);
    };

    const failedResult = await suppressExpectedError(() =>
        tracker.keepFilesDetailed([firstPath, secondPath])
    );
    assert.deepEqual(failedResult, {
        successfulFilePaths: [],
        skippedFilePaths: [],
        failedFilePaths: [firstPath, secondPath]
    });
    assert.equal(tracker.getOriginalContent(firstPath), 'first before\n');
    assert.equal(tracker.getOriginalContent(secondPath), 'second before\n');
    assert.equal(tracker.getTrackedChange(firstPath)?.currentContent, 'first after\n');
    assert.equal(tracker.getTrackedChange(secondPath)?.currentContent, 'second after\n');

    mockVscode.workspace.fs.writeFile = originalWriteFile;
    const successfulResult = await tracker.keepFilesDetailed([firstPath, secondPath]);
    assert.deepEqual(successfulResult, {
        successfulFilePaths: [firstPath, secondPath],
        skippedFilePaths: [],
        failedFilePaths: []
    });
    assert.equal(tracker.getTrackedChange(firstPath), undefined);
    assert.equal(tracker.getTrackedChange(secondPath), undefined);
    assert.deepEqual(await readPersistedSnapshots(statePath), [
        [firstPath, 'first after\n'],
        [secondPath, 'second after\n']
    ]);
    await tracker.dispose();
});

await runCase('baseline replacement rejects while a hunk revert is active', async () => {
    const filePath = path.join(workspaceRoot, 'hunk-reset-race.txt');
    const original = 'A\nB\n';
    const current = 'A\nB2\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const editStarted = createDeferred();
    const releaseEdit = createDeferred();
    applyEditHook = async () => {
        editStarted.resolve();
        await releaseEdit.promise;
    };

    const mutation = tracker.revertBlock(
        filePath,
        getBlockByText(tracker, filePath, 'B2').blockId
    );
    await editStarted.promise;

    const generation = tracker.recordingGeneration;
    tracker.startRecording();
    assert.equal(tracker.recordingGeneration, generation);
    assert.equal(await tracker.resetBaselineToCurrentState(), false);
    assert.equal(tracker.getOriginalContent(filePath), original);

    releaseEdit.resolve();
    assert.equal(await mutation, true);
    assert.equal(document.getText(), original);
    tracker.dispose();
});

await runCase('baseline reset rejects while whole-file revert is active', async () => {
    const filePath = path.join(workspaceRoot, 'file-reset-race.txt');
    const original = 'before\n';
    const current = 'after\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    const editStarted = createDeferred();
    const releaseEdit = createDeferred();
    applyEditHook = async () => {
        editStarted.resolve();
        await releaseEdit.promise;
    };

    const mutation = tracker.revertFile(filePath);
    await editStarted.promise;

    assert.equal(await tracker.resetBaselineToCurrentState(), false);
    assert.equal(tracker.getOriginalContent(filePath), original);

    releaseEdit.resolve();
    assert.equal(await mutation, true);
    assert.equal(document.getText(), original);
    tracker.dispose();
});

await runCase('whole-file revert accepts valid VS Code multi-step version advances', async () => {
    const filePath = path.join(workspaceRoot, 'multi-version-revert.txt');
    const original = 'before\n';
    const current = 'after\n';
    await writeText(filePath, current);
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);

    applyEditHook = () => document.setText(document.getText());

    assert.equal(await tracker.revertFile(filePath), true);
    assert.equal(document.getText(), original);
    assert.equal(await fs.readFile(filePath, 'utf8'), original);
    tracker.dispose();
});

await runCase('file mutations reject while a baseline is building', async () => {
    const filePath = path.join(workspaceRoot, 'building-mutation.txt');
    const original = 'before\n';
    const current = 'after\n';
    const document = createDocument(filePath, current);
    documents.set(normalizeKey(filePath), document);
    mockVscode.workspace.textDocuments.push(document);
    const tracker = new DiffTracker();
    activate(tracker);
    seedTrackedFile(tracker, filePath, original, current);
    tracker.baselineBuilding = true;

    assert.equal(await tracker.revertFile(filePath), false);
    assert.equal(await tracker.keepFiles([filePath]), 0);
    assert.equal(document.getText(), current);
    assert.equal(tracker.getTrackedChange(filePath)?.currentContent, current);
    tracker.dispose();
});

if (persistBenchmark) {
    await runCase('persisting a large baseline after one change stays small and fast', async () => {
        const fileCount = 3000;
        const storagePath = path.join(workspaceRoot, 'persist-benchmark-storage');
        await fs.rm(storagePath, { recursive: true, force: true });
        const tracker = new DiffTracker(Uri.file(storagePath));
        activate(tracker);
        // Each name appears twice in the persisted index. Use fixed synthetic keys so the
        // checkout path cannot change the byte budget. Only storagePath is written to disk.
        const sampleRoot = path.join(path.parse(workspaceRoot).root, 'sample-workspace', 'research', 'manuscript', 'chapters');
        const filePaths = Array.from({ length: fileCount }, (_, index) =>
            path.join(sampleRoot, 'persist-benchmark', `part-${String(index).padStart(4, '0')}.txt`)
        );
        filePaths.forEach((filePath, index) => {
            tracker.fileSnapshots.set(filePath, `${index} ${'x'.repeat(78)}\n`.repeat(256));
            tracker.baselineExistingFiles.add(filePath);
        });
        const baselineChars = [...tracker.fileSnapshots.values()].reduce((total, text) => total + text.length, 0);

        let startedAt = performance.now();
        await tracker.flushPersistState();
        const firstMs = performance.now() - startedAt;

        let bytesWritten = 0;
        const originalWriteFile = mockVscode.workspace.fs.writeFile;
        mockVscode.workspace.fs.writeFile = async (uri, content) => {
            bytesWritten += content.byteLength;
            await originalWriteFile(uri, content);
        };
        tracker.fileSnapshots.set(filePaths[1234], 'one changed file\n');
        startedAt = performance.now();
        try {
            await tracker.flushPersistState();
        } finally {
            mockVscode.workspace.fs.writeFile = originalWriteFile;
        }
        const oneChangeMs = performance.now() - startedAt;
        await tracker.dispose();

        const reader = new DiffTracker(Uri.file(storagePath));
        startedAt = performance.now();
        const loaded = await reader.loadPersistedState();
        const loadMs = performance.now() - startedAt;
        assert.equal(loaded.fileSnapshots.length, fileCount);

        console.log(`BENCHMARK persist ${fileCount} files, ${(baselineChars / 1e6).toFixed(1)}M chars: ` +
            `first ${firstMs.toFixed(0)}ms, one change ${oneChangeMs.toFixed(0)}ms writing ` +
            `${(bytesWritten / 1e3).toFixed(0)}KB, load ${loadMs.toFixed(0)}ms, ` +
            `rss ${(process.memoryUsage().rss / 1e6).toFixed(0)}MB`);
        assert.ok(oneChangeMs < 150, `Expected a one-file persist under 150ms, received ${oneChangeMs.toFixed(0)}ms`);
        assert.ok(bytesWritten < 1e6, `Expected a one-file persist to write under 1MB, wrote ${bytesWritten} bytes`);
        await reader.dispose();
        await fs.rm(storagePath, { recursive: true, force: true });
    }, { benchmark: true });
}

if (rescanBenchmark) {
    await runCase('manual rescan benchmark remains practical for 2000 small files', async () => {
        const fileCount = 2000;
        const filePaths = Array.from({ length: fileCount }, (_, index) =>
            path.join(workspaceRoot, 'rescan-benchmark', `part-${String(index).padStart(4, '0')}.txt`)
        );
        await Promise.all(filePaths.map(filePath => writeText(filePath, `content ${filePath}\n`)));
        const tracker = new DiffTracker();
        activate(tracker);
        tracker.refreshIgnoreMatchers = async () => { };
        tracker.isPathIgnored = () => false;
        findFilesHook = async () => filePaths.map(Uri.file);

        const read = tracker.workspace.read.bind(tracker.workspace);
        let bytes = 0;
        tracker.workspace.read = async uri => {
            const data = await read(uri);
            bytes += data.byteLength;
            return data;
        };
        const startedAt = performance.now();
        const result = await tracker.rescanPendingScope();
        const elapsedMs = performance.now() - startedAt;

        assert.equal(result.status, 'completed');
        assert.equal(result.scannedFileCount, fileCount);
        assert.equal(result.discoveredFilePaths.length, fileCount);
        assert.ok(elapsedMs < 15_000, `Expected 2000-file Rescan under 15s, received ${elapsedMs.toFixed(0)}ms`);
        const retained = [...tracker.fileSnapshots.values()].reduce((n, text) => n + Buffer.byteLength(text), 0);
        console.log(`BENCHMARK manual Rescan ${fileCount} files: ${elapsedMs.toFixed(0)}ms, ` +
            `${bytes} bytes read, ${retained} baseline bytes, peak RSS ${process.resourceUsage().maxRSS} KiB`);
        await tracker.dispose();

        const scope = new DiffTracker();
        activate(scope);
        scope.baselineBuilding = true;
        configurationValues.set('secondGlance.useGitIgnoreExcludes', false);
        const rules = [];
        scope.workspace.projectRules = () => rules.slice();
        scope.workspace.read = tracker.workspace.read;
        await scope.initializeWorkspaceSnapshots(scope.recordingGeneration);
        bytes = 0;
        const startScope = performance.now();
        const pattern = '/rescan-benchmark/part-0000.txt';
        rules.push({ kind: 'ignore', pattern, author: 'helper', time: new Date().toISOString() });
        await scope.reloadIgnoreRules();
        rules.push({ kind: 'track', pattern, author: 'user', time: new Date().toISOString() });
        await scope.reloadIgnoreRules();
        const elapsed = performance.now() - startScope;
        assert.equal(bytes, Buffer.byteLength(`content ${filePaths[0]}\n`));
        assert.equal(scope.fileSnapshots.size, fileCount);
        const baseline = [...scope.fileSnapshots.values()].reduce((n, text) => n + Buffer.byteLength(text), 0);
        console.log(`BENCHMARK scope exclude and resume one of ${fileCount} files: ${elapsed.toFixed(0)}ms, ` +
            `${bytes} bytes read, ${baseline} baseline bytes, peak RSS ${process.resourceUsage().maxRSS} KiB`);
        await scope.dispose();
    }, { benchmark: true });
}

if (selectedCaseCount === 0) {
    throw new Error(requestedContract
        ? `No core regression cases selected for contract: ${requestedContract}`
        : 'No core regression cases selected.');
}
