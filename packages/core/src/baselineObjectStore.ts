import { createHash } from 'crypto';
import { posix } from 'path';
import type { SessionFiles } from './sessionFiles';

export type SnapshotHashes = Array<[filePath: string, hash: string]>;

// Object files are small and independent, so they are read and written a batch at a time.
const OBJECT_IO_BATCH = 32;

async function inBatches<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
    for (let start = 0; start < items.length; start += OBJECT_IO_BATCH) {
        await Promise.all(items.slice(start, start + OBJECT_IO_BATCH).map(run));
    }
}

/**
 * Baseline texts stored one file per distinct content and named by its sha256, so a persist
 * writes only the snapshots that changed and the session index stays small. Only the latest
 * baseline is kept: there is no history, and objects that no index references are deleted.
 */
export class BaselineObjectStore {
    // Hashes of the snapshots referenced by the last committed index, keyed by file path.
    private committed = new Map<string, { content: string; hash: string }>();

    private readonly root = 'baseline-objects';

    constructor(private readonly files: SessionFiles) {}

    static hash(content: string): string {
        return createHash('sha256').update(content, 'utf8').digest('hex');
    }

    /**
     * Writes the objects for snapshots that differ from the committed index and returns the
     * references for a new index. Call `commit` once that index is in place.
     */
    async write(snapshots: ReadonlyArray<[string, string]>): Promise<{
        files: SnapshotHashes;
        commit: () => void;
    }> {
        const next = new Map<string, { content: string; hash: string }>();
        const toWrite = new Map<string, string>();
        for (const [filePath, content] of snapshots) {
            const known = this.committed.get(filePath);
            if (known && known.content === content) {
                next.set(filePath, known);
                continue;
            }
            const hash = BaselineObjectStore.hash(content);
            next.set(filePath, { content, hash });
            toWrite.set(hash, content);
        }
        await inBatches([...toWrite], ([hash, content]) => this.writeObject(hash, content));
        return {
            files: [...next].map(([filePath, { hash }]) => [filePath, hash]),
            commit: () => {
                this.committed = next;
            }
        };
    }

    /** Reads and verifies the referenced objects; unreadable ones are reported by path. */
    async read(files: SnapshotHashes): Promise<{ snapshots: Array<[string, string]>; unreadable: string[] }> {
        const snapshots: Array<[string, string]> = [];
        const unreadable: string[] = [];
        const committed = new Map<string, { content: string; hash: string }>();
        const contentByHash = new Map<string, string | undefined>();
        await inBatches([...new Set(files.map(([, hash]) => hash))], async hash => {
            contentByHash.set(hash, await this.readObject(hash));
        });
        for (const [filePath, hash] of files) {
            const content = contentByHash.get(hash);
            if (content === undefined) {
                unreadable.push(filePath);
                continue;
            }
            snapshots.push([filePath, content]);
            committed.set(filePath, { content, hash });
        }
        this.committed = committed;
        return { snapshots, unreadable };
    }

    /** Deletes every object that none of the given indexes references. */
    async collectGarbage(referenced: ReadonlySet<string>): Promise<void> {
        for (const [prefix, isDirectory] of await this.readDirectory(this.root)) {
            if (!isDirectory) {
                continue;
            }
            const directory = posix.join(this.root, prefix);
            for (const [name] of await this.readDirectory(directory)) {
                if (!referenced.has(prefix + name)) {
                    await this.files.delete(posix.join(directory, name));
                }
            }
        }
    }

    async delete(hashes: readonly string[]): Promise<void> {
        await inBatches([...new Set(hashes)], async hash => {
            try {
                await this.files.delete(this.objectUri(hash));
            } catch {
                // Already gone, for example removed by the session sweep.
            }
        });
    }

    async clear(): Promise<void> {
        this.committed.clear();
        try {
            await this.files.delete(this.root, true);
        } catch {
            // Nothing stored yet.
        }
    }

    private objectUri(hash: string): string {
        return posix.join(this.root, hash.slice(0, 2), hash.slice(2));
    }

    private async writeObject(hash: string, content: string): Promise<void> {
        const target = this.objectUri(hash);
        if (await this.exists(target)) {
            return;
        }
        const temporary = posix.join(this.root, hash.slice(0, 2), `${hash.slice(2)}.tmp`);
        await this.files.createDirectory(posix.join(this.root, hash.slice(0, 2)));
        await this.files.writeFile(temporary, new TextEncoder().encode(content));
        try {
            await this.files.rename(temporary, target, false);
        } catch (error) {
            // Same name means same content: an object that appeared meanwhile is just as good.
            if (!await this.exists(target)) {
                throw error;
            }
            await this.files.delete(temporary);
        }
    }

    private async readObject(hash: string): Promise<string | undefined> {
        try {
            const content = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await this.files.readFile(this.objectUri(hash)));
            return BaselineObjectStore.hash(content) === hash ? content : undefined;
        } catch {
            return undefined;
        }
    }

    private async exists(uri: string): Promise<boolean> {
        try {
            await this.files.stat(uri);
            return true;
        } catch {
            return false;
        }
    }

    private async readDirectory(uri: string): Promise<[string, boolean][]> {
        try {
            return await this.files.readDirectory(uri);
        } catch {
            return [];
        }
    }
}
