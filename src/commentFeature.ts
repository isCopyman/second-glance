import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    commentMark,
    CommentPlace,
    CommentStore,
    followEdit,
    locateComment,
    makeAnchor,
    newComment,
    normalizeText,
    offsetAt,
    positionAt,
    StoredComment,
    trimRange,
    USER_AUTHOR
} from './commentStore';
import { getFileIdentityKey } from './fileIdentity';
import { isWithin, readCurrent } from './pendingStore';
import { uiText, uiTextFormat } from './uiLocalization';

const CONTROLLER_ID = 'second-glance-comments';
const EDIT_DELAY_MS = 200;
const STORE_DELAY_MS = 80;

function createMarks(color: vscode.ThemeColor) {
    const decoration = vscode.window.createTextEditorDecorationType;
    return {
        words: decoration({
            borderWidth: '0 0 2px 0', borderStyle: 'dotted', borderColor: color,
            rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed
        }),
        line: decoration({
            isWholeLine: true, borderWidth: '0 0 0 1.5px', borderStyle: 'solid', borderColor: color
        }),
        position: decoration({ before: { contentText: '▾', color } })
    };
}

class ThreadComment implements vscode.Comment {
    mode = vscode.CommentMode.Preview;
    body: string | vscode.MarkdownString;
    readonly author: vscode.CommentAuthorInformation;
    readonly timestamp: Date;
    readonly contextValue: string;

    constructor(readonly commentId: string, readonly index: number, private readonly source: string, author: string, t: string) {
        this.body = this.rendered();
        this.author = { name: author === USER_AUTHOR ? uiText('commentAuthorYou') : author };
        this.timestamp = new Date(t);
        this.contextValue = author === USER_AUTHOR ? 'own' : 'other';
    }

    startEditing(): void {
        this.body = this.source;
        this.mode = vscode.CommentMode.Editing;
    }

    stopEditing(): void {
        this.body = this.rendered();
        this.mode = vscode.CommentMode.Preview;
    }

    /** Markdown, with the line breaks the author typed kept. */
    private rendered(): vscode.MarkdownString {
        return new vscode.MarkdownString(this.source.replace(/\n/g, '  \n'));
    }
}

/** Proposed API `commentReveal`; `focus: 1` puts the cursor into the thread's input. */
interface RevealableThread extends vscode.CommentThread {
    reveal(comment: vscode.Comment | undefined, options: { focus: number }): Thenable<void>;
}
const REPLY_FOCUS = 1;

interface ShownComment {
    comment: StoredComment;
    thread: vscode.CommentThread;
    /** The file's text and the comment's place in it, as last shown. */
    text: string;
    place: CommentPlace;
    /** What the thread currently renders, to leave unchanged threads alone. */
    rendered: string;
}

/**
 * Shows stored comments in VS Code's own comment UI: a gutter icon that opens the thread in place,
 * and the Comments panel for all of them. Comments never touch the file or its Pending state.
 */
export class CommentFeature implements vscode.Disposable {
    private readonly controller: vscode.CommentController;
    private readonly shown = new Map<string, ShownComment>();
    /** Unsent comments, with the text they were started on: the file may change while typing. */
    private readonly drafts = new Map<vscode.CommentThread, Pick<ShownComment, 'text' | 'place'>>();
    private readonly disposables: vscode.Disposable[] = [];
    private readonly openMarks = createMarks(new vscode.ThemeColor('editorCommentsWidget.unresolvedBorder'));
    private readonly resolvedMarks = createMarks(new vscode.ThemeColor('disabledForeground'));
    private readonly marked = new WeakSet<vscode.TextEditor>();
    private readonly editTimers = new Map<string, NodeJS.Timeout>();
    private storeTimer: NodeJS.Timeout | undefined;
    private watcher: fs.FSWatcher | undefined;

    constructor(private readonly store = new CommentStore()) {
        this.controller = vscode.comments.createCommentController(CONTROLLER_ID, uiText('comments'));
        this.controller.options = { prompt: uiText('commentPrompt'), placeHolder: uiText('commentPlaceholder') };
        this.controller.commentingRangeProvider = {
            // The "+" beside each line; VS Code uses the selection when it covers that line.
            provideCommentingRanges: document => document.uri.scheme === 'file'
                ? [new vscode.Range(0, 0, Math.max(0, document.lineCount - 1), 0)]
                : []
        };
        this.disposables.push(
            this.controller,
            ...Object.values(this.openMarks),
            ...Object.values(this.resolvedMarks),
            vscode.window.onDidChangeVisibleTextEditors(() => this.drawMarks()),
            vscode.workspace.onDidOpenTextDocument(document => this.refreshFile(document.uri.fsPath)),
            vscode.workspace.onDidChangeTextDocument(event => this.scheduleFile(event.document)),
            vscode.workspace.onDidSaveTextDocument(document => this.saveAnchors(document)),
            vscode.workspace.onDidRenameFiles(event => this.followRenames(event.files)),
            vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh())
        );
        this.watchStore();
        this.refresh();
    }

    /**
     * A new thread on the selection, or at the cursor without one. VS Code's own Add Comment would
     * only toggle a thread already on that line, and in LaTeX a whole paragraph is one line.
     */
    async startComment(editor: vscode.TextEditor): Promise<vscode.CommentThread | undefined> {
        const { document, selection } = editor;
        const text = normalizeText(document.getText());
        const thread = this.controller.createCommentThread(
            document.uri, new vscode.Range(selection.start, selection.end), []);
        thread.canReply = true;
        thread.contextValue = 'draft';
        thread.label = this.label(document.getText(selection), 'exact');
        thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
        this.drafts.set(thread, { text, place: {
            state: 'exact',
            start: offsetAt(text, selection.start.line, selection.start.character),
            end: offsetAt(text, selection.end.line, selection.end.character)
        } });
        // Keys pressed before the input has focus still reach the editor; with nothing selected
        // they cannot replace the commented text.
        editor.selection = new vscode.Selection(selection.end, selection.end);
        try {
            await (thread as RevealableThread).reveal(undefined, { focus: REPLY_FOCUS });
            return thread;
        } catch (error) {
            // Without the proposed API the input would open unfocused and typing would replace the
            // selected text, so let VS Code open its own, focused input.
            console.warn('Falling back to Add Comment (proposed API unavailable):', error);
            this.discardDraft(thread);
            editor.selection = selection;
            await vscode.commands.executeCommand('workbench.action.addComment');
            return undefined;
        }
    }

    async submit(reply: vscode.CommentReply): Promise<StoredComment | undefined> {
        const body = reply.text.trim();
        if (!body) {
            return undefined;
        }
        const existing = this.idOf(reply.thread);
        if (existing) {
            const comment = this.store.update(existing, stored => {
                stored.entries.push({ author: USER_AUTHOR, body, t: new Date().toISOString() });
                // Writing again reopens the discussion.
                delete stored.resolved;
            });
            this.refresh();
            return comment;
        }
        const document = await vscode.workspace.openTextDocument(reply.thread.uri);
        const text = normalizeText(document.getText());
        const range = reply.thread.range ?? new vscode.Range(0, 0, 0, 0);
        let start = offsetAt(text, range.start.line, range.start.character);
        let end = offsetAt(text, range.end.line, range.end.character);
        const draft = this.drafts.get(reply.thread);
        if (draft) {
            const quote = draft.text.slice(draft.place.start, draft.place.end);
            ({ start, end } = followEdit(draft.text, text, draft.place, quote) ??
                locateComment(text, { quote, anchor: makeAnchor(draft.text, draft.place.start, draft.place.end) }));
        } else if (start === end) {
            // The "+" beside a line means the line, not a position in it.
            start = offsetAt(text, range.start.line, 0);
            end = offsetAt(text, range.start.line, Infinity);
        }
        [start, end] = trimRange(text, start, end);
        const comment = newComment(document.uri.fsPath, text, start, end, { author: USER_AUTHOR, body });
        this.store.write(comment);
        this.discardDraft(reply.thread);
        this.refresh();
        return comment;
    }

    discardDraft(thread: vscode.CommentThread): void {
        this.drafts.delete(thread);
        thread.dispose();
    }

    setResolved(thread: vscode.CommentThread, resolved: boolean): void {
        const id = this.idOf(thread);
        if (!id) {
            return;
        }
        this.store.update(id, comment => {
            if (resolved) {
                comment.resolved = { by: USER_AUTHOR, t: new Date().toISOString() };
            } else {
                delete comment.resolved;
            }
        });
        thread.collapsibleState = resolved
            ? vscode.CommentThreadCollapsibleState.Collapsed
            : vscode.CommentThreadCollapsibleState.Expanded;
        this.refresh();
    }

    deleteThread(thread: vscode.CommentThread): void {
        const id = this.idOf(thread);
        if (!id) {
            return;
        }
        this.store.delete(id);
        this.refresh();
    }

    startEditing(comment: vscode.Comment): void {
        this.changeEntry(comment, entry => entry.startEditing());
    }

    cancelEditing(comment: vscode.Comment): void {
        this.changeEntry(comment, entry => entry.stopEditing());
    }

    saveEditing(comment: vscode.Comment): void {
        if (!(comment instanceof ThreadComment)) {
            return;
        }
        const body = (typeof comment.body === 'string' ? comment.body : comment.body.value).trim();
        if (body) {
            this.store.update(comment.commentId, stored => { stored.entries[comment.index].body = body; });
        }
        comment.stopEditing();
        const shown = this.shown.get(comment.commentId);
        if (shown) {
            shown.rendered = '';
        }
        this.refresh();
    }

    /** Reads every comment again: one was added, changed, or removed here or by the command. */
    refresh(): void {
        const comments = new Map(this.store.list()
            .filter(comment => this.isRelevant(comment.file))
            .map(comment => [comment.id, comment]));
        for (const [id, shown] of this.shown) {
            if (!comments.has(id)) {
                shown.thread.dispose();
                this.shown.delete(id);
            }
        }
        const texts = new Map<string, string>();
        for (const comment of comments.values()) {
            const key = getFileIdentityKey(comment.file);
            const text = texts.get(key) ?? this.textOf(comment.file);
            texts.set(key, text);
            this.show(comment, text);
        }
        this.drawMarks();
    }

    /** Threads as rendered, for tests. */
    threads(): vscode.CommentThread[] {
        return [...this.shown.values()].map(shown => shown.thread);
    }

    dispose(): void {
        this.watcher?.close();
        clearTimeout(this.storeTimer);
        this.editTimers.forEach(timer => clearTimeout(timer));
        this.shown.forEach(shown => shown.thread.dispose());
        this.drafts.forEach((_, thread) => thread.dispose());
        this.disposables.forEach(disposable => disposable.dispose());
    }

    private show(comment: StoredComment, text: string): void {
        let shown = this.shown.get(comment.id);
        const place = (shown && followEdit(shown.text, text, shown.place, comment.quote)) ?? locateComment(text, comment);
        const start = positionAt(text, place.start);
        const end = positionAt(text, place.end);
        const range = new vscode.Range(start.line, start.character, end.line, end.character);
        if (!shown) {
            const thread = this.controller.createCommentThread(vscode.Uri.file(comment.file), range, []);
            thread.canReply = true;
            thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
            shown = { comment, thread, text, place, rendered: '' };
            this.shown.set(comment.id, shown);
        }
        Object.assign(shown, { comment, text, place });
        if (!shown.thread.range?.isEqual(range)) {
            shown.thread.range = range;
        }
        const rendered = JSON.stringify([comment.entries, comment.resolved, place.state]);
        const editing = shown.thread.comments.some(entry => entry.mode === vscode.CommentMode.Editing);
        if (rendered === shown.rendered || editing) {
            return;
        }
        shown.rendered = rendered;
        shown.thread.label = this.label(comment.quote, place.state);
        shown.thread.contextValue = comment.resolved ? 'resolved' : 'open';
        shown.thread.state = comment.resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
        shown.thread.comments = comment.entries.map((entry, index) =>
            new ThreadComment(comment.id, index, entry.body, entry.author, entry.t));
    }

    private drawMarks(): void {
        for (const editor of vscode.window.visibleTextEditors) {
            const { uri } = editor.document;
            if (uri.scheme !== 'file') {
                continue;
            }
            const ranges = new Map<vscode.TextEditorDecorationType, vscode.Range[]>();
            for (const comment of this.commentsIn(uri.fsPath)) {
                const { text, place, thread } = this.shown.get(comment.id)!;
                if (place.state === 'lost' || !thread.range) {
                    continue;
                }
                const marks = comment.resolved ? this.resolvedMarks : this.openMarks;
                const mark = marks[commentMark(text, place)];
                const group = ranges.get(mark) ?? [];
                group.push(thread.range);
                ranges.set(mark, group);
            }
            if (ranges.size || this.marked.has(editor)) {
                for (const mark of [...Object.values(this.openMarks), ...Object.values(this.resolvedMarks)]) {
                    editor.setDecorations(mark, ranges.get(mark) ?? []);
                }
                this.marked.add(editor);
            }
        }
    }

    private label(quote: string, state: CommentPlace['state']): string {
        const line = quote.replace(/\s+/g, ' ').trim();
        const about = line === '' ? uiText('commentAtPosition') : `“${line.length > 60 ? `${line.slice(0, 60)}…` : line}”`;
        const note = state === 'edited' ? uiText('commentTextEdited')
            : state === 'deleted' ? uiText('commentTextDeleted')
                : state === 'lost' ? uiText('commentPlaceLost') : '';
        return note ? uiTextFormat('commentLabelWithNote', { about, note }) : about;
    }

    private changeEntry(comment: vscode.Comment, change: (entry: ThreadComment) => void): void {
        const thread = comment instanceof ThreadComment ? this.shown.get(comment.commentId)?.thread : undefined;
        if (thread) {
            change(comment as ThreadComment);
            // Assigning the list is what makes VS Code redraw an entry.
            thread.comments = [...thread.comments];
        }
    }

    private idOf(thread: vscode.CommentThread): string | undefined {
        return [...this.shown.entries()].find(([, shown]) => shown.thread === thread)?.[0];
    }

    private isRelevant(file: string): boolean {
        return (vscode.workspace.workspaceFolders ?? []).some(folder => isWithin(folder.uri.fsPath, file)) ||
            this.openDocument(file) !== undefined;
    }

    private openDocument(file: string): vscode.TextDocument | undefined {
        const key = getFileIdentityKey(file);
        return vscode.workspace.textDocuments.find(document =>
            document.uri.scheme === 'file' && getFileIdentityKey(document.uri.fsPath) === key);
    }

    private textOf(file: string): string {
        const document = this.openDocument(file);
        if (document) {
            return normalizeText(document.getText());
        }
        const current = readCurrent(file);
        return current.kind === 'text' ? normalizeText(current.content) : '';
    }

    private commentsIn(file: string): StoredComment[] {
        const key = getFileIdentityKey(file);
        return [...this.shown.values()].map(shown => shown.comment)
            .filter(comment => getFileIdentityKey(comment.file) === key);
    }

    private refreshFile(file: string): void {
        const comments = this.commentsIn(file);
        if (comments.length > 0) {
            const text = this.textOf(file);
            comments.forEach(comment => this.show(comment, text));
            this.drawMarks();
        }
    }

    private scheduleFile(document: vscode.TextDocument): void {
        const file = document.uri.fsPath;
        if (document.uri.scheme !== 'file' || this.commentsIn(file).length === 0) {
            return;
        }
        clearTimeout(this.editTimers.get(file));
        this.editTimers.set(file, setTimeout(() => {
            this.editTimers.delete(file);
            this.refreshFile(file);
            if (!document.isDirty) {
                // Written outside the editor, for example by an agent.
                this.saveAnchors(document);
            }
        }, EDIT_DELAY_MS));
    }

    /** Remembers each comment's current surroundings, so many small edits never add up to a lost place. */
    private saveAnchors(document: vscode.TextDocument): void {
        const comments = document.uri.scheme === 'file' ? this.commentsIn(document.uri.fsPath) : [];
        if (comments.length === 0) {
            return;
        }
        this.refreshFile(document.uri.fsPath);
        for (const comment of comments) {
            const { text, place } = this.shown.get(comment.id)!;
            // A deleted text keeps its old anchor: undoing the deletion finds it again.
            if (place.state === 'lost' || place.state === 'deleted') {
                continue;
            }
            const anchor = makeAnchor(text, place.start, place.end);
            if (JSON.stringify(anchor) !== JSON.stringify(comment.anchor)) {
                this.store.update(comment.id, stored => { stored.anchor = anchor; });
                comment.anchor = anchor;
            }
        }
    }

    private followRenames(files: ReadonlyArray<{ readonly oldUri: vscode.Uri; readonly newUri: vscode.Uri }>): void {
        for (const { oldUri, newUri } of files) {
            for (const comment of this.store.list().filter(candidate => isWithin(oldUri.fsPath, candidate.file))) {
                // A thread's file is fixed, so the refresh below replaces it.
                this.shown.get(comment.id)?.thread.dispose();
                this.shown.delete(comment.id);
                this.store.update(comment.id, stored => {
                    stored.file = path.join(newUri.fsPath, path.relative(oldUri.fsPath, stored.file));
                });
            }
        }
        this.refresh();
    }

    private watchStore(): void {
        try {
            fs.mkdirSync(this.store.directory, { recursive: true });
            this.watcher = fs.watch(this.store.directory, { persistent: false }, () => {
                clearTimeout(this.storeTimer);
                this.storeTimer = setTimeout(() => this.refresh(), STORE_DELAY_MS);
            });
            this.watcher.on('error', error => console.warn('Stopped watching comments:', error));
        } catch (error) {
            console.warn('Comments from other windows and agents appear after a reload:', error);
        }
    }
}

export function registerCommentFeature(context: vscode.ExtensionContext): CommentFeature {
    const feature = new CommentFeature();
    context.subscriptions.push(
        feature,
        vscode.commands.registerCommand('secondGlance.addComment', () => {
            const editor = vscode.window.activeTextEditor;
            return editor?.document.uri.scheme === 'file' ? feature.startComment(editor) : undefined;
        }),
        vscode.commands.registerCommand('secondGlance.submitComment', (reply: vscode.CommentReply) => feature.submit(reply)),
        vscode.commands.registerCommand('secondGlance.replyComment', (reply: vscode.CommentReply) => feature.submit(reply)),
        vscode.commands.registerCommand('secondGlance.discardComment', (reply: vscode.CommentReply) =>
            feature.discardDraft(reply.thread)),
        vscode.commands.registerCommand('secondGlance.resolveComment', (thread: vscode.CommentThread) =>
            feature.setResolved(thread, true)),
        vscode.commands.registerCommand('secondGlance.reopenComment', (thread: vscode.CommentThread) =>
            feature.setResolved(thread, false)),
        vscode.commands.registerCommand('secondGlance.deleteComment', (thread: vscode.CommentThread) =>
            feature.deleteThread(thread)),
        vscode.commands.registerCommand('secondGlance.editComment', (comment: vscode.Comment) => feature.startEditing(comment)),
        vscode.commands.registerCommand('secondGlance.saveComment', (comment: vscode.Comment) => feature.saveEditing(comment)),
        vscode.commands.registerCommand('secondGlance.cancelEditComment', (comment: vscode.Comment) =>
            feature.cancelEditing(comment)),
        // Internal: the rendered threads, for tests.
        vscode.commands.registerCommand('secondGlance.provideComments', () => feature.threads())
    );
    return feature;
}
