import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { getFileIdentityKey, ProjectRule } from '../packages/core';

export function scopeFile(root: string): string {
    const id = createHash('sha256').update(getFileIdentityKey(path.resolve(root))).digest('hex');
    return path.join(process.env.SECOND_GLANCE_SCOPE || path.join(os.homedir(), '.second-glance', 'scope'), id + '.json');
}

export function readRules(root: string): ProjectRule[] {
    const file = scopeFile(root);
    if (!fs.existsSync(file)) return [];
    const { rules } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(rules) || !rules.every(r => r && typeof r.pattern === 'string' &&
        ['ignore','track','only','gitignore'].includes(r.kind) && typeof r.author === 'string' && typeof r.time === 'string')) {
        throw new Error('Invalid project rules in ' + file);
    }
    return rules;
}

export function saveRules(root: string, rules: ProjectRule[]): void {
    const file = scopeFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.' + randomUUID();
    fs.writeFileSync(temp, JSON.stringify({ root, rules }, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
}

export function changeRules(root: string, action: string, patterns: string[], author: string, reason?: string) {
    let rules = readRules(root);
    const values = [...new Set(patterns)];
    if (!values.length || values.some(value => !value.trim() || /^[#!]$|^#|[\r\n]/.test(value))) {
        throw new Error('Supply a .gitignore pattern per argument.');
    }
    if (action === 'remove') {
        if (patterns.length !== 1) throw new Error('remove needs one exact pattern');
        rules = rules.filter(r => (r.kind === 'gitignore' ? 'gitignore' : r.pattern) !== values[0]);
    } else {
        if (action !== 'track' && action !== 'ignore' && action !== 'only' && action !== 'gitignore') {
            throw new Error('Expected ignore, track, only, remove or gitignore');
        }
        if (action === 'gitignore') {
            if (patterns.length !== 1 || !['on', 'off'].includes(values[0])) throw new Error('gitignore needs on or off');
            rules = rules.filter(r => r.kind !== 'gitignore');
        } else if (action === 'only') {
            rules = rules.filter(r => r.kind !== 'only');
        } else {
            rules = rules.filter(r => !['track', 'ignore'].includes(r.kind) || !values.includes(r.pattern));
        }
        const time = new Date().toISOString();
        for (const pattern of values) rules.push({ kind: action, pattern, author, time, reason });
    }
    saveRules(root, rules);
    return rules;
}
