import { settings, onSettingsChanged } from '../settings';
import * as path from 'path';
import * as vscode from 'vscode';
import { CheckpointFileNode, CheckpointTreeDataProvider } from './checkpointTreeView';
import { ShadowGitCheckpointStore } from './shadowGitCheckpointStore';
import { resolveUiLanguage, uiText, uiTextFormat } from '../uiLocalization';

const CHECKPOINT_SCHEME = 'second-glance-checkpoint';

export function registerCheckpointFeature(context: vscode.ExtensionContext): void {
    const workspaceFolder = vscode.workspace.workspaceFolders?.length === 1
        ? vscode.workspace.workspaceFolders[0]
        : undefined;
    const workspaceRoot = workspaceFolder?.uri.fsPath;
    const storageBaseUri = context.globalStorageUri ?? context.storageUri;
    const storageRoot = workspaceRoot && storageBaseUri
        ? vscode.Uri.joinPath(
            storageBaseUri,
            'checkpoints',
            ShadowGitCheckpointStore.workspaceStorageId(workspaceRoot)
        ).fsPath
        : undefined;
    const store = workspaceRoot && storageRoot
        ? new ShadowGitCheckpointStore(storageRoot, workspaceRoot)
        : undefined;
    const isEnabled = () => settings().get<boolean>('checkpoints.enabled', false);
    const treeProvider = new CheckpointTreeDataProvider(store, isEnabled);
    const treeView = vscode.window.createTreeView('secondGlance.checkpointsView', {
        treeDataProvider: treeProvider,
        showCollapseAll: true
    });
    context.subscriptions.push(treeView);

    const contentProvider = new CheckpointContentProvider(store, workspaceRoot);
    context.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider(CHECKPOINT_SCHEME, contentProvider)
    );

    const refresh = async () => {
        treeProvider.refresh();
        const count = isEnabled() && store ? (await store.list()).length : 0;
        const language = resolveUiLanguage();
        treeView.title = uiText('workspaceCheckpointsTitle', language);
        treeView.description = count > 0
            ? uiTextFormat(count === 1 ? 'savedStateCountOne' : 'savedStateCountMany', { count }, language)
            : undefined;
        void vscode.commands.executeCommand('setContext', 'secondGlance.checkpointsEnabled', isEnabled());
    };

    context.subscriptions.push(
        vscode.commands.registerCommand('secondGlance.enableCheckpoints', async () => {
            await settings().update(
                'checkpoints.enabled',
                true,
                vscode.ConfigurationTarget.Global
            );
            await refresh();
        }),
        vscode.commands.registerCommand('secondGlance.refreshCheckpoints', refresh),
        vscode.commands.registerCommand('secondGlance.createCheckpoint', async () => {
            if (!isEnabled()) {
                const enableLabel = uiText('enable');
                const choice = await vscode.window.showInformationMessage(
                    uiText('checkpointsDisabledNotice'),
                    enableLabel
                );
                if (choice !== enableLabel) {
                    return;
                }
                await settings().update(
                    'checkpoints.enabled',
                    true,
                    vscode.ConfigurationTarget.Global
                );
            }
            if (!store || !workspaceRoot) {
                void vscode.window.showWarningMessage(uiText('openExactlyOneWorkspace'));
                return;
            }
            const dirtyDocuments = vscode.workspace.textDocuments.filter(document =>
                document.isDirty && isPathInside(workspaceRoot, document.uri)
            );
            if (dirtyDocuments.length > 0) {
                void vscode.window.showWarningMessage(
                    uiTextFormat('saveDirtyEditors', { count: dirtyDocuments.length })
                );
                return;
            }
            if (!await store.isGitAvailable()) {
                void vscode.window.showErrorMessage(uiText('gitRequiredForCheckpoints'));
                return;
            }
            const label = await vscode.window.showInputBox({
                title: uiText('createWorkspaceCheckpoint'),
                prompt: uiText('checkpointNamePrompt'),
                value: uiTextFormat('manualCheckpointLabel', { time: new Date().toLocaleString() }),
                ignoreFocusOut: true
            });
            if (label === undefined) {
                return;
            }
            try {
                const record = await vscode.window.withProgress(
                    {
                        location: vscode.ProgressLocation.Notification,
                        title: uiText('capturingCheckpoint'),
                        cancellable: false
                    },
                    () => store.capture(label.trim())
                );
                await refresh();
                void vscode.window.showInformationMessage(
                    uiTextFormat('checkpointCaptured', { label: record.label, count: record.fileCount })
                );
            } catch (error) {
                void vscode.window.showErrorMessage(
                    uiTextFormat('checkpointCaptureFailed', { error: formatError(error) })
                );
            }
        }),
        vscode.commands.registerCommand('secondGlance.openCheckpointDiff', async (node: CheckpointFileNode) => {
            if (!store || !workspaceRoot || node?.kind !== 'file') {
                return;
            }
            const oldUri = node.change.status === 'added'
                ? contentProvider.emptyUri(node.checkpointId, node.change.path, 'before')
                : contentProvider.checkpointUri(node.checkpointId, node.change.path);
            const currentUri = node.change.status === 'deleted'
                ? contentProvider.emptyUri(node.checkpointId, node.change.path, 'current')
                : contentProvider.currentDiskUri(node.checkpointId, node.change.path);
            await vscode.commands.executeCommand(
                'vscode.diff',
                oldUri,
                currentUri,
                uiTextFormat('checkpointDiffTitle', { file: path.basename(node.change.path) })
            );
        })
    );

    context.subscriptions.push(onSettingsChanged(event => {
        if (
            event.affectsConfiguration('secondGlance.checkpoints.enabled') ||
            event.affectsConfiguration('secondGlance.uiLanguage')
        ) {
            void refresh();
        }
    }));
    void refresh();
}

class CheckpointContentProvider implements vscode.TextDocumentContentProvider {
    constructor(
        private readonly store: ShadowGitCheckpointStore | undefined,
        private readonly workspaceRoot: string | undefined
    ) {}

    checkpointUri(checkpointId: string, relativePath: string): vscode.Uri {
        return this.createUri(checkpointId, relativePath, false);
    }

    emptyUri(checkpointId: string, relativePath: string, side: string): vscode.Uri {
        return this.createUri(checkpointId, relativePath, true, side);
    }

    currentDiskUri(checkpointId: string, relativePath: string): vscode.Uri {
        return this.createUri(checkpointId, relativePath, false, 'current');
    }

    async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
        const query = new URLSearchParams(uri.query);
        if (query.get('empty') === '1') {
            return '';
        }
        const checkpointId = query.get('checkpoint');
        const relativePath = query.get('path');
        if (!checkpointId || !relativePath) {
            throw new Error(uiText('invalidCheckpointReference'));
        }
        const content = query.get('side') === 'current'
            ? await this.readCurrentDiskFile(relativePath)
            : await this.readCheckpointFile(checkpointId, relativePath);
        if (content.includes(0)) {
            throw new Error(uiText('binaryCheckpointUnavailable'));
        }
        return content.toString('utf8');
    }

    private createUri(checkpointId: string, relativePath: string, empty: boolean, side?: string): vscode.Uri {
        const query = new URLSearchParams({ checkpoint: checkpointId, path: relativePath });
        if (empty) {
            query.set('empty', '1');
        }
        if (side) {
            query.set('side', side);
        }
        return vscode.Uri.from({
            scheme: CHECKPOINT_SCHEME,
            path: `/${path.basename(relativePath)}`,
            query: query.toString()
        });
    }

    private async readCheckpointFile(checkpointId: string, relativePath: string): Promise<Buffer> {
        if (!this.store) {
            throw new Error(uiText('checkpointStorageUnavailable'));
        }
        return this.store.readCheckpointFile(checkpointId, relativePath);
    }

    private async readCurrentDiskFile(relativePath: string): Promise<Buffer> {
        if (!this.workspaceRoot) {
            throw new Error(uiText('workspaceStorageUnavailable'));
        }
        const filePath = path.join(this.workspaceRoot, ...relativePath.split('/'));
        return Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(filePath)));
    }
}

function isPathInside(workspaceRoot: string, uri: vscode.Uri): boolean {
    if (uri.scheme !== 'file') {
        return false;
    }
    const relative = path.relative(workspaceRoot, uri.fsPath);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
