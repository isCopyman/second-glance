import { settings } from './settings';
import { readRules } from './projectScope';
import * as vscode from 'vscode';
import type { WorkspaceHost, Observation } from '../packages/core';

export class EditorWorkspace implements WorkspaceHost {
    projectRules(root: vscode.WorkspaceFolder) { return readRules(root.uri.fsPath); }
    get roots() { return vscode.workspace.workspaceFolders; }
    rootFor(file: vscode.Uri) { return vscode.workspace.getWorkspaceFolder(file); }
    file(path: string) { return vscode.Uri.file(path); }
    pattern(root: vscode.WorkspaceFolder, glob: string) { return new vscode.RelativePattern(root, glob); }
    list(include: vscode.RelativePattern, exclude?: vscode.RelativePattern | null) {
        return vscode.workspace.findFiles(include, exclude);
    }
    stat(file: vscode.Uri) { return vscode.workspace.fs.stat(file); }
    read(file: vscode.Uri) { return vscode.workspace.fs.readFile(file); }

    watch(root: vscode.WorkspaceFolder, emit: (event: Observation) => void) {
        const watcher = vscode.workspace.createFileSystemWatcher(this.pattern(root, '**/*'));
        watcher.onDidChange(uri => emit({ kind: 'change', uri }));
        watcher.onDidCreate(uri => emit({ kind: 'create', uri }));
        watcher.onDidDelete(uri => emit({ kind: 'delete', uri }));
        return watcher;
    }

    setting<T>(name: string, fallback: T, root?: vscode.WorkspaceFolder): T {
        return settings(root?.uri).get<T>(name, fallback);
    }

    explicitBoolean(root: vscode.WorkspaceFolder, name: string): boolean | undefined {
        const values = settings(root.uri).inspect<boolean>(name);
        return values?.workspaceFolderValue ?? values?.workspaceValue ?? values?.globalValue;
    }

    exclusions(root: vscode.WorkspaceFolder, name: string): Record<string, unknown> {
        return vscode.workspace.getConfiguration(undefined, root.uri).get<Record<string, unknown>>(name, {});
    }
}
