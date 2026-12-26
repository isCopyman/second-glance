import { mkdir, readdir, readFile, rm, writeFile } from 'fs/promises';
import * as path from 'path';

/**
 * Windows that track nested folders (one opened on a parent, another on a child) keep separate
 * baselines, so they cannot corrupt each other, but the same edit is reviewed twice and a Reject
 * in one window appears as a new change in the other. Each recording window leaves a small
 * heartbeat file in shared global storage so the others can point this out.
 */
export interface TrackedRootsEntry {
    pid: number;
    roots: string[];
    heartbeat: number;
}

export const OVERLAP_HEARTBEAT_MS = 60_000;
const STALE_AFTER_MS = 3 * OVERLAP_HEARTBEAT_MS;

function canonicalRoot(root: string, caseInsensitive: boolean): string {
    const normalized = path.resolve(root).replace(/\\/g, '/').replace(/\/+$/, '');
    return caseInsensitive ? normalized.toLocaleLowerCase() : normalized;
}

export function rootsOverlap(a: string, b: string, caseInsensitive = process.platform === 'win32'): boolean {
    const left = canonicalRoot(a, caseInsensitive);
    const right = canonicalRoot(b, caseInsensitive);
    return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/** Roots of other live windows that contain, or are contained in, one of `ownRoots`. */
export function findOverlappingRoots(
    ownRoots: readonly string[],
    ownPid: number,
    entries: readonly TrackedRootsEntry[],
    now: number,
    caseInsensitive = process.platform === 'win32'
): string[] {
    const overlapping = new Set<string>();
    for (const entry of entries) {
        if (entry.pid === ownPid || now - entry.heartbeat > STALE_AFTER_MS) {
            continue;
        }
        for (const root of entry.roots) {
            if (ownRoots.some(own => rootsOverlap(own, root, caseInsensitive))) {
                overlapping.add(root);
            }
        }
    }
    return [...overlapping];
}

export class TrackedRootsRegistry {
    private readonly ownFile: string;

    constructor(
        private readonly directory: string,
        private readonly pid = process.pid,
        private readonly now: () => number = Date.now
    ) {
        this.ownFile = path.join(directory, `${pid}.json`);
    }

    /** Records this window's roots and returns the overlapping roots of other live windows. */
    async heartbeat(roots: readonly string[]): Promise<string[]> {
        await mkdir(this.directory, { recursive: true });
        const entry: TrackedRootsEntry = { pid: this.pid, roots: [...roots], heartbeat: this.now() };
        await writeFile(this.ownFile, JSON.stringify(entry), 'utf8');
        return findOverlappingRoots(roots, this.pid, await this.readEntries(), this.now());
    }

    async withdraw(): Promise<void> {
        await rm(this.ownFile, { force: true });
    }

    private async readEntries(): Promise<TrackedRootsEntry[]> {
        const entries: TrackedRootsEntry[] = [];
        for (const name of await readdir(this.directory)) {
            if (!name.endsWith('.json') || name === path.basename(this.ownFile)) {
                continue;
            }
            const file = path.join(this.directory, name);
            try {
                const entry = JSON.parse(await readFile(file, 'utf8')) as TrackedRootsEntry;
                if (this.now() - entry.heartbeat > STALE_AFTER_MS) {
                    // A window that closed without withdrawing, for example after a crash.
                    await rm(file, { force: true });
                    continue;
                }
                entries.push(entry);
            } catch {
                // Another window may be mid-write; its next heartbeat will be readable.
            }
        }
        return entries;
    }
}
