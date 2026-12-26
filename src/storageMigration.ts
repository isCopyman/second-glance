import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Uri } from 'vscode';

export const LEGACY_IDS = ['highbro.difftrackerplus', 'virtushda.diff-tracker'];

async function entries(directory: string): Promise<string[] | undefined> {
    try {
        return await fs.readdir(directory);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
}

// New stages identify the copying process. Version 0.21 used just mkdtemp's six
// characters, so only reclaim those when their contents match the old store.
async function cleanStages(target: string, sources: string[]): Promise<void> {
    const parent = path.dirname(target);
    const prefix = path.basename(target) + '.staging-';
    for (const item of await fs.readdir(parent, { withFileTypes: true })) {
        if (!item.isDirectory() || !item.name.startsWith(prefix)) continue;
        const match = /^(?:(\d+)-)?[A-Za-z0-9]{6}$/.exec(item.name.slice(prefix.length));
        if (!match) continue;
        const stage = path.join(parent, item.name);
        if (match[1]) {
            try { process.kill(Number(match[1]), 0); continue; }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') continue; }
        } else {
            const originals = new Set((await Promise.all(sources.map(entries))).flat());
            if ((await entries(stage))?.some(name => name !== '.migrated' && !originals.has(name))) continue;
        }
        await fs.rm(stage, { recursive: true, force: true });
    }
}

async function migrateDirectory(target: string, sources: string[]): Promise<boolean> {
    const migrated = await publishDirectory(target, sources);
    if (migrated || (await entries(target))?.includes('.migrated')) {
        await cleanStages(target, sources).catch(error => console.warn('Could not clean migration remnants', error));
    }
    return migrated;
}

// Publish only a complete directory. After an interrupted copy the original is still
// authoritative, and a subsequent activation starts a fresh copy beside the destination.
async function publishDirectory(target: string, sources: string[]): Promise<boolean> {
    const current = await entries(target);
    if (current?.length) return false;
    for (const source of sources) {
        if (!(await entries(source))?.length) continue;
        await fs.mkdir(path.dirname(target), { recursive: true });
        const stage = await fs.mkdtemp(target + '.staging-' + process.pid + '-');
        try {
            await fs.cp(source, stage, { recursive: true });
            // Even if the last comment is later deleted, never import it again.
            await fs.writeFile(path.join(stage, '.migrated'), path.basename(source));
            try {
                // Windows cannot rename a directory onto an empty directory.
                if (current) await fs.rmdir(target);
                await fs.rename(stage, target);
                return true;
            } catch (error) {
                // Another window can publish the shared global storage first.
                if ((await entries(target))?.includes('.migrated')) return false;
                throw error;
            }
        } finally {
            await fs.rm(stage, { recursive: true, force: true });
        }
    }
    return false;
}

export async function migrateLegacyStorage(storageUris: Array<Uri | undefined>): Promise<Uri[]> {
    const migrated: Uri[] = [];
    for (const target of storageUris) {
        if (!target || LEGACY_IDS.includes(path.basename(target.fsPath))) continue;
        const sources = LEGACY_IDS.map(id => path.join(path.dirname(target.fsPath), id));
        if (await migrateDirectory(target.fsPath, sources)) migrated.push(target);
    }
    return migrated;
}

export function migrateComments(home: string): Promise<boolean> {
    return migrateDirectory(path.join(home, '.second-glance', 'comments'), [path.join(home, '.difftracker', 'comments')]);
}
