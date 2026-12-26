import * as vscode from 'vscode';
import { CheckpointFileChange, CheckpointRecord } from './checkpointTypes';
import { ShadowGitCheckpointStore } from './shadowGitCheckpointStore';
import { uiText, uiTextFormat } from '../uiLocalization';

type CheckpointTreeNode = CheckpointNode | CheckpointFileNode | MessageNode;

interface CheckpointNode {
    kind: 'checkpoint';
    record: CheckpointRecord;
}

export interface CheckpointFileNode {
    kind: 'file';
    checkpointId: string;
    change: CheckpointFileChange;
}

interface MessageNode {
    kind: 'message';
    label: string;
    description?: string;
    command?: vscode.Command;
    tone?: 'success';
}

export class CheckpointTreeDataProvider implements vscode.TreeDataProvider<CheckpointTreeNode> {
    private readonly changeEmitter = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.changeEmitter.event;

    constructor(
        private readonly store: ShadowGitCheckpointStore | undefined,
        private readonly isEnabled: () => boolean
    ) {}

    refresh(): void {
        this.changeEmitter.fire();
    }

    getTreeItem(element: CheckpointTreeNode): vscode.TreeItem {
        if (element.kind === 'message') {
            const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
            item.description = element.description;
            item.command = element.command;
            item.iconPath = new vscode.ThemeIcon(
                element.command ? 'gear' : element.tone === 'success' ? 'pass-filled' : 'info',
                new vscode.ThemeColor(
                    element.command ? 'charts.yellow' : element.tone === 'success' ? 'charts.green' : 'charts.blue'
                )
            );
            return item;
        }
        if (element.kind === 'checkpoint') {
            const item = new vscode.TreeItem(element.record.label, vscode.TreeItemCollapsibleState.Collapsed);
            item.id = `checkpoint:${element.record.id}`;
            item.description = `${formatCapturedAt(element.record.capturedAt)} · ${uiTextFormat(
                element.record.fileCount === 1 ? 'fileCountOne' : 'fileCountMany',
                { count: element.record.fileCount }
            )}`;
            item.tooltip = [
                element.record.label,
                uiTextFormat('capturedAt', { time: element.record.capturedAt }),
                uiText('checkpointScope'),
                uiTextFormat('checkpointIntegrity', { integrity: element.record.integrity })
            ].join('\n');
            item.iconPath = new vscode.ThemeIcon('bookmark', new vscode.ThemeColor('charts.purple'));
            item.contextValue = 'workspaceCheckpoint';
            return item;
        }

        const statusLabel = checkpointStatusLabel(element.change.status);
        const item = new vscode.TreeItem(
            `${element.change.path} [${statusLabel}]`,
            vscode.TreeItemCollapsibleState.None
        );
        item.id = `checkpoint-file:${element.checkpointId}:${element.change.path}`;
        item.description = formatStats(element.change);
        item.tooltip = `${uiText('compareCheckpointCurrent')}\n${element.change.path}`;
        item.iconPath = checkpointChangeIcon(element.change);
        item.contextValue = 'workspaceCheckpointFile';
        item.command = {
            command: 'secondGlance.openCheckpointDiff',
            title: uiText('compareCheckpointFile'),
            arguments: [element]
        };
        return item;
    }

    async getChildren(element?: CheckpointTreeNode): Promise<CheckpointTreeNode[]> {
        if (!this.isEnabled()) {
            return [{
                kind: 'message',
                label: uiText('checkpointsDisabled'),
                description: uiText('enableInSettings'),
                command: { command: 'secondGlance.enableCheckpoints', title: uiText('enableCheckpoints') }
            }];
        }
        if (!this.store) {
            return [{ kind: 'message', label: uiText('openOneWorkspaceForCheckpoints') }];
        }
        if (!element) {
            const records = await this.store.list();
            if (records.length === 0) {
                return [{
                    kind: 'message',
                    label: uiText('noCheckpointsYet'),
                    description: uiText('createFromTitleBar')
                }];
            }
            return records.map(record => ({ kind: 'checkpoint', record }));
        }
        if (element.kind !== 'checkpoint') {
            return [];
        }

        const changes = await this.store.compareToCurrent(element.record.id);
        if (changes.length === 0) {
            return [{
                kind: 'message',
                label: uiText('matchesCurrentWorkspace'),
                tone: 'success'
            }];
        }
        return changes.map(change => ({
            kind: 'file',
            checkpointId: element.record.id,
            change
        }));
    }
}

function formatCapturedAt(value: string): string {
    return new Date(value).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function formatStats(change: CheckpointFileChange): string {
    if (change.binary) {
        return uiText('binary');
    }
    const added = change.addedLines ?? 0;
    const deleted = change.deletedLines ?? 0;
    const parts: string[] = [];
    if (added > 0) {
        parts.push(`+${added}`);
    }
    if (deleted > 0) {
        parts.push(`-${deleted}`);
    }
    return parts.join(' ');
}

function checkpointStatusLabel(status: CheckpointFileChange['status']): string {
    switch (status) {
        case 'added': return uiText('checkpointStatusAdded');
        case 'deleted': return uiText('checkpointStatusDeleted');
        default: return uiText('checkpointStatusModified');
    }
}

function checkpointChangeIcon(change: CheckpointFileChange): vscode.ThemeIcon {
    if (change.binary) {
        return new vscode.ThemeIcon('file-binary', new vscode.ThemeColor('charts.orange'));
    }
    if (change.status === 'added') {
        return new vscode.ThemeIcon('diff-added', new vscode.ThemeColor('charts.green'));
    }
    if (change.status === 'deleted') {
        return new vscode.ThemeIcon('diff-removed', new vscode.ThemeColor('charts.red'));
    }
    return new vscode.ThemeIcon('diff-modified', new vscode.ThemeColor('charts.orange'));
}
