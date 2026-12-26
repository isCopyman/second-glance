import * as vscode from 'vscode';
import type { SessionFiles } from '../packages/core';

export function sessionFiles(root: vscode.Uri): SessionFiles {
    const file = (relative: string) => relative ? vscode.Uri.joinPath(root, ...relative.split('/')) : root;
    const fs = vscode.workspace.fs;
    return {
        readFile: name => fs.readFile(file(name)),
        writeFile: (name, bytes) => fs.writeFile(file(name), bytes),
        createDirectory: name => fs.createDirectory(file(name)),
        rename: (from, to, overwrite) => fs.rename(file(from), file(to), { overwrite }),
        delete: (name, recursive = false) => fs.delete(file(name), { recursive, useTrash: false }),
        stat: name => fs.stat(file(name)),
        readDirectory: async name => (await fs.readDirectory(file(name))).map(([entry, type]) =>
            [entry, type === vscode.FileType.Directory])
    };
}
