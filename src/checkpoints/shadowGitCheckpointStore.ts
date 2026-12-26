import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';
import {
    CHECKPOINT_CAPTURE_POLICY,
    CheckpointFileChange,
    CheckpointRecord
} from './checkpointTypes';

const execFileAsync = promisify(execFile);
const INDEX_VERSION = 1;
const HEAD_REF = 'refs/difftrackerplus/checkpoints/head';

interface PersistedCheckpointIndex {
    version: number;
    workspaceRoot: string;
    checkpoints: CheckpointRecord[];
}

export class ShadowGitCheckpointStore {
    private readonly repositoryPath: string;
    private readonly indexPath: string;
    private records: CheckpointRecord[] | undefined;
    private captureTail: Promise<void> = Promise.resolve();

    constructor(
        private readonly storageRoot: string,
        private readonly workspaceRoot: string
    ) {
        this.repositoryPath = path.join(storageRoot, 'objects.git');
        this.indexPath = path.join(storageRoot, 'checkpoints.json');
    }

    static workspaceStorageId(workspaceRoot: string): string {
        const canonical = path.resolve(workspaceRoot).replace(/\\/g, '/').toLocaleLowerCase();
        return createHash('sha256').update(canonical).digest('hex').slice(0, 24);
    }

    async isGitAvailable(): Promise<boolean> {
        try {
            await execFileAsync('git', ['--version'], { windowsHide: true });
            return true;
        } catch {
            return false;
        }
    }

    async list(): Promise<CheckpointRecord[]> {
        this.records = undefined;
        await this.loadRecords();
        return [...this.records!];
    }

    capture(label: string): Promise<CheckpointRecord> {
        const operation = this.captureTail.then(() => this.captureExclusive(label));
        this.captureTail = operation.then(() => undefined, () => undefined);
        return operation;
    }

    private async captureExclusive(label: string): Promise<CheckpointRecord> {
        await this.ensureRepository();
        // Re-read the index before every capture so another VS Code window cannot
        // leave this store working from a stale cached head.
        this.records = undefined;
        await this.loadRecords();

        const { tree, fileCount } = await this.captureStableCurrentTree();
        const parent = this.records![0]?.commit;
        const id = randomUUID();
        const capturedAt = new Date().toISOString();
        const commitArgs = ['commit-tree', tree, '-m', label || 'Manual checkpoint'];
        if (parent) {
            commitArgs.push('-p', parent);
        }
        const commit = (await this.runGit(commitArgs, {
            GIT_AUTHOR_NAME: 'Second Glance',
            GIT_AUTHOR_EMAIL: 'checkpoint@example.invalid',
            GIT_AUTHOR_DATE: capturedAt,
            GIT_COMMITTER_NAME: 'Second Glance',
            GIT_COMMITTER_EMAIL: 'checkpoint@example.invalid',
            GIT_COMMITTER_DATE: capturedAt
        })).trim();
        const verifiedTree = (await this.runGit(['rev-parse', `${commit}^{tree}`])).trim();
        if (verifiedTree !== tree) {
            throw new Error('Shadow Git returned a checkpoint with an unexpected tree.');
        }
        const expectedHead = parent ?? '0000000000000000000000000000000000000000';
        try {
            await this.runGit(['update-ref', HEAD_REF, commit, expectedHead]);
        } catch {
            throw new Error('Another checkpoint writer advanced this workspace. Refresh checkpoints and retry.');
        }

        const record: CheckpointRecord = {
            id,
            label: label || 'Manual checkpoint',
            capturedAt,
            workspaceRoot: this.workspaceRoot,
            commit,
            tree,
            fileCount,
            integrity: 'verified',
            capturePolicy: CHECKPOINT_CAPTURE_POLICY
        };
        this.records = [record, ...this.records!];
        await this.persistRecords();
        return record;
    }

    async compareToCurrent(checkpointId: string): Promise<CheckpointFileChange[]> {
        const record = await this.getRecord(checkpointId);
        await this.ensureRepository();
        const { tree: currentTree } = await this.captureCurrentTree();
        const [statusOutput, numstatOutput] = await Promise.all([
            this.runGitBuffer(['diff', '--no-renames', '--name-status', '-z', record.tree, currentTree]),
            this.runGitBuffer(['diff', '--no-renames', '--numstat', '-z', record.tree, currentTree])
        ]);
        const lineStats = parseNumstat(numstatOutput);
        return parseNameStatus(statusOutput).map(change => ({
            ...change,
            ...lineStats.get(change.path)
        }));
    }

    async readCheckpointFile(checkpointId: string, relativePath: string): Promise<Buffer> {
        const record = await this.getRecord(checkpointId);
        validateRelativePath(relativePath);
        return this.runGitBuffer(['show', `${record.commit}:${toGitPath(relativePath)}`]);
    }

    private async getRecord(checkpointId: string): Promise<CheckpointRecord> {
        await this.loadRecords();
        const record = this.records!.find(candidate => candidate.id === checkpointId);
        if (!record) {
            throw new Error(`Checkpoint ${checkpointId} is not available.`);
        }
        return record;
    }

    private async ensureRepository(): Promise<void> {
        await mkdir(this.storageRoot, { recursive: true });
        try {
            await readFile(path.join(this.repositoryPath, 'HEAD'));
        } catch {
            await execFileAsync('git', ['init', '--bare', this.repositoryPath], {
                windowsHide: true,
                maxBuffer: 16 * 1024 * 1024
            });
        }
    }

    private async captureCurrentTree(): Promise<{ tree: string; fileCount: number }> {
        const temporaryIndex = path.join(this.storageRoot, `index-${randomUUID()}`);
        try {
            await this.runGit(['read-tree', '--empty'], {}, temporaryIndex);
            await this.runGit(['add', '-A', '--', '.'], {}, temporaryIndex);
            const tree = (await this.runGit(['write-tree'], {}, temporaryIndex)).trim();
            const files = await this.runGitBuffer(['ls-tree', '-r', '--name-only', '-z', tree]);
            const fileCount = files.length === 0 ? 0 : files.toString('utf8').split('\0').length - 1;
            return { tree, fileCount };
        } finally {
            await rm(temporaryIndex, { force: true });
        }
    }

    private async captureStableCurrentTree(): Promise<{ tree: string; fileCount: number }> {
        const first = await this.captureCurrentTree();
        const second = await this.captureCurrentTree();
        if (first.tree === second.tree) {
            return second;
        }
        const third = await this.captureCurrentTree();
        if (second.tree === third.tree) {
            return third;
        }
        throw new Error('Workspace files kept changing during checkpoint capture. Wait for active tools to finish and retry.');
    }

    private async loadRecords(): Promise<void> {
        if (this.records) {
            return;
        }

        const persisted = await this.readPersistedRecords();
        const head = await this.readCheckpointHead();
        if (!head) {
            this.records = persisted ?? [];
            return;
        }

        if (persisted?.[0]?.commit === head) {
            this.records = persisted;
            return;
        }

        this.records = await this.reconstructRecords(head, persisted ?? []);
        await this.persistRecords();
    }

    private async persistRecords(): Promise<void> {
        const temporaryPath = `${this.indexPath}.${randomUUID()}.tmp`;
        const previousPath = `${this.indexPath}.previous`;
        const payload: PersistedCheckpointIndex = {
            version: INDEX_VERSION,
            workspaceRoot: this.workspaceRoot,
            checkpoints: this.records!
        };
        try {
            await writeFile(temporaryPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
            const verified = this.parsePersistedIndex(await readFile(temporaryPath, 'utf8'));
            if (!verified || verified.length !== this.records!.length) {
                throw new Error('Temporary checkpoint metadata failed validation.');
            }
            await rm(previousPath, { force: true });
            try {
                await rename(this.indexPath, previousPath);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                    throw error;
                }
            }
            await rename(temporaryPath, this.indexPath);
        } finally {
            await rm(temporaryPath, { force: true });
        }
    }

    private async readPersistedRecords(): Promise<CheckpointRecord[] | undefined> {
        for (const candidate of [this.indexPath, `${this.indexPath}.previous`]) {
            try {
                const records = this.parsePersistedIndex(await readFile(candidate, 'utf8'));
                if (records) {
                    return records;
                }
            } catch {
                // The Git ref and commit chain are the recoverable source of truth.
            }
        }
        return undefined;
    }

    private parsePersistedIndex(text: string): CheckpointRecord[] | undefined {
        const parsed = JSON.parse(text) as PersistedCheckpointIndex;
        if (
            parsed.version !== INDEX_VERSION ||
            typeof parsed.workspaceRoot !== 'string' ||
            path.resolve(parsed.workspaceRoot) !== path.resolve(this.workspaceRoot) ||
            !Array.isArray(parsed.checkpoints) ||
            !parsed.checkpoints.every(isCheckpointRecord)
        ) {
            return undefined;
        }
        return parsed.checkpoints;
    }

    private async readCheckpointHead(): Promise<string | undefined> {
        try {
            await readFile(path.join(this.repositoryPath, 'HEAD'));
            return (await this.runGit(['rev-parse', '--verify', HEAD_REF])).trim() || undefined;
        } catch {
            return undefined;
        }
    }

    private async reconstructRecords(
        head: string,
        persisted: CheckpointRecord[]
    ): Promise<CheckpointRecord[]> {
        const knownByCommit = new Map(persisted.map(record => [record.commit, record]));
        const commits = (await this.runGit(['rev-list', head])).split(/\r?\n/).filter(Boolean);
        const records: CheckpointRecord[] = [];
        for (const commit of commits) {
            const metadata = await this.runGit(['show', '-s', '--format=%T%x00%cI%x00%B', commit]);
            const [tree, capturedAt, ...messageParts] = metadata.split('\0');
            const label = messageParts.join('\0').trim() || 'Manual checkpoint';
            const files = await this.runGitBuffer(['ls-tree', '-r', '--name-only', '-z', tree]);
            const fileCount = files.length === 0 ? 0 : splitNull(files).length;
            const known = knownByCommit.get(commit);
            records.push(known?.tree === tree
                ? { ...known, workspaceRoot: this.workspaceRoot, fileCount }
                : {
                    id: `recovered-${commit}`,
                    label,
                    capturedAt: capturedAt.trim(),
                    workspaceRoot: this.workspaceRoot,
                    commit,
                    tree,
                    fileCount,
                    integrity: 'verified',
                    capturePolicy: CHECKPOINT_CAPTURE_POLICY
                });
        }
        return records;
    }

    private async runGit(
        args: string[],
        extraEnvironment: NodeJS.ProcessEnv = {},
        indexFile?: string
    ): Promise<string> {
        const result = await execFileAsync('git', this.gitArgs(args), {
            cwd: this.workspaceRoot,
            env: this.gitEnvironment(extraEnvironment, indexFile),
            windowsHide: true,
            maxBuffer: 64 * 1024 * 1024,
            encoding: 'utf8'
        });
        return result.stdout;
    }

    private async runGitBuffer(args: string[]): Promise<Buffer> {
        const result = await execFileAsync('git', this.gitArgs(args), {
            cwd: this.workspaceRoot,
            env: this.gitEnvironment(),
            windowsHide: true,
            maxBuffer: 128 * 1024 * 1024,
            encoding: 'buffer'
        });
        return result.stdout as Buffer;
    }

    private gitArgs(args: string[]): string[] {
        return [`--git-dir=${this.repositoryPath}`, `--work-tree=${this.workspaceRoot}`, ...args];
    }

    private gitEnvironment(extra: NodeJS.ProcessEnv = {}, indexFile?: string): NodeJS.ProcessEnv {
        return {
            ...process.env,
            ...extra,
            ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {})
        };
    }
}

function parseNameStatus(output: Buffer): Array<Pick<CheckpointFileChange, 'path' | 'status' | 'binary'>> {
    const tokens = splitNull(output);
    const changes: Array<Pick<CheckpointFileChange, 'path' | 'status' | 'binary'>> = [];
    for (let index = 0; index + 1 < tokens.length; index += 2) {
        const statusCode = tokens[index][0];
        const relativePath = tokens[index + 1];
        const status = statusCode === 'A' ? 'added' : statusCode === 'D' ? 'deleted' : 'modified';
        changes.push({ path: relativePath, status, binary: false });
    }
    return changes;
}

function parseNumstat(output: Buffer): Map<string, Pick<CheckpointFileChange, 'addedLines' | 'deletedLines' | 'binary'>> {
    const tokens = splitNull(output);
    const result = new Map<string, Pick<CheckpointFileChange, 'addedLines' | 'deletedLines' | 'binary'>>();
    for (const token of tokens) {
        const firstTab = token.indexOf('\t');
        const secondTab = token.indexOf('\t', firstTab + 1);
        if (firstTab < 0 || secondTab < 0) {
            continue;
        }
        const added = token.slice(0, firstTab);
        const deleted = token.slice(firstTab + 1, secondTab);
        const relativePath = token.slice(secondTab + 1);
        const binary = added === '-' || deleted === '-';
        result.set(relativePath, {
            addedLines: binary ? undefined : Number.parseInt(added, 10),
            deletedLines: binary ? undefined : Number.parseInt(deleted, 10),
            binary
        });
    }
    return result;
}

function splitNull(output: Buffer): string[] {
    const text = output.toString('utf8');
    return text.length === 0 ? [] : text.split('\0').filter(Boolean);
}

function validateRelativePath(relativePath: string): void {
    const normalized = toGitPath(relativePath);
    if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
        throw new Error('Checkpoint paths must stay inside the captured workspace.');
    }
}

function toGitPath(relativePath: string): string {
    return relativePath.replace(/\\/g, '/');
}

function isCheckpointRecord(value: unknown): value is CheckpointRecord {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const record = value as Partial<CheckpointRecord>;
    return typeof record.id === 'string' &&
        typeof record.label === 'string' &&
        typeof record.capturedAt === 'string' &&
        typeof record.workspaceRoot === 'string' &&
        typeof record.commit === 'string' && /^[0-9a-f]{40}$/i.test(record.commit) &&
        typeof record.tree === 'string' && /^[0-9a-f]{40}$/i.test(record.tree) &&
        Number.isInteger(record.fileCount) && (record.fileCount ?? -1) >= 0 &&
        record.integrity === 'verified' &&
        record.capturePolicy?.id === CHECKPOINT_CAPTURE_POLICY.id;
}
