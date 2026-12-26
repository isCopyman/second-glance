import * as vscode from 'vscode';

// The new namespace has registered defaults. Read legacy values only when the
// user has not set the new key at any scope. Writes always target Second Glance.
export function settings(scope?: vscode.ConfigurationScope) {
    const current = vscode.workspace.getConfiguration('secondGlance', scope);
    function inspect<T>(key: string) {
        const value = current.inspect<T>(key);
        if (value?.workspaceFolderValue !== undefined || value?.workspaceValue !== undefined ||
            value?.globalValue !== undefined) return value;
        return vscode.workspace.getConfiguration('diffTracker', scope).inspect<T>(key) ?? value;
    }
    return {
        inspect,
        update: current.update,
        get<T>(key: string, fallback: T): T {
            const value = inspect<T>(key);
            return value?.workspaceFolderValue ?? value?.workspaceValue ?? value?.globalValue ?? current.get<T>(key, fallback);
        }
    };
}

export function onSettingsChanged(listener: (event: vscode.ConfigurationChangeEvent) => void): vscode.Disposable {
    return vscode.workspace.onDidChangeConfiguration(event => listener({
        affectsConfiguration: (key, scope) => event.affectsConfiguration(key, scope) ||
            (key === 'secondGlance' || key.startsWith('secondGlance.')) &&
            event.affectsConfiguration('diffTracker' + key.slice('secondGlance'.length), scope)
    }));
}
