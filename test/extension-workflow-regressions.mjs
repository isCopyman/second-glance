import assert from 'node:assert/strict';
import Module from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const packageNls = require('../package.nls.json');
const workspaceRoot = path.resolve('dummy_test', 'extension-workflow-regressions');
const registeredCommands = new Map();
const contextChanges = [];
const errorMessages = [];
const informationMessages = [];
const warningMessages = [];
const warningMessageInvocations = [];
const statusBarItems = [];
const configurationValues = new Map();
const treeDataProviders = new Map();
const treeViews = new Map();
const webviewProviders = new Map();
const contentProviders = new Map();
const commandInvocations = [];
const clipboardWrites = [];
let findFilesError;
// Simulate the pre-rename build still being installed next to this one.
let legacyExtensionInstalled;
let registeredCodeLensProvider;
let registeredCodeActionProvider;
let registeredHoverProvider;
let quickPickHandler = async () => undefined;
let warningMessageHandler = async () => undefined;

configurationValues.set('secondGlance.confirmFileAccepts', false);
configurationValues.set('secondGlance.confirmFolderAccepts', false);
configurationValues.set('secondGlance.confirmBaselineResets', false);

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
    constructor(fsPath, scheme = 'file') {
        this.fsPath = path.resolve(fsPath);
        this.path = this.fsPath.replace(/\\/g, '/');
        this.scheme = scheme;
    }

    static file(filePath) {
        return new Uri(filePath);
    }

    static parse(value) {
        return new Uri(value);
    }

    static joinPath(base, ...segments) {
        return new Uri(path.join(base.fsPath, ...segments), base.scheme);
    }

    with(changes) {
        return new Uri(this.fsPath, changes.scheme ?? this.scheme);
    }

    toString() {
        return `${this.scheme}:${this.path}`;
    }
}

class RelativePattern {
    constructor(base, pattern) {
        this.base = base;
        this.pattern = pattern;
    }
}

class TreeItem {
    constructor(label, collapsibleState) {
        this.label = label;
        this.collapsibleState = collapsibleState;
    }
}

class ThemeIcon {
    constructor(id, color) {
        this.id = id;
        this.color = color;
    }
}
ThemeIcon.File = new ThemeIcon('file');
ThemeIcon.Folder = new ThemeIcon('folder');

class ThemeColor {
    constructor(id) {
        this.id = id;
    }
}

class Position {
    constructor(line, character) {
        this.line = line;
        this.character = character;
    }
}

class Range {
    constructor(start, end) {
        this.start = start;
        this.end = end;
    }
}

class Selection extends Range {
    get anchor() { return this.start; }
    get active() { return this.end; }
}

class CodeLens {
    constructor(range, command) {
        this.range = range;
        this.command = command;
    }
}

class MarkdownString {
    constructor(value) {
        this.value = value;
    }
}

class Hover {
    constructor(contents) {
        this.contents = contents;
    }
}

class CodeAction {
    constructor(title, kind) {
        this.title = title;
        this.kind = kind;
    }
}

function disposable() {
    return { dispose() { } };
}

const workspaceFolder = { uri: Uri.file(workspaceRoot), name: 'workspace', index: 0 };
const mockVscode = {
    EventEmitter,
    Uri,
    RelativePattern,
    TreeItem,
    ThemeIcon,
    ThemeColor,
    Position,
    Range,
    Selection,
    CodeLens,
    TabInputText: class { constructor(uri) { this.uri = uri; } },
    CodeAction,
    Hover,
    MarkdownString,
    CodeActionKind: { QuickFix: 'quickfix' },
    DecorationRangeBehavior: { ClosedClosed: 1 },
    CommentMode: { Editing: 0, Preview: 1 },
    CommentThreadCollapsibleState: { Collapsed: 0, Expanded: 1 },
    CommentThreadState: { Unresolved: 0, Resolved: 1 },
    comments: {
        createCommentController: () => ({
            createCommentThread: (uri, range, comments) => ({ uri, range, comments, dispose() { } }),
            dispose() { }
        })
    },
    FileType: { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    OverviewRulerLane: { Left: 1 },
    StatusBarAlignment: { Right: 2 },
    ViewColumn: { Active: -1, One: 1, Two: 2, Beside: -2 },
    TextEditorRevealType: { InCenter: 0 },
    ConfigurationTarget: { Global: 1 },
    ExtensionMode: { Production: 1, Development: 2, Test: 3 },
    workspace: {
        workspaceFolders: [workspaceFolder],
        textDocuments: [],
        getConfiguration: section => ({
            get: (key, defaultValue) => {
                const qualifiedKey = section ? `${section}.${key}` : key;
                return configurationValues.has(qualifiedKey)
                    ? configurationValues.get(qualifiedKey)
                    : defaultValue;
            },
            inspect: key => ({ globalValue: configurationValues.get(`${section}.${key}`) }),
            update: async (key, value) => {
                const qualifiedKey = section ? `${section}.${key}` : key;
                configurationValues.set(qualifiedKey, value);
            }
        }),
        getWorkspaceFolder: () => workspaceFolder,
        onDidChangeTextDocument: () => disposable(),
        onDidOpenTextDocument: () => disposable(),
        onWillSaveTextDocument: () => disposable(),
        onDidSaveTextDocument: () => disposable(),
        onDidRenameFiles: () => disposable(),
        onDidChangeConfiguration: () => disposable(),
        onDidChangeWorkspaceFolders: () => disposable(),
        registerTimelineProvider(id, label, scheme, provider) {
            assert.equal(id, 'secondGlance.history');
            assert.equal(scheme, 'file');
            assert.equal(typeof provider.provideTimeline, 'function');
            return disposable();
        },
        registerTextDocumentContentProvider(scheme, provider) {
            contentProviders.set(scheme, provider);
            return disposable();
        },
        createFileSystemWatcher: () => ({
            onDidChange: () => disposable(),
            onDidCreate: () => disposable(),
            onDidDelete: () => disposable(),
            dispose() { }
        }),
        async findFiles() {
            if (findFilesError) {
                throw findFilesError;
            }
            return [];
        },
        fs: {
            async readDirectory() {
                return [];
            },
            async stat() {
                const error = new Error('not found');
                error.code = 'ENOENT';
                throw error;
            },
            async readFile() {
                const error = new Error('not found');
                error.code = 'ENOENT';
                throw error;
            }
        }
    },
    commands: {
        registerCommand(command, handler) {
            registeredCommands.set(command, handler);
            return { dispose: () => registeredCommands.delete(command) };
        },
        async executeCommand(command, ...args) {
            commandInvocations.push({ command, args });
            if (command === 'setContext') {
                contextChanges.push({ key: args[0], value: args[1] });
                return undefined;
            }
            return registeredCommands.get(command)?.(...args);
        }
    },
    languages: {
        get onDidChangeSyntaxHighlighting() { throw new Error('CANNOT use API proposal: documentSyntaxHighlighting'); },
        computeFullSyntaxHighlighting() { throw new Error('CANNOT use API proposal: documentSyntaxHighlighting'); },
        registerHoverProvider(_selector, provider) {
            registeredHoverProvider = provider;
            return disposable();
        },
        registerCodeLensProvider(_selector, provider) {
            registeredCodeLensProvider = provider;
            return disposable();
        },
        registerCodeActionsProvider(_selector, provider) {
            registeredCodeActionProvider = provider;
            return disposable();
        }
    },
    window: {
        activeTextEditor: undefined,
        visibleTextEditors: [],
        createTextEditorDecorationType: options => ({ options, dispose() { } }),
        createStatusBarItem() {
            const item = {
                text: '',
                backgroundColor: undefined,
                show() { },
                dispose() { }
            };
            statusBarItems.push(item);
            return item;
        },
        createTreeView(viewId, options) {
            treeDataProviders.set(viewId, options.treeDataProvider);
            const view = { badge: undefined, description: undefined, dispose() { } };
            treeViews.set(viewId, view);
            return view;
        },
        registerTreeDataProvider(viewId, provider) {
            treeDataProviders.set(viewId, provider);
            return disposable();
        },
        registerWebviewViewProvider(viewId, provider) {
            webviewProviders.set(viewId, provider);
            return disposable();
        },
        onDidChangeActiveTextEditor: () => disposable(),
        onDidChangeVisibleTextEditors: () => disposable(),
        onDidChangeTextEditorSelection: () => disposable(),
        onDidChangeActiveColorTheme: () => disposable(),
        tabGroups: { all: [], onDidChangeTabs: () => ({ dispose() {} }) },
        showErrorMessage(message) {
            errorMessages.push(message);
        },
        showInformationMessage(message) {
            informationMessages.push(message);
        },
        async showWarningMessage(message, ...args) {
            warningMessages.push(message);
            warningMessageInvocations.push({ message, args });
            return warningMessageHandler(message, ...args);
        },
        showQuickPick: (...args) => quickPickHandler(...args)
    },
    extensions: {
        getExtension: id => id === legacyExtensionInstalled ? { id } : undefined
    },
    env: {
        language: 'en',
        clipboard: { writeText: async value => clipboardWrites.push(value) }
    }
};

async function waitFor(predicate, message) {
    for (let attempt = 0; attempt < 50; attempt++) {
        if (predicate()) {
            return;
        }
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(message);
}

async function runCase(name, test) {
    try {
        await test();
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        console.error(error);
        process.exitCode = 1;
    }
}

// Never the user's own comments in ~/.second-glance.
process.env.SECOND_GLANCE_COMMENTS = path.join(workspaceRoot, '.comments');
const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
    return request === 'vscode'
        ? mockVscode
        : originalLoad.call(this, request, parent, isMain);
};
const extension = require('../out/extension.js');
Module._load = originalLoad;

const context = {
    storageUri: undefined,
    extensionUri: Uri.file(path.resolve('.')),
    extension: { id: 'highbro.second-glance', packageJSON: require('../package.json') },
    subscriptions: []
};

await runCase('both older IDs block migration, command registration and recording before startup', async () => {
    for (const id of ['highbro.difftrackerplus', 'virtushda.diff-tracker']) {
        legacyExtensionInstalled = id;
        assert.equal(await extension.activate(context), undefined);
        assert.ok(warningMessages.some(message => message.includes(id) && message.includes('Disable')));
        assert.equal(registeredCommands.size, 0);
        assert.equal(context.subscriptions.length, 0);
    }
    legacyExtensionInstalled = undefined;
});

await runCase('a failed storage copy cannot initialize a new baseline', async () => {
    const storageUri = Uri.file(path.join(process.cwd(), 'package.json'));
    await assert.rejects(extension.activate({ ...context, storageUri }), /ENOTDIR/);
    assert.equal(registeredCommands.size, 0);
    assert.equal(context.subscriptions.length, 0);
});

await runCase('old settings supply defaults without writes and explicit new settings win', async () => {
    const { settings } = require('../out/settings.js');
    configurationValues.set('diffTracker.commentButton', false);
    configurationValues.set('diffTracker.checkpoints.enabled', true);
    assert.equal(settings().get('commentButton', true), false);
    assert.equal(settings().get('checkpoints.enabled', false), true);
    assert.equal(configurationValues.has('secondGlance.commentButton'), false);
    await settings().update('commentButton', true, 1);
    assert.equal(settings().get('commentButton', true), true);
    assert.equal(configurationValues.get('diffTracker.commentButton'), false);
    configurationValues.delete('diffTracker.commentButton');
    configurationValues.delete('diffTracker.checkpoints.enabled');
    configurationValues.delete('secondGlance.commentButton');
});

findFilesError = new Error('baseline enumeration failed');
const originalConsoleError = console.error;
console.error = () => { };
let publicApi;
try {
    publicApi = await extension.activate(context);
    await waitFor(
        () => errorMessages.some(message => message.includes('Baseline initialization failed')),
        'Expected startup baseline failure'
    );
} finally {
    console.error = originalConsoleError;
}

await runCase('activation exposes a read-oriented public API', async () => {
    assert.equal(typeof publicApi.startRecording, 'function');
    assert.equal(typeof publicApi.stopRecording, 'function');
    assert.equal(typeof publicApi.getTrackedChangesAfterFlush, 'function');
    assert.equal(typeof publicApi.getChangeBlocks, 'function');
    assert.equal(typeof publicApi.getInlineReviewStatus, 'function');
    assert.equal(typeof publicApi.onDidTrackChanges, 'function');
    assert.equal(publicApi.isRecording(), false);
    assert.equal(publicApi.getBaselineState(), 'idle');
    assert.deepEqual(publicApi.getTrackedChanges(), []);
    assert.deepEqual(await publicApi.getTrackedChangesAfterFlush(), []);
    assert.deepEqual(publicApi.getInlineReviewStatus(), {
        proposedApiAvailable: false,
        activeInsets: 0,
        renderedEditors: 0,
        fileToolbars: 0,
        deletedLineInsets: 0,
        hunkToolbars: 0,
        insetHeights: [],
        unanchoredBlocks: 0,
        wrapColumns: [],
        draftEditors: 0
    });
    assert.equal(registeredCommands.has('secondGlance.previousPendingFile'), true);
    assert.equal(registeredCommands.has('secondGlance.nextPendingFile'), true);
    assert.equal(registeredCommands.has('secondGlance.showNativeInlineDiff'), true);
    assert.equal(registeredCommands.has('secondGlance.configureProposedApi'), true);
    // Saves are shown through VS Code's Timeline.
    assert.equal(contentProviders.has('second-glance-history'), true);

    const proposedEntry = await mockVscode.commands.executeCommand('secondGlance.configureProposedApi');
    assert.equal(proposedEntry, '"enable-proposed-api": ["highbro.second-glance"]');
    assert.equal(clipboardWrites.at(-1), proposedEntry);
    assert.equal(commandInvocations.some(invocation =>
        invocation.command === 'workbench.action.configureRuntimeArguments'
    ), true);

    informationMessages.length = 0;
    await mockVscode.commands.executeCommand('secondGlance.nextPendingFile');
    assert.equal(informationMessages.includes('Second Glance: No Pending files.'), true);
});

await runCase('review commands do not claim editor undo redo shortcuts or legacy action labels', async () => {
    const packageJson = context.extension.packageJSON;
    const forbiddenKeys = new Set([
        'ctrl+z', 'ctrl+y', 'ctrl+shift+z',
        'cmd+z', 'cmd+y', 'cmd+shift+z'
    ]);
    for (const binding of packageJson.contributes?.keybindings ?? []) {
        assert.equal(forbiddenKeys.has(String(binding.key ?? '').toLowerCase()), false);
        assert.equal(forbiddenKeys.has(String(binding.mac ?? '').toLowerCase()), false);
    }

    const reviewTitles = (packageJson.contributes?.commands ?? [])
        .filter(command => /^secondGlance\.(?:keep|revert|reverse)/.test(command.command))
        .map(command => resolvePackageTitle(command.title));
    assert.equal(reviewTitles.some(title => /\bAccept\b|\bRevert\b|\bReverse\b/.test(title)), false);
    assert.ok(reviewTitles.includes('Undo Last Review Decision'));
});

function resolvePackageTitle(title) {
    const match = /^%(.+)%$/.exec(title);
    return match ? packageNls[match[1]] : title;
}

await runCase('auto-start applies only to a new verified workspace session', async () => {
    assert.equal(extension.shouldAutoStartInitialSession(false, 'missing', true), true);
    assert.equal(extension.shouldAutoStartInitialSession(false, 'missing', false), false);
    assert.equal(extension.shouldAutoStartInitialSession(true, 'loaded', true), false);
    assert.equal(extension.shouldAutoStartInitialSession(false, 'corrupt', true), false);
});

await runCase('settings tree exposes localized scope controls and searchable toggles', async () => {
    const provider = treeDataProviders.get('secondGlance.settingsView');
    assert.ok(provider, 'Expected the Settings tree provider to be registered');

    const englishRoots = provider.getChildren();
    assert.deepEqual(englishRoots.map(item => item.label), [
        'General',
        'Review mode',
        'Tracking scope & ignores',
        'Change detection',
        'Review safety',
        'Pending list',
        'More',
        'History & checkpoints',
        'Tools'
    ]);

    quickPickHandler = async items => items.find(item => item.value === 'zh-CN');
    await mockVscode.commands.executeCommand('secondGlance.selectUiLanguage');
    assert.equal(configurationValues.get('secondGlance.uiLanguage'), 'zh-CN');
    assert.equal(treeViews.get('secondGlance.settingsView').title, '设置');
    const checkpointProvider = treeDataProviders.get('secondGlance.checkpointsView');
    assert.equal((await checkpointProvider.getChildren())[0].label, '工作区检查点未启用');
    const chineseRoots = provider.getChildren();
    assert.deepEqual(chineseRoots.map(item => item.label), [
        '常规',
        '审阅模式',
        '跟踪范围与忽略',
        '变更检测',
        '审阅安全',
        '侧边栏列表',
        '更多',
        '历史与检查点',
        '工具'
    ]);
    // The review mode group shows the mode in use, holds the mode choice, and nests every mode's
    // display options with the one in use marked.
    assert.equal(chineseRoots[1].description, 'Git 式');
    const reviewChildren = () => provider.getChildren(provider.getChildren()[1]);
    assert.deepEqual(reviewChildren().map(item => item.label), ['选择模式', 'Git 式显示效果', 'Cursor 式显示效果', 'Word 式显示效果']);
    assert.deepEqual(reviewChildren().map(item => item.description), ['Git 式', '使用中', undefined, undefined]);
    assert.deepEqual(provider.getChildren(reviewChildren()[1]).map(item => item.label), ['改动文件自动开成对比', '改动上方的文字按钮', '显示删除行标记']);
    assert.deepEqual(provider.getChildren(reviewChildren()[2]).map(item => item.label), ['保留/拒绝按钮', '配置行内审阅 API']);
    configurationValues.set('secondGlance.reviewMode', 'blocks');
    assert.equal(provider.getChildren()[1].description, 'Cursor 式');
    assert.deepEqual(reviewChildren().map(item => item.description), ['Cursor 式', undefined, '使用中', undefined]);
    configurationValues.delete('secondGlance.reviewMode');
    const scopeItems = provider.getChildren(chineseRoots[2]);
    assert.equal(scopeItems.some(item => item.label === '编辑纳入跟踪的文件规则'), true);
    assert.equal(scopeItems.some(item => item.label === '编辑自定义忽略规则'), true);
    assert.equal(scopeItems.some(item => item.label === '跳过已知二进制文件'), true);
    const historyItems = provider.getChildren(chineseRoots[7]);
    assert.equal(historyItems.some(item => item.label === '工作区检查点'), true);

    configurationValues.set('secondGlance.skipKnownBinaryFiles', true);
    quickPickHandler = async items => items.find(item => item.label === '跳过已知二进制文件');
    await mockVscode.commands.executeCommand('secondGlance.searchSettings');
    assert.equal(configurationValues.get('secondGlance.skipKnownBinaryFiles'), false);
    quickPickHandler = async items => items.find(item => item.value === 'en');
    await mockVscode.commands.executeCommand('secondGlance.selectUiLanguage');
    assert.equal(treeViews.get('secondGlance.settingsView').title, 'Settings');
    quickPickHandler = async () => undefined;
});

await runCase('native diff opens the baseline against the editable working file', async () => {
    assert.equal(contentProviders.has('second-glance-original'), true);
    assert.equal(contentProviders.has('second-glance-current'), true);

    const filePath = path.join(workspaceRoot, 'side-by-side.ts');
    await mockVscode.commands.executeCommand('secondGlance.showSideBySideDiff', filePath);
    const invocation = commandInvocations.findLast(candidate => candidate.command === 'vscode.diff');

    assert.equal(invocation.args[0].scheme, 'second-glance-original');
    assert.equal(invocation.args[1].scheme, 'file');
    assert.equal(invocation.args[1].fsPath, path.resolve(filePath));

    await mockVscode.commands.executeCommand('secondGlance.showNativeInlineDiff', filePath);
    const inlineInvocation = commandInvocations.findLast(candidate => candidate.command === 'vscode.diff');
    const layoutInvocation = commandInvocations.findLast(candidate => candidate.command === 'toggle.diff.renderSideBySide');
    assert.equal(inlineInvocation.args[0].scheme, 'second-glance-original');
    assert.equal(inlineInvocation.args[1].scheme, 'file');
    assert.equal(layoutInvocation.args[0].scheme, 'file');
});

await runCase('native diff of a deleted file keeps the read-only current snapshot', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    const filePath = path.join(workspaceRoot, 'deleted-side-by-side.ts');
    tracker.fileSnapshots.set(filePath, 'gone\n');
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, '', { currentExists: false });
    try {
        assert.equal(tracker.getTrackedChange(filePath)?.isDeleted, true);
        await mockVscode.commands.executeCommand('secondGlance.showSideBySideDiff', filePath);
        const invocation = commandInvocations.findLast(candidate => candidate.command === 'vscode.diff');
        assert.equal(invocation.args[1].scheme, 'second-glance-current');
    } finally {
        tracker.trackedChanges.delete(filePath);
        tracker.lineChanges.delete(filePath);
        tracker.changeBlocksCache.clear();
    }
});

await runCase('baseline failure synchronizes the recording context key', async () => {
    assert.equal(
        errorMessages.some(message => message.includes('Cause: baseline enumeration failed')),
        true
    );
    const recordingContext = contextChanges
        .filter(change => change.key === 'secondGlance.isRecording')
        .at(-1);
    assert.deepEqual(recordingContext, {
        key: 'secondGlance.isRecording',
        value: false
    });
});

await runCase('failed baseline reset never reports success', async () => {
    findFilesError = undefined;
    await mockVscode.commands.executeCommand('secondGlance.startRecording');
    await waitFor(
        () => statusBarItems.some(item => item.text.includes('Baseline ready')),
        'Expected recording baseline to become ready'
    );

    errorMessages.length = 0;
    informationMessages.length = 0;
    findFilesError = new Error('baseline reset failed');
    console.error = () => { };
    try {
        await mockVscode.commands.executeCommand('secondGlance.clearDiffs');
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(
        errorMessages.some(message => message.includes('Baseline reset failed')),
        true
    );
    assert.equal(
        informationMessages.includes('Second Glance: Baseline reset to current workspace state'),
        false
    );
});

await runCase('clearing while stopped reports that diffs were cleared', async () => {
    informationMessages.length = 0;
    await mockVscode.commands.executeCommand('secondGlance.clearDiffs');

    assert.equal(informationMessages.includes('Second Glance: Diffs cleared'), true);
    assert.equal(
        informationMessages.includes('Second Glance: Baseline reset to current workspace state'),
        false
    );
});

await runCase('Start resumes without a prompt and only an explicit fresh start replaces the baseline', async () => {
    findFilesError = undefined;
    const tracker = registeredCodeLensProvider.diffTracker;
    if (!tracker.getIsRecording()) {
        await mockVscode.commands.executeCommand('secondGlance.startRecording');
        await waitFor(() => tracker.getBaselineState() === 'ready', 'Expected a ready baseline');
    }

    const filePath = path.join(workspaceRoot, 'resume-confirmation.md');
    tracker.fileSnapshots.set(filePath, 'before\n');
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, 'after\n', { currentExists: true });
    tracker.stopRecording();

    warningMessageInvocations.length = 0;
    warningMessageHandler = async () => undefined;
    await mockVscode.commands.executeCommand('secondGlance.startRecording');
    assert.equal(tracker.getIsRecording(), true);
    assert.equal(tracker.getOriginalContent(filePath), 'before\n');
    assert.ok(tracker.getTrackedChange(filePath));
    assert.equal(warningMessageInvocations.length, 0);
    tracker.stopRecording();
    await mockVscode.commands.executeCommand('secondGlance.startFresh');
    await waitFor(() => tracker.getBaselineState() === 'ready', 'Expected recording to resume');
    assert.equal(tracker.getTrackedChange(filePath), undefined);
    warningMessageHandler = async () => undefined;
});

await runCase('workspace Keep All is cancelled safely and uses one native modal', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    const filePath = path.join(workspaceRoot, 'keep-all-confirmation.md');
    tracker.fileSnapshots.set(filePath, 'before\n');
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, 'after\n', { currentExists: true });

    const originalKeepFilesDetailed = tracker.keepFilesDetailed.bind(tracker);
    let keepCalls = 0;
    tracker.keepFilesDetailed = async filePaths => {
        keepCalls++;
        tracker.clearTrackedChanges();
        return {
            successfulFilePaths: filePaths,
            skippedFilePaths: [],
            failedFilePaths: []
        };
    };
    configurationValues.set('secondGlance.confirmFolderAccepts', true);
    warningMessageInvocations.length = 0;
    warningMessageHandler = async () => undefined;
    try {
        await mockVscode.commands.executeCommand('secondGlance.keepAllChanges');
        assert.equal(keepCalls, 0);
        assert.ok(tracker.getTrackedChange(filePath));

        const invocation = warningMessageInvocations.at(-1);
        assert.match(invocation.message, /Keep pending changes in 1 file/);
        assert.deepEqual(invocation.args[0], { modal: true });
        assert.equal(invocation.args.length, 2, 'VS Code should provide the only Cancel button');

        warningMessageHandler = async (_message, _options, confirmLabel) => confirmLabel;
        await mockVscode.commands.executeCommand('secondGlance.keepAllChanges');
        assert.equal(keepCalls, 1);
    } finally {
        tracker.keepFilesDetailed = originalKeepFilesDetailed;
        configurationValues.set('secondGlance.confirmFolderAccepts', false);
        warningMessageHandler = async () => undefined;
        tracker.clearTrackedChanges();
    }
});

await runCase('the old-text hover stays off unless enabled', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    const filePath = path.join(workspaceRoot, 'hover.md');
    tracker.fileSnapshots.set(filePath, 'old line\n');
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, 'new line\n', { currentExists: true });
    const document = { uri: Uri.file(filePath), isDirty: false, version: 1, lineCount: 2, getText: () => 'new line\n' };
    try {
        assert.equal(registeredHoverProvider.provideHover(document, new Position(0, 0)), null);
        configurationValues.set('secondGlance.showHover', true);
        assert.match(registeredHoverProvider.provideHover(document, new Position(0, 0)).contents.value, /old line/);
    } finally {
        configurationValues.delete('secondGlance.showHover');
        tracker.trackedChanges.clear();
        tracker.lineChanges.clear();
        tracker.changeBlocksCache.clear();
    }
});

await runCase('whole-file Keep and draft Reject All ask before acting', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    const filePath = path.join(workspaceRoot, 'confirm-file.ts');
    const originalKeep = tracker.keepAllChangesInFile.bind(tracker);
    const originalRevertDraft = tracker.revertDraftFile.bind(tracker);
    const originalDraftPreview = tracker.getDraftPreview.bind(tracker);
    const kept = [];
    let draftReverts = 0;
    tracker.keepAllChangesInFile = async target => {
        kept.push(target);
        return true;
    };
    tracker.revertDraftFile = async () => {
        draftReverts++;
        return true;
    };
    tracker.getDraftPreview = () => ({ blocks: [{}], lineChanges: [] });
    let saves = 0;
    mockVscode.window.activeTextEditor = {
        document: {
            uri: Uri.file(filePath),
            version: 4,
            isDirty: true,
            getText: () => 'draft\n',
            save: async () => {
                saves++;
                return true;
            }
        },
        selection: new Selection(new Position(0, 0), new Position(0, 0))
    };
    configurationValues.set('secondGlance.confirmFileAccepts', true);
    configurationValues.set('secondGlance.confirmReversions', true);
    warningMessageInvocations.length = 0;
    warningMessageHandler = async () => undefined;
    try {
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepAllBlocksInFile', filePath), 'cancelled');
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepActiveFile'), 'cancelled');
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.rejectActiveFile'), 'cancelled');
        assert.deepEqual(kept, []);
        assert.equal(saves, 0, 'a cancelled Keep leaves the draft unsaved');
        assert.equal(draftReverts, 0);
        assert.equal(warningMessageInvocations.length, 3);
        for (const invocation of warningMessageInvocations) {
            assert.deepEqual(invocation.args[0], { modal: true });
            assert.equal(invocation.args.length, 2, 'VS Code should provide the only Cancel button');
        }
        assert.match(warningMessageInvocations[0].message, /Keep all pending changes in .*confirm-file\.ts/);
        assert.match(warningMessageInvocations[2].message, /Reject pending changes in .*confirm-file\.ts/);

        warningMessageHandler = async (_message, _options, confirmLabel) => confirmLabel;
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepAllBlocksInFile', filePath), true);
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepActiveFile'), true);
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.rejectActiveFile'), true);
        assert.deepEqual(kept, [filePath, filePath]);
        assert.equal(saves, 1);
        assert.equal(draftReverts, 1);

        configurationValues.set('secondGlance.confirmFileAccepts', false);
        warningMessageInvocations.length = 0;
        warningMessageHandler = async () => undefined;
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepAllBlocksInFile', filePath), true);
        assert.equal(warningMessageInvocations.length, 0, 'the setting turns the Keep confirmation off');
    } finally {
        tracker.keepAllChangesInFile = originalKeep;
        tracker.revertDraftFile = originalRevertDraft;
        tracker.getDraftPreview = originalDraftPreview;
        mockVscode.window.activeTextEditor = undefined;
        configurationValues.set('secondGlance.confirmFileAccepts', false);
        configurationValues.delete('secondGlance.confirmReversions');
        warningMessageHandler = async () => undefined;
    }
});

await runCase('resetting an existing review baseline requires explicit confirmation', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    const originalReset = tracker.resetBaselineToCurrentState.bind(tracker);
    let resetCalls = 0;
    tracker.resetBaselineToCurrentState = async () => {
        resetCalls++;
        return true;
    };
    configurationValues.set('secondGlance.confirmBaselineResets', true);
    warningMessageInvocations.length = 0;
    warningMessageHandler = async () => undefined;
    try {
        await mockVscode.commands.executeCommand('secondGlance.clearDiffs');
        assert.equal(resetCalls, 0);

        const invocation = warningMessageInvocations.at(-1);
        assert.match(invocation.message, /Reset the review baseline/);
        assert.deepEqual(invocation.args[0], { modal: true });
        assert.equal(invocation.args.length, 2, 'VS Code should provide the only Cancel button');

        warningMessageHandler = async (_message, _options, confirmLabel) => confirmLabel;
        await mockVscode.commands.executeCommand('secondGlance.clearDiffs');
        assert.equal(resetCalls, 1);
    } finally {
        tracker.resetBaselineToCurrentState = originalReset;
        configurationValues.set('secondGlance.confirmBaselineResets', false);
        warningMessageHandler = async () => undefined;
    }
});

await runCase('unknown baselines expose only Keep All as a mutation action', async () => {
    findFilesError = undefined;
    await mockVscode.commands.executeCommand('secondGlance.startRecording');

    const tracker = registeredCodeLensProvider.diffTracker;
    await waitFor(
        () => tracker.getBaselineState() === 'ready',
        'Expected recording baseline to become ready'
    );

    const filePath = path.join(workspaceRoot, 'unknown-baseline.ts');
    const currentContent = 'const answer = 42;\n';
    tracker.fileSnapshots.set(filePath, '');
    tracker.baselineExistingFiles.delete(filePath);
    tracker.filesWithUnknownBaseline.add(filePath);
    tracker.updateTrackedDiff(filePath, currentContent, { currentExists: true });

    const document = {
        uri: Uri.file(filePath),
        version: 1,
        isDirty: false,
        getText: () => currentContent
    };
    const codeLenses = registeredCodeLensProvider.provideCodeLenses(document, undefined);
    const mutationCommandNames = new Set([
        'secondGlance.revertAllBlocksInFile',
        'secondGlance.keepAllBlocksInFile',
        'secondGlance.revertBlock',
        'secondGlance.keepBlock'
    ]);
    const mutationCommands = codeLenses
        .map(codeLens => codeLens.command?.command)
        .filter(command => mutationCommandNames.has(command));

    assert.deepEqual(mutationCommands, ['secondGlance.keepAllBlocksInFile']);
    assert.match(codeLenses[0].command.title, /Establish Baseline/);

    warningMessages.length = 0;
    const reverted = await mockVscode.commands.executeCommand('secondGlance.revertAllBlocksInFile', filePath);
    assert.equal(reverted, false);
    assert.equal(warningMessages.length, 1);
    assert.equal(warningMessages.some(message => message.includes('Use Keep All to establish')), true);
});

await runCase('Pending panel exposes latest-first files with separately renderable stats', async () => {
    configurationValues.set('secondGlance.uiLanguage', 'zh-CN');
    const tracker = registeredCodeLensProvider.diffTracker;
    tracker.trackedChanges.clear();
    tracker.lineChanges.clear();
    tracker.changeBlocksCache.clear();

    const olderPath = path.join(workspaceRoot, 'docs', 'alpha.md');
    const newerPath = path.join(workspaceRoot, 'src', 'zeta.ts');
    tracker.fileSnapshots.set(olderPath, 'one\n\n');
    tracker.baselineExistingFiles.add(olderPath);
    tracker.updateTrackedDiff(olderPath, 'one changed\n\nthree\n', { currentExists: true });
    tracker.getTrackedChange(olderPath).timestamp = new Date('2026-08-07T10:00:00Z');

    tracker.fileSnapshots.set(newerPath, 'old\nremove\n');
    tracker.baselineExistingFiles.add(newerPath);
    tracker.updateTrackedDiff(newerPath, 'new\n', { currentExists: true });
    tracker.getTrackedChange(newerPath).timestamp = new Date('2026-08-07T11:00:00Z');

    configurationValues.set('secondGlance.showFolders', false);
    configurationValues.set('secondGlance.showFlatViewSubdirectories', true);
    configurationValues.set('secondGlance.showFullFilePaths', false);
    configurationValues.set('secondGlance.sortOrder', 'time');

    const provider = webviewProviders.get('secondGlance.changesView');
    assert.ok(provider, 'Expected the Change Recording webview provider to be registered');
    let state = provider.buildState();
    assert.equal(state.strings.language, 'zh-CN');
    assert.equal(state.strings.recordingOn, '正在监听');
    assert.equal(state.strings.noPendingChanges, '没有待审变更。');
    assert.match(state.strings.recordingPausedWithPending, /监听已停止/);
    assert.equal(state.strings.keepAllPending, '保留全部待审变更');
    assert.deepEqual(state.files.map(item => item.fileName), ['zeta.ts', 'alpha.md']);
    assert.deepEqual(state.files.map(item => item.directory), ['src', 'docs']);
    assert.deepEqual(state.files.map(item => [item.added, item.deleted]), [[1, 2], [2, 1]]);
    assert.deepEqual(state.files.map(item => item.status), ['modified', 'modified']);
    assert.deepEqual(state.totals, { files: 2, added: 3, deleted: 3 });
    assert.equal(state.showFolders, false);
    assert.equal(state.files[0].expandable, false, 'a single block opens directly');
    assert.equal(state.files[1].expandable, true);
    provider.toggleFile(olderPath, true);
    const hunks = provider.buildState().files[1].hunks;
    assert.deepEqual(hunks.map(hunk => [hunk.preview, hunk.words]), [
        ['one changed', '改了 1 个词'], ['three', '改了 1 个词']
    ]);
    provider.toggleFile(olderPath, false);

    await mockVscode.commands.executeCommand('secondGlance.showPendingTree');
    assert.equal(configurationValues.get('secondGlance.showFolders'), true);
    await mockVscode.commands.executeCommand('secondGlance.showPendingFlat');
    assert.equal(configurationValues.get('secondGlance.showFolders'), false);

    configurationValues.set('secondGlance.sortOrder', 'name');
    state = provider.buildState();
    assert.deepEqual(
        state.files.map(item => item.fileName),
        ['alpha.md', 'zeta.ts']
    );

    configurationValues.set('secondGlance.showFolders', true);
    configurationValues.set('secondGlance.sortOrder', 'time');
    state = provider.buildState();
    assert.equal(state.showFolders, true);
    assert.deepEqual(state.files.map(item => item.relativePath), ['docs/alpha.md', 'src/zeta.ts']);
    tracker.getTrackedChange(newerPath).timestamp = new Date('2026-08-07T13:00:00Z');
    assert.deepEqual(provider.buildState().files.map(item => item.fileName), ['alpha.md', 'zeta.ts']);
});

await runCase('overview reuses its tab and pages only requested changes in sidebar order', async () => {
    const sidebar = webviewProviders.get('secondGlance.changesView');
    const replies = [];
    let receive, close, reveals = 0;
    mockVscode.ViewColumn = { Active: -1 };
    mockVscode.window.createWebviewPanel = () => ({
        webview: { asWebviewUri: uri => uri, onDidReceiveMessage(fn) { receive = fn; },
            postMessage: data => replies.push(data) },
        onDidDispose(fn) { close = fn; }, onDidChangeViewState() {}, reveal() { reveals++; }
    });
    await sidebar.handleMessage({ command: 'overview' });
    await mockVscode.commands.executeCommand('secondGlance.openOverview');
    assert.equal(reveals, 1);
    await receive({ type: 'ready' });
    const { files } = replies.pop();
    assert.deepEqual(files.map(f => f.label), sidebar.buildState().files.map(f => f.relativePath));
    assert.ok(files.every(f => !('changes' in f) && !('currentContent' in f)));
    const { path: file, revision } = files[0];
    await receive({ type: 'layout', path: file, revision });
    assert.equal(replies.pop().sizes.length, 2);
    await receive({ type: 'page', path: file, revision, index: 0, start: 0 });
    assert.ok(replies.pop().rows[0].parts.some(p => p.added));
    await receive({ type: 'act', path: file, revision: -1, index: 0, action: 'keep' });
    assert.equal(replies.pop().result, 'failed');
    close();
    delete mockVscode.window.createWebviewPanel;
});

await runCase('opening Pending starts at the first block and decisions advance within that file', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    const filePath = path.join(workspaceRoot, 'flow.md');
    const baseline = 'intro\na\nb\nc\nd\ne\nf\ng\nh\ni\n';
    tracker.fileSnapshots.set(filePath, baseline);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, 'intro\nA\nb\nc\nd\nE\nf\ng\nh\nI\n', { currentExists: true });
    const editor = { document: { uri: Uri.file(filePath) }, revealRange() {} };
    mockVscode.window.activeTextEditor = editor;
    const { keepBlock, revertBlock } = tracker;
    const open = registeredCommands.get('secondGlance.openOriginalFile');
    registeredCommands.set('secondGlance.openOriginalFile', async () => {});
    tracker.keepBlock = async () => {
        tracker.updateTrackedDiff(filePath, 'intro\na\nb\nc\nd\nE\nf\ng\nh\nI\n', { currentExists: true });
        return true;
    };
    tracker.revertBlock = async () => {
        tracker.updateTrackedDiff(filePath, 'intro\na\nb\nc\nd\ne\nf\ng\nh\nI\n', { currentExists: true });
        return true;
    };
    try {
        await mockVscode.commands.executeCommand('secondGlance.openDiffDefault', filePath);
        assert.equal(editor.selection?.active.line, 1);
        await mockVscode.commands.executeCommand('secondGlance.keepBlockAtCursor');
        assert.equal(editor.selection.active.line, 5);
        await mockVscode.commands.executeCommand('secondGlance.rejectBlockAtCursor');
        assert.equal(editor.selection.active.line, 9);
    } finally {
        Object.assign(tracker, { keepBlock, revertBlock });
        registeredCommands.set('secondGlance.openOriginalFile', open);
        mockVscode.window.activeTextEditor = undefined;
        mockVscode.window.visibleTextEditors = [];
    }
});

await runCase('resolving a review file stays on the current review surface', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    tracker.trackedChanges.clear();
    tracker.lineChanges.clear();
    tracker.changeBlocksCache.clear();

    const firstPath = path.join(workspaceRoot, 'stationary-review-a.md');
    const secondPath = path.join(workspaceRoot, 'stationary-review-b.md');
    for (const [filePath, baseline, current] of [
        [firstPath, 'a\n', 'a changed\n'],
        [secondPath, 'b\n', 'b changed\n']
    ]) {
        tracker.fileSnapshots.set(filePath, baseline);
        tracker.baselineExistingFiles.add(filePath);
        tracker.updateTrackedDiff(filePath, current, { currentExists: true });
    }

    const originalKeep = tracker.keepAllChangesInFile;
    const originalOpen = registeredCommands.get('secondGlance.openDiffDefault');
    let openedPath;
    tracker.keepAllChangesInFile = async filePath => {
        tracker.trackedChanges.delete(filePath);
        return true;
    };
    registeredCommands.set('secondGlance.openDiffDefault', async filePath => {
        openedPath = filePath;
    });

    try {
        mockVscode.window.activeTextEditor = { document: { uri: Uri.file(firstPath) } };
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepAllBlocksInFile', firstPath), true);
        assert.equal(openedPath, undefined);
        assert.ok(tracker.getTrackedChange(secondPath));
    } finally {
        tracker.keepAllChangesInFile = originalKeep;
        if (originalOpen) registeredCommands.set('secondGlance.openDiffDefault', originalOpen);
        mockVscode.window.activeTextEditor = undefined;
    }
});

await runCase('denied inline proposals leave a visible blocks editor with working CodeLens actions', async () => {
    const { ProposedInlineReviewManager } = require('../out/proposedInlineReviewManager.js');
    const { DiffCodeLensProvider } = require('../out/codeLensProvider.js');
    const tracker = registeredCodeLensProvider.diffTracker;
    const uri = Uri.file(path.join(workspaceRoot, 'no-proposals.md'));
    const text = 'Header\nAfter\n';
    tracker.fileSnapshots.set(uri.fsPath, 'Header\nBefore\n');
    tracker.baselineExistingFiles.add(uri.fsPath);
    tracker.updateTrackedDiff(uri.fsPath, text, { currentExists: true });
    const document = { uri, lineCount: 3, version: 1, isDirty: false, getText: () => text };
    const editor = { document, viewColumn: 1, options: {}, selection: { active: new Position(1, 0) } };
    const window = mockVscode.window;
    window.tabGroups.all = [{ viewColumn: 1, activeTab: { input: new mockVscode.TabInputText(uri) } }];
    window.visibleTextEditors = [editor];
    let attempts = 0;
    window.createWebviewTextEditorInset = () => {
        attempts++;
        throw new Error('CANNOT use API proposal: editorInsets');
    };
    configurationValues.set('secondGlance.reviewMode', 'blocks');
    const manager = new ProposedInlineReviewManager(tracker);
    try {
        assert.doesNotThrow(() => manager.refresh());
        assert.equal(attempts, 1);
        assert.equal(manager.getStatus().activeInsets, 0);
        assert.equal(manager.isRenderingDocument(document), false);
        const lenses = new DiffCodeLensProvider(tracker, doc => manager.isRenderingDocument(doc));
        const commands = lenses.provideCodeLenses(document).map(lens => lens.command.command);
        assert.ok(commands.includes('secondGlance.keepBlock'));
        assert.ok(commands.includes('secondGlance.revertBlock'));
    } finally {
        manager.dispose();
        configurationValues.delete('secondGlance.reviewMode');
        window.visibleTextEditors = [];
        window.tabGroups.all = [];
        delete window.createWebviewTextEditorInset;
    }
});

await runCase('editor-title block actions target the cursor block from either diff side', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    tracker.trackedChanges.clear();
    tracker.lineChanges.clear();
    tracker.changeBlocksCache.clear();

    const filePath = path.join(workspaceRoot, 'title-actions.md');
    tracker.fileSnapshots.set(filePath, 'a\nb\nc\nd\ne\nf\n');
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, 'A\nb\nc\nd\nE\nf\n', { currentExists: true });
    const blocks = tracker.getChangeBlocks(filePath);
    assert.equal(blocks.length, 2);

    const fileUri = Uri.file(filePath);
    const fileEditor = {
        document: { uri: fileUri },
        selection: new Selection(new Position(4, 0), new Position(4, 0)),
        revealRange() { }
    };
    const originalEditor = {
        document: { uri: fileUri.with({ scheme: 'second-glance-original' }) },
        selection: new Selection(new Position(0, 0), new Position(0, 0))
    };
    const originalKeepBlock = registeredCommands.get('secondGlance.keepBlock');
    const originalRevertBlock = registeredCommands.get('secondGlance.revertBlock');
    const calls = [];
    registeredCommands.set('secondGlance.keepBlock', async (target, blockId) => {
        calls.push(['keep', target, blockId]);
        return true;
    });
    registeredCommands.set('secondGlance.revertBlock', async (target, blockId) => {
        calls.push(['reject', target, blockId]);
        return true;
    });

    try {
        // Focus on the baseline side still acts on the working file's cursor (line 5).
        mockVscode.window.activeTextEditor = originalEditor;
        mockVscode.window.visibleTextEditors = [originalEditor, fileEditor];
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepBlockAtCursor'), true);
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.rejectBlockAtCursor'), true);
        assert.deepEqual(calls, [
            ['keep', fileUri.fsPath, blocks[1].blockId],
            ['reject', fileUri.fsPath, blocks[1].blockId]
        ]);

        // Quick fixes (Ctrl+.) offer Keep and Reject for the block on the cursor line only.
        const savedDocument = { uri: fileUri, isDirty: false, version: 1, getText: () => 'A\nb\nc\nd\nE\nf\n' };
        const at = line => registeredCodeActionProvider.provideCodeActions(savedDocument, new Range(new Position(line, 0), new Position(line, 0)));
        assert.deepEqual(at(4).map(action => [action.kind, action.command.command, action.command.arguments]), [
            ['quickfix', 'secondGlance.keepBlock', [fileUri.fsPath, blocks[1].blockId]],
            ['quickfix', 'secondGlance.revertBlock', [fileUri.fsPath, blocks[1].blockId]]
        ]);
        assert.deepEqual(at(2), [], 'a line away from every block offers nothing');

        // A deleted first line has no hunk toolbar in VS Code's diff editor; the quick fix still finds it.
        const topPath = path.join(workspaceRoot, 'top-deletion.tex');
        tracker.fileSnapshots.set(topPath, '\n\\section{Intro}\nText.\n');
        tracker.baselineExistingFiles.add(topPath);
        tracker.updateTrackedDiff(topPath, '\\section{Intro}\nText.\n', { currentExists: true });
        const [topBlock] = tracker.getChangeBlocks(topPath);
        const topDocument = { uri: Uri.file(topPath), isDirty: false, version: 1, getText: () => '\\section{Intro}\nText.\n' };
        const topActions = registeredCodeActionProvider.provideCodeActions(topDocument, new Range(new Position(0, 0), new Position(0, 0)));
        assert.deepEqual(topActions.map(action => action.command.arguments), [[topPath, topBlock.blockId], [topPath, topBlock.blockId]]);

        // Navigation reuses the visible working-file editor instead of opening another one.
        await mockVscode.commands.executeCommand('secondGlance.nextBlock');
        assert.equal(fileEditor.selection.active.line, 0, 'next wraps to the first block');
        await mockVscode.commands.executeCommand('secondGlance.previousBlock');
        assert.equal(fileEditor.selection.active.line, 4, 'previous wraps to the last block');

        mockVscode.window.activeTextEditor = fileEditor;
        mockVscode.window.visibleTextEditors = [];
        tracker._onDidTrackChanges.fire({ changedFiles: [filePath], removedFiles: [] });
        const pendingContext = contextChanges
            .filter(change => change.key === 'secondGlance.activeEditorHasPending')
            .at(-1);
        assert.equal(pendingContext?.value, true);
    } finally {
        registeredCommands.set('secondGlance.keepBlock', originalKeepBlock);
        registeredCommands.set('secondGlance.revertBlock', originalRevertBlock);
        mockVscode.window.activeTextEditor = undefined;
        mockVscode.window.visibleTextEditors = [];
        tracker.trackedChanges.clear();
        tracker.lineChanges.clear();
        tracker.changeBlocksCache.clear();
    }
});

await runCase('unsaved buffers render a display-only draft preview and block decisions', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    tracker.trackedChanges.clear();
    tracker.lineChanges.clear();
    tracker.changeBlocksCache.clear();

    const filePath = path.join(workspaceRoot, 'draft-preview.md');
    tracker.fileSnapshots.set(filePath, 'alpha\nbeta\n');
    tracker.baselineExistingFiles.add(filePath);
    let text = 'alpha\nBETA\n';
    const document = {
        uri: Uri.file(filePath),
        version: 2,
        isDirty: true,
        getText: () => text
    };

    const preview = tracker.getDraftPreview(document);
    assert.equal(preview.blocks.length, 1);
    assert.equal(preview.blocks[0].type, 'modified');
    assert.equal(preview.lineChanges.find(change => change.type === 'modified')?.oldText, 'beta');
    assert.equal(tracker.getTrackedChange(filePath), undefined, 'a draft never becomes Pending');
    assert.equal(tracker.getChangeBlocks(filePath).length, 0);
    assert.equal(tracker.getDraftPreview(document), preview, 'same version reuses the cached preview');

    text = 'alpha\nbeta\n';
    document.version = 3;
    assert.deepEqual(tracker.getDraftPreview(document).blocks, [], 'typing back to the baseline clears the preview');
    assert.equal(tracker.getDraftPreview({ ...document, isDirty: false }), undefined, 'saved buffers use Pending');

    // Unsaved drafts are reviewable (covered in the Extension Host suite), but without a known
    // baseline there is no draft to act on, so decisions still ask for a save first.
    tracker.updateTrackedDiff(filePath, 'alpha\nBETA\n', { currentExists: true });
    tracker.filesWithUnknownBaseline.add(filePath);
    const fileEditor = {
        document: { ...document, isDirty: true },
        selection: new Selection(new Position(1, 0), new Position(1, 0))
    };
    mockVscode.window.activeTextEditor = fileEditor;
    informationMessages.length = 0;
    try {
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.keepBlockAtCursor'), false);
        assert.equal(await mockVscode.commands.executeCommand('secondGlance.rejectActiveFile'), false);
        assert.equal(informationMessages.length, 1);
        assert.match(informationMessages[0], /Save the file before Keep or Reject|请先保存文件/);
        assert.ok(tracker.getTrackedChange(filePath), 'nothing was kept or rejected');
    } finally {
        tracker.filesWithUnknownBaseline.delete(filePath);
        mockVscode.window.activeTextEditor = undefined;
        tracker.trackedChanges.clear();
        tracker.lineChanges.clear();
        tracker.changeBlocksCache.clear();
    }
});

await runCase('removed words render in place like tracked changes, also for unsaved drafts', async () => {
    configurationValues.set('secondGlance.reviewMode', 'trackChanges');
    const tracker = registeredCodeLensProvider.diffTracker;
    tracker.trackedChanges.clear();
    tracker.lineChanges.clear();
    tracker.changeBlocksCache.clear();

    const filePath = path.join(workspaceRoot, 'track-changes.md');
    const baseline = 'Our signs use SVG from several  folders.\n';
    const saved = 'Our signs use SVG from many  folders.\n';
    tracker.fileSnapshots.set(filePath, baseline);
    tracker.baselineExistingFiles.add(filePath);
    tracker.updateTrackedDiff(filePath, saved, { currentExists: true });

    let text = saved;
    const document = {
        uri: Uri.file(filePath),
        version: 1,
        isDirty: false,
        get lineCount() { return text.split('\n').length; },
        lineAt: line => {
            const lineText = text.split('\n')[line];
            return { text: lineText, range: new Range(new Position(line, 0), new Position(line, lineText.length)) };
        },
        getText: () => text
    };
    const applied = new Map();
    const editor = {
        document,
        selection: new Selection(new Position(0, 0), new Position(0, 0)),
        setDecorations: (type, decorations) => applied.set(type, decorations)
    };
    const removedWords = () => [...applied.entries()]
        .find(([type]) => type.options?.before?.textDecoration === 'line-through')?.[1] ?? [];

    mockVscode.window.visibleTextEditors = [editor];
    try {
        tracker._onDidTrackChanges.fire({ changedFiles: [filePath], removedFiles: [] });
        const savedWords = removedWords();
        assert.equal(savedWords.length, 1);
        assert.equal(savedWords[0].renderOptions.before.contentText, 'several');
        assert.equal(savedWords[0].range.start.character, 'Our signs use SVG from '.length);

        // Typing without saving re-renders from the draft once input pauses.
        text = 'Our signs use vector icons from many  folders.\n';
        document.version = 2;
        document.isDirty = true;
        tracker._onDidTrackChanges.fire({ changedFiles: [filePath], removedFiles: [] });
        const draft = removedWords().map(decoration => decoration.renderOptions.before.contentText);
        assert.deepEqual(draft, ['SVG\u00a0from\u00a0several'], 'nearby edits share one strike through the baseline phrase');
        assert.ok(tracker.getTrackedChange(filePath).currentContent === saved, 'Pending still follows disk');

        configurationValues.set('secondGlance.showRemovedTextInline', false);
        tracker._onDidTrackChanges.fire({ changedFiles: [filePath], removedFiles: [] });
        assert.deepEqual(removedWords(), []);
    } finally {
        configurationValues.delete('secondGlance.showRemovedTextInline');
        configurationValues.delete('secondGlance.reviewMode');
        mockVscode.window.visibleTextEditors = [];
        tracker.trackedChanges.clear();
        tracker.lineChanges.clear();
        tracker.changeBlocksCache.clear();
    }
});

await runCase('deactivation waits for in-flight persistence', async () => {
    const tracker = registeredCodeLensProvider.diffTracker;
    if (tracker.persistTimer) {
        clearTimeout(tracker.persistTimer);
        tracker.persistTimer = undefined;
    }

    let releasePersistence;
    tracker.persistStateWriteQueue = new Promise(resolve => {
        releasePersistence = resolve;
    });

    let shutdownFinished = false;
    const shutdown = extension.deactivate();
    shutdown.then(() => {
        shutdownFinished = true;
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(shutdownFinished, false);

    releasePersistence();
    await shutdown;
    assert.equal(shutdownFinished, true);
});
