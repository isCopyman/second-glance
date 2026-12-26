import {
    FileDiff,
    parseDiffFromFile,
    type FileContents,
    type FileDiffMetadata
} from '@pierre/diffs';
import { getBlockAnnotations } from '../reviewAnnotations';
import type {
    ReviewBootstrap,
    ReviewHostToWebviewMessage,
    ReviewMutationCommand,
    ReviewMutationRequest,
    ReviewStyle,
    ReviewWebviewToHostMessage
} from '../reviewWebviewProtocol';

type ReviewAnnotationMetadata = { blockId: string; blockIndex: number };

declare const acquireVsCodeApi: () => { postMessage(message: ReviewWebviewToHostMessage): void };
declare global {
    interface Window {
        secondGlanceReviewBootstrap?: ReviewBootstrap;
    }
}

const bootstrapData = window.secondGlanceReviewBootstrap;
if (!bootstrapData) {
    throw new Error('Missing Second Glance WebView bootstrap data.');
}
const bootstrap: ReviewBootstrap = bootstrapData;
const strings = bootstrap.strings;

function format(template: string, values: Record<string, string | number>): string {
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
        Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match
    );
}

const vscode = acquireVsCodeApi();

function requireElement<T extends HTMLElement>(id: string): T {
    const element = document.getElementById(id);
    if (!element) {
        throw new Error(`Missing Second Glance WebView element: ${id}`);
    }
    return element as T;
}

const container = requireElement<HTMLDivElement>('diff-container');
const overviewRuler = requireElement<HTMLDivElement>('diff-overview-ruler');
const overviewViewport = requireElement<HTMLDivElement>('diff-overview-viewport');
const btnSplit = requireElement<HTMLButtonElement>('btn-split');
const btnUnified = requireElement<HTMLButtonElement>('btn-unified');
const btnWrap = requireElement<HTMLButtonElement>('btn-wrap');
const btnExpand = requireElement<HTMLButtonElement>('btn-expand');
const btnKeepAll = requireElement<HTMLButtonElement>('btn-keep-all');
const btnRejectAll = requireElement<HTMLButtonElement>('btn-reject-all');
const toolbarBlockNav = requireElement<HTMLDivElement>('toolbar-block-nav');
const toolbarNavCount = requireElement<HTMLSpanElement>('toolbar-nav-count');
const btnToolbarPrev = requireElement<HTMLButtonElement>('btn-toolbar-prev');
const btnToolbarNext = requireElement<HTMLButtonElement>('btn-toolbar-next');

let filePath = bootstrap.filePath;

const oldFile: FileContents = {
    name: bootstrap.fileName,
    contents: bootstrap.originalContent,
    lang: bootstrap.lang
};

const newFile: FileContents = {
    name: bootstrap.fileName,
    contents: bootstrap.currentContent,
    lang: bootstrap.lang
};

// Change blocks from diffTracker - source of truth for indexing
let changeBlocks = bootstrap.changeBlocks;
let hasKnownBaseline = bootstrap.hasKnownBaseline;

let currentStyle = bootstrap.initialStyle;
let currentWrap = bootstrap.initialWrap;
let currentExpandAll = bootstrap.initialExpandAll;
let fileDiffInstance: FileDiff<ReviewAnnotationMetadata> | null = null;
let fileDiffMeta: FileDiffMetadata | null = null;
let pendingMutationRequestId: string | null = null;
let pendingGlobalActionRequestId: string | null = null;
let waitingForRefresh = false;
let requestSequence = 0;
let overviewRulerUpdateFrame = 0;
let currentActiveBlockIndex = 0;
const pendingBlockActions = new Set<string>();
const pendingRequests = new Map<string, ReviewMutationRequest>();

const DEBUG_ACTION_FLOW = false;

function debugActionFlow(message: string, data: unknown): void {
    if (!DEBUG_ACTION_FLOW) {
        return;
    }
    console.debug('[second-glance][action-flow]', message, data);
}

function createRequestId(command: ReviewMutationCommand, blockId?: string): string {
    requestSequence += 1;
    return command + ':' + (blockId || 'global') + ':' + Date.now() + ':' + requestSequence;
}

function isMutationLocked(): boolean {
    return pendingMutationRequestId !== null || waitingForRefresh;
}

function setToolbarButtonsDisabled(disabled: boolean): void {
    btnKeepAll.disabled = disabled;
    btnRejectAll.disabled = disabled || !hasKnownBaseline;
}

function updateToolbarMutationState(): void {
    const keepAllLabel = hasKnownBaseline
        ? strings.keepEveryPendingInFile
        : strings.keepAndSetBaseline;
    btnKeepAll.title = keepAllLabel;
    btnKeepAll.dataset.tooltip = keepAllLabel;
    btnKeepAll.setAttribute('aria-label', keepAllLabel);
    btnRejectAll.hidden = !hasKnownBaseline;
    setToolbarButtonsDisabled(isMutationLocked());
}

function setBlockWrapperBusy(wrapper: HTMLElement, busy: boolean): void {
    if (!wrapper) {
        return;
    }
    wrapper.classList.toggle('is-busy', busy);
    const buttons = wrapper.querySelectorAll('button');
    buttons.forEach(button => {
        button.disabled = busy;
    });
}

function beginMutation(requestId: string, meta: ReviewMutationRequest): void {
    pendingMutationRequestId = requestId;
    pendingRequests.set(requestId, meta);
    if (meta.scope === 'block' && meta.blockId) {
        pendingBlockActions.add(meta.blockId);
    }
    if (meta.scope === 'global') {
        pendingGlobalActionRequestId = requestId;
    }
    updateToolbarMutationState();
    debugActionFlow('begin', {
        requestId,
        ...meta,
        changeBlocks: changeBlocks.length
    });
}

function sendBlockMutation(
    command: 'revertBlock' | 'keepBlock',
    blockId: string,
    wrapper: HTMLElement
): void {
    if (!hasKnownBaseline || !blockId || isMutationLocked()) {
        return;
    }

    const requestId = createRequestId(command, blockId);
    beginMutation(requestId, { scope: 'block', blockId, command });
    setBlockWrapperBusy(wrapper, true);

    vscode.postMessage({
        command,
        filePath: filePath,
        changeBlockId: blockId,
        requestId
    });
}

function sendGlobalMutation(command: 'revertAll' | 'keepAll'): void {
    if (isMutationLocked() || (command === 'revertAll' && !hasKnownBaseline)) {
        return;
    }

    const requestId = createRequestId(command, 'global');
    beginMutation(requestId, { scope: 'global', command });

    vscode.postMessage({
        command,
        filePath: filePath,
        requestId
    });
}

function getChangeBlockById(blockId: string) {
    return changeBlocks.find(block => block && block.blockId === blockId);
}

function getBlockAnchor(blockId: string): HTMLElement | undefined {
    const anchors = container.querySelectorAll<HTMLElement>('.hunk-actions[data-change-block-id]');
    for (const anchor of anchors) {
        if (anchor.dataset.changeBlockId === blockId) {
            return anchor;
        }
    }

    return undefined;
}

function clearOverviewRuler(): void {
    overviewRuler.replaceChildren(overviewViewport);
    overviewRuler.classList.add('is-empty');
    syncOverviewViewport();
}

function syncOverviewViewport(): void {
    const rulerHeight = overviewRuler.clientHeight;
    if (rulerHeight <= 0) {
        return;
    }

    const scrollHeight = container.scrollHeight;
    const viewportHeight = container.clientHeight;
    if (scrollHeight <= 0 || viewportHeight <= 0 || scrollHeight <= viewportHeight) {
        overviewViewport.style.top = '0px';
        overviewViewport.style.height = rulerHeight + 'px';
        return;
    }

    const viewportIndicatorHeight = Math.max(12, Math.round((viewportHeight / scrollHeight) * rulerHeight));
    const maxIndicatorTop = Math.max(0, rulerHeight - viewportIndicatorHeight);
    const indicatorTop = Math.min(
        maxIndicatorTop,
        Math.round((container.scrollTop / scrollHeight) * rulerHeight)
    );

    overviewViewport.style.top = indicatorTop + 'px';
    overviewViewport.style.height = viewportIndicatorHeight + 'px';
}

function updateToolbarBlockNavigation(): void {
    const blockCount = Array.isArray(changeBlocks) ? changeBlocks.length : 0;
    toolbarBlockNav.hidden = blockCount === 0;
    if (blockCount === 0) {
        currentActiveBlockIndex = 0;
        toolbarNavCount.textContent = format(strings.changePosition, { current: 0, total: 0 });
        return;
    }

    currentActiveBlockIndex = Math.max(0, Math.min(currentActiveBlockIndex, blockCount - 1));
    toolbarNavCount.textContent = format(strings.changePosition, {
        current: currentActiveBlockIndex + 1,
        total: blockCount
    });
    btnToolbarPrev.disabled = currentActiveBlockIndex === 0;
    btnToolbarNext.disabled = currentActiveBlockIndex === blockCount - 1;
}

function scrollToChangeBlock(blockId: string): void {
    const anchor = getBlockAnchor(blockId);
    if (!anchor) {
        return;
    }

    const blockIndex = changeBlocks.findIndex(block => block && block.blockId === blockId);
    if (blockIndex >= 0) {
        currentActiveBlockIndex = blockIndex;
        updateToolbarBlockNavigation();
    }

    const containerRect = container.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const targetTop = anchorRect.top - containerRect.top + container.scrollTop - 24;
    container.scrollTo({
        top: Math.max(0, targetTop),
        behavior: 'smooth'
    });
}

function createOverviewMarker(
    block: typeof changeBlocks[number],
    top: number,
    height: number
): HTMLButtonElement {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'overview-marker';
    marker.dataset.changeBlockId = block.blockId;
    marker.dataset.changeType = block.type;
    marker.style.top = top + 'px';
    marker.style.height = height + 'px';

    const blockNumber = Number.isFinite(block.blockIndex) ? block.blockIndex + 1 : '?';
    const label = format(strings.goToChangeBlock, {
        type: strings.changeTypes[block.type],
        index: blockNumber
    });
    marker.title = label;
    marker.setAttribute('aria-label', label);
    marker.addEventListener('click', () => scrollToChangeBlock(block.blockId));
    marker.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            scrollToChangeBlock(block.blockId);
        }
    });

    return marker;
}

function renderOverviewRuler(): void {
    overviewRulerUpdateFrame = 0;
    clearOverviewRuler();

    if (!Array.isArray(changeBlocks) || changeBlocks.length === 0) {
        return;
    }

    const rulerHeight = overviewRuler.clientHeight;
    const scrollHeight = container.scrollHeight;
    if (rulerHeight <= 0 || scrollHeight <= 0) {
        return;
    }

    const containerRect = container.getBoundingClientRect();
    const markerHeight = 4;
    const maxMarkerTop = Math.max(0, rulerHeight - markerHeight);
    const fragment = document.createDocumentFragment();
    let markerCount = 0;

    changeBlocks.forEach(block => {
        if (!block || typeof block.blockId !== 'string') {
            return;
        }

        const blockData = getChangeBlockById(block.blockId);
        const anchor = getBlockAnchor(block.blockId);
        if (!blockData || !anchor) {
            return;
        }

        const anchorRect = anchor.getBoundingClientRect();
        const anchorTop = anchorRect.top - containerRect.top + container.scrollTop;
        const markerTop = Math.max(0, Math.min(maxMarkerTop, Math.round((anchorTop / scrollHeight) * rulerHeight)));
        const marker = createOverviewMarker(blockData, markerTop, markerHeight);
        if (marker) {
            fragment.appendChild(marker);
            markerCount++;
        }
    });

    overviewRuler.appendChild(fragment);
    overviewRuler.classList.toggle('is-empty', markerCount === 0);
    syncOverviewViewport();
}

function scheduleOverviewRulerUpdate(): void {
    if (overviewRulerUpdateFrame !== 0) {
        return;
    }

    overviewRulerUpdateFrame = requestAnimationFrame(renderOverviewRuler);
}

function createHunkActionButtons(blockId: string, blockIndex: number): HTMLDivElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'hunk-actions';
    wrapper.dataset.changeBlockId = blockId;
    wrapper.dataset.changeBlockIndex = String(blockIndex);

    const navWrapper = document.createElement('div');
    navWrapper.className = 'block-nav hunk-block-nav';

    const previousButton = document.createElement('button');
    previousButton.className = 'btn-nav-prev';
    previousButton.textContent = '▲';
    previousButton.title = strings.previousChange;
    previousButton.setAttribute('aria-label', strings.previousChange);
    previousButton.disabled = blockIndex === 0;
    if (blockIndex > 0) {
        previousButton.addEventListener('click', (event) => {
            event.stopPropagation();
            const previousBlock = changeBlocks[blockIndex - 1];
            if (previousBlock) {
                scrollToChangeBlock(previousBlock.blockId);
            }
        });
    }

    const count = document.createElement('span');
    count.className = 'nav-count';
    count.textContent = format(strings.changePosition, {
        current: blockIndex + 1,
        total: changeBlocks.length
    });

    const nextButton = document.createElement('button');
    nextButton.className = 'btn-nav-next';
    nextButton.textContent = '▼';
    nextButton.title = strings.nextChange;
    nextButton.setAttribute('aria-label', strings.nextChange);
    nextButton.disabled = blockIndex === changeBlocks.length - 1;
    if (blockIndex < changeBlocks.length - 1) {
        nextButton.addEventListener('click', (event) => {
            event.stopPropagation();
            const nextBlock = changeBlocks[blockIndex + 1];
            if (nextBlock) {
                scrollToChangeBlock(nextBlock.blockId);
            }
        });
    }

    navWrapper.appendChild(previousButton);
    navWrapper.appendChild(count);
    navWrapper.appendChild(nextButton);

    const revertBtn = document.createElement('button');
    revertBtn.className = 'btn-revert';
    revertBtn.textContent = strings.reject;
    revertBtn.title = format(strings.rejectThisPendingNumber, { index: blockIndex + 1 });
    revertBtn.setAttribute('aria-label', revertBtn.title);

    const keepBtn = document.createElement('button');
    keepBtn.className = 'btn-keep';
    keepBtn.textContent = strings.keep;
    keepBtn.title = format(strings.keepThisPendingNumber, { index: blockIndex + 1 });
    keepBtn.setAttribute('aria-label', keepBtn.title);

    wrapper.appendChild(navWrapper);
    wrapper.appendChild(revertBtn);
    wrapper.appendChild(keepBtn);
    if (isMutationLocked() || pendingBlockActions.has(blockId)) {
        setBlockWrapperBusy(wrapper, true);
    }
    return wrapper;
}

const boundHunkActionWrappers = new WeakSet<HTMLElement>();

function bindRenderedHunkActions(): void {
    document.querySelectorAll<HTMLElement>('.hunk-actions[data-change-block-id]').forEach(wrapper => {
        if (boundHunkActionWrappers.has(wrapper)) {
            return;
        }
        const blockId = wrapper.dataset.changeBlockId;
        if (!blockId) {
            return;
        }

        wrapper.querySelector<HTMLButtonElement>('.btn-revert')?.addEventListener('click', event => {
            event.stopPropagation();
            sendBlockMutation('revertBlock', blockId, wrapper);
        });
        wrapper.querySelector<HTMLButtonElement>('.btn-keep')?.addEventListener('click', event => {
            event.stopPropagation();
            sendBlockMutation('keepBlock', blockId, wrapper);
        });
        boundHunkActionWrappers.add(wrapper);
    });
}

function renderDiff(style: ReviewStyle): void {
    currentStyle = style;
    container.innerHTML = '';

    // Check for no changes: both content identical AND no change blocks
    const hasContentDiff = oldFile.contents !== newFile.contents;
    const hasBlocks = changeBlocks.length > 0;

    if (!hasContentDiff && !hasBlocks) {
        container.innerHTML = '<div class="no-changes"><svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" /></svg><span></span></div>';
        const emptyLabel = container.querySelector<HTMLSpanElement>('.no-changes span');
        if (emptyLabel) {
            emptyLabel.textContent = strings.noChangesDetected;
        }
        clearOverviewRuler();
        updateToolbarMutationState();
        updateToolbarBlockNavigation();
        return;
    }

    fileDiffMeta = parseDiffFromFile(oldFile, newFile);

    // Use diffTracker blocks for annotations
    const blockAnnotations = hasKnownBaseline
        ? getBlockAnnotations(changeBlocks, fileDiffMeta)
        : [];

    const annotationsToRender = blockAnnotations;

    fileDiffInstance = new FileDiff<ReviewAnnotationMetadata>({
        theme: { dark: 'github-dark', light: 'github-light' },
        themeType: bootstrap.initialThemeType,
        diffStyle: style,
        diffIndicators: 'bars',
        lineDiffType: 'word-alt',
        hunkSeparators: 'line-info',
        overflow: currentWrap ? 'wrap' : 'scroll',
        unsafeCSS: '[data-code]{ padding-bottom: calc(1lh + var(--diffs-gap-block, 8px)) !important; } [data-annotation-content]{ overflow: visible !important; } [data-line]{ position: relative; }',
        expandUnchanged: currentExpandAll,
        disableFileHeader: true,
        renderAnnotation(annotation) {
            const metadata = annotation.metadata;
            return metadata
                ? createHunkActionButtons(metadata.blockId, metadata.blockIndex)
                : undefined;
        }
    });

    fileDiffInstance.render({
        fileDiff: fileDiffMeta,
        lineAnnotations: annotationsToRender,
        containerWrapper: container,
    });

    btnSplit.setAttribute('aria-pressed', String(style === 'split'));
    btnUnified.setAttribute('aria-pressed', String(style === 'unified'));
    btnWrap.setAttribute('aria-pressed', String(currentWrap));
    btnExpand.setAttribute('aria-pressed', String(currentExpandAll));
    btnWrap.dataset.tooltip = currentWrap
        ? strings.disableLineWrapping
        : strings.wrapLongLines;
    btnWrap.setAttribute('aria-label', btnWrap.dataset.tooltip);
    btnExpand.dataset.tooltip = currentExpandAll
        ? strings.collapseUnchangedLines
        : strings.showAllUnchangedLines;
    btnExpand.setAttribute('aria-label', btnExpand.dataset.tooltip);
    updateToolbarMutationState();
    updateToolbarBlockNavigation();
    scheduleOverviewRulerUpdate();
}

btnToolbarPrev.addEventListener('click', () => {
    const target = changeBlocks[currentActiveBlockIndex - 1];
    if (target && typeof target.blockId === 'string') {
        scrollToChangeBlock(target.blockId);
    }
});
btnToolbarNext.addEventListener('click', () => {
    const target = changeBlocks[currentActiveBlockIndex + 1];
    if (target && typeof target.blockId === 'string') {
        scrollToChangeBlock(target.blockId);
    }
});

btnSplit.addEventListener('click', () => {
    renderDiff('split');
    vscode.postMessage({ command: 'setStyle', style: 'split' });
});
btnUnified.addEventListener('click', () => {
    renderDiff('unified');
    vscode.postMessage({ command: 'setStyle', style: 'unified' });
});
btnWrap.addEventListener('click', () => {
    currentWrap = !currentWrap;
    renderDiff(currentStyle);
    vscode.postMessage({ command: 'setWrap', wrap: currentWrap });
});
btnExpand.addEventListener('click', () => {
    currentExpandAll = !currentExpandAll;
    renderDiff(currentStyle);
    vscode.postMessage({ command: 'setExpandAll', expandAll: currentExpandAll });
});
btnKeepAll.addEventListener('click', () => {
    sendGlobalMutation('keepAll');
});
btnRejectAll.addEventListener('click', () => {
    sendGlobalMutation('revertAll');
});
container.addEventListener('scroll', syncOverviewViewport);
window.addEventListener('resize', scheduleOverviewRulerUpdate);

const hunkActionObserver = new MutationObserver(bindRenderedHunkActions);
hunkActionObserver.observe(document.body, { childList: true, subtree: true });

// Handle messages from extension
window.addEventListener('message', event => {
    const message = event.data as ReviewHostToWebviewMessage;
    if (message.command === 'setTheme' && fileDiffInstance) {
        fileDiffInstance.setThemeType(message.themeType);
        scheduleOverviewRulerUpdate();
    } else if (message.command === 'actionAck') {
        const requestId = typeof message.requestId === 'string' ? message.requestId : undefined;
        if (!requestId) {
            return;
        }

        const requestMeta = pendingRequests.get(requestId);
        if (!requestMeta) {
            debugActionFlow('ack-stale', { requestId });
            return;
        }

        pendingRequests.delete(requestId);
        if (pendingMutationRequestId === requestId) {
            pendingMutationRequestId = null;
        }
        if (requestMeta.scope === 'block' && requestMeta.blockId) {
            pendingBlockActions.delete(requestMeta.blockId);
        }
        if (requestMeta.scope === 'global' && pendingGlobalActionRequestId === requestId) {
            pendingGlobalActionRequestId = null;
        }

        const ok = message.ok !== false;
        const cancelled = message.cancelled === true;
        debugActionFlow('ack', {
            requestId,
            ok,
            cancelled,
            requestMeta,
            error: message.error
        });

        if (cancelled) {
            waitingForRefresh = false;
            updateToolbarMutationState();
            renderDiff(currentStyle);
            return;
        }

        if (!ok) {
            waitingForRefresh = false;
            updateToolbarMutationState();
            const errorMessage = typeof message.error === 'string' ? message.error : 'Unknown error';
            console.warn('[second-glance] action failed', { requestId, error: errorMessage });
            renderDiff(currentStyle);
            return;
        }

        // Keep controls locked until updateData arrives so stale actions cannot fire.
        waitingForRefresh = true;
        updateToolbarMutationState();
    } else if (message.command === 'updateData') {
        // Update data and re-render with current style
        if (typeof message.filePath === 'string') {
            filePath = message.filePath;
        }
        if (typeof message.fileName === 'string') {
            oldFile.name = message.fileName;
            newFile.name = message.fileName;
        }
        if (typeof message.lang === 'string') {
            oldFile.lang = message.lang;
            newFile.lang = message.lang;
        }
        oldFile.contents = message.oldContents;
        newFile.contents = message.newContents;
        // Replace array reference atomically to avoid race conditions
        changeBlocks = message.changeBlocks.slice();
        if (currentActiveBlockIndex >= changeBlocks.length) {
            currentActiveBlockIndex = Math.max(0, changeBlocks.length - 1);
        }
        if (typeof message.hasKnownBaseline === 'boolean') {
            hasKnownBaseline = message.hasKnownBaseline;
        }
        if (typeof message.wrap === 'boolean') {
            currentWrap = message.wrap;
        }
        if (typeof message.expandAll === 'boolean') {
            currentExpandAll = message.expandAll;
        }
        waitingForRefresh = false;
        pendingMutationRequestId = null;
        pendingGlobalActionRequestId = null;
        pendingRequests.clear();
        pendingBlockActions.clear();
        renderDiff(currentStyle);
    } else if (message.command === 'revealBlock' && typeof message.blockId === 'string') {
        scrollToChangeBlock(message.blockId);
    }
});

// Initial render
renderDiff(currentStyle);
const initialRevealBlockId = bootstrap.initialRevealBlockId;
if (typeof initialRevealBlockId === 'string') {
    window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => scrollToChangeBlock(initialRevealBlockId));
    });
}
