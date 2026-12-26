import * as path from 'path';
export { LocalHistory, type SnapshotFinder } from '../packages/core';

/** `<User>/History` for a Second Glance store at `<User>/workspaceStorage/<id>/<extension id>`. */
export function localHistoryDirectoryFor(storeDirectory: string): string {
    return path.resolve(storeDirectory, '..', '..', '..', 'History');
}
