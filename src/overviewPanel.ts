import * as vscode from 'vscode';
import type { DiffTracker, FileDiff } from './diffTracker';
import type { PendingReviewPanel } from './pendingReviewPanel';
import { getDiffStats } from './diffTreeModel';
import { diffInline } from './inlineDiff';
import { blockRows, Request, Response, Summary } from './overviewModel';
import { resolveUiLanguage, uiText, uiTextFormat } from './uiLocalization';

type Outcome = 'ok' | 'cancel' | 'failed';

export class OverviewPanel {
    private panel?: vscode.WebviewPanel;
    private readonly revisions = new WeakMap<FileDiff, number>();
    private sequence = 0;
    private deciding = false;

    constructor(private readonly root: vscode.Uri, private readonly tracker: DiffTracker,
        private readonly sidebar: PendingReviewPanel,
        private readonly confirm: (path: string, keep: boolean) => Promise<boolean>) {}

    open(): void {
        if (this.panel) {
            this.panel.reveal();
            return;
        }
        const resources = vscode.Uri.joinPath(this.root, 'webview');
        const panel = this.panel = vscode.window.createWebviewPanel('secondGlance.overview',
            uiText('overviewTitle'), vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [resources] });
        panel.onDidDispose(() => { this.panel = undefined; });
        panel.onDidChangeViewState(() => this.refresh());
        const web = panel.webview;
        web.onDidReceiveMessage((request: Request) => this.handle(request));
        const asset = (name: string) => web.asWebviewUri(vscode.Uri.joinPath(resources, name));
        web.html = `<!doctype html><html lang="${resolveUiLanguage()}"><head>
            <meta charset="utf-8">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; script-src ${web.cspSource}">
            <link rel="stylesheet" href="${asset('overview.css')}"></head>
            <body><header></header><nav></nav><main></main><div role="status" hidden></div>
            <script src="${asset('overview.js')}"></script></body></html>`;
    }

    dispose(): void { this.panel?.dispose(); }

    private send(message: Response): void { void this.panel?.webview.postMessage(message); }

    refresh(result?: Outcome): void {
        if (!this.panel || this.deciding) return;
        const files = this.sidebar.sortedChanges().map((change): Summary => {
            const revision = this.revisions.get(change) ?? ++this.sequence;
            this.revisions.set(change, revision);
            return { path: change.filePath, label: this.sidebar.toWorkspaceRelative(change.filePath),
                revision, status: this.tracker.getPendingFileStatus(change.filePath)!, ...getDiffStats(change) };
        });
        this.panel.title = uiText('overviewTitle');
        const labels: Record<string, string> = {
            count: uiTextFormat(files.length === 1 ? 'fileCountOne' : 'fileCountMany', { count: files.length })
        };
        for (const key of ['overviewTitle', 'overviewDone', 'openSingle', 'keepFile', 'rejectFile',
            'keep', 'reject', 'copyBlock', 'blockCopied', 'undoDecision', 'nextChange', 'previousChange',
            'keepFileSetBaseline', 'overviewChanged', 'unknown', 'historyCreated', 'historyDeleted'] as const) labels[key] = uiText(key);
        this.send({ type: 'summary', files, labels, decision: this.tracker.getLastReviewDecision()?.id, result });
    }

    private async handle(request: Request): Promise<void> {
        if (request.type === 'ready') return this.refresh();
        if (request.type === 'layout' || request.type === 'page') {
            const { path, revision } = request;
            const change = this.tracker.getTrackedChange(path);
            if (!change || this.revisions.get(change) !== revision) return this.refresh();
            const blocks = this.tracker.getChangeBlocks(path);
            if (request.type === 'layout') {
                this.send({ type: 'layout', revision, sizes: blocks.map(b => b.changes.length) });
            } else {
                const { index, start } = request;
                const block = blocks[index];
                if (block) this.send({ type: 'page', revision, index, start, rows: blockRows(block, start, diffInline) });
            }
            return;
        }
        if (this.deciding) return;
        this.deciding = true;
        let result: Outcome = 'failed';
        try {
            if (request.type === 'undo') {
                const undo = await vscode.commands.executeCommand('secondGlance.reverseReviewDecision', request.decision);
                if (undo === 'undone-keep' || undo === 'restored-reject') result = 'ok';
            } else if (request.type === 'act') {
                result = await this.act(request);
            }
        } catch (error) {
            console.error('Second Glance overview', error);
        } finally {
            this.deciding = false;
            this.refresh(result);
        }
    }

    private async act({ path, revision, action, index }: Extract<Request, { type: 'act' }>): Promise<Outcome> {
        const change = this.tracker.getTrackedChange(path);
        if (!change || this.revisions.get(change) !== revision) return 'failed';
        const block = this.tracker.getChangeBlocks(path)[index];
        if (action === 'open') {
            if (block) await vscode.commands.executeCommand('secondGlance.openPendingBlock', path, block.blockId);
            else await vscode.commands.executeCommand('secondGlance.openDiffDefault', path);
            return 'ok';
        }
        if (action === 'copy' && block) {
            const text = block.changes.flatMap(c => [
                ...(c.oldText === undefined ? [] : ['- ' + c.oldText]),
                ...(c.newText === undefined ? [] : ['+ ' + c.newText])
            ]).join('\n');
            await vscode.env.clipboard.writeText(text);
            return 'ok';
        }
        const keep = action === 'keep' || action === 'keepFile';
        const whole = action === 'keepFile' || action === 'rejectFile';
        if (!keep && !this.tracker.hasKnownBaseline(path)) return 'failed';
        if (!whole && (!block || this.tracker.getPendingFileStatus(path) !== 'modified')) return 'failed';
        if (whole && !await this.confirm(path, keep)) return 'cancel';
        if (this.tracker.getDirtyOutOfSyncFiles([path]).length) {
            void vscode.window.showWarningMessage(uiText('saveBeforeReview'));
            return 'cancel';
        }
        // Use the same guarded mutations, without the single-editor focus advance.
        let done = false;
        switch (action) {
            case 'keepFile': done = await this.tracker.keepAllChangesInFile(path, change); break;
            case 'rejectFile': done = await this.tracker.revertFile(path, change); break;
            case 'keep': done = await this.tracker.keepBlock(path, block.blockId, change); break;
            case 'reject': done = await this.tracker.revertBlock(path, block.blockId, change); break;
        }
        return done ? 'ok' : 'failed';
    }
}
