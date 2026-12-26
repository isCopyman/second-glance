import { changeRules, readRules, saveRules } from './projectScope';
import * as path from 'path';
import * as vscode from 'vscode';
import { DiffTracker } from './diffTracker';
import { resolveUiLanguage, uiText } from './uiLocalization';

type ScopeSection = 'include' | 'exclude';

export class WatchExcludePanel {
    public static currentPanel: WatchExcludePanel | undefined;

    private selectedRoot?: string;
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

        this.disposables.push(this.diffTracker.onDidTrackChanges(event => {
            if (event.fullRefresh) this.postCurrentScope();
        }));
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
        root?: string;
        kind?: string;
        patterns?: string[];
        time?: string;
        testPath?: string;
    }) {
        if (message.command === 'global') {
            await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:highbro.second-glance');
            return;
        }
        if (message.command === 'reload') {
            this.selectedRoot = message.root;
            this.postCurrentScope();
            return;
        }
        const root = this.selectedRoot;
        if (!root || root !== message.root) return;
        if (message.command === 'testPath' && message.testPath) {
            const result = this.diffTracker.testIgnorePath(path.resolve(root, message.testPath));
            void this.panel.webview.postMessage({ command: 'testResult', ...result });
            return;
        }
        if (!message.patterns?.length || !message.kind) return;
        if (message.command === 'delete') {
            const rules = readRules(root);
            saveRules(root, rules.filter(rule => rule.kind !== message.kind ||
                rule.pattern !== message.patterns?.[0] || rule.time !== message.time));
        } else if (message.command === 'add') {
            try {
                changeRules(root, message.kind, message.patterns, 'user');
            } catch (error) {
                void vscode.window.showErrorMessage(String(error));
                return;
            }
        } else return;
        await this.diffTracker.reloadIgnoreRules();
        this.postCurrentScope();
    }

    private postCurrentScope(): void {
        const roots = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
        if (!this.selectedRoot || !roots.includes(this.selectedRoot)) this.selectedRoot = roots[0];
        const root = this.selectedRoot;
        void this.panel.webview.postMessage({
            command: 'setScope', root, roots, rules: root ? readRules(root) : []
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
        const zh = language === 'zh-CN';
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
            min-height: 82px;
            resize: vertical;
            font-family: var(--vscode-editor-font-family);
            font-size: 12px;
            background: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            padding: 8px;
            box-sizing: border-box;
        }
        select {
            max-width: 100%;
            padding: 5px;
            color: var(--vscode-dropdown-foreground);
            background: var(--vscode-dropdown-background);
        }
        #rules li { margin: 6px 0; overflow-wrap: anywhere; }
        #rules button { margin-left: 8px; }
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
    <div class="actions">
        <select id="root" aria-label="${zh ? '项目' : 'Project'}"></select>
        <button id="global" class="secondary">${zh ? '全局设置' : 'Global settings'}</button>
    </div>
    <section class="scope-section">
        <h2>${zh ? '项目规则' : 'Project rules'}</h2>
        <p>${zh ? '项目规则优先于设置和内置规则。按加入顺序生效，后加的例外优先。' :
            'Project rules take priority over settings and built-ins. Later exceptions win.'}</p>
        <ul id="rules"></ul>
        <p>${t('binaryAndSize')}</p>
        <button id="git-on" class="secondary">${zh ? '遵守 .gitignore' : 'Honor .gitignore'}</button>
        <button id="git-off" class="secondary">${zh ? '跳过 .gitignore' : 'Bypass .gitignore'}</button>
    </section>
    <section class="scope-section">
        <h2>${zh ? '添加规则' : 'Add rules'}</h2>
        <p>${zh ? '每行一条，使用 .gitignore 写法。只追踪会替换项目白名单，追踪可单独加回文件。' :
            'One .gitignore pattern per line. Only replaces the project allowlist. Track adds exceptions.'}</p>
        <textarea id="patterns" spellcheck="false" aria-label="${t('trackingScopeTitle')}"></textarea>
        <div class="actions">
            <button id="ignore">${zh ? '排除' : 'Ignore'}</button>
            <button id="track">${zh ? '追踪' : 'Track'}</button>
            <button id="only">${zh ? '只追踪' : 'Only'}</button>
        </div>
    </section>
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
