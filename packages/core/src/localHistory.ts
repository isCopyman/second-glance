import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { activityHash } from './activityJournal';
import { getFileIdentityKey } from './fileIdentity';
import { reviewLines } from './pendingReport';

/**
 * Read-only access to VS Code's own Local History (`<User>/History`), which keeps full snapshots
 * of files saved in VS Code. The activity log stores only changed lines and is replayed backwards
 * from the file on disk, so a change it never saw ends the replay. A Local History snapshot whose
 * text has exactly the hash the log recorded lets the replay continue past that gap; nothing is
 * guessed, and nothing is ever written there.
 */
export type SnapshotFinder = (hash: string) => string[] | undefined;

interface LocalHistoryEntries {
    resource?: string;
    entries?: Array<{ id?: string }>;
}

export class LocalHistory {
    private index: Map<string, string> | undefined;
    private indexedAt = -1;

    constructor(private readonly directory: string) {}

    /** Finds snapshots of `filePath` by the hash of their text, or undefined without any. */
    finderFor(filePath: string): SnapshotFinder | undefined {
        const folder = this.folders().get(getFileIdentityKey(filePath));
        if (!folder) {
            return undefined;
        }
        const byHash = new Map<string, string[]>();
        let loaded = false;
        return hash => {
            if (!loaded) {
                loaded = true;
                for (const name of this.snapshotNames(folder)) {
                    try {
                        const lines = reviewLines(fs.readFileSync(path.join(folder, name), 'utf8'));
                        byHash.set(activityHash(lines), lines);
                    } catch {
                        // A snapshot VS Code is pruning right now.
                    }
                }
            }
            return byHash.get(hash);
        };
    }

    /** History folder per file, rebuilt when VS Code adds a folder. */
    private folders(): Map<string, string> {
        let mtime: number;
        try {
            mtime = fs.statSync(this.directory).mtimeMs;
        } catch {
            return new Map();
        }
        if (this.index && mtime === this.indexedAt) {
            return this.index;
        }
        const index = new Map<string, string>();
        for (const name of fs.readdirSync(this.directory)) {
            const folder = path.join(this.directory, name);
            const resource = this.readEntries(folder)?.resource;
            if (resource?.startsWith('file:')) {
                try {
                    index.set(getFileIdentityKey(fileURLToPath(resource)), folder);
                } catch {
                    // A resource URI from another host.
                }
            }
        }
        this.index = index;
        this.indexedAt = mtime;
        return index;
    }

    private snapshotNames(folder: string): string[] {
        return (this.readEntries(folder)?.entries ?? [])
            .map(entry => entry.id)
            .filter((id): id is string => typeof id === 'string' && path.basename(id) === id);
    }

    private readEntries(folder: string): LocalHistoryEntries | undefined {
        try {
            return JSON.parse(fs.readFileSync(path.join(folder, 'entries.json'), 'utf8')) as LocalHistoryEntries;
        } catch {
            return undefined;
        }
    }
}
