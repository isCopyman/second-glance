import { settings, onSettingsChanged } from './settings';
import * as path from 'path';
import * as os from 'os';
import * as vscode from 'vscode';
import {
    affectsReviewPresentation,
    BLOCKS_BUTTON_STYLES,
    blocksButtonStyleLabelKeys,
    getBlocksButtonStyle,
    getReviewMode,
    opensPendingFilesAsDiff,
    REVIEW_MODES,
    reviewModeHelpKeys,
    reviewModeLabelKeys,
    ReviewMode
} from './reviewMode';
import type { DiffTrackerApi } from './api';
import { DiffTrackerApiImpl } from './apiImpl';
import { BatchMutationResult, DiffTracker, TrackChangesEvent } from './diffTracker';
import { DecorationManager } from './decorationManager';
import { PendingReviewPanel } from './pendingReviewPanel';
import { OverviewPanel } from './overviewPanel';
import { DiffHoverProvider } from './hoverProvider';
import { StatusBarManager } from './statusBarManager';
import { OriginalContentProvider } from './originalContentProvider';
import { CurrentContentProvider } from './currentContentProvider';
import { InlineContentProvider } from './inlineContentProvider';
import { DiffCodeLensProvider } from './codeLensProvider';
import { ReviewCodeActionProvider } from './reviewCodeActions';
import { SettingsTreeDataProvider } from './settingsTreeView';
import { resolveUiLanguage, uiLanguageLabel, uiText, uiTextFormat, type UiLanguageSetting } from './uiLocalization';
import { WebviewDiffPanel } from './webviewDiffPanel';
import { WatchExcludePanel } from './watchExcludePanel';
import { getFileIdentityKey, getFileIdentityKeys } from './fileIdentity';
import { createInlineDiffUri, toTrackedFilePath } from './utils/inlineDiffUri';
import { ProposedInlineReviewManager } from './proposedInlineReviewManager';
import { adjacentBlockIndex, nearestBlockIndex } from './inlineReviewModel';
import { ActivityTimelineProvider, HISTORY_SCHEME } from './activityTimeline';
import {
    type PendingNavigationDirection,
    selectAdjacentFileDiff
} from './diffTreeModel';
import { registerCheckpointFeature } from './checkpoints/checkpointFeature';
import { registerCommentFeature } from './commentFeature';
import { LEGACY_IDS, migrateComments, migrateLegacyStorage } from './storageMigration';
import { OVERLAP_HEARTBEAT_MS, TrackedRootsRegistry } from './workspaceOverlap';
import { appendGitignoreRule, exclusionRuleFor } from './reviewExclusion';
import { installCliLaunchers } from './cliLauncher';
import { renderBlockForClipboard } from './pendingReport';

let diffTracker: DiffTracker;
let decorationManager: DecorationManager;
/** Pause after typing before the live draft preview re-renders. */
const DRAFT_PREVIEW_DELAY_MS = 120;
let statusBarManager: StatusBarManager;
let originalContentProvider: OriginalContentProvider;
let currentContentProvider: CurrentContentProvider;
let inlineContentProvider: InlineContentProvider;
let codeLensProvider: DiffCodeLensProvider;
let proposedInlineReviewManager: ProposedInlineReviewManager;
let settingsTreeDataProvider: SettingsTreeDataProvider;
let pendingReviewPanel: PendingReviewPanel;
let lastOpenedPendingFilePath: string | undefined;

type DefaultOpenMode = 'webview' | 'inline' | 'nativeInline' | 'sideBySide' | 'original' | 'splitOriginalWebview';

function extractFilePath(filePathOrItem: string | any): string | undefined {
    if (typeof filePathOrItem === 'string') {
        return filePathOrItem;
    }

    if (filePathOrItem instanceof vscode.Uri) {
        return filePathOrItem.fsPath;
    }

    return filePathOrItem?.filePath;
}

function extractIsDeleted(filePathOrItem: string | any): boolean | undefined {
    if (!filePathOrItem || typeof filePathOrItem === 'string') {
        return undefined;
    }
    return filePathOrItem?.isDeleted === true;
}

function extractBlockTarget(
    filePathOrItem: string | any,
    blockRef?: string | number
): { filePath: string; blockRef: string | number } | undefined {
    const filePath = extractFilePath(filePathOrItem);
    const resolvedBlockRef = blockRef ?? filePathOrItem?.blockId ?? filePathOrItem?.blockIndex;
    if (!filePath || (typeof resolvedBlockRef !== 'string' && typeof resolvedBlockRef !== 'number')) {
        return undefined;
    }
    return { filePath, blockRef: resolvedBlockRef };
}

function extractFolderFilePaths(folderItem: any): string[] {
    if (!Array.isArray(folderItem?.folderFilePaths)) {
        return [];
    }

    return folderItem.folderFilePaths.filter((filePath: unknown): filePath is string => typeof filePath === 'string');
}

function extractFolderPath(folderItem: any): string | undefined {
    return typeof folderItem?.folderPath === 'string' ? folderItem.folderPath : undefined;
}

function isPathInsideFolder(filePath: string, folderPath: string): boolean {
    const relativePath = path.relative(folderPath, filePath);
    return relativePath === '' || (!!relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath));
}

async function getCurrentFolderFilePaths(folderItem: any): Promise<string[]> {
    const folderPath = extractFolderPath(folderItem);
    if (!folderPath) {
        return extractFolderFilePaths(folderItem);
    }

    const changes = await diffTracker.getTrackedChangesAfterFlush();
    return changes
        .map(change => change.filePath)
        .filter(filePath => isPathInsideFolder(filePath, folderPath));
}

/** Writes a setting where it is already defined, so a workspace value is not shadowed by a global one. */
function configurationTarget(key: string): vscode.ConfigurationTarget {
    const inspected = settings().inspect(key);
    if (inspected?.workspaceFolderValue !== undefined) {
        return vscode.ConfigurationTarget.WorkspaceFolder;
    }
    return inspected?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
}

async function setReviewMode(mode: ReviewMode): Promise<void> {
    await settings().update('reviewMode', mode, configurationTarget('reviewMode'));
    void vscode.window.setStatusBarMessage(uiTextFormat('reviewModeSwitched', { mode: uiText(reviewModeLabelKeys[mode]) }), 4000);
}

/**
 * Plain tabs that stay plain: tabs the user already had, and tabs the Open File command asked for.
 * Keyed by editor group and URI; a closed tab leaves the set.
 */
const settledPlainTabs = new Set<string>();

function plainTabKey(viewColumn: vscode.ViewColumn | undefined, uri: vscode.Uri): string {
    return `${viewColumn}|${uri.toString()}`;
}

function getDefaultOpenMode(): DefaultOpenMode {
    const config = settings();
    const mode = config.get<string>('defaultOpenMode', 'auto');
    if (mode === 'inline' || mode === 'nativeInline' || mode === 'sideBySide' || mode === 'original' || mode === 'splitOriginalWebview' || mode === 'webview') {
        return mode;
    }
    // 'auto' follows the review mode: Git Diff reviews in the diff, the other modes in the file.
    return getReviewMode() === 'gitDiff' ? 'nativeInline' : 'original';
}

async function showNativeDiff(
    filePath: string,
    renderSideBySide: boolean,
    showOptions?: vscode.TextDocumentShowOptions
): Promise<void> {
    const fileUri = vscode.Uri.file(filePath);
    const originalUri = fileUri.with({ scheme: 'second-glance-original' });
    // The modified side is the real working file so it stays editable. A deleted file has no
    // document to open, so it keeps the read-only snapshot of its (empty) current state.
    const currentUri = diffTracker.getTrackedChange(filePath)?.isDeleted
        ? fileUri.with({ scheme: 'second-glance-current' })
        : fileUri;
    const fileName = path.basename(filePath) || 'file';

    await vscode.commands.executeCommand(
        'vscode.diff',
        originalUri,
        currentUri,
        uiTextFormat('originalCurrentDiffTitle', { file: fileName }),
        showOptions
    );

    const currentLayout = vscode.workspace
        .getConfiguration('diffEditor', currentUri)
        .get<boolean>('renderSideBySide', true);
    if (currentLayout !== renderSideBySide) {
        await vscode.commands.executeCommand('toggle.diff.renderSideBySide', currentUri);
    }
}

/** What the diff editor's gutter passes to a hunk action. */
interface DiffEditorHunkArgument {
    mapping?: { modified: { startLineNumber: number } };
    originalUri?: vscode.Uri | Parameters<typeof vscode.Uri.from>[0];
    modifiedUri?: vscode.Uri | Parameters<typeof vscode.Uri.from>[0];
    originalWithModifiedChanges?: string;
}

/** A gutter hunk of a review diff editor: baseline on the left, the working file on the right. */
function resolveDiffEditorHunk(
    hunk?: DiffEditorHunkArgument
): { modifiedUri: vscode.Uri; originalWithModifiedChanges: string } | undefined {
    const toUri = (value?: vscode.Uri | Parameters<typeof vscode.Uri.from>[0]) =>
        value === undefined ? undefined : value instanceof vscode.Uri ? value : vscode.Uri.from(value);
    const originalUri = toUri(hunk?.originalUri);
    const modifiedUri = toUri(hunk?.modifiedUri) ?? (originalUri && vscode.Uri.file(originalUri.fsPath));
    if (
        typeof hunk?.originalWithModifiedChanges !== 'string' ||
        originalUri?.scheme !== 'second-glance-original' ||
        modifiedUri?.scheme !== 'file' ||
        getFileIdentityKey(originalUri.fsPath) !== getFileIdentityKey(modifiedUri.fsPath)
    ) {
        return undefined;
    }
    return { modifiedUri, originalWithModifiedChanges: hunk.originalWithModifiedChanges };
}

/**
 * The working-file editor that review actions target. Inside a native diff editor the focused
 * side may be the baseline snapshot; actions still apply to the working file and its cursor.
 */
function activeReviewEditor(): { filePath: string; editor: vscode.TextEditor } | undefined {
    const active = vscode.window.activeTextEditor;
    if (!active) {
        return undefined;
    }
    const scheme = active.document.uri.scheme;
    if (scheme === 'file') {
        return { filePath: active.document.uri.fsPath, editor: active };
    }
    if (scheme !== 'second-glance-original' && scheme !== 'second-glance-current') {
        return undefined;
    }
    const fileUri = vscode.Uri.file(active.document.uri.fsPath);
    const fileEditor = vscode.window.visibleTextEditors.find(editor =>
        editor.document.uri.toString() === fileUri.toString()
    );
    return { filePath: fileUri.fsPath, editor: fileEditor ?? active };
}

function visibleEditorFor(uri: vscode.Uri): vscode.TextEditor | undefined {
    const key = uri.toString();
    const active = vscode.window.activeTextEditor;
    if (active?.document.uri.toString() === key) {
        return active;
    }
    return vscode.window.visibleTextEditors.find(editor => editor.document.uri.toString() === key);
}

function getConfirmReversions(): boolean {
    const config = settings();
    return config.get<boolean>('confirmReversions', true);
}

function getConfirmFileAccepts(): boolean {
    const config = settings();
    return config.get<boolean>('confirmFileAccepts', true);
}

function getConfirmFolderReversions(): boolean {
    const config = settings();
    return config.get<boolean>('confirmFolderReversions', true);
}

function getConfirmFolderAccepts(): boolean {
    const config = settings();
    return config.get<boolean>('confirmFolderAccepts', true);
}

function getConfirmBaselineResets(): boolean {
    const config = settings();
    return config.get<boolean>('confirmBaselineResets', true);
}

async function confirmWholeFileReversion(message: string, confirmLabel: string): Promise<boolean> {
    if (!getConfirmReversions()) {
        return true;
    }

    const answer = await vscode.window.showWarningMessage(
        message,
        { modal: true },
        confirmLabel
    );

    return answer === confirmLabel;
}

async function confirmFolderAction(message: string, confirmLabel: string, shouldConfirm: boolean): Promise<boolean> {
    if (!shouldConfirm) {
        return true;
    }

    const answer = await vscode.window.showWarningMessage(
        message,
        { modal: true },
        confirmLabel
    );

    return answer === confirmLabel;
}

async function confirmBaselineAdvance(message: string, confirmLabel: string): Promise<boolean> {
    const answer = await vscode.window.showWarningMessage(
        message,
        { modal: true },
        confirmLabel
    );
    return answer === confirmLabel;
}

function showDirtyOutOfSyncRevertWarning(blockedFiles: string[], allTargetsBlocked: boolean): void {
    if (blockedFiles.length === 0) {
        return;
    }

    const action = uiText(allTargetsBlocked ? 'cannotReject' : 'skipping');
    void vscode.window.showWarningMessage(blockedFiles.length === 1
        ? uiTextFormat('dirtyRejectBlockedOne', { action, target: blockedFiles[0] })
        : uiTextFormat('dirtyRejectBlockedMany', { action, count: blockedFiles.length }));
}

function showUnknownBaselineWarning(filePaths: string[]): void {
    if (filePaths.length === 0) {
        return;
    }

    void vscode.window.showWarningMessage(filePaths.length === 1
        ? uiTextFormat('unknownBaselineWarningOne', { target: filePaths[0] })
        : uiTextFormat('unknownBaselineWarningMany', { count: filePaths.length }));
}

function showBatchMutationResult(action: 'kept' | 'rejected', result: BatchMutationResult): void {
    const summary = uiTextFormat('batchMutationSummary', {
        action: uiText(action === 'kept' ? 'actionKept' : 'actionRejected'),
        success: result.successfulFilePaths.length,
        skipped: result.skippedFilePaths.length,
        failed: result.failedFilePaths.length
    });
    if (result.skippedFilePaths.length > 0 || result.failedFilePaths.length > 0) {
        void vscode.window.showWarningMessage(`Second Glance: ${summary}`);
        return;
    }
    void vscode.window.showInformationMessage(summary);
}

async function getRevertableFilePaths(filePaths: string[]): Promise<string[]> {
    const uniqueFilePaths = [...new Map(filePaths.map(filePath =>
        [getFileIdentityKey(filePath), filePath]
    )).values()];
    const blockedFiles = await diffTracker.getDirtyOutOfSyncFilesAfterFlush(uniqueFilePaths);
    const blockedSet = getFileIdentityKeys(blockedFiles);
    const trackedTargets = uniqueFilePaths.filter(filePath => diffTracker.getTrackedChange(filePath));
    const unknownBaselineTargets = trackedTargets.filter(filePath => !diffTracker.hasKnownBaseline(filePath));
    const revertableTargets = trackedTargets.filter(filePath => diffTracker.hasKnownBaseline(filePath));
    const blockedRevertableTargets = revertableTargets.filter(filePath =>
        blockedSet.has(getFileIdentityKey(filePath))
    );
    const allTargetsBlocked = revertableTargets.length > 0 &&
        blockedRevertableTargets.length === revertableTargets.length;

    showUnknownBaselineWarning(unknownBaselineTargets);
    showDirtyOutOfSyncRevertWarning(blockedRevertableTargets, allTargetsBlocked);

    return revertableTargets.filter(filePath => !blockedSet.has(getFileIdentityKey(filePath)));
}

type WholeFileCommandResult = boolean | 'cancelled';

export function shouldAutoStartInitialSession(
    restoredSession: boolean,
    persistedStateLoadStatus: string,
    autoStartRecording: boolean
): boolean {
    return !restoredSession && persistedStateLoadStatus !== 'corrupt' && autoStartRecording;
}

export async function activate(context: vscode.ExtensionContext): Promise<DiffTrackerApi | undefined> {
    const previous = LEGACY_IDS.find(id => vscode.extensions.getExtension(id));
    if (previous) {
        void vscode.window.showWarningMessage(uiTextFormat('legacyExtensionInstalled', { id: previous }));
        return;
    }

    try {
        await migrateLegacyStorage([context.storageUri, context.globalStorageUri]);
        if (context.extensionMode === vscode.ExtensionMode.Production && !process.env.SECOND_GLANCE_COMMENTS) {
            await migrateComments(os.homedir());
        }
    } catch (error) {
        void vscode.window.showErrorMessage(uiText('migrationFailed'));
        throw error;
    }

    // Initialize services
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    diffTracker = new DiffTracker(context.storageUri);
    const restoredSession = await diffTracker.restorePersistedState();
    statusBarManager = new StatusBarManager(diffTracker);
    originalContentProvider = new OriginalContentProvider(diffTracker);
    currentContentProvider = new CurrentContentProvider(diffTracker);
    inlineContentProvider = new InlineContentProvider(diffTracker);
    proposedInlineReviewManager = new ProposedInlineReviewManager(diffTracker);
    decorationManager = new DecorationManager(
        diffTracker,
        document => proposedInlineReviewManager.isRenderingDocument(document),
        document => proposedInlineReviewManager.getUnanchoredBlockIds(document)
    );
    codeLensProvider = new DiffCodeLensProvider(
        diffTracker,
        document => proposedInlineReviewManager.isRenderingDocument(document),
        document => proposedInlineReviewManager.getUnanchoredBlockIds(document),
        document => proposedInlineReviewManager.getOverflowBlockIds(document)
    );
    settingsTreeDataProvider = new SettingsTreeDataProvider(context.extension.packageJSON);

    // Current Pending needs separately colored statistics and row actions, which native
    // TreeItems cannot render. Keep the review model in the extension host and use a
    // theme-aware WebviewView only for this presentation layer.
    pendingReviewPanel = new PendingReviewPanel(context.extensionUri, diffTracker);
    const overview = new OverviewPanel(context.extensionUri, diffTracker, pendingReviewPanel,
        (file, keep) => keep ? confirmFileKeep(file)
            : confirmWholeFileReversion(uiTextFormat('rejectFileConfirm', { path: file }), uiText('reject')));
    context.subscriptions.push(
        overview,
        vscode.commands.registerCommand('secondGlance.openOverview', () => overview.open()),
        pendingReviewPanel,
        vscode.window.registerWebviewViewProvider('secondGlance.changesView', pendingReviewPanel, {
            webviewOptions: { retainContextWhenHidden: true }
        })
    );

    // Keep runtime view titles aligned with the extension-specific language setting.
    const settingsTreeView = vscode.window.createTreeView('secondGlance.settingsView', {
        treeDataProvider: settingsTreeDataProvider,
        showCollapseAll: false
    });
    settingsTreeView.title = uiText('settings');
    context.subscriptions.push(settingsTreeView);

    // Every observed save, shown in VS Code's own Timeline next to Local History and Git History.
    const activityTimeline = new ActivityTimelineProvider(diffTracker);
    context.subscriptions.push(
        activityTimeline,
        vscode.workspace.registerTextDocumentContentProvider(HISTORY_SCHEME, activityTimeline),
        vscode.workspace.registerTimelineProvider(activityTimeline.id, activityTimeline.label, 'file', activityTimeline),
        // Internal command for testing the same timeline items.
        vscode.commands.registerCommand('secondGlance.provideHistoryTimeline', (uri: vscode.Uri) =>
            activityTimeline.provideTimeline(uri))
    );
    registerCheckpointFeature(context);
    registerCommentFeature(context);
    const updateCommentButton = () => vscode.commands.executeCommand(
        'setContext', 'secondGlance.commentButton', settings().get('commentButton', true)
    );
    void updateCommentButton();

    const updateActiveReviewContext = () => {
        const target = activeReviewEditor();
        const hasPending = target !== undefined && (
            diffTracker.getChangeBlocks(target.filePath).length > 0 ||
            (diffTracker.getDraftPreview(target.editor.document)?.blocks.length ?? 0) > 0
        );
        void vscode.commands.executeCommand('setContext', 'secondGlance.activeEditorHasPending', hasPending);
        const decision = diffTracker.getLastReviewDecision();
        const finished = !!target && !hasPending && !!decision &&
            getFileIdentityKey(target.filePath) === getFileIdentityKey(decision.filePath);
        void vscode.commands.executeCommand('setContext', 'secondGlance.activeReviewFinished', finished);
    };

    const refreshChangesTree = () => {
        pendingReviewPanel.refresh();
        overview.refresh();
        const changes = diffTracker.getTrackedChanges();
        const count = changes.length;
        void vscode.commands.executeCommand('setContext', 'secondGlance.hasPending', count > 0);
        void vscode.commands.executeCommand(
            'setContext',
            'secondGlance.showFolders',
            settings().get<boolean>('showFolders', false)
        );
        updateActiveReviewContext();
    };


    const navigatePendingFile = async (direction: PendingNavigationDirection) => {
        const sortedChanges = pendingReviewPanel.sortedChanges();
        if (sortedChanges.length === 0) {
            void vscode.window.showInformationMessage(uiText('noPendingFiles'));
            return;
        }

        const activeFilePath = vscode.window.activeTextEditor?.document.uri.scheme === 'file'
            ? vscode.window.activeTextEditor.document.uri.fsPath
            : undefined;
        const activeIsPending = activeFilePath !== undefined && sortedChanges.some(change =>
            getFileIdentityKey(change.filePath) === getFileIdentityKey(activeFilePath)
        );
        const navigationOrigin = activeIsPending ? activeFilePath : lastOpenedPendingFilePath;
        const target = selectAdjacentFileDiff(sortedChanges, navigationOrigin, direction);
        if (!target) {
            return;
        }

        lastOpenedPendingFilePath = target.filePath;
        await vscode.commands.executeCommand('secondGlance.openDiffDefault', target.filePath);
    };

    const updateRecordingContext = (isRecording: boolean) =>
        vscode.commands.executeCommand('setContext', 'secondGlance.isRecording', isRecording);

    const reviewBlocks = (filePath: string) => {
        const document = visibleEditorFor(vscode.Uri.file(filePath))?.document;
        return document?.isDirty ? diffTracker.getDraftPreview(document)?.blocks ?? [] : diffTracker.getChangeBlocks(filePath);
    };

    // Removing a block moves its successor into the same slot. Wrap within the current file only.
    const advanceReview = async (filePath: string, index: number) => {
        refreshChangesTree();
        codeLensProvider.refresh();
        if (index < 0 || !visibleEditorFor(vscode.Uri.file(filePath))) return;
        const blocks = reviewBlocks(filePath);
        if (blocks.length) {
            await vscode.commands.executeCommand('secondGlance.goToBlock', filePath, blocks[index % blocks.length].blockId);
        }
    };

    const setFolderGrouping = async (showFolders: boolean) => {
        const config = settings();
        await config.update('showFolders', showFolders, vscode.ConfigurationTarget.Global);
        refreshChangesTree();
    };
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showPendingTree', () => setFolderGrouping(true)),
        vscode.commands.registerCommand('secondGlance.showPendingFlat', () => setFolderGrouping(false))
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.reverseReviewDecision', async (decisionId?: number) => {
            const decision = diffTracker.getLastReviewDecision();
            if (!decision || (decisionId !== undefined && decision.id !== decisionId)) {
                void vscode.window.showWarningMessage(uiText('reviewDecisionNoLongerLatest'));
                return 'stale';
            }

            const result = await diffTracker.reverseReviewDecision(decision.id);
            if (result === 'undone-keep' || result === 'restored-reject') {
                refreshChangesTree();
                codeLensProvider.refresh();
                updateVisibleDecorations();
            } else if (result === 'stale') {
                void vscode.window.showWarningMessage(uiText('reviewDecisionStateChanged'));
            } else {
                void vscode.window.showErrorMessage(uiText('reverseReviewDecisionFailed'));
            }
            return result;
        })
    );

    // Register toggle setting command
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.toggleSetting', async (settingKey: string) => {
            await settingsTreeDataProvider.toggleSetting(settingKey);
            // Refresh decorations after setting change
            vscode.window.visibleTextEditors.forEach(editor => {
                decorationManager.updateDecorations(editor);
            });
            codeLensProvider.refresh();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showSettings', () => vscode.commands.executeCommand('secondGlance.settingsView.focus')),
        vscode.commands.registerCommand('secondGlance.searchSettings', () => settingsTreeDataProvider.searchSettings()),
        vscode.commands.registerCommand('secondGlance.selectUiLanguage', async () => {
            const config = settings();
            const current = config.get<UiLanguageSetting>('uiLanguage', 'auto');
            const language = resolveUiLanguage();
            const values: UiLanguageSetting[] = ['auto', 'zh-CN', 'en'];
            const selected = await vscode.window.showQuickPick(
                values.map(value => ({
                    label: value === current
                        ? `$(check) ${uiLanguageLabel(value, language)}`
                        : uiLanguageLabel(value, language),
                    value
                })),
                { placeHolder: uiText('selectLanguage', language) }
            );
            if (!selected) {
                return;
            }
            await config.update('uiLanguage', selected.value, vscode.ConfigurationTarget.Global);
            settingsTreeDataProvider.refresh();
            WatchExcludePanel.refreshLanguage();
            settingsTreeView.title = uiText('settings');
            pendingReviewPanel.refresh();
            codeLensProvider.refresh();
        }),
        vscode.commands.registerCommand('secondGlance.openNativeSettings', () =>
            vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`)
        ),
        vscode.commands.registerCommand('secondGlance.configureProposedApi', async () => {
            const entry = `"enable-proposed-api": ["${context.extension.id}"]`;
            await vscode.env.clipboard.writeText(entry);
            await vscode.commands.executeCommand('workbench.action.configureRuntimeArguments');
            void vscode.window.showInformationMessage(
                uiText('proposedApiCopied')
            );
            return entry;
        })
    );

    context.subscriptions.push(
        onSettingsChanged(e => {
            if (e.affectsConfiguration('secondGlance.commentButton')) void updateCommentButton();
            if (
                e.affectsConfiguration('secondGlance.showFullFilePaths') ||
                e.affectsConfiguration('secondGlance.showFolders') ||
                e.affectsConfiguration('secondGlance.showFlatViewSubdirectories') ||
                e.affectsConfiguration('secondGlance.sortOrder') ||
                e.affectsConfiguration('secondGlance.uiLanguage')
            ) {
                if (e.affectsConfiguration('secondGlance.uiLanguage')) {
                    settingsTreeView.title = uiText('settings');
                    settingsTreeDataProvider.refresh();
                    codeLensProvider.refresh();
                }
                refreshChangesTree();
            }
        })
    );

    // Register hover provider to show diff details
    context.subscriptions.push(
        vscode.languages.registerHoverProvider('*', new DiffHoverProvider(diffTracker))
    );

    // Register CodeLens provider for block-wise actions
    context.subscriptions.push(
        vscode.languages.registerCodeLensProvider('*', codeLensProvider),
        vscode.languages.registerCodeActionsProvider(
            { scheme: 'file' },
            new ReviewCodeActionProvider(diffTracker),
            ReviewCodeActionProvider.metadata
        )
    );

    // Register virtual document provider for original content
    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider('second-glance-original', originalContentProvider)
    );
    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider('second-glance-current', currentContentProvider)
    );

    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider('second-glance-inline', inlineContentProvider)
    );

    // Register commands
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.toggleRecording', async () => {
            if (diffTracker.getIsRecording()) {
                diffTracker.stopRecording();
            } else {
                await diffTracker.resumeRecording();
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.startRecording', () => diffTracker.resumeRecording()),
        vscode.commands.registerCommand('secondGlance.startFresh', () => {
            if (!diffTracker.getIsRecording()) diffTracker.startRecording();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.stopRecording', () => {
            diffTracker.stopRecording();
        })
    );


    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.rescanPendingScope', async () => {
            const result = await diffTracker.rescanPendingScope();
            if (result.status === 'unavailable') {
                void vscode.window.showWarningMessage(
                    uiText('rescanUnavailable')
                );
                return result;
            }
            if (result.status === 'cancelled') {
                void vscode.window.showWarningMessage(
                    uiText('rescanCancelled')
                );
                return result;
            }

            refreshChangesTree();
            codeLensProvider.refresh();
            if (vscode.window.activeTextEditor) {
                decorationManager.updateDecorations(vscode.window.activeTextEditor);
            }
            void vscode.window.showInformationMessage(
                uiTextFormat('rescanComplete', {
                    scanned: result.scannedFileCount,
                    discovered: result.discoveredFilePaths.length,
                    missing: result.missingFilePaths.length
                })
            );
            return result;
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showInlineDiff', async (filePathOrItem: string | any) => {
            const filePath = extractFilePath(filePathOrItem);

            if (!filePath) {
                return;
            }

            const inlineUri = createInlineDiffUri(filePath);
            const doc = await vscode.workspace.openTextDocument(inlineUri);
            const editor = await vscode.window.showTextDocument(doc);
            decorationManager.updateDecorations(editor);
        })
    );

      context.subscriptions.push(
          vscode.commands.registerCommand('secondGlance.showSideBySideDiff', async (filePathOrItem: string | any) => {
              const filePath = extractFilePath(filePathOrItem);

            if (!filePath) {
                return;
            }

              await showNativeDiff(filePath, true);
          })
      );

      context.subscriptions.push(
          vscode.commands.registerCommand('secondGlance.showNativeInlineDiff', async (filePathOrItem: string | any) => {
              const filePath = extractFilePath(filePathOrItem);
              if (!filePath) {
                  return;
              }
              await showNativeDiff(filePath, false);
          })
      );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showSideBySideDiffActive', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.uri.scheme !== 'file') {
                return;
            }

            await vscode.commands.executeCommand('secondGlance.showSideBySideDiff', editor.document.uri.fsPath);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.revertAllChanges', async () => {
            const changes = await diffTracker.getTrackedChangesAfterFlush();
            if (changes.length === 0) {
                return;
            }

            const revertableFilePaths = await getRevertableFilePaths(changes.map(change => change.filePath));
            if (revertableFilePaths.length === 0) {
                return;
            }

            const confirmed = await confirmWholeFileReversion(
                uiTextFormat('rejectFilesConfirm', { count: revertableFilePaths.length }),
                uiText('rejectAll')
            );

            if (!confirmed) {
                return;
            }

            const result = await diffTracker.revertFilesDetailed(revertableFilePaths);
            refreshChangesTree();
            decorationManager.clearAllDecorations();
            showBatchMutationResult('rejected', result);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.keepAllChanges', async () => {
            const changes = await diffTracker.getTrackedChangesAfterFlush();
            if (changes.length === 0) {
                return;
            }

            const confirmed = await confirmFolderAction(
                uiTextFormat('keepFilesConfirm', { count: changes.length }),
                uiText('keepAll'),
                getConfirmFolderAccepts()
            );
            if (!confirmed) {
                return;
            }

            const result = await diffTracker.keepFilesDetailed(changes.map(change => change.filePath));
            refreshChangesTree();
            decorationManager.clearAllDecorations();
            showBatchMutationResult('kept', result);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.revertFolderChanges', async (folderItem: any) => {
            const filePaths = await getCurrentFolderFilePaths(folderItem);
            if (filePaths.length === 0) {
                return;
            }

            const revertableFilePaths = await getRevertableFilePaths(filePaths);
            if (revertableFilePaths.length === 0) {
                return;
            }

            const confirmed = await confirmFolderAction(
                uiTextFormat('rejectFolderConfirm', {
                    count: revertableFilePaths.length,
                    folder: folderItem.label
                }),
                uiText('rejectFolder'),
                getConfirmFolderReversions()
            );

            if (!confirmed) {
                return;
            }

            const result = await diffTracker.revertFilesDetailed(revertableFilePaths);
            if (result.successfulFilePaths.length > 0) {
                refreshChangesTree();
                decorationManager.clearAllDecorations();
                codeLensProvider.refresh();
            }
            showBatchMutationResult('rejected', result);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.keepFolderChanges', async (folderItem: any) => {
            const filePaths = await getCurrentFolderFilePaths(folderItem);
            if (filePaths.length === 0) {
                return;
            }

            const confirmed = await confirmFolderAction(
                uiTextFormat('keepFolderConfirm', { count: filePaths.length, folder: folderItem.label }),
                uiText('keepFolder'),
                getConfirmFolderAccepts()
            );

            if (!confirmed) {
                return;
            }

            const result = await diffTracker.keepFilesDetailed(filePaths);
            if (result.successfulFilePaths.length > 0) {
                refreshChangesTree();
                decorationManager.clearAllDecorations();
                codeLensProvider.refresh();
            }
            showBatchMutationResult('kept', result);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.revertFile', async (filePathOrItem: string | any) => {
            const filePath = extractFilePath(filePathOrItem);

            if (!filePath) {
                return;
            }

            const revertableFilePaths = await getRevertableFilePaths([filePath]);
            if (revertableFilePaths.length === 0) {
                return;
            }

            const confirmed = await confirmWholeFileReversion(
                uiTextFormat('rejectFileConfirm', { path: filePath }),
                uiText('reject')
            );

            if (!confirmed) {
                return;
            }

            const success = await diffTracker.revertFile(filePath);
            if (success) {
                refreshChangesTree();
                decorationManager.clearAllDecorations();
            }
        })
    );

    // Open the original file (not the diff view)
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.openOriginalFile', async (filePathOrItem: string | any) => {
            const activeUri = vscode.window.activeTextEditor?.document.uri;
            const filePath = extractFilePath(filePathOrItem)
                ?? (activeUri?.scheme === 'file' ? activeUri.fsPath : undefined);

            if (!filePath) {
                return;
            }

            const uri = vscode.Uri.file(filePath);
            const doc = await vscode.workspace.openTextDocument(uri);
            settledPlainTabs.add(plainTabKey(vscode.window.tabGroups.activeTabGroup.viewColumn, uri));
            await vscode.window.showTextDocument(doc);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.openDiffDefault', async (filePathOrItem: string | any, block?: string) => {
            const filePath = extractFilePath(filePathOrItem);
            if (!filePath) {
                return;
            }

            lastOpenedPendingFilePath = filePath;

            const deletedFromItem = extractIsDeleted(filePathOrItem);
            const deletedFromTracked = diffTracker.getTrackedChange(filePath)?.isDeleted === true;
            const isDeleted = deletedFromItem ?? deletedFromTracked;
            const defaultMode = getDefaultOpenMode();

            if (isDeleted && defaultMode === 'original') {
                await vscode.commands.executeCommand('secondGlance.showWebviewDiff', filePath);
                return;
            }

              switch (defaultMode) {
                  case 'inline':
                      await vscode.commands.executeCommand('secondGlance.showInlineDiff', filePath);
                      break;
                  case 'nativeInline':
                      await vscode.commands.executeCommand('secondGlance.showNativeInlineDiff', filePath);
                      break;
                case 'sideBySide':
                    await vscode.commands.executeCommand('secondGlance.showSideBySideDiff', filePath);
                    break;
                case 'original':
                    await vscode.commands.executeCommand('secondGlance.openOriginalFile', filePath);
                    break;
                case 'splitOriginalWebview':
                    await vscode.commands.executeCommand('secondGlance.showOriginalAndWebviewSplit', filePath);
                    break;
                case 'webview':
                default:
                    await vscode.commands.executeCommand('secondGlance.showWebviewDiff', filePath);
                    break;
            }
            if (!isDeleted && visibleEditorFor(vscode.Uri.file(filePath))) {
                await vscode.commands.executeCommand('secondGlance.goToBlock', filePath, block ?? 0);
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.nextPendingFile', () => navigatePendingFile('next')),
        vscode.commands.registerCommand('secondGlance.previousPendingFile', () => navigatePendingFile('previous'))
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.clearDiffs', async () => {
            const changes = await diffTracker.getTrackedChangesAfterFlush();
            if (diffTracker.hasReviewBaseline() && getConfirmBaselineResets()) {
                const confirmed = await confirmBaselineAdvance(
                    uiTextFormat('resetBaselineConfirm', { count: changes.length }),
                    uiText('resetBaseline')
                );
                if (!confirmed) {
                    return;
                }
            }

            const wasRecording = diffTracker.getIsRecording();
            const resetSucceeded = await diffTracker.resetBaselineToCurrentState();
            refreshChangesTree();
            if (resetSucceeded) {
                decorationManager.clearAllDecorations();
                vscode.window.showInformationMessage(wasRecording
                    ? uiText('baselineReset')
                    : uiText('diffsCleared'));
            }
        })
    );

    // Block-wise revert command
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.revertBlock', async (filePathOrItem: string | any, blockRef?: string | number) => {
            const target = extractBlockTarget(filePathOrItem, blockRef);
            if (!target) {
                return false;
            }
            const { filePath, blockRef: resolvedBlockRef } = target;
            const revertableFilePaths = await getRevertableFilePaths([filePath]);
            if (revertableFilePaths.length === 0) {
                return false;
            }

            const index = typeof resolvedBlockRef === 'number' ? resolvedBlockRef
                : diffTracker.getChangeBlocks(filePath).findIndex(block => block.blockId === resolvedBlockRef);
            const success = await diffTracker.revertBlock(filePath, resolvedBlockRef);
            if (success) {
                await advanceReview(filePath, index);
            }
            return success;
        })
    );

    // Block-wise keep command
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.keepBlock', async (filePathOrItem: string | any, blockRef?: string | number) => {
            const target = extractBlockTarget(filePathOrItem, blockRef);
            if (!target) {
                return false;
            }
            const { filePath, blockRef: resolvedBlockRef } = target;
            if (diffTracker.getTrackedChange(filePath) && !diffTracker.hasKnownBaseline(filePath)) {
                showUnknownBaselineWarning([filePath]);
                return false;
            }

            const index = typeof resolvedBlockRef === 'number' ? resolvedBlockRef
                : diffTracker.getChangeBlocks(filePath).findIndex(block => block.blockId === resolvedBlockRef);
            const success = await diffTracker.keepBlock(filePath, resolvedBlockRef);
            if (success) {
                await advanceReview(filePath, index);
            }
            return success;
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.openPendingBlock', async (filePathOrItem: string | any, blockRef?: string | number) => {
            const target = extractBlockTarget(filePathOrItem, blockRef);
            if (!target) {
                return;
            }
            const revealBlockId = typeof target.blockRef === 'number'
                ? diffTracker.getChangeBlocks(target.filePath)[target.blockRef]?.blockId
                : target.blockRef;
            if (!revealBlockId) {
                return;
            }
            lastOpenedPendingFilePath = target.filePath;
            // A block opens on the review surface of the current mode, like its file does.
            const openMode = getDefaultOpenMode();
            if (openMode === 'webview' || openMode === 'splitOriginalWebview') {
                WebviewDiffPanel.createOrShow(
                    context.extensionUri,
                    diffTracker,
                    target.filePath,
                    undefined,
                    revealBlockId
                );
                return;
            }
            await vscode.commands.executeCommand('secondGlance.openDiffDefault', target.filePath, revealBlockId);
        })
    );

    // Navigate to block
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.goToBlock', async (filePath: string, blockRef: string | number) => {
            const uri = vscode.Uri.file(filePath);
            // While typing, CodeLens and the step commands hand out the draft preview's blocks.
            const openDocument = vscode.workspace.textDocuments.find(document => document.uri.toString() === uri.toString());
            const draft = openDocument?.isDirty ? diffTracker.getDraftPreview(openDocument) : undefined;
            const blocks = draft ? draft.blocks : diffTracker.getChangeBlocks(filePath);
            if (blocks.length === 0) {
                return;
            }

            let block;
            if (typeof blockRef === 'number') {
                if (blockRef < 0 || blockRef >= blocks.length) {
                    return;
                }
                block = blocks[blockRef];
            } else {
                block = blocks.find(item => item.blockId === blockRef);
                if (!block) {
                    return;
                }
            }

            // Stay in an editor that already shows the file, such as the modified side of a
            // native diff, instead of opening a second plain editor beside it.
            const editor = visibleEditorFor(uri)
                ?? await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
            const line = Math.max(0, block.startLine - 1);
            const position = new vscode.Position(line, 0);
            editor.selection = new vscode.Selection(position, position);
            editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
        })
    );

    // Editor-title actions for the block at the cursor. They work in a plain editor and in
    // both native diff layouts, where CodeLens is hidden by VS Code's default settings.
    // Decisions apply to saved content only; an unsaved buffer is a live preview (see AGENTS.md).
    const isUnsavedFile = (document: vscode.TextDocument) => document.uri.scheme === 'file' && document.isDirty;

    // Whole-file Keep, from CodeLens, the title bar, the WebView, or the Pending panel, asks first
    // so a stray click cannot move the baseline past changes the user has not read.
    const confirmFileKeep = (filePath: string) => confirmFolderAction(
        uiTextFormat('keepFileConfirm', { path: filePath }),
        uiText('keep'),
        getConfirmFileAccepts()
    );
    const keepWholeFile = async (filePath: string) => {
        const success = await diffTracker.keepAllChangesInFile(filePath);
        if (success) {
            codeLensProvider.refresh();
            refreshChangesTree();
        }
        return success;
    };

    const reportDraftResult = (done: boolean) => {
        if (!done) {
            void vscode.window.showWarningMessage(uiText('draftReviewFailed'));
        }
        return done;
    };

    // CodeLens on an unsaved draft passes the buffer version it was drawn for, so a lens that
    // went stale while typing refuses instead of acting on different text.
    const runDraftBlock = async (keep: boolean, uri: vscode.Uri, blockId: string, version: number) => {
        const document = vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === uri.toString());
        if (!document) {
            return false;
        }
        const index = reviewBlocks(uri.fsPath).findIndex(block => block.blockId === blockId);
        const done = reportDraftResult(keep
            ? await diffTracker.keepDraftBlock(document, blockId, version)
            : await diffTracker.revertDraftBlock(document, blockId, version));
        if (done) await advanceReview(uri.fsPath, index);
        return done;
    };

    const runBlockAtCursor = async (keep: boolean) => {
        const target = activeReviewEditor();
        if (!target) {
            return false;
        }
        const document = target.editor.document;
        const draft = isUnsavedFile(document) ? diffTracker.getDraftPreview(document) : undefined;
        if (isUnsavedFile(document) && !draft) {
            void vscode.window.showInformationMessage(uiText('saveBeforeReview'));
            return false;
        }
        const blocks = draft ? draft.blocks : diffTracker.getChangeBlocks(target.filePath);
        const index = nearestBlockIndex(blocks, target.editor.selection.active.line + 1);
        if (index < 0) {
            return false;
        }
        const blockId = blocks[index].blockId;
        if (draft) {
            // Unsaved draft: Reject edits the buffer only; Keep saves first, then keeps.
            return runDraftBlock(keep, document.uri, blockId, document.version);
        }
        return vscode.commands.executeCommand(keep ? 'secondGlance.keepBlock' : 'secondGlance.revertBlock', target.filePath, blockId);
    };

    const stepBlock = async (direction: 'next' | 'previous') => {
        const target = activeReviewEditor();
        if (!target) {
            return;
        }
        const draft = isUnsavedFile(target.editor.document) ? diffTracker.getDraftPreview(target.editor.document) : undefined;
        const blocks = draft ? draft.blocks : diffTracker.getChangeBlocks(target.filePath);
        const index = adjacentBlockIndex(blocks, target.editor.selection.active.line + 1, direction);
        if (index >= 0) {
            await vscode.commands.executeCommand('secondGlance.goToBlock', target.filePath, blocks[index].blockId);
        }
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.keepDraftBlock', (uri: vscode.Uri, blockId: string, version: number) =>
            runDraftBlock(true, uri, blockId, version)),
        vscode.commands.registerCommand('secondGlance.rejectDraftBlock', (uri: vscode.Uri, blockId: string, version: number) =>
            runDraftBlock(false, uri, blockId, version)),
        vscode.commands.registerCommand('secondGlance.keepBlockAtCursor', () => runBlockAtCursor(true)),
        vscode.commands.registerCommand('secondGlance.rejectBlockAtCursor', () => runBlockAtCursor(false)),
        vscode.commands.registerCommand('secondGlance.nextBlock', () => stepBlock('next')),
        vscode.commands.registerCommand('secondGlance.previousBlock', () => stepBlock('previous')),
        vscode.commands.registerCommand('secondGlance.keepActiveFile', async () => {
            const target = activeReviewEditor();
            if (!target) {
                return false;
            }
            // Ask before saving, so a cancelled Keep leaves an unsaved draft unsaved.
            if (!await confirmFileKeep(target.filePath)) {
                return 'cancelled' satisfies WholeFileCommandResult;
            }
            // Keep only ever takes saved content into the baseline: save an unsaved draft first.
            if (isUnsavedFile(target.editor.document) && !await target.editor.document.save()) {
                return reportDraftResult(false);
            }
            return keepWholeFile(target.filePath);
        }),
        // Cycle Git Diff → Cursor/Zed blocks → track changes; every surface refreshes live.
        vscode.commands.registerCommand('secondGlance.toggleReviewStyle', async () => {
            const next = REVIEW_MODES[(REVIEW_MODES.indexOf(getReviewMode()) + 1) % REVIEW_MODES.length];
            await setReviewMode(next);
            return next;
        }),
        vscode.commands.registerCommand('secondGlance.selectReviewMode', async () => {
            const current = getReviewMode();
            const picked = await vscode.window.showQuickPick(
                REVIEW_MODES.map(mode => ({
                    label: uiText(reviewModeLabelKeys[mode]),
                    description: mode === current ? uiText('currentChoice') : undefined,
                    detail: uiText(reviewModeHelpKeys[mode]),
                    mode
                })),
                { placeHolder: uiText('reviewMode') }
            );
            if (picked) {
                await setReviewMode(picked.mode);
            }
        }),
        vscode.commands.registerCommand('secondGlance.selectBlocksButtonStyle', async () => {
            const current = getBlocksButtonStyle();
            const picked = await vscode.window.showQuickPick(
                BLOCKS_BUTTON_STYLES.map(style => ({
                    label: uiText(blocksButtonStyleLabelKeys[style]),
                    description: style === current ? uiText('currentChoice') : undefined,
                    style
                })),
                { placeHolder: uiText('blocksButtonStyle') }
            );
            if (picked) {
                await settings().update(
                    'blocksButtonStyle',
                    picked.style,
                    configurationTarget('blocksButtonStyle')
                );
            }
        }),
        // Both native menus pass the baseline with only the selected edits or hunk applied.
        vscode.commands.registerCommand('secondGlance.keepDiffHunk', async (hunk?: DiffEditorHunkArgument) => {
            const target = resolveDiffEditorHunk(hunk);
            if (!target) {
                return false;
            }
            const document = await vscode.workspace.openTextDocument(target.modifiedUri);
            const line = hunk?.mapping?.modified.startLineNumber ?? (visibleEditorFor(document.uri)?.selection.active.line ?? 0) + 1;
            const index = nearestBlockIndex(reviewBlocks(document.uri.fsPath), line);
            const done = reportDraftResult(await diffTracker.keepDiffEditorHunk(document, target.originalWithModifiedChanges));
            if (done) await advanceReview(document.uri.fsPath, index);
            return done;
        }),
        // Paste-ready text of one block, for example to hand a remark to an agent. Unsaved edits
        // are copied as shown, since copying changes no review state.
        vscode.commands.registerCommand('secondGlance.copyDiffHunk', async (hunk?: DiffEditorHunkArgument) => {
            const target = resolveDiffEditorHunk(hunk);
            const baseline = target && diffTracker.getOriginalContent(target.modifiedUri.fsPath);
            if (!target || baseline === undefined) {
                return undefined;
            }
            const document = await vscode.workspace.openTextDocument(target.modifiedUri);
            const rendered = renderBlockForClipboard(
                vscode.workspace.asRelativePath(document.uri, false),
                document.languageId,
                baseline,
                target.originalWithModifiedChanges,
                document.getText()
            );
            if (!rendered) {
                return undefined;
            }
            await vscode.env.clipboard.writeText(rendered.text);
            vscode.window.setStatusBarMessage(
                uiTextFormat('changeCopied', { line: rendered.line, file: path.basename(document.uri.fsPath) }),
                4000
            );
            return rendered.text;
        }),
        vscode.commands.registerCommand('secondGlance.rejectActiveFile', async () => {
            const target = activeReviewEditor();
            if (!target) {
                return false;
            }
            const document = target.editor.document;
            if (isUnsavedFile(document)) {
                // The buffer returns to the baseline undoably; disk is untouched until the user saves.
                // The version is taken before asking, so a buffer edited meanwhile is refused.
                const version = document.version;
                if (!diffTracker.getDraftPreview(document)) {
                    return reportDraftResult(false);
                }
                const confirmed = await confirmWholeFileReversion(
                    uiTextFormat('rejectFileConfirm', { path: target.filePath }),
                    uiText('reject')
                );
                if (!confirmed) {
                    return 'cancelled' satisfies WholeFileCommandResult;
                }
                return reportDraftResult(await diffTracker.revertDraftFile(document, version));
            }
            return vscode.commands.executeCommand('secondGlance.revertAllBlocksInFile', target.filePath);
        })
    );

    // Reject every pending change in a file. The command id remains stable for compatibility.
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.revertAllBlocksInFile', async (filePathOrItem: string | any) => {
            const filePath = extractFilePath(filePathOrItem);
            if (!filePath) {
                return false;
            }

            const revertableFilePaths = await getRevertableFilePaths([filePath]);
            if (revertableFilePaths.length === 0) {
                return false;
            }

            const confirmed = await confirmWholeFileReversion(
                uiTextFormat('rejectFileConfirm', { path: filePath }),
                uiText('reject')
            );
            if (!confirmed) {
                return 'cancelled' satisfies WholeFileCommandResult;
            }

            const success = await diffTracker.revertFile(filePath);
            if (success) {
                codeLensProvider.refresh();
                refreshChangesTree();
            }
            return success;
        })
    );

    // Keep every pending change in a file.
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.keepAllBlocksInFile', async (filePathOrItem: string | any) => {
            const filePath = extractFilePath(filePathOrItem);
            if (!filePath) {
                return false;
            }
            if (!await confirmFileKeep(filePath)) {
                return 'cancelled' satisfies WholeFileCommandResult;
            }
            return keepWholeFile(filePath);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showInlineDiffActive', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.uri.scheme !== 'file') {
                return;
            }

            await vscode.commands.executeCommand('secondGlance.showInlineDiff', editor.document.uri.fsPath);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showNativeInlineDiffActive', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.uri.scheme !== 'file') {
                return;
            }
            const filePath = editor.document.uri.fsPath;
            // The title button is always shown, so a file outside the baseline must explain
            // itself instead of opening a diff against placeholder text.
            if (!diffTracker.getTrackedChange(filePath) && diffTracker.getOriginalContent(filePath) === undefined) {
                void vscode.window.showInformationMessage(uiText('fileNotInReviewBaseline'));
                return;
            }
            await vscode.commands.executeCommand('secondGlance.showNativeInlineDiff', filePath);
        })
    );

    // Webview-based diff commands
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showWebviewDiff', async (filePathOrItem: string | any) => {
            const filePath = extractFilePath(filePathOrItem);

            if (!filePath) {
                return;
            }

            WebviewDiffPanel.createOrShow(context.extensionUri, diffTracker, filePath);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showOriginalAndWebviewSplit', async (filePathOrItem: string | any) => {
            const activeEditorPath = vscode.window.activeTextEditor?.document.uri.scheme === 'file'
                ? vscode.window.activeTextEditor.document.uri.fsPath
                : undefined;
            const filePath = extractFilePath(filePathOrItem) ?? activeEditorPath;
            if (!filePath) {
                return;
            }

            const uri = vscode.Uri.file(filePath);
            const doc = await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(doc, {
                viewColumn: vscode.ViewColumn.One,
                preserveFocus: true,
                preview: false
            });

            WebviewDiffPanel.createOrShow(
                context.extensionUri,
                diffTracker,
                filePath,
                vscode.ViewColumn.Two
            );
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.selectDefaultOpenMode', async () => {
            const config = settings();
            const current = config.get<string>('defaultOpenMode', 'auto');
            const items: Array<{ label: string; description: string; value: DefaultOpenMode | 'auto' }> = [
                { label: uiText('openModeAuto'), description: uiText('openModeAutoHelp'), value: 'auto' },
                { label: uiText('openModeWebview'), description: uiText('openModeWebviewHelp'), value: 'webview' },
                { label: uiText('openModeProjection'), description: uiText('openModeProjectionHelp'), value: 'inline' },
                { label: uiText('openModeNativeInline'), description: uiText('openModeNativeInlineHelp'), value: 'nativeInline' },
                { label: uiText('openModeSideBySide'), description: uiText('openModeSideBySideHelp'), value: 'sideBySide' },
                { label: uiText('openModeOriginal'), description: uiText('openModeOriginalHelp'), value: 'original' },
                { label: uiText('openModeSplit'), description: uiText('openModeSplitHelp'), value: 'splitOriginalWebview' }
            ];

            const selected = await vscode.window.showQuickPick(
                items.map(item => ({
                    label: item.value === current ? `$(check) ${item.label}` : item.label,
                    description: item.description,
                    value: item.value
                })),
                { placeHolder: uiText('selectDefaultOpenMode') }
            );

            if (!selected) {
                return;
            }

            await config.update('defaultOpenMode', selected.value, vscode.ConfigurationTarget.Global);
            settingsTreeDataProvider.refresh();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.selectSortOrder', async () => {
            const config = settings();
            const current = config.get<'time' | 'name'>('sortOrder', 'time');
            const latestLabel = uiText('latestChange');
            const nameLabel = uiText('name');
            const selected = await vscode.window.showQuickPick([
                {
                    label: current === 'time' ? `$(check) ${latestLabel}` : latestLabel,
                    description: uiText('latestChangeHelp'),
                    value: 'time' as const
                },
                {
                    label: current === 'name' ? `$(check) ${nameLabel}` : nameLabel,
                    description: uiText('nameSortHelp'),
                    value: 'name' as const
                }
            ], { placeHolder: uiText('selectFileSortOrder') });

            if (!selected) {
                return;
            }

            await config.update('sortOrder', selected.value, vscode.ConfigurationTarget.Global);
            settingsTreeDataProvider.refresh();
            refreshChangesTree();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.showWebviewDiffActive', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor || editor.document.uri.scheme !== 'file') {
                return;
            }

            WebviewDiffPanel.createOrShow(context.extensionUri, diffTracker, editor.document.uri.fsPath);
        })
    );

    // Stops reviewing one file or folder: in this workspace's settings only, or also in the
    // folder's .gitignore so Git leaves it alone too. `destination` skips the question.
    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.excludeFromReview', async (
            resource?: vscode.Uri,
            destination?: 'settings' | 'gitignore'
        ) => {
            const target = resource instanceof vscode.Uri ? resource : vscode.window.activeTextEditor?.document.uri;
            const folder = target?.scheme === 'file' ? vscode.workspace.getWorkspaceFolder(target) : undefined;
            if (!target || !folder) {
                void vscode.window.showInformationMessage(uiText('excludeOutsideWorkspace'));
                return false;
            }
            const isDirectory = await vscode.workspace.fs.stat(target).then(
                stat => (stat.type & vscode.FileType.Directory) !== 0,
                () => false
            );
            const rule = exclusionRuleFor(folder.uri.fsPath, target.fsPath, isDirectory);
            if (!rule) {
                void vscode.window.showInformationMessage(uiText('excludeOutsideWorkspace'));
                return false;
            }
            const chosen = destination ?? (await vscode.window.showQuickPick([
                { label: uiText('excludeInSettings'), detail: uiText('excludeInSettingsHelp'), destination: 'settings' as const },
                { label: uiText('excludeInGitignore'), detail: uiText('excludeInGitignoreHelp'), destination: 'gitignore' as const }
            ], { placeHolder: uiTextFormat('excludeFromReviewPrompt', { rule }) }))?.destination;
            if (!chosen) {
                return false;
            }

            const config = settings();
            if (chosen === 'gitignore') {
                const gitignore = vscode.Uri.joinPath(folder.uri, '.gitignore');
                const text = await vscode.workspace.fs.readFile(gitignore).then(
                    content => new TextDecoder('utf-8').decode(content),
                    () => ''
                );
                await vscode.workspace.fs.writeFile(gitignore, new TextEncoder().encode(appendGitignoreRule(text, rule)));
            }
            // With .gitignore rules switched off, the settings rule is what actually excludes it.
            if (chosen === 'settings' || !config.get<boolean>('useGitIgnoreExcludes', true)) {
                const rules = config.get<string[]>('watchExclude', []);
                if (!rules.includes(rule)) {
                    await config.update('watchExclude', [...rules, rule], vscode.ConfigurationTarget.Workspace);
                }
            }
            await diffTracker.reloadIgnoreRules();
            refreshChangesTree();

            const reset = uiText('resetReviewBaselineAction');
            void vscode.window.showInformationMessage(uiTextFormat('excludedFromReview', { rule }), reset).then(choice => {
                if (choice === reset) {
                    void vscode.commands.executeCommand('secondGlance.clearDiffs');
                }
            });
            return true;
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.editWatchExcludes', () => {
            WatchExcludePanel.createOrShow(context.extensionUri, diffTracker, 'exclude');
        }),
        vscode.commands.registerCommand('secondGlance.editTrackIncludes', () => {
            WatchExcludePanel.createOrShow(context.extensionUri, diffTracker, 'include');
        })
    );

    // A file with Pending changes opens as the native inline diff, the same view as Git's Working
    // Tree. Only a newly shown plain tab moves: a tab the user already has open, a dirty buffer, and
    // the Open File command's explicit plain tab stay put.
    const redirectPendingEditor = async (editor: vscode.TextEditor) => {
        const uri = editor.document.uri;
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        if (
            uri.scheme !== 'file' ||
            !tab ||
            !(tab.input instanceof vscode.TabInputText) ||
            tab.input.uri.toString() !== uri.toString()
        ) {
            return;
        }
        const key = plainTabKey(tab.group.viewColumn, uri);
        if (settledPlainTabs.has(key)) {
            return;
        }
        settledPlainTabs.add(key);
        const change = diffTracker.getTrackedChange(uri.fsPath);
        if (
            !opensPendingFilesAsDiff() ||
            !change ||
            change.isDeleted ||
            editor.document.isDirty
        ) {
            return;
        }
        // The opener (Go to Definition, a search hit) applies its selection just after activation.
        await new Promise(resolve => setTimeout(resolve, 50));
        // From here the plain tab is being replaced. If Open File asks for it again meanwhile, it stays.
        settledPlainTabs.delete(key);
        await showNativeDiff(uri.fsPath, false, {
            viewColumn: tab.group.viewColumn,
            preview: tab.isPreview,
            selection: editor.selection
        });
        const group = vscode.window.tabGroups.all.find(candidate => candidate.viewColumn === tab.group.viewColumn);
        const plainTab = group?.tabs.find(candidate =>
            candidate.input instanceof vscode.TabInputText && candidate.input.uri.toString() === uri.toString()
        );
        if (plainTab && !settledPlainTabs.has(key)) {
            await vscode.window.tabGroups.close(plainTab, true);
        }
    };
    context.subscriptions.push(
        vscode.window.tabGroups.onDidChangeTabs(event => {
            for (const tab of event.closed) {
                if (tab.input instanceof vscode.TabInputText) {
                    settledPlainTabs.delete(plainTabKey(tab.group.viewColumn, tab.input.uri));
                }
            }
        }),
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor) {
                void redirectPendingEditor(editor).catch(error => console.warn('Second Glance: diff redirect failed', error));
            }
        })
    );
    // Tabs already open when the extension starts are the user's, not new ones.
    for (const group of vscode.window.tabGroups.all) {
        for (const tab of group.tabs) {
            if (tab.input instanceof vscode.TabInputText) {
                settledPlainTabs.add(plainTabKey(group.viewColumn, tab.input.uri));
            }
        }
    }

    // Update decorations when switching editors
    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (editor) {
                decorationManager.updateDecorations(editor);
            }
            updateActiveReviewContext();
        })
    );

    const getDecorationTrackedFilePath = (editor: vscode.TextEditor): string | undefined => {
        if (editor.document.uri.scheme === 'file') {
            return editor.document.uri.fsPath;
        }

        if (editor.document.uri.scheme === 'second-glance-inline') {
            return toTrackedFilePath(editor.document.uri.fsPath);
        }

        return undefined;
    };

    const updateVisibleDecorations = (affectedFileKeys?: Set<string>) => {
        vscode.window.visibleTextEditors.forEach(editor => {
            const trackedFilePath = getDecorationTrackedFilePath(editor);
            if (
                affectedFileKeys &&
                (!trackedFilePath || !affectedFileKeys.has(getFileIdentityKey(trackedFilePath)))
            ) {
                return;
            }
            decorationManager.updateDecorations(editor);
        });
    };

    // Typing re-renders the live draft preview once input pauses, not on every keystroke.
    const draftDecorationTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const scheduleDraftDecorations = (document: vscode.TextDocument) => {
        const fileKey = getFileIdentityKey(document.uri.fsPath);
        clearTimeout(draftDecorationTimers.get(fileKey));
        draftDecorationTimers.set(fileKey, setTimeout(() => {
            draftDecorationTimers.delete(fileKey);
            updateActiveReviewContext();
            // Insets first: decorations follow which blocks the insets render.
            proposedInlineReviewManager.refresh(vscode.window.visibleTextEditors.filter(editor =>
                editor.document === document
            ));
            updateVisibleDecorations(new Set([fileKey]));
            codeLensProvider.refresh();
        }, DRAFT_PREVIEW_DELAY_MS));
    };
    context.subscriptions.push({
        dispose: () => draftDecorationTimers.forEach(timer => clearTimeout(timer))
    });

    // Inset placement decides per block whether CodeLens and normal decorations are the surface.
    context.subscriptions.push(
        proposedInlineReviewManager.onDidChangeLayout(() => {
            codeLensProvider.refresh();
            updateVisibleDecorations();
        })
    );

    context.subscriptions.push(
        onSettingsChanged(event => {
            if (affectsReviewPresentation(event)) {
                updateVisibleDecorations();
                codeLensProvider.refresh();
                updateActiveReviewContext();
            }
        })
    );

    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument(event => {
            if (event.document.uri.scheme !== 'file') {
                return;
            }

            // Hide stale review actions at once; the draft preview re-renders when typing pauses.
            // Unsaved bytes are never projected into Pending.
            proposedInlineReviewManager.noteDocumentEdited(event);
            scheduleDraftDecorations(event.document);
            if (diffTracker.getTrackedChange(event.document.uri.fsPath)) {
                codeLensProvider.refresh();
            }
        })
    );

    // Update decorations when changes are tracked
    context.subscriptions.push(
        diffTracker.onDidTrackChanges((event: TrackChangesEvent) => {
            refreshChangesTree();

            if (event.fullRefresh) {
                updateVisibleDecorations();
                return;
            }

            const affectedFiles = getFileIdentityKeys([
                ...event.changedFiles,
                ...event.removedFiles
            ]);
            if (affectedFiles.size === 0) {
                return;
            }

            updateVisibleDecorations(affectedFiles);
        })
    );

    context.subscriptions.push(
        diffTracker.onDidChangeRecordingState(isRecording => {
            void updateRecordingContext(isRecording);
            void checkOverlappingWindows();
        })
    );

    // Agents read Pending and history and exchange comments through ~/.second-glance/bin.
    if (context.extensionMode === vscode.ExtensionMode.Production && context.globalStorageUri) {
        void installCliLaunchers(
            path.join(os.homedir(), '.second-glance', 'bin'),
            process.execPath,
            path.join(context.extensionPath, 'out', 'cli.js'),
            path.resolve(context.globalStorageUri.fsPath, '..', '..', 'workspaceStorage')
        ).catch(error => console.warn('Failed to install the second-glance command:', error));
    }

    // Point out once per folder when another recording window tracks a parent or child folder.
    // Test hosts without global storage simply skip the check.
    const trackedRoots = context.globalStorageUri
        ? new TrackedRootsRegistry(path.join(context.globalStorageUri.fsPath, 'tracked-roots'))
        : undefined;
    const warnedOverlaps = new Set<string>();
    const checkOverlappingWindows = async () => {
        const roots = (vscode.workspace.workspaceFolders ?? [])
            .filter(folder => folder.uri.scheme === 'file')
            .map(folder => folder.uri.fsPath);
        if (!trackedRoots) {
            return;
        }
        try {
            if (!diffTracker.getIsRecording() || roots.length === 0) {
                await trackedRoots.withdraw();
                return;
            }
            const overlapping = (await trackedRoots.heartbeat(roots)).filter(root => !warnedOverlaps.has(root));
            if (overlapping.length === 0) {
                return;
            }
            overlapping.forEach(root => warnedOverlaps.add(root));
            const pause = uiText('pauseTrackingHere');
            const choice = await vscode.window.showWarningMessage(
                uiTextFormat('overlappingWindow', { root: overlapping.join(', ') }),
                pause
            );
            if (choice === pause) {
                await vscode.commands.executeCommand('secondGlance.stopRecording');
            }
        } catch (error) {
            console.warn('[Second Glance] Could not compare tracked folders with other windows:', error);
        }
    };
    const overlapTimer = setInterval(() => void checkOverlappingWindows(), OVERLAP_HEARTBEAT_MS);
    overlapTimer.unref?.();
    context.subscriptions.push(
        { dispose: () => { clearInterval(overlapTimer); void trackedRoots?.withdraw(); } },
        vscode.workspace.onDidChangeWorkspaceFolders(() => void checkOverlappingWindows())
    );
    void checkOverlappingWindows();

    context.subscriptions.push(
        diffTracker.onDidChangeBaselineState(() => {
            refreshChangesTree();
        })
    );

    refreshChangesTree();
    await updateRecordingContext(diffTracker.getIsRecording());
    proposedInlineReviewManager.refresh();

    if (restoredSession) {
        updateVisibleDecorations();
    } else if (shouldAutoStartInitialSession(
        restoredSession,
        diffTracker.getPersistedStateLoadStatus(),
        settings().get<boolean>('autoStartRecording', true)
    )) {
        diffTracker.startRecording();
    }

    // Register disposables
    context.subscriptions.push(statusBarManager);
    context.subscriptions.push(originalContentProvider);
    context.subscriptions.push(currentContentProvider);
    context.subscriptions.push(proposedInlineReviewManager);
    context.subscriptions.push(codeLensProvider);

    return new DiffTrackerApiImpl(
        diffTracker,
        () => proposedInlineReviewManager.getStatus()
    );
}

export async function deactivate(): Promise<void> {
    await diffTracker?.dispose();
    if (decorationManager) {
        decorationManager.dispose();
    }
    if (statusBarManager) {
        statusBarManager.dispose();
    }
    if (originalContentProvider) {
        originalContentProvider.dispose();
    }
    if (currentContentProvider) {
        currentContentProvider.dispose();
    }
    if (proposedInlineReviewManager) {
        proposedInlineReviewManager.dispose();
    }
    if (inlineContentProvider) {
        inlineContentProvider.dispose();
    }
    if (codeLensProvider) {
        codeLensProvider.dispose();
    }
    if (settingsTreeDataProvider) {
        settingsTreeDataProvider.dispose();
    }
    if (pendingReviewPanel) {
        pendingReviewPanel.dispose();
    }
}
