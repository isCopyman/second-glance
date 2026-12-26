import * as path from 'path';

/**
 * A gitignore-style rule that matches exactly one file or folder of a workspace folder: it is
 * anchored with a leading slash so a same-named path elsewhere stays reviewable.
 */
export function exclusionRuleFor(workspaceRoot: string, target: string, isDirectory: boolean): string | undefined {
    const relative = path.relative(workspaceRoot, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        return undefined;
    }
    const escaped = relative
        .split(path.sep)
        // The leading slash already keeps `!` and `#` literal; only wildcards need escaping.
        .map(segment => segment.replace(/[*?[\]]/g, character => `\\${character}`))
        .join('/');
    return `/${escaped}${isDirectory ? '/' : ''}`;
}

/** Appends `rule` on its own line unless the file already lists it; keeps the file's line ending. */
export function appendGitignoreRule(text: string, rule: string): string {
    const lineEnding = text.includes('\r\n') ? '\r\n' : '\n';
    if (text.split(/\r?\n/).some(line => line.trim() === rule)) {
        return text;
    }
    const separator = text.length === 0 || text.endsWith('\n') ? '' : lineEnding;
    return `${text}${separator}${rule}${lineEnding}`;
}
