import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@vscode/test-cli';

const repositoryRoot = path.dirname(fileURLToPath(import.meta.url));

const host = {
    version: 'stable',
    extensionDevelopmentPath: repositoryRoot,
    // Never the user's own comments in ~/.second-glance.
    env: {
        SECOND_GLANCE_COMMENTS: path.join(repositoryRoot, '.vscode-test', 'comments'),
        SECOND_GLANCE_SCOPE: path.join(repositoryRoot, '.vscode-test', 'scope-' + process.pid)
    },
    workspaceFolder: path.join(repositoryRoot, 'test', 'fixtures', 'workspace'),
    launchArgs: [
        '--disable-extensions',
        '--disable-workspace-trust',
        '--enable-proposed-api=highbro.second-glance'
    ]
};

export default defineConfig([
    {
        ...host,
        label: 'integration',
        files: 'test/integration/**/*.test.mjs',
        mocha: { ui: 'bdd', timeout: 30_000, color: true }
    },
    {
        // Latency benchmark: run on demand and before releases, not in the per-change suite.
        ...host,
        label: 'latency',
        files: 'test/benchmarks/**/*.bench.mjs',
        mocha: { ui: 'bdd', timeout: 300_000, color: true }
    }
]);
