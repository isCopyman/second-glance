import { onSettingsChanged } from './settings';
import * as vscode from 'vscode';
import { ChangeBlock, DiffTracker, TrackChangesEvent } from './diffTracker';
import { getFileIdentityKey, getFileIdentityKeys } from './fileIdentity';
import {
    adjacentBlockIndex,
    buildInlineReviewLayout,
    InlineReviewInsetSpec,
    InlineReviewInsetState,
    InlineReviewWrap,
    MAX_EDITOR_INSETS,
    nearestBlockIndex,
    shiftedInsetLine
} from './inlineReviewModel';
import { computeLineBreaks, WrappingIndent } from './lineBreaks';
import type { InlineReviewStatus } from './api';
import { uiText } from './uiLocalization';
import { getReviewMode, showsFloatingToolbar } from './reviewMode';

function plainTabKey(viewColumn: vscode.ViewColumn | undefined, filePath: string): string {
    return `${viewColumn}|${getFileIdentityKey(filePath)}`;
}

type SyntaxLine = Array<[endColumn: number, color: string]>;

interface BaselineSyntax {
    baseline: string;
    language: string;
    lines?: SyntaxLine[];
}

// The TextMate API returns dense UTF-16 runs, including the newline tokens.
function syntaxLines(source: string, result: vscode.SyntaxHighlightingResult): SyntaxLine[] {
    const lines: SyntaxLine[] = [[]];
    let offset = 0;
    let lineStart = 0;
    for (const { length, foreground } of result.tokens) {
        const end = offset + length;
        const color = foreground ? result.colorMap[foreground] : '';
        for (let i = offset; i < end; i++) {
            if (source[i] !== '\n') continue;
            if (i > Math.max(offset, lineStart)) lines[lines.length - 1].push([i - lineStart, color]);
            lines.push([]);
            lineStart = i + 1;
        }
        if (end > lineStart) lines[lines.length - 1].push([end - lineStart, color]);
        offset = end;
    }
    return lines;
}

interface ManagedInset {
    specKey: string;
    measureKey: string;
    kind: InlineReviewInsetSpec['kind'];
    /** The block this inset currently reviews; insets are reused across equal-looking blocks. */
    blockId: string;
    afterLine: number | undefined;
    height: number;
    /** Insets belong to one editor; switching tabs gives the same document a new editor. */
    editor: vscode.TextEditor;
    inset: vscode.WebviewEditorInset;
    messageDisposable: vscode.Disposable;
    disposeDisposable: vscode.Disposable;
    disposed: boolean;
}

/** What the insets of one editor currently show, for pushing state without re-rendering. */
interface EditorReview {
    overflow: Set<string>;
    released: number[];
    document: vscode.TextDocument;
    filePath: string;
    blocks: ChangeBlock[];
    activeBlockId: string;
    /** The blocks describe an unsaved buffer at `version`. */
    draft: boolean;
    version: number;
    /** The buffer changed after these blocks were computed; actions wait for the refresh. */
    stale: boolean;
    hasKnownBaseline: boolean;
}

type InsetMessage = {
    command?: string;
    rows?: number;
    columns?: number;
};

/** Without a measurement, assume lines longer than this may wrap when word wrap is on. */
const UNMEASURED_WRAP_COLUMNS = 60;

// Disposed renderers linger for several seconds. During successive decisions in a large
// review, leave their slots free temporarily instead of loading distant old text at once.
const RENDERER_GRACE_MS = 20_000;

// VS Code can throw on property access itself when the extension ID isn't in argv.json.
function optionalProposal<T>(read: () => T): T | undefined {
    try { return read(); } catch { return undefined; }
}

export class ProposedInlineReviewManager implements vscode.Disposable {
    private readonly onSyntaxChange = optionalProposal(() => vscode.languages.onDidChangeSyntaxHighlighting);
    private readonly syntax = new Map<string, BaselineSyntax>();
    private readonly insets = new Map<string, ManagedInset[]>();
    private readonly reviews = new Map<string, EditorReview>();
    /** Per editor: blocks shown with CodeLens instead of an inset. */
    private readonly unanchoredBlockIds = new Map<string, Set<string>>();
    /** Per editor: inset row counts and text columns reported by the rendered webviews. */
    private readonly measuredHeights = new Map<string, Map<string, number>>();
    private readonly measuredColumns = new Map<string, number>();
    private lastColumns?: number;
    /** Per editor: which blocks use insets, so CodeLens and decorations can follow changes. */
    private readonly layoutSignatures = new Map<string, string>();
    private readonly layoutEmitter = new vscode.EventEmitter<void>();
    /** Fires when the set of inset-rendered blocks changes for any editor. */
    public readonly onDidChangeLayout = this.layoutEmitter.event;
    private readonly subscriptions: vscode.Disposable[] = [];
    private proposalFailed = false;
    private proposalWarningShown = false;

    constructor(private readonly diffTracker: DiffTracker) {
        if (this.onSyntaxChange) {
            this.subscriptions.push(this.onSyntaxChange(() => {
                this.syntax.clear();
                this.refresh();
            }));
        }
        this.subscriptions.push(
            vscode.window.onDidChangeVisibleTextEditors(editors => this.refresh(editors)),
            vscode.window.onDidChangeTextEditorSelection(event => this.onSelectionChanged(event.textEditor)),
            onSettingsChanged(event => {
                if (
                    event.affectsConfiguration('secondGlance.reviewMode') ||
                    event.affectsConfiguration('secondGlance.blocksButtonStyle') ||
                    event.affectsConfiguration('editor.wordWrap') ||
                    event.affectsConfiguration('editor.wordWrapColumn') ||
                    event.affectsConfiguration('editor.wordWrapIndicator') ||
                    event.affectsConfiguration('editor.wrappingIndent') ||
                    event.affectsConfiguration('editor.wordBreak') ||
                    event.affectsConfiguration('editor.scrollbar') ||
                    event.affectsConfiguration('editor.fontSize') ||
                    event.affectsConfiguration('editor.fontFamily') ||
                    event.affectsConfiguration('editor.lineHeight') ||
                    event.affectsConfiguration('secondGlance.uiLanguage')
                ) {
                    this.proposalFailed = false;
                    this.measuredHeights.clear();
                    this.measuredColumns.clear();
                    this.lastColumns = undefined;
                    this.refresh();
                }
            }),
            diffTracker.onDidTrackChanges(event => this.onTrackedChanges(event)),
            diffTracker.onDidChangeRecordingState(() => this.refresh())
        );
    }

    public refresh(editors: readonly vscode.TextEditor[] = vscode.window.visibleTextEditors): void {
        const plainTabs = this.visiblePlainTabs();
        for (const editor of editors) {
            this.applyToEditor(editor, plainTabs);
        }

        const visibleKeys = new Set(vscode.window.visibleTextEditors.map(editor => editor.document.uri.toString()));
        for (const editorKey of this.insets.keys()) {
            if (!visibleKeys.has(editorKey)) {
                this.clearEditor(editorKey);
            }
        }
    }

    /**
     * A buffer edit makes the shown review stale. Hide its actions at once without touching the
     * layout; the caller refreshes the draft preview once typing pauses.
     */
    public noteDocumentEdited({ document, contentChanges }: vscode.TextDocumentChangeEvent): void {
        const editorKey = document.uri.toString();
        for (const entry of this.insets.get(editorKey) ?? []) {
            if (entry.afterLine !== undefined) {
                entry.afterLine = shiftedInsetLine(entry.afterLine, contentChanges);
            }
        }
        const review = this.reviews.get(editorKey);
        if (review && !review.stale) {
            review.stale = true;
            this.pushStates(editorKey);
        }
    }

    /** Whether the blocks style owns this document, even when none of its blocks could be anchored. */
    public isRenderingDocument(document: vscode.TextDocument): boolean {
        return this.reviews.has(document.uri.toString());
    }

    public getOverflowBlockIds(document: vscode.TextDocument): ReadonlySet<string> {
        return this.reviews.get(document.uri.toString())?.overflow ?? new Set();
    }

    /** Blocks of a rendered document whose review surface is CodeLens instead of an inset. */
    public getUnanchoredBlockIds(document: vscode.TextDocument): ReadonlySet<string> {
        return this.unanchoredBlockIds.get(document.uri.toString()) ?? new Set();
    }

    public getStatus(): InlineReviewStatus {
        const entries = [...this.insets.values()].flat().filter(entry => !entry.disposed);
        return {
            proposedApiAvailable: !this.proposalFailed && typeof vscode.window.createWebviewTextEditorInset === 'function',
            activeInsets: entries.length,
            renderedEditors: [...this.insets.values()].filter(editorInsets =>
                editorInsets.some(entry => !entry.disposed)
            ).length,
            // File-level actions live in the editor title bar.
            fileToolbars: 0,
            deletedLineInsets: entries.filter(entry => entry.kind === 'deleted-lines').length,
            hunkToolbars: entries.filter(entry => entry.kind === 'hunk-toolbar').length,
            insetHeights: entries.map(entry => entry.height),
            unanchoredBlocks: [...this.unanchoredBlockIds.values()].reduce((count, ids) => count + ids.size, 0),
            wrapColumns: [...this.insets.keys()].flatMap(editorKey => this.measuredColumns.get(editorKey) ?? []),
            draftEditors: [...this.insets.keys()].filter(editorKey => this.reviews.get(editorKey)?.draft).length
        };
    }

    public dispose(): void {
        for (const subscription of this.subscriptions) {
            subscription.dispose();
        }
        for (const entries of this.insets.values()) {
            this.disposeInsetList(entries);
        }
        this.insets.clear();
        this.syntax.clear();
        this.reviews.clear();
        this.unanchoredBlockIds.clear();
        this.layoutEmitter.dispose();
    }

    private onTrackedChanges(event: TrackChangesEvent): void {
        if (event.fullRefresh) {
            this.refresh();
            return;
        }

        const affected = getFileIdentityKeys([...event.changedFiles, ...event.removedFiles]);
        if (affected.size === 0) {
            return;
        }
        this.refresh(vscode.window.visibleTextEditors.filter(editor =>
            editor.document.uri.scheme === 'file' && affected.has(getFileIdentityKey(editor.document.uri.fsPath))
        ));
    }

    /** Saved Pending blocks, or the live draft of an unsaved buffer; undefined when nothing can be shown. */
    private reviewBlocks(document: vscode.TextDocument): { blocks: ChangeBlock[]; draft: boolean } | undefined {
        const draft = this.diffTracker.getDraftPreview(document);
        if (draft) {
            return { blocks: draft.blocks, draft: true };
        }
        if (this.diffTracker.isDocumentOutOfSyncWithTrackedChange(document)) {
            return undefined;
        }
        return { blocks: this.diffTracker.getChangeBlocks(document.uri.fsPath), draft: false };
    }

    private applyToEditor(editor: vscode.TextEditor, plainTabs: Set<string>): void {
        const editorKey = editor.document.uri.toString();
        const review = this.shouldRender(editor, plainTabs) ? this.reviewBlocks(editor.document) : undefined;
        if (!review || review.blocks.length === 0) {
            this.clearEditor(editorKey);
            return;
        }

        const filePath = editor.document.uri.fsPath;
        const previous = this.reviews.get(editorKey);
        // An external save reaches the editor and the watcher independently. Between the two
        // events the old and new line numbers disagree. Wait for the matching layout.
        if (previous && !editor.document.isDirty && (previous.stale || previous.blocks !== review.blocks)) {
            const saved = this.diffTracker.getTrackedChange(filePath)?.currentContent;
            if (saved !== undefined && saved.replace(/\r\n?/g, '\n') !== editor.document.getText().replace(/\r\n?/g, '\n')) {
                if (!previous.stale) {
                    previous.stale = true;
                    this.pushStates(editorKey);
                }
                return;
            }
        }
        const tabSize = typeof editor.options.tabSize === 'number' ? editor.options.tabSize : 4;
        const wrap = this.wrapSettings(editor);
        const wrapColumns = this.wrapColumns(editor, wrap);
        const now = Date.now();
        const released = previous?.released.filter(time => now - time < RENDERER_GRACE_MS) ?? [];
        if (previous && (previous.blocks.length > MAX_EDITOR_INSETS || released.length)) {
            const removed = previous.blocks.length - review.blocks.length;
            for (let i = 0; i < removed && released.length < MAX_EDITOR_INSETS - 1; i++) {
                released.push(now);
            }
        }
        const measuring = review.blocks.length > MAX_EDITOR_INSETS &&
            (wrap.mode === 'on' || wrap.mode === 'bounded') && !this.measuredColumns.has(editorKey) && !this.lastColumns;
        const layout = buildInlineReviewLayout({
            blocks: review.blocks,
            insetLimit: measuring ? 1 : MAX_EDITOR_INSETS - released.length,
            cursorLine: editor.selection.active.line + 1,
            tabSize,
            wrap,
            draft: review.draft,
            toolbar: showsFloatingToolbar(),
            wrapColumns,
            canAnchorAfter: line => {
                if (wrapColumns === undefined || line >= editor.document.lineCount) {
                    return true;
                }
                return computeLineBreaks(editor.document.lineAt(line).text, {
                    columns: wrapColumns,
                    tabSize,
                    halfWidth: 1,
                    fullWidth: 2,
                    wrappingIndent: wrap.wrappingIndent,
                    keepAll: wrap.keepAll
                }).breaks.length === 0;
            },
            measuredHeights: this.measuredHeights.get(editorKey),
            strings: {
                previousChange: uiText('previousChange'),
                nextChange: uiText('nextChange'),
                reject: uiText('reject'),
                keep: uiText('keep'),
                rejectThisPending: uiText('rejectThisPending'),
                keepThisPending: uiText('keepThisPending')
            }
        });
        this.reviews.set(editorKey, {
            overflow: new Set(layout.overflowBlockIds),
            released,
            document: editor.document,
            filePath,
            blocks: review.blocks,
            activeBlockId: this.nearestBlockId(editor, review.blocks),
            draft: review.draft,
            version: editor.document.version,
            stale: false,
            hasKnownBaseline: this.diffTracker.hasKnownBaseline(filePath)
        });
        this.unanchoredBlockIds.set(editorKey, new Set(layout.unanchoredBlockIds));
        this.reconcileInsets(editor, layout.specs);
        if (this.proposalFailed) {
            this.clearEditor(editorKey);
            return;
        }
        if (this.onSyntaxChange && layout.specs.some(spec => spec.kind === 'deleted-lines')) {
            this.highlightBaseline(editor.document);
        }
        this.pushStates(editorKey);
        this.noteLayout(editorKey);
    }

    private highlightBaseline(document: vscode.TextDocument): void {
        const key = document.uri.toString();
        const baseline = this.diffTracker.getOriginalContent(document.uri.fsPath);
        if (!baseline || baseline.length > 512 * 1024) {
            this.syntax.delete(key);
            return;
        }
        const language = document.languageId;
        const cached = this.syntax.get(key);
        if (cached?.baseline === baseline && cached.language === language) return;
        const syntax: BaselineSyntax = { baseline, language };
        this.syntax.set(key, syntax);
        const source = baseline.replace(/\r\n?/g, '\n');
        void vscode.languages.computeFullSyntaxHighlighting(source, language).then(result => {
            if (this.syntax.get(key) !== syntax) return;
            syntax.lines = syntaxLines(source, result);
            for (const entry of this.insets.get(key) ?? []) this.pushSyntax(entry);
        }, error => console.warn('Second Glance: syntax highlighting unavailable', error));
    }

    private pushSyntax(entry: ManagedInset): void {
        if (entry.kind !== 'deleted-lines' || entry.disposed) return;
        const key = entry.editor.document.uri.toString();
        const syntax = this.syntax.get(key)?.lines;
        const block = this.reviews.get(key)?.blocks.find(item => item.blockId === entry.blockId);
        if (!syntax || !block) return;
        const lines = block.changes.flatMap(change => change.originalLineNumber === undefined ? [] : [change.originalLineNumber])
            .sort((a, b) => a - b).map(line => syntax[line - 1]);
        void entry.inset.webview.postMessage({ command: 'syntax', lines });
    }

    private noteLayout(editorKey: string): void {
        const rendering = this.reviews.has(editorKey);
        const signature = rendering ? JSON.stringify([
            [...(this.unanchoredBlockIds.get(editorKey) ?? [])],
            [...(this.reviews.get(editorKey)?.overflow ?? [])]
        ]) : undefined;
        if (this.layoutSignatures.get(editorKey) === signature) {
            return;
        }
        if (signature === undefined) {
            this.layoutSignatures.delete(editorKey);
        } else {
            this.layoutSignatures.set(editorKey, signature);
        }
        this.layoutEmitter.fire();
    }

    private wrapSettings(editor: vscode.TextEditor): InlineReviewWrap {
        const config = vscode.workspace.getConfiguration('editor', editor.document);
        const mode = config.get<string>('wordWrap', 'off');
        return {
            mode: mode === 'on' || mode === 'wordWrapColumn' || mode === 'bounded' ? mode : 'off',
            wordWrapColumn: config.get<number>('wordWrapColumn', 80),
            indicator: config.get<boolean>('wordWrapIndicator', false) === true,
            wrappingIndent: config.get<WrappingIndent>('wrappingIndent', 'same'),
            keepAll: config.get<string>('wordBreak', 'normal') === 'keepAll',
            verticalScrollbarWidth: config.get<number>('scrollbar.verticalScrollbarSize', 14)
        };
    }

    /** Columns before a line wraps in this editor, or undefined when it never wraps. */
    private wrapColumns(editor: vscode.TextEditor, wrap: InlineReviewWrap): number | undefined {
        const measured = this.measuredColumns.get(editor.document.uri.toString()) ?? this.lastColumns;
        switch (wrap.mode) {
            case 'off':
                return undefined;
            case 'wordWrapColumn':
                return wrap.wordWrapColumn;
            case 'bounded':
                return Math.min(wrap.wordWrapColumn, measured ?? UNMEASURED_WRAP_COLUMNS);
            default:
                return measured ?? UNMEASURED_WRAP_COLUMNS;
        }
    }

    private onSelectionChanged(editor: vscode.TextEditor): void {
        const editorKey = editor.document.uri.toString();
        const review = this.reviews.get(editorKey);
        if (!review) {
            return;
        }
        const activeBlockId = this.nearestBlockId(editor, review.blocks);
        if (review.activeBlockId === activeBlockId) {
            return;
        }
        if (!review.stale && this.unanchoredBlockIds.get(editorKey)?.size) {
            this.refresh([editor]);
            return;
        }
        review.activeBlockId = activeBlockId;
        this.pushStates(editorKey);
    }

    private nearestBlockId(editor: vscode.TextEditor, blocks: ChangeBlock[]): string {
        return blocks[Math.max(0, nearestBlockIndex(blocks, editor.selection.active.line + 1))].blockId;
    }

    private pushStates(editorKey: string): void {
        const review = this.reviews.get(editorKey);
        for (const entry of this.insets.get(editorKey) ?? []) {
            this.pushState(entry, review);
        }
    }

    private pushState(entry: ManagedInset, review: EditorReview | undefined): void {
        if (entry.disposed || !review) {
            return;
        }
        const index = review.blocks.findIndex(block => block.blockId === entry.blockId);
        const state: InlineReviewInsetState = {
            command: 'state',
            active: entry.blockId === review.activeBlockId,
            stale: review.stale,
            canReview: review.hasKnownBaseline,
            position: uiText('changePosition')
                .replace('{current}', String(index + 1))
                .replace('{total}', String(review.blocks.length))
        };
        void entry.inset.webview.postMessage(state);
    }

    private shouldRender(editor: vscode.TextEditor, plainTabs: Set<string>): boolean {
        if (
            this.proposalFailed ||
            editor.document.uri.scheme !== 'file' ||
            !this.diffTracker.getIsRecording() ||
            getReviewMode() !== 'blocks'
        ) {
            return false;
        }
        return plainTabs.has(plainTabKey(editor.viewColumn, editor.document.uri.fsPath));
    }

    /**
     * Reuse every inset whose html, anchor, and height are unchanged, so cursor moves, saves, and
     * unrelated block edits never reload a webview. Only new or changed blocks get new insets.
     */
    private reconcileInsets(editor: vscode.TextEditor, specs: InlineReviewInsetSpec[]): void {
        const editorKey = editor.document.uri.toString();
        const reusable = new Map<string, ManagedInset[]>();
        const stale: ManagedInset[] = [];
        for (const entry of this.insets.get(editorKey) ?? []) {
            if (entry.disposed || entry.editor !== editor || entry.afterLine === undefined) {
                stale.push(entry);
                continue;
            }
            const identity = `${entry.specKey}|${entry.afterLine}|${entry.height}`;
            reusable.set(identity, [...(reusable.get(identity) ?? []), entry]);
        }

        const next: ManagedInset[] = [];
        for (const spec of specs) {
            const previous = reusable.get(`${spec.key}|${spec.afterLine}|${spec.height}`)?.shift();
            if (previous) {
                previous.blockId = spec.blockId;
                previous.measureKey = spec.measureKey;
                next.push(previous);
                continue;
            }
            const created = this.createInset(editor, spec);
            if (!created) {
                this.disposeInsetList(next);
                this.disposeInsetList([...[...reusable.values()].flat(), ...stale]);
                this.insets.delete(editorKey);
                return;
            }
            next.push(created);
        }

        this.disposeInsetList([...[...reusable.values()].flat(), ...stale]);
        this.insets.set(editorKey, next);
    }

    private createInset(editor: vscode.TextEditor, spec: InlineReviewInsetSpec): ManagedInset | undefined {
        try {
            const inset = vscode.window.createWebviewTextEditorInset(
                editor,
                spec.afterLine,
                spec.height,
                { enableScripts: true }
            );
            inset.webview.html = spec.html;
            const entry: ManagedInset = {
                specKey: spec.key,
                measureKey: spec.measureKey,
                kind: spec.kind,
                blockId: spec.blockId,
                afterLine: spec.afterLine,
                height: spec.height,
                editor,
                inset,
                messageDisposable: undefined as unknown as vscode.Disposable,
                disposeDisposable: undefined as unknown as vscode.Disposable,
                disposed: false
            };
            entry.messageDisposable = inset.webview.onDidReceiveMessage(message => {
                void this.handleMessage(editor, entry, message as InsetMessage);
            });
            entry.disposeDisposable = inset.onDidDispose(() => {
                entry.disposed = true;
            });
            return entry;
        } catch (error) {
            this.proposalFailed = true;
            if (!this.proposalWarningShown) {
                this.proposalWarningShown = true;
                const configure = uiText('configure');
                void vscode.window.showWarningMessage(
                    uiText('inlineReviewProposalUnavailable'),
                    configure
                ).then(choice => choice === configure
                    ? vscode.commands.executeCommand('secondGlance.configureProposedApi')
                    : undefined);
            }
            console.warn('Second Glance: editorInsets is unavailable.', error);
            return undefined;
        }
    }

    private async handleMessage(editor: vscode.TextEditor, entry: ManagedInset, message: InsetMessage): Promise<void> {
        const editorKey = editor.document.uri.toString();
        const review = this.reviews.get(editorKey);
        switch (message.command) {
            case 'ready':
                this.pushState(entry, review);
                this.pushSyntax(entry);
                break;
            case 'measure':
                this.applyMeasurement(editor, entry.measureKey, message);
                break;
            case 'keepBlock':
            case 'rejectBlock': {
                if (!review || review.stale) {
                    break;
                }
                const keep = message.command === 'keepBlock';
                if (!review.draft) {
                    await vscode.commands.executeCommand(keep ? 'secondGlance.keepBlock' : 'secondGlance.revertBlock', review.filePath, entry.blockId);
                    break;
                }
                // Unsaved draft: Reject edits the buffer only; Keep saves first, then keeps.
                await vscode.commands.executeCommand(keep ? 'secondGlance.keepDraftBlock' : 'secondGlance.rejectDraftBlock',
                    review.document.uri, entry.blockId, review.version);
                break;
            }
            case 'previousBlock':
            case 'nextBlock': {
                const block = review?.blocks.find(candidate => candidate.blockId === entry.blockId);
                if (!review || !block) {
                    break;
                }
                const line = message.command === 'nextBlock'
                    ? Math.max(block.startLine, block.endLine)
                    : Math.min(block.startLine, block.endLine);
                const target = review.blocks[adjacentBlockIndex(review.blocks, line, message.command === 'nextBlock' ? 'next' : 'previous')];
                await vscode.commands.executeCommand('secondGlance.goToBlock', review.filePath, target.blockId);
                break;
            }
        }
    }

    /**
     * Insets have a fixed height in lines, but only the webview knows how its wrapped old text
     * lays out. Re-render when the reported rows or editor text columns differ from the model.
     */
    private applyMeasurement(editor: vscode.TextEditor, measureKey: string, message: InsetMessage): void {
        const editorKey = editor.document.uri.toString();
        let changed = false;
        if (typeof message.rows === 'number' && message.rows > 0) {
            const heights = this.measuredHeights.get(editorKey) ?? new Map<string, number>();
            this.measuredHeights.set(editorKey, heights);
            heights.set(measureKey, message.rows);
            changed = (this.insets.get(editorKey) ?? []).some(candidate =>
                candidate.measureKey === measureKey && candidate.height !== message.rows
            );
        }
        if (typeof message.columns === 'number' && message.columns > 0) {
            const previous = this.measuredColumns.get(editorKey);
            this.measuredColumns.set(editorKey, message.columns);
            this.lastColumns = message.columns;
            changed = changed || previous !== message.columns;
        }
        if (changed) {
            this.refresh([editor]);
        }
    }

    private clearEditor(editorKey: string): void {
        const entries = this.insets.get(editorKey);
        this.reviews.delete(editorKey);
        this.syntax.delete(editorKey);
        this.unanchoredBlockIds.delete(editorKey);
        if (entries) {
            this.disposeInsetList(entries);
            this.insets.delete(editorKey);
        }
        this.noteLayout(editorKey);
    }

    private disposeInsetList(entries: ManagedInset[]): void {
        for (const entry of entries) {
            entry.messageDisposable.dispose();
            entry.disposeDisposable.dispose();
            // VS Code disposes the insets of a hidden editor itself, before telling us.
            if (!entry.disposed && vscode.window.visibleTextEditors.includes(entry.editor)) {
                entry.inset.dispose();
            }
        }
    }

    /**
     * Groups whose active tab is the plain editor of a working file. Insets belong only there: the
     * modified side of a native diff is an editor of the same document, but the diff draws its own
     * old lines, and its editors do not report a view column to tell them apart.
     */
    private visiblePlainTabs(): Set<string> {
        const result = new Set<string>();
        for (const group of vscode.window.tabGroups.all) {
            const input = group.activeTab?.input;
            if (input instanceof vscode.TabInputText && input.uri.scheme === 'file') {
                result.add(plainTabKey(group.viewColumn, input.uri.fsPath));
            }
        }
        return result;
    }
}
