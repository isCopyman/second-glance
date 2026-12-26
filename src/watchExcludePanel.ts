import { settings } from './settings';
import * as vscode from 'vscode';
import { DiffTracker } from './diffTracker';
import { resolveUiLanguage, uiText } from './uiLocalization';

type ScopeSection = 'include' | 'exclude';

export class WatchExcludePanel {
    public static currentPanel: WatchExcludePanel | undefined;

    private readonly panel: vscode.WebviewPanel;
    private readonly extensionUri: vscode.Uri;
    private disposables: vscode.Disposable[] = [];

    private constructor(
        panel: vscode.WebviewPanel,
        extensionUri: vscode.Uri,
        private diffTracker: DiffTracker,
        private initialFocusSection: ScopeSection
    ) {
        this.panel = panel;
        this.extensionUri = extensionUri;

        this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

        this.panel.webview.onDidReceiveMessage(
            async message => this.handleMessage(message),
            null,
            this.disposables
        );

        this.panel.webview.html = this.getHtmlContent();
    }

    public static createOrShow(
        extensionUri: vscode.Uri,
        diffTracker: DiffTracker,
        focusSection: ScopeSection = 'exclude'
    ): WatchExcludePanel {
        const column = vscode.window.activeTextEditor
            ? vscode.window.activeTextEditor.viewColumn
            : undefined;

        if (WatchExcludePanel.currentPanel) {
            WatchExcludePanel.currentPanel.panel.reveal(column);
            WatchExcludePanel.currentPanel.focus(focusSection);
            return WatchExcludePanel.currentPanel;
        }

        const panel = vscode.window.createWebviewPanel(
            'secondGlanceWatchExcludes',
            uiText('trackingScopeTitle'),
            column ?? vscode.ViewColumn.Active,
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [extensionUri]
            }
        );

        WatchExcludePanel.currentPanel = new WatchExcludePanel(panel, extensionUri, diffTracker, focusSection);
        return WatchExcludePanel.currentPanel;
    }

    public static refreshLanguage(): void {
        if (!WatchExcludePanel.currentPanel) {
            return;
        }
        WatchExcludePanel.currentPanel.panel.title = uiText('trackingScopeTitle');
        WatchExcludePanel.currentPanel.panel.webview.html = WatchExcludePanel.currentPanel.getHtmlContent();
    }

    private async handleMessage(message: {
        command: string;
        includePatterns?: string[];
        excludePatterns?: string[];
        testPath?: string;
    }) {
        if (
            message.command === 'save' &&
            Array.isArray(message.includePatterns) &&
            Array.isArray(message.excludePatterns)
        ) {
            const config = settings();
            await config.update('trackInclude', message.includePatterns, vscode.ConfigurationTarget.Global);
            await config.update('watchExclude', message.excludePatterns, vscode.ConfigurationTarget.Global);
            void vscode.window.showInformationMessage(uiText('scopeSaved'));
            await this.postCurrentScope();
            return;
        }

        if (message.command === 'reload') {
            await this.postCurrentScope();
        }

        if (message.command === 'testPath') {
            const result = this.diffTracker.testIgnorePath(message.testPath);
            this.panel.webview.postMessage({
                command: 'testResult',
                ...result
            });
        }
    }

    private async postCurrentScope(): Promise<void> {
        const config = settings();
        this.panel.webview.postMessage({
            command: 'setScope',
            includePatterns: config.get<string[]>('trackInclude', []),
            excludePatterns: config.get<string[]>('watchExclude', [])
        });
    }

    private focus(section: ScopeSection): void {
        void this.panel.webview.postMessage({ command: 'focusSection', section });
    }

    private getHtmlContent(): string {
        const webview = this.panel.webview;
        const cspSource = webview.cspSource;
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this.extensionUri, 'webview', 'watchExcludePanel.js')
        );

        const language = resolveUiLanguage();
        const t = (key: Parameters<typeof uiText>[0]) => uiText(key, language);
        return /* html */ `<!DOCTYPE html>
<html lang="${language}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' ${cspSource}; script-src ${cspSource};">
    <title>${t('trackingScopeTitle')}</title>
    <style>
        body {
            font-family: var(--vscode-font-family);
            color: var(--vscode-foreground);
            background: var(--vscode-editor-background);
            margin: 0;
            padding: 16px;
        }
        h1 {
            font-size: 14px;
            margin: 0 0 8px 0;
            font-weight: 600;
        }
        p {
            margin: 0 0 12px 0;
            color: var(--vscode-descriptionForeground);
            font-size: 12px;
        }
        .test-hint {
            margin: 12px 0 6px 0;
        }
        ul {
            margin: 0 0 12px 16px;
            padding: 0;
            color: var(--vscode-descriptionForeground);
            font-size: 12px;
        }
        li {
            margin: 2px 0;
        }
        textarea {
            width: 100%;
            min-height: 140px;
            resize: vertical;
            font-family: var(--vscode-editor-font-family);
            font-size: 12px;
            background: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            padding: 8px;
            box-sizing: border-box;
        }
        .scope-section {
            margin-top: 18px;
        }
        .scope-section h2 {
            font-size: 13px;
            margin: 0 0 4px 0;
        }
        .actions {
            margin-top: 12px;
            display: flex;
            gap: 8px;
        }
        .test {
            margin-top: 16px;
            display: flex;
            gap: 8px;
            align-items: center;
        }
        .test input {
            flex: 1;
            background: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            padding: 6px 8px;
            font-size: 12px;
        }
        .test span {
            font-size: 12px;
            color: var(--vscode-descriptionForeground);
        }
        button {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 6px 12px;
            cursor: pointer;
            border-radius: 2px;
            font-size: 12px;
        }
        button.secondary {
            background: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }
    </style>
</head>
<body data-testing="${t('testing')}" data-ignored="${t('ignored')}" data-not-ignored="${t('notIgnored')}" data-focus="${this.initialFocusSection}">
    <h1>${t('trackingScopeTitle')}</h1>
    <p>${t('effectiveRules')}</p>
    <ul>
        <li>${t('gitignoreFiles')}</li>
        <li>${t('builtInDefaults')}</li>
        <li>${t('vscodeExcludes')}</li>
        <li>${t('binaryAndSize')}</li>
    </ul>
    <section class="scope-section" id="include-section">
        <h2>${t('includedPatterns')}</h2>
        <p>${t('includedPatternsHint')}</p>
        <textarea id="include-patterns" spellcheck="false" aria-label="${t('includedPatterns')}"></textarea>
    </section>
    <section class="scope-section" id="exclude-section">
        <h2>${t('customIgnorePatterns')}</h2>
        <p>${t('customIgnorePatternsHint')}</p>
        <textarea id="exclude-patterns" spellcheck="false" aria-label="${t('customIgnorePatterns')}"></textarea>
    </section>
    <div class="actions">
        <button id="save">${t('save')}</button>
        <button id="reload" class="secondary">${t('reload')}</button>
    </div>
    <p class="test-hint">${t('testPathHint')}</p>
    <div class="test">
        <input id="test-path" type="text" placeholder="${t('testPathPlaceholder')}" />
        <button id="test-btn" class="secondary">${t('test')}</button>
        <span id="test-result"></span>
    </div>

    <script src="${scriptUri}"></script>
</body>
</html>`;
    }

    public dispose(): void {
        WatchExcludePanel.currentPanel = undefined;
        this.panel.dispose();
        while (this.disposables.length) {
            const disposable = this.disposables.pop();
            if (disposable) {
                disposable.dispose();
            }
        }
    }
}
