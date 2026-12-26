import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import type { ActivityEntry } from './activityJournal';
import { ActivityStep, activitySteps, replayActivity } from './activityReport';
import { reviewLines } from './pendingReport';
import { readCurrent } from './pendingStore';
import { LocalHistory, localHistoryDirectoryFor } from './localHistory';
import { uiText, uiTextFormat } from './uiLocalization';

export const HISTORY_SCHEME = 'second-glance-history';
const PREVIEW_LENGTH = 48;

interface ActivitySourceTracker {
    getActivityDirectory(): string | undefined;
    flushActivity(): Promise<void>;
    readonly onDidRecordActivity: vscode.Event<string>;
}

/**
 * Shows the activity log in VS Code's own Timeline view, next to Local History and Git History:
 * one item per save, labelled with the paragraph it changed and marked by who wrote it. Selecting
 * an item compares the text before and after that save. Read-only, like the log itself.
 */
export class ActivityTimelineProvider implements vscode.TimelineProvider, vscode.TextDocumentContentProvider, vscode.Disposable {
    readonly id = 'secondGlance.history';
    readonly label = uiText('historyTimelineLabel');
    private readonly changed = new vscode.EventEmitter<vscode.Uri[]>();
    readonly onDidChangeTimeline = this.changed.event;
    // Texts of the comparisons the Timeline currently offers, per file, replaced on each refresh.
    private readonly comparisonTexts = new Map<string, Map<string, string>>();
    private readonly dayFiles = new Map<string, { size: number; mtimeMs: number; lines: string[] }>();
    private readonly changedFiles = new Set<string>();
    private changeTimer: NodeJS.Timeout | undefined;
    private readonly subscription: vscode.Disposable;
    private localHistory: { store: string; reader: LocalHistory } | undefined;

    constructor(private readonly tracker: ActivitySourceTracker) {
        this.subscription = tracker.onDidRecordActivity(file => {
            this.changedFiles.add(file);
            if (!this.changeTimer) {
                this.changeTimer = setTimeout(() => {
                    this.changeTimer = undefined;
                    this.changed.fire([...this.changedFiles].map(changed => vscode.Uri.file(changed)));
                    this.changedFiles.clear();
                }, 500);
            }
        });
    }

    async provideTimeline(uri: vscode.Uri): Promise<vscode.Timeline> {
        const directory = this.tracker.getActivityDirectory();
        if (!directory || uri.scheme !== 'file') {
            return { items: [] };
        }
        await this.tracker.flushActivity();
        const entries = this.readEntries(directory, uri.fsPath);
        if (entries.length === 0) {
            return { items: [] };
        }
        const current = readCurrent(uri.fsPath);
        const currentLines = current.kind === 'text' ? reviewLines(current.content) : undefined;
        const replay = replayActivity(entries, currentLines, this.localHistoryFor(directory).finderFor(uri.fsPath));
        const texts = new Map<string, string>();
        this.comparisonTexts.set(uri.fsPath, texts);
        const items = activitySteps(entries, replay, currentLines).map(step => this.toItem(uri, step, texts));
        return { items: items.reverse() };
    }

    /** VS Code's Local History next to this window's storage, to bridge gaps in the log. */
    private localHistoryFor(activityDirectory: string): LocalHistory {
        const store = path.dirname(activityDirectory);
        if (this.localHistory?.store !== store) {
            this.localHistory = { store, reader: new LocalHistory(localHistoryDirectoryFor(store)) };
        }
        return this.localHistory.reader;
    }

    provideTextDocumentContent(uri: vscode.Uri): string {
        return this.comparisonTexts.get(uri.fsPath)?.get(uri.toString()) ?? uiText('historyTextUnavailable');
    }

    dispose(): void {
        if (this.changeTimer) {
            clearTimeout(this.changeTimer);
        }
        this.subscription.dispose();
        this.changed.dispose();
    }

    private toItem(uri: vscode.Uri, step: ActivityStep, texts: Map<string, string>): vscode.TimelineItem {
        const entry = step.entry;
        const id = `${entry.t}/${entry.h}`;
        const top = step.paragraphs[0];
        let label: string;
        if (entry.kind === 'create') {
            label = entry.copyOf
                ? uiTextFormat('historyCreatedCopy', { file: path.basename(entry.copyOf) })
                : uiText('historyCreated');
        } else if (entry.kind === 'delete') {
            label = uiText('historyDeleted');
        } else if (top?.preview) {
            label = top.preview.length > PREVIEW_LENGTH ? `${top.preview.slice(0, PREVIEW_LENGTH)}…` : top.preview;
        } else {
            label = uiTextFormat('historyLine', { line: entry.edits?.[0]?.n ?? 1 });
        }
        const sourceText = uiText(
            step.source === 'vscode' ? 'historySavedInVSCode'
                : step.source === 'disk' ? 'historyWrittenOutside'
                    : 'historySourceUnknown'
        );
        const description = [`+${step.added} −${step.removed}`];
        if (step.paragraphs.length > 1) {
            description.push(uiTextFormat('historyParagraphs', { count: step.paragraphs.length }));
        }

        const tooltip = new vscode.MarkdownString();
        tooltip.appendMarkdown(`**${sourceText}**\n\n`);
        tooltip.appendText(new Date(entry.t).toLocaleString());
        tooltip.appendMarkdown('\n\n');
        for (const paragraph of step.paragraphs.slice(0, 5)) {
            const lines = paragraph.startLine === paragraph.endLine
                ? uiTextFormat('historyLine', { line: paragraph.startLine })
                : uiTextFormat('historyLines', { start: paragraph.startLine, end: paragraph.endLine });
            tooltip.appendText(`${lines}: ${paragraph.preview}`);
            tooltip.appendMarkdown('  \n');
        }

        const item: vscode.TimelineItem = {
            id,
            timestamp: Date.parse(entry.t),
            label,
            description: description.join(' · '),
            tooltip,
            iconPath: new vscode.ThemeIcon(step.source === 'disk' ? 'terminal' : step.source === 'vscode' ? 'edit' : 'history')
        };
        if (step.before !== undefined && step.after !== undefined) {
            const left = uri.with({ scheme: HISTORY_SCHEME, query: `${id}/before` });
            const right = uri.with({ scheme: HISTORY_SCHEME, query: `${id}/after` });
            texts.set(left.toString(), step.before.join('\n'));
            texts.set(right.toString(), step.after.join('\n'));
            const at = new Date(entry.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
            item.command = {
                command: 'vscode.diff',
                title: uiText('historyCompare'),
                arguments: [left, right, `${path.basename(uri.fsPath)} (${at})`]
            };
        } else {
            tooltip.appendMarkdown(`\n\n_${uiText('historyNotReplayable')}_`);
        }
        return item;
    }

    /** One file's entries, oldest first; day files are re-read only when they grow. */
    private readEntries(directory: string, filePath: string): ActivityEntry[] {
        let names: string[];
        try {
            names = fs.readdirSync(directory).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort();
        } catch {
            return [];
        }
        const caseInsensitive = process.platform === 'win32';
        const needle = `"file":${JSON.stringify(path.normalize(filePath))},`;
        const matches = (line: string) => caseInsensitive
            ? line.toLowerCase().includes(needle.toLowerCase())
            : line.includes(needle);
        const entries: ActivityEntry[] = [];
        for (const name of names) {
            const file = path.join(directory, name);
            let lines: string[];
            try {
                const stat = fs.statSync(file);
                const cached = this.dayFiles.get(name);
                if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
                    lines = cached.lines;
                } else {
                    lines = fs.readFileSync(file, 'utf8').split('\n');
                    this.dayFiles.set(name, { size: stat.size, mtimeMs: stat.mtimeMs, lines });
                }
            } catch {
                continue;
            }
            for (const line of lines) {
                if (!matches(line)) {
                    continue;
                }
                try {
                    entries.push(JSON.parse(line) as ActivityEntry);
                } catch {
                    // A line cut short by a crash.
                }
            }
        }
        for (const name of this.dayFiles.keys()) {
            if (!names.includes(name)) {
                this.dayFiles.delete(name);
            }
        }
        return entries.sort((left, right) => left.t.localeCompare(right.t));
    }
}
