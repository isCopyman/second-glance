import { mkdir, readFile, writeFile } from 'fs/promises';
import * as path from 'path';

/**
 * The `second-glance` command runs on VS Code's own runtime, as VS Code's `code` command
 * does, so it needs no separate Node.js. Each activation points the launchers at the running
 * version, which moves on every extension update.
 */
export function launcherScripts(runtime: string, cliScript: string, workspaceStorage: string): Map<string, string> {
    const posix = (value: string) => value.replace(/\\/g, '/').replace(/'/g, `'\\''`);
    const scripts = new Map([
        ['second-glance.cmd', [
            '@echo off',
            'setlocal',
            'set "ELECTRON_RUN_AS_NODE=1"',
            `set "SECOND_GLANCE_WORKSPACE_STORAGE=${workspaceStorage}"`,
            `"${runtime}" "${cliScript}" %*`,
            ''
        ].join('\r\n')],
        ['second-glance', [
            '#!/bin/sh',
            `ELECTRON_RUN_AS_NODE=1 SECOND_GLANCE_WORKSPACE_STORAGE='${posix(workspaceStorage)}' ` +
                `exec '${posix(runtime)}' '${posix(cliScript)}' "$@"`,
            ''
        ].join('\n')]
    ]);
    scripts.set('difftracker', scripts.get('second-glance')!);
    scripts.set('difftracker.cmd', scripts.get('second-glance.cmd')!);
    return scripts;
}

export async function installCliLaunchers(
    directory: string,
    runtime: string,
    cliScript: string,
    workspaceStorage: string
): Promise<void> {
    await mkdir(directory, { recursive: true });
    for (const [name, content] of launcherScripts(runtime, cliScript, workspaceStorage)) {
        const file = path.join(directory, name);
        const existing = await readFile(file, 'utf8').catch(() => undefined);
        if (existing !== content) {
            await writeFile(file, content, { encoding: 'utf8', mode: 0o755 });
        }
    }
}
