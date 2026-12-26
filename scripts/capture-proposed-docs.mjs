import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argvPath = path.join(repositoryRoot, '.vscode-test-ui', 'resources', 'settings', 'argv.json');
const extensionId = 'highbro.second-glance';
let previousContents;

try {
    try {
        previousContents = await readFile(argvPath, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }

    const previous = previousContents ? JSON.parse(previousContents) : {};
    const enabled = new Set(Array.isArray(previous['enable-proposed-api'])
        ? previous['enable-proposed-api']
        : []);
    enabled.add(extensionId);

    await mkdir(path.dirname(argvPath), { recursive: true });
    await writeFile(argvPath, `${JSON.stringify({
        ...previous,
        'enable-proposed-api': [...enabled]
    }, null, 2)}\n`, 'utf8');

    await run(process.execPath, [
        path.join(repositoryRoot, 'node_modules', 'vscode-extension-tester', 'out', 'cli.js'),
        'setup-and-run',
        '--config',
        'extester.proposed-docs.config.json'
    ]);
} finally {
    if (previousContents === undefined) {
        await rm(argvPath, { force: true });
    } else {
        await writeFile(argvPath, previousContents, 'utf8');
    }
}

function run(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: repositoryRoot,
            stdio: 'inherit',
            windowsHide: true
        });
        child.once('error', reject);
        child.once('exit', code => code === 0
            ? resolve()
            : reject(new Error(`Proposed API capture exited with code ${code}`)));
    });
}
