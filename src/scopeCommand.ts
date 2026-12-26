import * as path from 'node:path';
import { existsSync } from 'node:fs';
import { ACTIVITY_DIRECTORY, readActivity, defaultScope, explainScope, ProjectRules, knownBinary, readCurrent, gitSources } from '../packages/core';
import { computePending, isWithin, readStoredBaseline, ReviewStore } from './pendingStore';
import { changeRules, readRules } from './projectScope';
import { agentName } from './commentCommand';

interface Counts { pending: number; saves: number }

export function runScope(root: string, store: ReviewStore | undefined, cwd: string,
    options: { paths: string[]; author?: string; reason?: string; json: boolean }, write: (text: string) => void): number {
    const [action, ...values] = options.paths;
    const settings = store?.policies?.[root] ?? defaultScope(root);
    const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');
    if (action && action !== 'why') {
        const author = agentName(options.author);
        if (!author) throw new Error('Use your own name instead of user.');
        const rules = changeRules(root, action, values, author, options.reason);
        write(options.json ? JSON.stringify({ root, rules }) : root + ' — ' + action + ' ' + values.join(' '));
        return 0;
    }
    const rules = readRules(root);
    const project = new ProjectRules(rules);
    if (action === 'why') {
        if (values.length !== 1) throw new Error('why needs one file');
        const file = path.resolve(cwd, values[0]);
        if (!isWithin(root, file) || !relative(file)) throw new Error('Choose a file in ' + root);
        let result = explainScope(root, relative(file), project, settings);
        if (settings.binary && knownBinary(file)) result = { tracked: false, source: 'skipKnownBinaryFiles' };
        else if (result.tracked && existsSync(file) && readCurrent(file).kind !== 'text') {
            result = { tracked: false, source: 'binary, oversized or unreadable' };
        }
        const r = result.rule;
        write(options.json ? JSON.stringify({ root, file, ...result }) :
            [result.tracked ? 'tracked' : 'ignored', relative(file), result.source, r?.kind,
                result.pattern, r?.author, r?.time, r?.reason].filter(Boolean).join('  '));
        return 0;
    }
    const folders: Record<string, Counts> = Object.create(null);
    const extensions: Record<string, Counts> = Object.create(null);
    function count(file: string, key: keyof Counts) {
        const name = relative(file);
        for (const [table, group] of [[folders, path.posix.dirname(name)], [extensions, path.extname(name).toLowerCase() || '(none)']] as const) {
            (table[group] ??= { pending: 0, saves: 0 })[key]++;
        }
    }
    const since = new Date(Date.now() - 7 * 86400000);
    const baseline = store && readStoredBaseline(store.directory);
    if (store && baseline) {
        for (const { filePath } of computePending(baseline, store.excluded ?? [],
            file => isWithin(root, file) && project.decide(relative(file))?.tracked !== false)) count(filePath, 'pending');
        for (const entry of readActivity(path.join(store.directory, ACTIVITY_DIRECTORY), since)) {
            if (isWithin(root, entry.file)) count(entry.file, 'saves');
        }
    }
    const gitignore = project.gitignore ?? settings.gitignore;
    const git = gitignore ? gitSources(root, '', settings.gitFiles) : [];
    const report = { root, rules, gitignore, settings, git, since, folders, extensions,
        baseline: !!baseline, settingsSource: store?.policies?.[root] ? 'VS Code' : 'defaults' };
    if (options.json) write(JSON.stringify(report));
    else {
        write(root + '  .gitignore ' + (gitignore ? 'on' : 'off'));
        for (const rule of rules) write([rule.kind, rule.pattern, rule.author, rule.time, rule.reason].filter(Boolean).join('  '));
        write(report.settingsSource + ' ' + JSON.stringify(settings));
        for (const group of git) write(group.source + ' ' + group.patterns.join(' '));
        if (!baseline) write('No saved review baseline. Open this folder in VS Code to collect statistics.');
        for (const [label, table] of Object.entries({ folders, extensions })) {
            write(label + '  pending  saves (7 days)');
            for (const [group, stats] of Object.entries(table)) write([group, stats.pending, stats.saves].join('  '));
        }
    }
    return 0;
}
