import ignore from 'ignore';
import * as path from 'path';
import * as fs from 'fs';
import { VSCodeExcludeMatcher } from './vscodeExcludeMatcher';

export interface ProjectRule {
    kind: 'track' | 'ignore' | 'only' | 'gitignore';
    pattern: string;
    author: string;
    time: string;
    reason?: string;
}
export interface ScopeSettings {
    gitFiles?: string[];
    gitignore: boolean;
    include: string[];
    exclude: string[];
    builtins: string[];
    latexLogs: boolean;
    binary: boolean;
    vscode: Record<string, string[]>;
}
export interface ScopeDecision {
    tracked: boolean;
    source: string;
    pattern?: string;
    rule?: ProjectRule;
}

export interface ScopeRecord {
    file: string;
    pending: boolean;
    decision?: ScopeDecision;
    since?: string;
}

/** Git owns these paths, including worktree and submodule pointer files. */
export function gitMetadata(file: string): boolean {
    return /(?:^|[\\/])\.git(?:[\\/]|$)/i.test(file);
}

export class ProjectRules {
    private readonly compiled;
    private readonly whitelist;
    readonly gitignore?: boolean;
    readonly gitRule?: ProjectRule;
    readonly expands: boolean;
    constructor(readonly rules: ProjectRule[]) {
        const git = rules.find(rule => rule.kind === 'gitignore');
        this.gitRule = git;
        if (git) this.gitignore = git.pattern === 'on';
        this.expands = rules.some(rule => rule.kind === 'track' || rule.pattern.startsWith('!'));
        this.compiled = rules.filter(rule => rule.kind !== 'gitignore').map(rule => ({
            rule, match: ignore().add(rule.pattern.replace(/^!/, ''))
        }));
        this.whitelist = this.compiled.filter(entry => entry.rule.kind === 'only');
    }

    decide(relative: string): ScopeDecision | undefined {
        if (gitMetadata(relative)) return { tracked: false, source: 'Git metadata', pattern: '.git' };
        let result: ProjectRule | undefined;
        let inside = false;
        let limit = this.whitelist[0]?.rule;
        for (const { rule, match } of this.whitelist) {
            if (match.ignores(relative)) {
                limit = rule;
                inside = !rule.pattern.startsWith('!');
            }
        }
        for (const { rule, match } of this.compiled) {
            if (rule.kind === 'only') {
                if (!inside) result = limit;
            } else if (match.ignores(relative)) result = rule;
        }
        if (!result) return;
        const tracked = result.kind !== 'only' && (result.kind === 'track') !== result.pattern.startsWith('!');
        return { tracked, rule: result, source: 'project', pattern: result.pattern };
    }
}

export function gitPattern(line: string, prefix: string): string {
    if (!prefix || !line.trim() || line.startsWith('#')) return line;
    const negated = line.startsWith('!');
    const raw = negated ? line.slice(1) : line;
    if (!raw) return line;
    const suffix = raw.startsWith('/') ? raw.slice(1) :
        raw.replace(/\/$/, '').includes('/') ? raw : '**/' + raw;
    return (negated ? '!' : '') + prefix + suffix;
}

export function latexLog(file: string): boolean {
    return /\.log$/i.test(file) && ['.tex', '.aux', '.fls'].some(ext => fs.existsSync(file.slice(0, -4) + ext));
}

// For explanations, only the ancestors of this path can supply Git rules.
export function gitSources(root: string, relative: string, nested: string[] = []): { source: string; prefix: string; patterns: string[] }[] {
    let prefix = '';
    const files = ['.git/info/exclude', '.gitignore'];
    for (const part of relative.split('/').slice(0, -1)) {
        prefix += part + '/';
        files.push(prefix + '.gitignore');
    }
    return [...new Set([...files, ...nested])].flatMap(source => {
        try {
            const patterns = fs.readFileSync(path.join(root, source), 'utf8').split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#'));
            return [{ source, prefix: source.endsWith('.gitignore') ? source.slice(0, -10) : '', patterns }];
        } catch { return []; }
    });
}

export function explainScope(root: string, relative: string, project: ProjectRules, settings: ScopeSettings): ScopeDecision {
    const decision = project.decide(relative);
    if (decision) return decision;
    const matches = (patterns: string[]) => new VSCodeExcludeMatcher(patterns, process.platform === 'linux').ignores(relative);
    if (settings.include.length && !matches(settings.include)) {
        return { tracked: false, source: 'secondGlance.trackInclude', pattern: settings.include.join(', ') };
    }
    for (const [source, patterns] of Object.entries(settings.vscode)) {
        const pattern = patterns.find(p => matches([p]));
        if (pattern) return { tracked: false, source, pattern };
    }
    if (settings.latexLogs && latexLog(path.join(root, relative))) {
        return { tracked: false, source: 'built-in LaTeX', pattern: '*.log' };
    }
    const sources = [
        { source: 'built-in', prefix: '', patterns: settings.builtins },
        { source: 'secondGlance.watchExclude', prefix: '', patterns: settings.exclude },
        ...(project.gitignore ?? settings.gitignore ? gitSources(root, relative) : [])
    ];
    const matcher = ignore();
    let result: ScopeDecision = { tracked: true, source: 'workspace' };
    for (const { source, prefix, patterns } of sources) {
        for (const pattern of patterns) {
            const glob = gitPattern(pattern, prefix);
            if (!ignore().add(glob.replace(/^!/, '')).ignores(relative)) continue;
            matcher.add(glob);
            const tracked = !matcher.ignores(relative);
            if (result.tracked !== tracked || source === 'secondGlance.watchExclude') {
                result = { source, pattern, tracked };
            }
        }
    }
    if (result.source.endsWith('.gitignore') || result.source === '.git/info/exclude') {
        result.rule = project.gitRule;
    }
    if (result.source === 'workspace') {
        const rule = project.rules.find(r => r.kind === 'only' && ignore().add(r.pattern).ignores(relative));
        if (rule) return { tracked: true, source: 'project', pattern: rule.pattern, rule };
        const pattern = settings.include.find(p => matches([p]));
        if (pattern) return { tracked: true, source: 'secondGlance.trackInclude', pattern };
    }
    return result;
}
