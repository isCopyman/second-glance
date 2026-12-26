import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { SESSION_STATE_FILES, REVIEW_SCOPE_FILE, ReviewScope, readJson, isStringList } from '../packages/core/dist/pendingStore';
export { REVIEW_SCOPE_FILE, ReviewScope, StoredBaseline, PendingFile, computePending, readStoredBaseline, readCurrent } from '../packages/core/dist/pendingStore';

export const EXTENSION_STORAGE_NAME = 'highbro.second-glance';

export interface ReviewStore {
    policies?: ReviewScope['policies'];
    directory: string;
    roots: string[];
    /** Undefined until the extension has written its scope. */
    excluded?: string[];
}

export function defaultWorkspaceStorage(): string {
    const home = os.homedir();
    const userData = process.platform === 'win32'
        ? path.join(process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Code')
        : process.platform === 'darwin'
            ? path.join(home, 'Library', 'Application Support', 'Code')
            : path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'Code');
    return path.join(userData, 'User', 'workspaceStorage');
}

function readScope(directory: string): ReviewScope | undefined {
    const scope = readJson(path.join(directory, REVIEW_SCOPE_FILE)) as Partial<ReviewScope> | undefined;
    return scope?.version === 1 && isStringList(scope.roots) && isStringList(scope.excluded)
        ? scope as ReviewScope
        : undefined;
}

/** A window opened on a single folder records it in VS Code's own workspace.json. */
function rootsFromWorkspaceJson(file: string): string[] {
    const folder = (readJson(file) as { folder?: unknown } | undefined)?.folder;
    if (typeof folder !== 'string' || !folder.startsWith('file:')) {
        return [];
    }
    try {
        return [fileURLToPath(folder)];
    } catch {
        return [];
    }
}

export function listReviewStores(workspaceStorage: string): ReviewStore[] {
    let entries: string[];
    try {
        entries = fs.readdirSync(workspaceStorage);
    } catch {
        return [];
    }
    const stores: ReviewStore[] = [];
    for (const entry of entries) {
        const directory = path.join(workspaceStorage, entry, EXTENSION_STORAGE_NAME);
        if (!SESSION_STATE_FILES.some(name => fs.existsSync(path.join(directory, name)))) {
            continue;
        }
        const scope = readScope(directory);
        const roots = scope?.roots ?? rootsFromWorkspaceJson(path.join(workspaceStorage, entry, 'workspace.json'));
        if (roots.length > 0) {
            stores.push({ directory, roots, excluded: scope?.excluded, policies: scope?.policies });
        }
    }
    return stores;
}

export function isWithin(root: string, target: string): boolean {
    const relative = path.relative(root, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function lastPersisted(store: ReviewStore): number {
    try {
        return fs.statSync(path.join(store.directory, SESSION_STATE_FILES[0])).mtimeMs;
    } catch {
        return 0;
    }
}

/** The store of the innermost root containing `target`; the latest one if windows share it. */
export function selectReviewStore(
    stores: readonly ReviewStore[],
    target: string
): { store: ReviewStore; root: string } | undefined {
    const candidates = stores.flatMap(store =>
        store.roots.filter(root => isWithin(root, target)).map(root => ({ store, root }))
    );
    candidates.sort((left, right) =>
        right.root.length - left.root.length || lastPersisted(right.store) - lastPersisted(left.store)
    );
    return candidates[0];
}
