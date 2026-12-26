import { settings, onSettingsChanged } from './settings';
import * as fs from 'fs';
import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import { ChangeBlock, DiffTracker, TrackChangesEvent } from './diffTracker';
import { getFileIdentityKey, getFileIdentityKeys } from './fileIdentity';
import type { SupportedLanguages } from '@pierre/diffs';
import type {
    ReviewBootstrap,
    ReviewChangeBlock,
    ReviewHostToWebviewMessage,
    ReviewWebviewToHostMessage
} from './reviewWebviewProtocol';
import { resolveUiLanguage, uiText, uiTextFormat } from './uiLocalization';

/**
 * Manages a WebviewPanel for displaying diffs using @pierre/diffs library
 */
export class WebviewDiffPanel {
    public static currentPanel: WebviewDiffPanel | undefined;
    private readonly panel: vscode.WebviewPanel;
    private readonly extensionUri: vscode.Uri;
    private disposables: vscode.Disposable[] = [];
    private filePath: string = '';
    private currentStyle: 'split' | 'unified';
    private currentWrap: boolean = false;
    private currentExpandAll: boolean = false;
    private isInitialized: boolean = false;
    private pendingRevealBlockId: string | undefined;

    private constructor(
        panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        private diffTracker: DiffTracker
    ) {
        this.panel = panel;
        this.extensionUri = extensionUri;
        this.currentStyle = WebviewDiffPanel.getDefaultStyle();

        // Listen for panel disposal
        this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

        // Listen for theme changes
        this.disposables.push(
            vscode.window.onDidChangeActiveColorTheme(() => {
                this.updateTheme();
            }),
            onSettingsChanged(event => {
                if (event.affectsConfiguration('secondGlance.uiLanguage') && this.filePath) {
                    this.updatePanelTitle();
                    this.panel.webview.html = this.getHtmlContent();
                }
            })
        );

        // Listen for messages from webview
        this.panel.webview.onDidReceiveMessage(
            message => this.handleMessage(message),
            null,
            this.disposables
        );

        // Auto-refresh when diff changes (file edited, saved, etc.)
        this.disposables.push(
            this.diffTracker.onDidTrackChanges((event: TrackChangesEvent) => {
                if (!this.filePath) {
                    return;
                }

                if (event.fullRefresh) {
                    this.update(this.filePath);
                    return;
                }

                const affectedFiles = getFileIdentityKeys([
                    ...event.changedFiles,
                    ...event.removedFiles
                ]);
                if (affectedFiles.has(getFileIdentityKey(this.filePath))) {
                    this.update(this.filePath);
                }
            })
        );
    }

    public static createOrShow(
        extensionUri: vscode.Uri,
        diffTracker: DiffTracker,
        filePath: string,
        revealColumn?: vscode.ViewColumn,
        revealBlockId?: string
    ): WebviewDiffPanel {
        const column = revealColumn ?? WebviewDiffPanel.getDefaultRevealColumn();

        // If panel exists and showing the same file, reveal it
        if (
            WebviewDiffPanel.currentPanel &&
            getFileIdentityKey(WebviewDiffPanel.currentPanel.filePath) === getFileIdentityKey(filePath)
        ) {
            WebviewDiffPanel.currentPanel.panel.reveal(column);
            if (revealBlockId) {
                WebviewDiffPanel.currentPanel.revealBlock(revealBlockId);
            }
            return WebviewDiffPanel.currentPanel;
        }

        // If panel exists but for a different file, update it
        if (WebviewDiffPanel.currentPanel) {
            WebviewDiffPanel.currentPanel.pendingRevealBlockId = revealBlockId;
            WebviewDiffPanel.currentPanel.update(filePath);
            WebviewDiffPanel.currentPanel.panel.reveal(column);
            return WebviewDiffPanel.currentPanel;
        }

        // Create a new panel
        const panel = vscode.window.createWebviewPanel(
            'secondGlanceWebview',
            uiText('pendingChanges'),
            column ?? vscode.ViewColumn.One,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: []
            }
        );

        WebviewDiffPanel.currentPanel = new WebviewDiffPanel(panel, extensionUri, diffTracker);
        WebviewDiffPanel.currentPanel.pendingRevealBlockId = revealBlockId;
        WebviewDiffPanel.currentPanel.update(filePath);
        return WebviewDiffPanel.currentPanel;
    }

    public revealBlock(blockId: string): void {
        this.pendingRevealBlockId = blockId;
        if (this.isInitialized) {
            this.postMessage({ command: 'revealBlock', blockId });
        }
    }

    private static getDefaultRevealColumn(): vscode.ViewColumn {
        const openBeside = settings().get<boolean>('openWebviewBeside', false);
        if (openBeside) {
            return vscode.ViewColumn.Beside;
        }

        return vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;
    }

    private static getDefaultStyle(): 'split' | 'unified' {
        const defaultSplit = settings().get<boolean>('webviewDefaultSplit', true);
        return defaultSplit ? 'split' : 'unified';
    }

    public update(filePath: string): void {
        this.filePath = filePath;
        this.updatePanelTitle();

        if (this.isInitialized) {
            // Send incremental update instead of regenerating HTML
            this.sendDataUpdate();
        } else {
            this.panel.webview.html = this.getHtmlContent();
            this.isInitialized = true;
        }
    }

    private updatePanelTitle(): void {
        const fileName = this.filePath.split('/').pop() || this.filePath.split('\\').pop() || 'file';
        this.panel.title = uiTextFormat('diffViewTitle', { file: fileName });
    }

    private sendDataUpdate(): void {
        const trackedChanges = this.diffTracker.getTrackedChanges();
        const fileKey = getFileIdentityKey(this.filePath);
        const fileChange = trackedChanges.find(c => getFileIdentityKey(c.filePath) === fileKey);
        const originalContent =
            fileChange?.originalContent ??
            this.diffTracker.getOriginalContent(this.filePath) ??
            '';
        const currentContent = fileChange?.currentContent ?? originalContent;
        const logicalOriginalContent = this.toLogicalDiffContent(originalContent);
        const logicalCurrentContent = this.toLogicalDiffContent(currentContent);
        const changeBlocks = this.diffTracker.getChangeBlocks(this.filePath).map(block => this.serializeChangeBlock(block));
        const hasKnownBaseline = this.diffTracker.hasKnownBaseline(this.filePath);
        const fileName = this.filePath.split('/').pop() || this.filePath.split('\\').pop() || 'file';
        const lang = this.getLangForFileName(fileName);

        this.postMessage({
            command: 'updateData',
            filePath: this.filePath,
            fileName,
            lang,
            oldContents: logicalOriginalContent,
            newContents: logicalCurrentContent,
            changeBlocks,
            hasKnownBaseline,
            style: this.currentStyle,
            wrap: this.currentWrap,
            expandAll: this.currentExpandAll
        });
        if (this.pendingRevealBlockId) {
            this.postMessage({
                command: 'revealBlock',
                blockId: this.pendingRevealBlockId
            });
        }
    }

    private async handleMessage(message: ReviewWebviewToHostMessage): Promise<void> {
        switch (message.command) {
            case 'revertBlock':
                if (message.filePath && (message.changeBlockId !== undefined || message.changeBlockIndex !== undefined)) {
                    try {
                        const success = await vscode.commands.executeCommand<boolean>(
                            'secondGlance.revertBlock',
                            message.filePath,
                            message.changeBlockId ?? message.changeBlockIndex
                        );
                        this.postActionAck(message.requestId, success !== false);
                    } catch (error) {
                        this.postActionAck(message.requestId, false, error);
                    }
                }
                break;
            case 'keepBlock':
                if (message.filePath && (message.changeBlockId !== undefined || message.changeBlockIndex !== undefined)) {
                    try {
                        const success = await vscode.commands.executeCommand<boolean>(
                            'secondGlance.keepBlock',
                            message.filePath,
                            message.changeBlockId ?? message.changeBlockIndex
                        );
                        this.postActionAck(message.requestId, success !== false);
                    } catch (error) {
                        this.postActionAck(message.requestId, false, error);
                    }
                }
                break;
            case 'keepAll':
                if (message.filePath) {
                    try {
                        const result = await vscode.commands.executeCommand<boolean | 'cancelled'>(
                            'secondGlance.keepAllBlocksInFile',
                            message.filePath
                        );
                        if (result === 'cancelled') {
                            this.postActionAck(message.requestId, true, undefined, true);
                        } else {
                            this.postActionAck(message.requestId, result !== false);
                        }
                    } catch (error) {
                        this.postActionAck(message.requestId, false, error);
                    }
                }
                break;
            case 'revertAll':
                if (message.filePath) {
                    try {
                        const result = await vscode.commands.executeCommand<boolean | 'cancelled'>(
                            'secondGlance.revertAllBlocksInFile',
                            message.filePath
                        );
                        if (result === 'cancelled') {
                            this.postActionAck(message.requestId, true, undefined, true);
                        } else {
                            this.postActionAck(message.requestId, result !== false);
                        }
                    } catch (error) {
                        this.postActionAck(message.requestId, false, error);
                    }
                }
                break;
            case 'setStyle':
                if (message.style === 'split' || message.style === 'unified') {
                    this.currentStyle = message.style;
                }
                break;
            case 'setWrap':
                if (typeof message.wrap === 'boolean') {
                    this.currentWrap = message.wrap;
                }
                break;
            case 'setExpandAll':
                if (typeof message.expandAll === 'boolean') {
                    this.currentExpandAll = message.expandAll;
                }
                break;
        }
    }

    private postActionAck(requestId: string | undefined, ok: boolean, error?: unknown, cancelled = false): void {
        if (!requestId) {
            return;
        }

        this.postMessage({
            command: 'actionAck',
            requestId,
            ok,
            cancelled,
            error: ok ? undefined : (error instanceof Error ? error.message : String(error ?? 'Unknown error'))
        });
    }

    private updateTheme(): void {
        const themeKind = vscode.window.activeColorTheme.kind;
        const themeType = themeKind === vscode.ColorThemeKind.Light ? 'light' : 'dark';
        this.postMessage({ command: 'setTheme', themeType });
    }

    private postMessage(message: ReviewHostToWebviewMessage): Thenable<boolean> {
        return this.panel.webview.postMessage(message);
    }

    private getLangForFileName(fileName: string): SupportedLanguages {
        const ext = fileName.split('.').pop()?.toLowerCase() || '';
        const langMap: Record<string, SupportedLanguages> = {
            'ts': 'typescript',
            'tsx': 'tsx',
            'js': 'javascript',
            'jsx': 'jsx',
            'py': 'python',
            'rs': 'rust',
            'go': 'go',
            'java': 'java',
            'cpp': 'cpp',
            'c': 'c',
            'h': 'c',
            'hpp': 'cpp',
            'css': 'css',
            'scss': 'scss',
            'html': 'html',
            'json': 'json',
            'md': 'markdown',
            'yaml': 'yaml',
            'yml': 'yaml',
            'xml': 'xml',
            'sql': 'sql',
            'sh': 'bash',
            'bash': 'bash',
            'zsh': 'bash',
            'zig': 'zig',
        };
        return langMap[ext] || 'text';
    }

    private getHtmlContent(): string {
        const webview = this.panel.webview;
        const originalContent = this.diffTracker.getOriginalContent(this.filePath) || '';
        const trackedChanges = this.diffTracker.getTrackedChanges();
        const fileKey = getFileIdentityKey(this.filePath);
        const fileChange = trackedChanges.find(c => getFileIdentityKey(c.filePath) === fileKey);
        const currentContent = fileChange?.currentContent ?? originalContent;
        const logicalOriginalContent = this.toLogicalDiffContent(originalContent);
        const logicalCurrentContent = this.toLogicalDiffContent(currentContent);
        const fileName = this.filePath.split('/').pop() || this.filePath.split('\\').pop() || 'file';
        const escapedFileName = this.escapeHtml(fileName);

        // Get change blocks from diffTracker - this is the source of truth for block indexing
        const changeBlocks = this.diffTracker.getChangeBlocks(this.filePath).map(block => this.serializeChangeBlock(block));
        const hasKnownBaseline = this.diffTracker.hasKnownBaseline(this.filePath);

        // Detect language from file extension
        const lang = this.getLangForFileName(fileName);

        // Determine initial theme
        const themeKind = vscode.window.activeColorTheme.kind;
        const initialThemeType = themeKind === vscode.ColorThemeKind.Light ? 'light' : 'dark';
        const bootstrap: ReviewBootstrap = {
            filePath: this.filePath,
            fileName,
            originalContent: logicalOriginalContent,
            currentContent: logicalCurrentContent,
            lang,
            changeBlocks,
            hasKnownBaseline,
            initialStyle: this.currentStyle,
            initialWrap: this.currentWrap,
            initialExpandAll: this.currentExpandAll,
            initialRevealBlockId: this.pendingRevealBlockId,
            initialThemeType,
            strings: {
                previousChange: uiText('previousChange'),
                nextChange: uiText('nextChange'),
                changePosition: uiText('changePosition'),
                splitView: uiText('splitView'),
                splitViewHelp: uiText('splitViewHelp'),
                unifiedView: uiText('unifiedView'),
                unifiedViewHelp: uiText('unifiedViewHelp'),
                wrapLongLines: uiText('wrapLongLines'),
                disableLineWrapping: uiText('disableLineWrapping'),
                showAllUnchangedLines: uiText('showAllUnchangedLines'),
                collapseUnchangedLines: uiText('collapseUnchangedLines'),
                rejectEveryPendingInFile: uiText('rejectEveryPendingInFile'),
                keepEveryPendingInFile: uiText('keepEveryPendingInFile'),
                keepAndSetBaseline: uiText('keepAndSetBaseline'),
                reject: uiText('reject'),
                keep: uiText('keep'),
                rejectThisPendingNumber: uiText('rejectThisPendingNumber'),
                keepThisPendingNumber: uiText('keepThisPendingNumber'),
                noChangesDetected: uiText('noChangesDetected'),
                goToChangeBlock: uiText('goToChangeBlock'),
                changeTypes: {
                    added: uiText('changeTypeAdded'),
                    modified: uiText('changeTypeModified'),
                    deleted: uiText('changeTypeDeleted')
                }
            }
        };
        const serializedBootstrap = this.serializeForInlineScript(bootstrap);
        const reviewBundleSource = fs.readFileSync(
            vscode.Uri.joinPath(this.extensionUri, 'webview', 'review-bundle.js').fsPath,
            'utf8'
        ).replace(/<\/script/gi, '<\\/script');
        const scriptNonce = randomBytes(16).toString('base64');
        const cspSource = webview.cspSource;

        return /* html */ `<!DOCTYPE html>
<html lang="${resolveUiLanguage()}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${cspSource}; script-src 'nonce-${scriptNonce}'; font-src ${cspSource};">
    <title>${this.escapeHtml(uiTextFormat('diffViewTitle', { file: fileName }))}</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }
        body {
            font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
            background-color: var(--vscode-editor-background, #1e1e1e);
            color: var(--vscode-editor-foreground, #d4d4d4);
            overflow: hidden;
            height: 100vh;
            display: flex;
            flex-direction: column;
        }
        .toolbar {
            display: flex;
            align-items: center;
            gap: 6px;
            min-height: 38px;
            padding: 5px 10px;
            background: var(--vscode-editorGroupHeader-tabsBackground, #252526);
            border-bottom: 1px solid var(--vscode-editorGroup-border, #444);
            flex-shrink: 0;
            position: relative;
            z-index: 20;
        }
        .toolbar button {
            appearance: none;
            width: 26px;
            height: 24px;
            padding: 4px;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background: transparent;
            color: var(--vscode-icon-foreground, var(--vscode-foreground, #ccc));
            border: 1px solid transparent;
            border-radius: 5px;
            cursor: pointer;
            position: relative;
            transition: background 90ms ease, color 90ms ease;
        }
        .toolbar button:hover {
            background: var(--vscode-toolbar-hoverBackground, rgba(127, 127, 127, 0.18));
        }
        .toolbar button:disabled {
            opacity: 0.42;
            cursor: not-allowed;
        }
        .toolbar button:focus-visible {
            outline: 1px solid var(--vscode-focusBorder, #007fd4);
            outline-offset: 1px;
        }
        .toolbar button[aria-pressed="true"] {
            color: var(--vscode-button-foreground, #fff);
            background: var(--vscode-button-background, #0e639c);
            border-color: var(--vscode-button-background, #0e639c);
        }
        .toolbar button[aria-pressed="true"]:hover {
            background: var(--vscode-button-hoverBackground, #1177bb);
        }
        .toolbar svg {
            width: 16px;
            height: 16px;
            fill: none;
            stroke: currentColor;
            stroke-width: 1.6;
            stroke-linecap: round;
            stroke-linejoin: round;
            pointer-events: none;
        }
        .toolbar-group {
            display: inline-flex;
            align-items: center;
            gap: 1px;
            padding: 1px;
            border: 1px solid var(--vscode-widget-border, var(--vscode-editorGroup-border, #444));
            border-radius: 6px;
            background: var(--vscode-editor-background, #1e1e1e);
        }
        .toolbar .review-actions {
            border-color: transparent;
            background: transparent;
            gap: 3px;
        }
        .toolbar .btn-keep-all {
            color: var(--vscode-testing-iconPassed, #3fb950);
        }
        .toolbar .btn-keep-all:hover {
            color: #fff;
            background: var(--vscode-testing-iconPassed, #238636);
        }
        .toolbar .btn-reject-all {
            color: var(--vscode-testing-iconFailed, #f85149);
        }
        .toolbar .btn-reject-all:hover {
            color: #fff;
            background: var(--vscode-testing-iconFailed, #b62324);
        }
        .toolbar button[data-tooltip]::after {
            content: attr(data-tooltip);
            position: absolute;
            top: calc(100% + 7px);
            right: 0;
            width: max-content;
            max-width: 260px;
            padding: 5px 7px;
            color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground, #ddd));
            background: var(--vscode-editorHoverWidget-background, #252526);
            border: 1px solid var(--vscode-editorHoverWidget-border, #454545);
            border-radius: 4px;
            box-shadow: 0 2px 8px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));
            font-size: 11px;
            font-weight: 400;
            line-height: 1.35;
            white-space: normal;
            pointer-events: none;
            opacity: 0;
            transform: translateY(-2px);
            transition: opacity 80ms ease, transform 80ms ease;
            z-index: 100;
        }
        .toolbar button[data-tooltip]:hover::after,
        .toolbar button[data-tooltip]:focus-visible::after {
            opacity: 1;
            transform: translateY(0);
        }
        .toolbar .spacer {
            flex: 1;
        }
        .toolbar .filename {
            font-size: 13px;
            font-weight: 500;
            color: var(--vscode-foreground, #ccc);
            align-self: center;
        }
        .block-nav {
            display: inline-flex;
            align-items: center;
            height: 24px;
            overflow: hidden;
            border: 1px solid var(--vscode-widget-border, var(--vscode-editorGroup-border, #444));
            border-radius: 4px;
            background: var(--vscode-button-secondaryBackground, #3a3d41);
            color: var(--vscode-button-secondaryForeground, #ccc);
            font-size: 11px;
        }
        .block-nav[hidden] {
            display: none;
        }
        .block-nav button {
            height: 100%;
            padding: 0 7px;
            border: 0;
            border-radius: 0;
            background: transparent;
            color: inherit;
            cursor: pointer;
        }
        .block-nav button:hover:not(:disabled) {
            background: var(--vscode-button-secondaryHoverBackground, rgba(127, 127, 127, 0.2));
        }
        .block-nav button:disabled {
            opacity: 0.35;
            cursor: default;
        }
        .block-nav .nav-count {
            min-width: 52px;
            padding: 0 6px;
            text-align: center;
            white-space: nowrap;
            user-select: none;
        }
        #diff-scroll-shell {
            flex: 1;
            display: flex;
            min-height: 0;
            min-width: 0;
        }
        #diff-container {
            flex: 1;
            overflow: auto;
            padding: 0;
            padding-bottom: 28px;
            min-width: 0;
        }
        #diff-overview-ruler {
            position: relative;
            flex: 0 0 12px;
            width: 12px;
            background: rgba(127, 127, 127, 0.07);
            border-left: 1px solid var(--vscode-editorGroup-border, #444);
        }
        #diff-overview-ruler.is-empty {
            opacity: 0;
            pointer-events: none;
        }
        .overview-viewport {
            position: absolute;
            left: 1px;
            right: 1px;
            top: 0;
            height: 100%;
            border: 1px solid rgba(127, 127, 127, 0.5);
            border-radius: 1px;
            background: rgba(127, 127, 127, 0.14);
            pointer-events: none;
            z-index: 1;
        }
        .overview-marker {
            position: absolute;
            left: 2px;
            right: 2px;
            min-height: 4px;
            padding: 0;
            border: 0;
            border-radius: 2px;
            cursor: pointer;
            z-index: 2;
            appearance: none;
        }
        .overview-marker[data-change-type="added"] {
            background: #2ea043;
        }
        .overview-marker[data-change-type="deleted"] {
            background: #f85149;
        }
        .overview-marker[data-change-type="modified"] {
            background: linear-gradient(to bottom, #f85149 0 50%, #2ea043 50% 100%);
        }
        .overview-marker:hover {
            filter: brightness(1.25);
            left: 0;
            right: 0;
        }
        .overview-marker:focus-visible {
            outline: 1px solid var(--vscode-focusBorder, #007fd4);
            outline-offset: 1px;
        }
        .loading {
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100%;
            color: var(--vscode-descriptionForeground, #888);
        }
        .no-changes {
            display: flex;
            align-items: center;
            justify-content: center;
            height: 100%;
            color: var(--vscode-descriptionForeground, #888);
            flex-direction: column;
            gap: 8px;
        }
        .no-changes svg {
            width: 48px;
            height: 48px;
            opacity: 0.5;
        }
        /* Floating action buttons (Cursor-style) - right side of change block */
        .hunk-actions {
            position: absolute;
            right: 8px;
            top: 0;
            display: flex;
            align-items: center;
            gap: 4px;
            z-index: 10;
        }
        .hunk-actions button {
            appearance: none;
            -webkit-appearance: none;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 48px;
            height: 20px;
            padding: 0 8px;
            font-size: 11px;
            border: 1px solid transparent;
            border-radius: 4px;
            cursor: pointer;
            font-weight: 500;
            line-height: 18px;
            transition: filter 90ms ease;
        }
        .hunk-actions button:disabled {
            opacity: 0.6;
            cursor: not-allowed;
        }
        .hunk-actions.is-busy button {
            pointer-events: none;
        }
        .hunk-actions .btn-revert {
            background: rgba(215, 58, 73, 0.10);
            color: var(--vscode-testing-iconFailed, #d73a49);
            border-color: var(--vscode-testing-iconFailed, #d73a49);
        }
        .hunk-actions .btn-revert:hover:not(:disabled) {
            filter: brightness(0.94);
        }
        .hunk-actions .btn-keep {
            background: var(--vscode-testing-iconPassed, #2ea043);
            color: #fff;
            border-color: var(--vscode-testing-iconPassed, #2ea043);
        }
        .hunk-actions .btn-keep:hover:not(:disabled) {
            filter: brightness(1.08);
        }
        .hunk-actions .hunk-block-nav {
            display: inline-flex;
            align-items: center;
            height: 20px;
            overflow: hidden;
            border: 1px solid var(--vscode-widget-border, #8c8c8c);
            border-radius: 4px;
            color: var(--vscode-descriptionForeground, #666);
            background: var(--vscode-editorHoverWidget-background, var(--vscode-editor-background, #fff));
        }
        .hunk-actions .hunk-block-nav button {
            min-width: 22px;
            width: 22px;
            height: 18px;
            padding: 0;
            border: 0;
            border-radius: 0;
            background: transparent;
            color: inherit;
            font-size: 10px;
        }
        .hunk-actions .hunk-block-nav button:hover:not(:disabled) {
            background: var(--vscode-toolbar-hoverBackground, rgba(127, 127, 127, 0.18));
        }
        .hunk-actions .hunk-block-nav .nav-count {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 46px;
            height: 18px;
            padding: 0 5px;
            font-size: 11px;
            line-height: 18px;
        }
    </style>
</head>
<body>
    <div class="toolbar">
        <span class="filename">${escapedFileName}</span>
        <div id="toolbar-block-nav" class="block-nav" hidden>
            <button id="btn-toolbar-prev" title="${this.escapeHtml(uiText('previousChange'))}" aria-label="${this.escapeHtml(uiText('previousChange'))}">▲</button>
            <span id="toolbar-nav-count" class="nav-count">${this.escapeHtml(uiTextFormat('changePosition', { current: 0, total: 0 }))}</span>
            <button id="btn-toolbar-next" title="${this.escapeHtml(uiText('nextChange'))}" aria-label="${this.escapeHtml(uiText('nextChange'))}">▼</button>
        </div>
        <div class="spacer"></div>
        <div class="toolbar-group" role="group" aria-label="${this.escapeHtml(uiText('diffLayout'))}">
            <button id="btn-split" data-tooltip="${this.escapeHtml(uiText('splitViewHelp'))}" aria-label="${this.escapeHtml(uiText('splitView'))}" aria-pressed="false"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2" width="13" height="12" rx="1.5"></rect><path d="M8 2v12"></path></svg></button>
            <button id="btn-unified" data-tooltip="${this.escapeHtml(uiText('unifiedViewHelp'))}" aria-label="${this.escapeHtml(uiText('unifiedView'))}" aria-pressed="false"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="1.5"></rect><path d="M5 5h6M5 8h6M5 11h6"></path></svg></button>
        </div>
        <div class="toolbar-group" role="group" aria-label="${this.escapeHtml(uiText('diffDisplayOptions'))}">
            <button id="btn-wrap" data-tooltip="${this.escapeHtml(uiText('wrapLongLines'))}" aria-label="${this.escapeHtml(uiText('wrapLongLines'))}" aria-pressed="false"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4h10a2 2 0 0 1 0 4H7"></path><path d="m9 6-2 2 2 2"></path><path d="M2 12h5"></path></svg></button>
            <button id="btn-expand" data-tooltip="${this.escapeHtml(uiText('showAllUnchangedLines'))}" aria-label="${this.escapeHtml(uiText('showAllUnchangedLines'))}" aria-pressed="false"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 6 3-3 3 3M8 3v4"></path><path d="m5 10 3 3 3-3M8 9v4"></path></svg></button>
        </div>
        <div class="toolbar-group review-actions" role="group" aria-label="${this.escapeHtml(uiText('fileReviewActions'))}">
            <button id="btn-reject-all" class="btn-reject-all" data-tooltip="${this.escapeHtml(uiText('rejectEveryPendingInFile'))}" aria-label="${this.escapeHtml(uiText('rejectEveryPendingInFile'))}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3 3 13"></path></svg></button>
            <button id="btn-keep-all" class="btn-keep-all" data-tooltip="${this.escapeHtml(uiText('keepEveryPendingInFile'))}" aria-label="${this.escapeHtml(uiText('keepEveryPendingInFile'))}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m2.5 8.5 3.2 3.2L13.5 4"></path></svg></button>
        </div>
    </div>
    <div id="diff-scroll-shell">
        <div id="diff-container">
            <div class="loading">${this.escapeHtml(uiText('loadingDiff'))}</div>
        </div>
        <div id="diff-overview-ruler" class="is-empty" aria-label="${this.escapeHtml(uiText('diffOverview'))}">
            <div id="diff-overview-viewport" class="overview-viewport"></div>
        </div>
    </div>

    <script nonce="${scriptNonce}">window.secondGlanceReviewBootstrap = ${serializedBootstrap};</script>
    <script nonce="${scriptNonce}">${reviewBundleSource}</script>
</body>
</html>`;
    }

    private toLogicalDiffContent(content: string): string {
        const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        if (normalized.length === 0) {
            return '';
        }

        const hasFinalEol = normalized.endsWith('\n');
        const split = normalized.split('\n');
        const lines = hasFinalEol ? split.slice(0, -1) : split;
        return lines.join('\n');
    }

    private escapeHtml(str: string): string {
        return str
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    private serializeForInlineScript(value: unknown): string {
        return JSON.stringify(value)
            .replace(/</g, '\\u003C')
            .replace(/>/g, '\\u003E')
            .replace(/&/g, '\\u0026')
            .replace(/\u2028/g, '\\u2028')
            .replace(/\u2029/g, '\\u2029');
    }

    private getOriginalRangeForBlock(block: { changes: Array<{ originalLineNumber?: number }> }): { startLine: number; endLine: number } {
        const lines = block.changes
            .map(change => change.originalLineNumber)
            .filter((n): n is number => n !== undefined)
            .sort((a, b) => a - b);

        if (lines.length === 0) {
            return { startLine: 0, endLine: 0 };
        }

        return { startLine: lines[0], endLine: lines[lines.length - 1] };
    }

    private serializeChangeBlock(block: ChangeBlock): ReviewChangeBlock {
        const originalRange = this.getOriginalRangeForBlock(block);
        const currentLineNumbers = [...new Set(
            block.changes
                .map(change => change.lineNumber)
                .filter(lineNumber => Number.isFinite(lineNumber) && lineNumber > 0)
        )].sort((a, b) => a - b);
        const originalLineNumbers = [...new Set(
            block.changes
                .map(change => change.originalLineNumber)
                .filter((lineNumber): lineNumber is number => lineNumber !== undefined && Number.isFinite(lineNumber) && lineNumber > 0)
        )].sort((a, b) => a - b);

        return {
            originalStartLine: originalRange.startLine,
            originalEndLine: originalRange.endLine,
            blockId: block.blockId,
            startLine: block.startLine,
            endLine: block.endLine,
            type: block.type,
            blockIndex: block.blockIndex,
            currentLineNumbers,
            originalLineNumbers
        };
    }

    public dispose(): void {
        WebviewDiffPanel.currentPanel = undefined;
        this.panel.dispose();
        while (this.disposables.length) {
            const disposable = this.disposables.pop();
            if (disposable) {
                disposable.dispose();
            }
        }
    }
}
