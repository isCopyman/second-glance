import * as path from 'path';

export function getFileIdentityKey(filePath: string): string {
    const normalized = path.normalize(filePath);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export function getFileIdentityKeys(filePaths: Iterable<string>): Set<string> {
    const keys = new Set<string>();
    for (const filePath of filePaths) {
        keys.add(getFileIdentityKey(filePath));
    }
    return keys;
}
