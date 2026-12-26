import { diffInline } from './inlineDiff';
import type { ChangeBlock } from '../packages/core';
import { computeLineBreaks, WrappingIndent } from './lineBreaks';

/**
 * `deleted-lines` shows the baseline text with its toolbar beside or below the last display row.
 * `hunk-toolbar` is a one-row inset holding only the toolbar of a pure insertion.
 */
export type InlineReviewInsetKind = 'deleted-lines' | 'hunk-toolbar';

export interface InlineReviewInsetSpec {
    /** Identity of the rendered webview: equal keys render identical html. */
    key: string;
    /** Stable identity for measured heights. */
    measureKey: string;
    blockId: string;
    kind: InlineReviewInsetKind;
    afterLine: number;
    height: number;
    html: string;
}

/** Editor wrapping settings the inset replicates so old text breaks where the editor would. */
export interface InlineReviewWrap {
    mode: 'off' | 'on' | 'wordWrapColumn' | 'bounded';
    wordWrapColumn: number;
    /** `editor.wordWrapIndicator` costs one column. */
    indicator: boolean;
    wrappingIndent: WrappingIndent;
    keepAll: boolean;
    verticalScrollbarWidth: number;
}

export interface InlineReviewModelOptions {
    blocks: ChangeBlock[];
    /** One-based line of the editor cursor, independent of scrolling. */
    cursorLine?: number;
    insetLimit?: number;
    tabSize: number;
    wrap: InlineReviewWrap;
    /** Draft preview of an unsaved buffer; pure insertions get no toolbar row while typing. */
    draft?: boolean;
    /** Whether blocks carry the floating Keep/Reject toolbar; without it pure insertions get no inset. Default true. */
    toolbar?: boolean;
    strings?: InlineReviewStrings;
    /** Text columns before the editor wraps, as last measured; undefined when lines never wrap. */
    wrapColumns?: number;
    /** Whether an inset after this 0-based line stays below the whole line (the line cannot wrap). */
    canAnchorAfter?: (line: number) => boolean;
    /** Row counts reported by rendered insets, keyed by `measureKey`. */
    measuredHeights?: ReadonlyMap<string, number>;
}

export interface InlineReviewStrings {
    previousChange: string;
    nextChange: string;
    reject: string;
    keep: string;
    rejectThisPending: string;
    keepThisPending: string;
}

const englishStrings: InlineReviewStrings = {
    previousChange: 'Previous change',
    nextChange: 'Next change',
    reject: 'Reject',
    keep: 'Keep',
    rejectThisPending: 'Reject this pending change',
    keepThisPending: 'Keep this pending change'
};

/** Per-inset state the host pushes without re-rendering the webview. */
export interface InlineReviewInsetState {
    command: 'state';
    active: boolean;
    /** The buffer changed since this layout; hide actions until the refresh. */
    stale: boolean;
    canReview: boolean;
    position: string;
}

type BlockSpan = Pick<ChangeBlock, 'startLine' | 'endLine'>;

/** Content changes share pre-edit coordinates. An edit touching the anchor needs a fresh inset. */
export function shiftedInsetLine(
    line: number,
    changes: readonly { range: { start: { line: number }; end: { line: number } }; text: string }[]
): number | undefined {
    let delta = 0;
    for (const { range, text } of changes) {
        if (range.start.line > line) {
            continue;
        }
        if (range.end.line >= line) {
            return undefined;
        }
        delta += (text.match(/\r\n?|\n/g)?.length ?? 0) - (range.end.line - range.start.line);
    }
    return line + delta;
}

function blockBounds(block: BlockSpan): [number, number] {
    return [Math.min(block.startLine, block.endLine), Math.max(block.startLine, block.endLine)];
}

/**
 * Blocks touching the 1-based lines `from`–`to`. A deleted block sits between two lines, so when
 * none touches, the nearest block still counts if it is on an adjacent line.
 */
export function blocksAtLines<T extends BlockSpan>(blocks: T[], from: number, to: number): T[] {
    const touching = blocks.filter(block => {
        const [start, end] = blockBounds(block);
        return start <= to && end >= from;
    });
    if (touching.length > 0) {
        return touching;
    }
    const index = nearestBlockIndex(blocks, from);
    if (index < 0) {
        return [];
    }
    const [start, end] = blockBounds(blocks[index]);
    return from >= start - 1 && to <= end + 1 ? [blocks[index]] : [];
}

/** Index of the block containing, or closest to, a 1-based line; -1 when there are no blocks. */
export function nearestBlockIndex(blocks: BlockSpan[], line: number): number {
    let nearest = -1;
    let nearestDistance = Number.POSITIVE_INFINITY;
    blocks.forEach((block, index) => {
        const [start, end] = blockBounds(block);
        const distance = line < start ? start - line : line > end ? line - end : 0;
        if (distance < nearestDistance) {
            nearest = index;
            nearestDistance = distance;
        }
    });
    return nearest;
}

/** The next or previous block relative to a 1-based line, wrapping at either end. */
export function adjacentBlockIndex(blocks: BlockSpan[], line: number, direction: 'next' | 'previous'): number {
    if (blocks.length === 0) {
        return -1;
    }
    if (direction === 'next') {
        const next = blocks.findIndex(block => blockBounds(block)[0] > line);
        return next >= 0 ? next : 0;
    }
    for (let index = blocks.length - 1; index >= 0; index--) {
        if (blockBounds(blocks[index])[1] < line) {
            return index;
        }
    }
    return blocks.length - 1;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** JSON that is safe inside an inline <script>. */
function scriptJson(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

const WIDE_CHARACTER = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;

/** Editor display width of a line: tabs expand to tab stops and East Asian wide characters count twice. */
export function displayWidth(text: string, tabSize: number): number {
    let width = 0;
    for (const char of text) {
        if (char === '\t') {
            width += tabSize - (width % tabSize);
        } else if (WIDE_CHARACTER.test(char) || char.codePointAt(0)! >= 0x20000) {
            width += 2;
        } else {
            width += 1;
        }
    }
    return width;
}

function hashText(value: string): string {
    let hash = 5381;
    for (let index = 0; index < value.length; index++) {
        hash = ((hash << 5) + hash + value.charCodeAt(index)) | 0;
    }
    return (hash >>> 0).toString(36);
}

function button(command: string, label: string, title: string, className: string): string {
    return `<button data-command="${command}" class="${className}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${label}</button>`;
}

function toolbarHtml(strings: InlineReviewStrings): string {
    return `<div class="bar" id="bar">`
        + `<div class="nav">${button('previousBlock', '&#8593;', strings.previousChange, 'icon')}`
        + `<span class="counter" id="counter"></span>`
        + `${button('nextBlock', '&#8595;', strings.nextChange, 'icon')}</div>`
        + `<div class="actions" id="actions">${button('rejectBlock', escapeHtml(strings.reject), strings.rejectThisPending, 'reject')}`
        + `${button('keepBlock', escapeHtml(strings.keep), strings.keepThisPending, 'keep')}</div>`
        + `</div>`;
}

/** A baseline line as text segments; `true` marks words that the edit removed. */
type OldLine = Array<[string, boolean]>;

/**
 * The script lays old text out row by row with the editor's own soft-wrap algorithm, sized from
 * the inset width the way VS Code sizes its wrapping column, and reports rows and columns so the
 * host can correct the inset height. Review state arrives by message, so moving the cursor
 * between blocks never reloads a webview.
 */
function insetScript(oldLines: OldLine[], heightLines: number, tabSize: number, wrap: InlineReviewWrap): string {
    return `<script>
const vscode = acquireVsCodeApi();
const oldLines = ${scriptJson(oldLines)};
let displayLines = oldLines;
const heightLines = ${heightLines};
const tabSize = ${tabSize};
const wrap = ${scriptJson(wrap)};
const bar = document.getElementById('bar');
const counter = document.getElementById('counter');
const actions = document.getElementById('actions');
${computeLineBreaks.toString()}
document.addEventListener('click', event => {
  const target = event.target instanceof Element ? event.target.closest('button[data-command]') : null;
  if (target) vscode.postMessage({ command: target.dataset.command });
});
window.addEventListener('message', event => {
  const state = event.data;
  if (state?.command === 'syntax') {
    displayLines = oldLines.map((segments, i) => colorSegments(segments, state.lines[i]));
    layout();
    return;
  }
  if (!state || state.command !== 'state' || !bar) return;
  bar.classList.toggle('active', state.active);
  bar.classList.toggle('stale', state.stale);
  const hideActions = !state.canReview;
  if (counter.textContent !== state.position || actions.hidden !== hideActions) {
    actions.hidden = hideActions;
    counter.textContent = state.position;
    if (oldLines.length) layout();
  }
});
function charWidth(text) {
  const probe = document.getElementById('probe');
  probe.textContent = text.repeat(50);
  return probe.getBoundingClientRect().width / 50;
}
function wrappingColumn(halfWidth) {
  if (wrap.mode === 'off') return -1;
  if (wrap.mode === 'wordWrapColumn') return wrap.wordWrapColumn;
  const viewport = Math.max(1, Math.floor((window.innerWidth - wrap.verticalScrollbarWidth - 2) / halfWidth) - (wrap.indicator ? 1 : 0));
  return wrap.mode === 'bounded' ? Math.min(viewport, wrap.wordWrapColumn) : viewport;
}
// Split at token boundaries without changing the text or the diff background.
function colorSegments(segments, colors) {
  if (!colors?.length) return segments;
  let offset = 0, token = 0;
  const result = [];
  for (const [text, removed] of segments) {
    const start = offset, end = start + text.length;
    while (offset < end) {
      const [boundary, color] = colors[token];
      const next = Math.min(end, boundary);
      result.push([text.slice(offset - start, next - start), removed, color]);
      offset = next;
      if (offset === boundary) token++;
    }
  }
  return result;
}
function rowElement(segments, indentPx) {
  const row = document.createElement('div');
  row.className = 'deleted-line';
  if (indentPx) row.style.paddingLeft = indentPx + 'px';
  for (const [text, removed, color] of segments) {
    if (!text) continue;
    const span = document.createElement('span');
    if (color) span.style.color = color;
    if (removed) span.className = 'content';
    span.textContent = text;
    row.appendChild(span);
  }
  return row;
}
function sliceSegments(segments, start, end) {
  const result = [];
  let offset = 0;
  for (const [text, removed, color] of segments) {
    const from = Math.max(start, offset), to = Math.min(end, offset + text.length);
    if (from < to) result.push([text.slice(from - offset, to - offset), removed, color]);
    offset += text.length;
  }
  return result;
}
let lastReport = '';
// Without wrapping, VS Code stretches the inset across the entire horizontal scroll area.
// Measure the part the editor actually shows, even when only the editor pane is resized.
let clippedRight = 0;
if (bar && oldLines.length && wrap.mode === 'off') {
  clippedRight = undefined;
  new IntersectionObserver(([entry]) => {
    if (!entry.intersectionRect.width) return;
    const clipped = entry.boundingClientRect.width - entry.intersectionRect.width;
    if (clipped === clippedRight) return;
    clippedRight = clipped;
    layout();
  }, { threshold: Array.from({ length: 1001 }, (_, i) => i / 1000) }).observe(document.body);
}
function layout() {
  if (!window.innerHeight || !window.innerWidth) return;
  // Wait for the localized counter and actions before reporting the first height.
  if (clippedRight === undefined || (bar && oldLines.length && !counter.textContent)) return;
  const lineHeight = window.innerHeight / heightLines;
  document.documentElement.style.setProperty('--lh', lineHeight + 'px');
  const halfWidth = charWidth('n');
  const fullWidth = charWidth('\\uff4d');
  const columns = wrappingColumn(halfWidth);
  const rowsElement = document.getElementById('rows');
  const rows = [];
  for (const segments of displayLines) {
    const text = segments.map(segment => segment[0]).join('');
    const { breaks, indent } = computeLineBreaks(text, {
      columns, tabSize, halfWidth, fullWidth, wrappingIndent: wrap.wrappingIndent, keepAll: wrap.keepAll
    });
    const offsets = [0, ...breaks, text.length];
    for (let index = 0; index < offsets.length - 1; index++) {
      rows.push(rowElement(sliceSegments(segments, offsets[index], offsets[index + 1]), index > 0 ? indent * halfWidth : 0));
    }
  }
  rowsElement.replaceChildren();
  for (const row of rows) rowsElement.appendChild(row);
  let rowCount = Math.max(1, rows.length);
  if (bar && rows.length) {
    bar.style.marginRight = clippedRight + 'px';
    const textRight = rows[rows.length - 1].getBoundingClientRect().right;
    if (textRight + 8 > bar.getBoundingClientRect().left) rowCount++;
    bar.style.top = (rowCount - 1) * lineHeight + 'px';
  }
  const report = rowCount + ':' + columns;
  if (report === lastReport) return;
  lastReport = report;
  vscode.postMessage({ command: 'measure', rows: rowCount, columns });
}
new ResizeObserver(layout).observe(document.body);
layout();
vscode.postMessage({ command: 'ready' });
</script>`;
}

function insetHtml(
    kind: InlineReviewInsetKind,
    toolbar: string,
    oldLines: OldLine[],
    heightLines: number,
    tabSize: number,
    wrap: InlineReviewWrap
): string {
    const toolbarRight = wrap.verticalScrollbarWidth + 10;
    return `<!DOCTYPE html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
:root { --lh: var(--vscode-editor-line-height, 20px); }
html, body { height: 100%; overflow: hidden; }
body { position: relative; color: var(--vscode-editor-foreground); background: transparent; font-family: var(--vscode-font-family, sans-serif); }
#rows, #probe { font-family: var(--vscode-editor-font-family, monospace); font-size: var(--vscode-editor-font-size, 13px); font-weight: var(--vscode-editor-font-weight, normal); font-feature-settings: var(--vscode-editor-font-feature-settings, normal); tab-size: ${tabSize}; }
#rows { line-height: var(--lh); }
#rows:not(:empty) { min-height: 100%; background: var(--vscode-diffEditor-removedLineBackground, rgba(248,81,73,.14)); }
.deleted-line { height: var(--lh); white-space: pre; overflow: hidden; }
.deleted-line:last-child { width: max-content; }
#rows:not(:empty) + .bar { overflow: hidden; }
.content { background: var(--vscode-diffEditor-removedTextBackground, rgba(248,81,73,.22)); }
#probe { position: absolute; visibility: hidden; white-space: pre; }
.bar { position: absolute; top: 0; right: ${toolbarRight}px; height: var(--lh); display: flex; align-items: center; gap: 4px; padding: 0 4px 1px; border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, rgba(128,128,128,.35))); border-top: 0; border-radius: 0 0 6px 6px; background: var(--vscode-editor-background); box-shadow: 0 2px 6px var(--vscode-widget-shadow, rgba(0,0,0,.18)); font-size: var(--vscode-editor-font-size, 13px); }
${kind === 'hunk-toolbar' ? '.bar:not(.active) { opacity: .55; }' : 'body:not(:hover) .bar:not(.active) { visibility: hidden; }'}
.bar.stale { visibility: hidden; }
.nav, .actions { display: inline-flex; align-items: center; gap: 2px; }
.actions[hidden] { display: none; }
.counter { padding: 0 4px; color: var(--vscode-descriptionForeground); white-space: nowrap; font-variant-numeric: tabular-nums; }
button { height: calc(var(--lh) - 2px); min-height: 20px; padding: 0 12px; border: 0; border-radius: 4px; cursor: pointer; font: inherit; color: var(--vscode-foreground); background: transparent; white-space: nowrap; }
button:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.2)); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.icon { padding: 0 6px; color: var(--vscode-descriptionForeground); }
.keep { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
.keep:hover { background: var(--vscode-button-hoverBackground); }
</style></head><body><div id="rows"></div>${toolbar}<span id="probe" aria-hidden="true"></span>
${insetScript(oldLines, heightLines, tabSize, wrap)}
</body></html>`;
}

/**
 * Baseline text replaced by a block. For a modified line only the text that changed is
 * emphasized. Nearby edits share a highlight and deleted lines are emphasized whole.
 */
function oldLinesForBlock(block: ChangeBlock): OldLine[] {
    // Unpaired deletions can precede the matched lines in the baseline.
    const ordered = [...block.changes].sort((a, b) => (a.originalLineNumber ?? Infinity) - (b.originalLineNumber ?? Infinity));
    return ordered.flatMap(change => {
        if ((change.type !== 'deleted' && change.type !== 'modified') || change.oldText === undefined) {
            return [];
        }
        return change.oldText.split(/\r\n|\r|\n/).map((text): OldLine => {
            if (change.type !== 'modified' || change.newText === undefined || change.oldText!.includes('\n')) {
                return [[text, true]];
            }
            return diffInline(text, change.newText)
                .filter(part => !part.added)
                .map((part): [string, boolean] => [part.value, part.removed === true]);
        });
    });
}

function estimatedRows(oldLines: OldLine[], options: InlineReviewModelOptions): number {
    return oldLines.reduce((rows, segments) => {
        const text = segments.map(segment => segment[0]).join('');
        if (options.wrapColumns === undefined) {
            return rows + 1;
        }
        const { breaks } = computeLineBreaks(text, {
            columns: options.wrapColumns,
            tabSize: options.tabSize,
            halfWidth: 1,
            fullWidth: 2,
            wrappingIndent: options.wrap.wrappingIndent,
            keepAll: options.wrap.keepAll
        });
        return rows + 1 + breaks.length;
    }, 0);
}

export interface InlineReviewLayout {
    specs: InlineReviewInsetSpec[];
    /** Old text that can be brought into the inset budget with a CodeLens action. */
    overflowBlockIds: string[];
    /** Blocks left to CodeLens because of wrapping or the per-editor inset limit. */
    unanchoredBlockIds: string[];
}

// Even an empty inset starts a renderer. Keep the layout fixed while scrolling.
export const MAX_EDITOR_INSETS = 12;

export function buildInlineReviewLayout(options: InlineReviewModelOptions): InlineReviewLayout {
    const { blocks, tabSize, wrap } = options;
    const strings = options.strings ?? englishStrings;
    const layout: InlineReviewLayout = { specs: [], unanchoredBlockIds: [], overflowBlockIds: [] };
    const candidates: { block: ChangeBlock; afterLine: number; distance: number }[] = [];
    const cursor = options.cursorLine ?? 1;

    for (const block of blocks) {
        // Insets sit after the line before the block. VS Code anchors them after that line's first
        // display row, so a wrapping anchor would split it. Then the inset goes below the block's own
        // last line instead; a block with no line of its own, or ending in a wrapping line, falls back
        // to CodeLens.
        let afterLine = Math.max(-1, block.startLine - 2);
        if (afterLine >= 0 && options.canAnchorAfter && !options.canAnchorAfter(afterLine)) {
            const lastLine = block.endLine - 1;
            const hasCurrentLines = block.changes.some(change => change.type !== 'deleted');
            if (!hasCurrentLines || lastLine < afterLine || !options.canAnchorAfter(lastLine)) {
                layout.unanchoredBlockIds.push(block.blockId);
                continue;
            }
            afterLine = lastLine;
        }

        if (block.type === 'added' && (options.draft || options.toolbar === false)) {
            // A toolbar row appearing above every newly typed line would push text while typing.
            continue;
        }
        const [start, end] = blockBounds(block);
        candidates.push({ block, afterLine, distance: Math.max(0, start - cursor, cursor - end) });
    }

    const limit = options.insetLimit ?? MAX_EDITOR_INSETS;
    const nearest = candidates.length > limit
        ? new Set([...candidates].sort((a, b) => a.distance - b.distance).slice(0, limit))
        : undefined;
    for (const candidate of candidates) {
        const { block, afterLine } = candidate;
        if (nearest && !nearest.has(candidate)) {
            layout.unanchoredBlockIds.push(block.blockId);
            if (block.type !== 'added') {
                layout.overflowBlockIds.push(block.blockId);
            }
            continue;
        }
        const oldLines = oldLinesForBlock(block);
        const kind: InlineReviewInsetKind = oldLines.length > 0 ? 'deleted-lines' : 'hunk-toolbar';
        // Tabular digits keep the counter width stable when blocks move or are renumbered.
        const digits = oldLines.length && options.toolbar !== false
            ? String(block.blockIndex + 1).length + String(blocks.length).length : 0;
        const measureKey = `${kind}:${digits}:${hashText(JSON.stringify(oldLines))}`;
        const rows = kind === 'hunk-toolbar' ? 1 : estimatedRows(oldLines, options);
        const height = Math.max(1, options.measuredHeights?.get(measureKey) ?? rows);
        const toolbar = options.toolbar === false ? '' : toolbarHtml(strings);
        const html = insetHtml(kind, toolbar, oldLines, height, tabSize, wrap);
        layout.specs.push({ key: hashText(html), measureKey, blockId: block.blockId, kind, afterLine, height, html });
    }
    return layout;
}

export function buildInlineReviewInsetSpecs(options: InlineReviewModelOptions): InlineReviewInsetSpec[] {
    return buildInlineReviewLayout(options).specs;
}
