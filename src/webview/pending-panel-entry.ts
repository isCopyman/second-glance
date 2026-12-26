declare function acquireVsCodeApi(): {
    postMessage(message: unknown): void;
    getState(): PanelViewState | undefined;
    setState(state: PanelViewState): void;
};

interface PanelViewState {
    collapsedDirectories: string[];
    scrollTop: number;
}

interface HunkState {
    blockId: string;
    index: number;
    count: number;
    line: number;
    type: 'added' | 'modified' | 'deleted';
    preview: string;
    words: string;
}

interface FileState {
    filePath: string;
    relativePath: string;
    fileName: string;
    directory: string;
    status: 'created' | 'modified' | 'deleted' | 'unknown';
    knownBaseline: boolean;
    added: number;
    deleted: number;
    expanded: boolean;
    expandable: boolean;
    hunks: HunkState[];
}

interface PanelState {
    scope: { file: string; label: string; author?: string; reason?: string; rule?: string; since?: string }[];
    canResume: boolean;
    decisionId?: number;
    recordingState: 'idle' | 'building' | 'ready';
    showFolders: boolean;
    files: FileState[];
    totals: { files: number; added: number; deleted: number };
    strings: PanelStrings;
}

interface PanelStrings {
    language: 'en' | 'zh-CN';
    fileCount: string;
    openOverview: string;
    pendingFileCount: string;
    recordingOn: string;
    recordingOff: string;
    recordingBuilding: string;
    startRecording: string;
    resumeRecording: string;
    startFresh: string;
    startRecordingHint: string;
    recordingPausedWithPending: string;
    noPendingChanges: string;
    rejectAllPending: string;
    keepAllPending: string;
    undoDecision: string;
    nextPendingFile: string;
    rejectPendingUnder: string;
    keepPendingUnder: string;
    openPath: string;
    rejectPath: string;
    keepPath: string;
    rejectHunkNumber: string;
    keepHunkNumber: string;
}

interface DirectoryNode {
    name: string;
    path: string;
    directories: Map<string, DirectoryNode>;
    files: FileState[];
}

const vscode = acquireVsCodeApi();
const app = document.getElementById('app');
const restoredViewState = vscode.getState() ?? { collapsedDirectories: [], scrollTop: 0 };
const collapsedDirectories = new Set(restoredViewState.collapsedDirectories);
let rememberedScrollTop = restoredViewState.scrollTop;
let scrollSaveFrame: number | undefined;
let restoringScroll = false;

function saveViewState(): void {
    vscode.setState({
        collapsedDirectories: [...collapsedDirectories],
        scrollTop: rememberedScrollTop
    });
}

function rememberScrollPosition(): void {
    if (restoringScroll) return;
    rememberedScrollTop = window.scrollY;
    if (scrollSaveFrame !== undefined) cancelAnimationFrame(scrollSaveFrame);
    scrollSaveFrame = requestAnimationFrame(() => {
        scrollSaveFrame = undefined;
        saveViewState();
    });
}

function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function actionButton(label: string, className: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = element('button', `action ${className}`, label);
    button.type = 'button';
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', event => {
        event.stopPropagation();
        onClick();
    });
    return button;
}

function format(template: string, values: Record<string, string | number>): string {
    return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
        Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match
    );
}

function appendStats(parent: HTMLElement, added: number, deleted: number): void {
    const stats = element('span', 'stats');
    if (added > 0) stats.appendChild(element('span', 'stat-added', `+${added}`));
    if (deleted > 0) stats.appendChild(element('span', 'stat-deleted', `-${deleted}`));
    parent.appendChild(stats);
}

const openSections = new Set<string>();

function appendScope(container: HTMLElement, state: PanelState): void {
    const zh = state.strings.language === 'zh-CN';
    for (const key of ['stopped', 'resumed']) {
        const stopped = key === 'stopped';
        const entries = state.scope.filter(entry => stopped ? !entry.since : entry.since);
        if (!entries.length) continue;
        const section = element('details', 'scope-footer');
        section.open = openSections.has(key);
        const heading = stopped ? (zh ? '不再追踪' : 'No longer tracking') : (zh ? '已重新追踪' : 'Tracking again');
        section.appendChild(element('summary', '', heading + ' ' + entries.length + (zh ? ' 个' : '')));
        section.addEventListener('toggle', () => section.open ? openSections.add(key) : openSections.delete(key));
        for (const entry of entries) {
            const row = element('div', 'scope-file');
            row.appendChild(element('strong', '', entry.label));
            const author = entry.author === 'user' ? (zh ? '我' : 'Me') : entry.author;
            row.appendChild(element('div', '', [entry.rule, author, entry.reason].filter(Boolean).join(' · ')));
            if (entry.since) {
                row.appendChild(element('div', '', (zh ? '从此时的磁盘内容开始追踪 ' : 'Disk baseline from ') +
                    new Date(entry.since).toLocaleString(state.strings.language)));
            } else {
                const button = element('button', '', zh ? '从当前磁盘内容重新追踪' : 'Track from current disk contents');
                button.addEventListener('click', () => vscode.postMessage({ command: 'trackAgain', filePath: entry.file }));
                row.appendChild(button);
            }
            section.appendChild(row);
        }
        container.appendChild(section);
    }
}

function render(state: PanelState): void {
    if (!app) return;
    rememberedScrollTop = window.scrollY || rememberedScrollTop;
    restoringScroll = true;
    document.documentElement.lang = state.strings.language;
    app.replaceChildren();
    app.appendChild(renderHeader(state));

    const paused = state.recordingState === 'idle' && state.canResume;
    if (paused) {
        const banner = element('section', 'recording-paused-banner');
        const { resumeRecording, startFresh, recordingPausedWithPending } = state.strings;
        banner.append(
            element('span', 'recording-paused-text', recordingPausedWithPending),
            actionButton(resumeRecording, 'start-recording', resumeRecording, () => {
                vscode.postMessage({ command: 'startRecording' });
            }),
            actionButton(startFresh, 'start-fresh', startFresh, () => {
                vscode.postMessage({ command: 'startFresh' });
            })
        );
        app.appendChild(banner);
    }
    if (state.files.length === 0 && !paused) {
        const empty = element('section', 'empty');
        empty.appendChild(element('div', `recording-dot ${state.recordingState}`));
        empty.appendChild(element('strong', '', recordingLabel(state)));
        empty.appendChild(element(
            'p',
            '',
            state.recordingState === 'idle' ? state.strings.startRecordingHint : state.strings.noPendingChanges
        ));
        if (state.recordingState === 'idle') {
            empty.appendChild(actionButton(state.strings.startRecording, 'start-recording', state.strings.startRecording, () => {
                vscode.postMessage({ command: 'startRecording' });
            }));
        }
        app.appendChild(empty);
        appendScope(app, state);
        rememberedScrollTop = 0;
        saveViewState();
        restoringScroll = false;
        return;
    }

    if (state.showFolders) {
        app.appendChild(renderDirectoryTree(state.files, state.strings));
    } else {
        const list = element('section', 'file-list');
        for (const file of state.files) list.appendChild(renderFile(file, true, state.strings));
        app.appendChild(list);
    }
    appendScope(app, state);
    requestAnimationFrame(() => {
        window.scrollTo(0, rememberedScrollTop);
        requestAnimationFrame(() => {
            restoringScroll = false;
        });
    });
}

function renderHeader(state: PanelState): HTMLElement {
    const header = element('header', 'summary');
    const overview = element('div', 'summary-stats');
    const status = element('span', 'recording-status');
    status.title = recordingLabel(state);
    status.setAttribute('aria-label', status.title);
    status.appendChild(element('span', `recording-dot ${state.recordingState}`));
    overview.appendChild(status);
    overview.appendChild(actionButton(state.strings.fileCount, 'overview', state.strings.openOverview,
        () => vscode.postMessage({ command: 'overview' })));
    appendStats(overview, state.totals.added, state.totals.deleted);

    const actions = element('div', 'summary-actions');
    const undo = actionButton('↶', 'undo', state.strings.undoDecision, () => {
        vscode.postMessage({ command: 'undoDecision', decisionId: state.decisionId });
    });
    undo.disabled = state.decisionId === undefined;
    actions.appendChild(undo);
    if (state.totals.files > 0) {
        actions.appendChild(actionButton('↓', 'next', state.strings.nextPendingFile, () => {
            vscode.postMessage({ command: 'nextPendingFile' });
        }));
        actions.appendChild(actionButton('✕', 'reject', state.strings.rejectAllPending, () => {
            vscode.postMessage({ command: 'rejectAll' });
        }));
        actions.appendChild(actionButton('✓', 'keep', state.strings.keepAllPending, () => {
            vscode.postMessage({ command: 'keepAll' });
        }));
    }
    header.append(overview, actions);
    return header;
}

function renderDirectoryTree(files: FileState[], strings: PanelStrings): HTMLElement {
    const root: DirectoryNode = { name: '', path: '', directories: new Map(), files: [] };
    for (const file of files) {
        const parts = file.relativePath.split('/').filter(Boolean);
        let node = root;
        for (const part of parts.slice(0, -1)) {
            const childPath = node.path ? `${node.path}/${part}` : part;
            let child = node.directories.get(part);
            if (!child) {
                child = { name: part, path: childPath, directories: new Map(), files: [] };
                node.directories.set(part, child);
            }
            node = child;
        }
        node.files.push(file);
    }

    const container = element('section', 'file-list');
    appendDirectoryChildren(container, root, 0, strings);
    return container;
}

function appendDirectoryChildren(
    container: HTMLElement,
    node: DirectoryNode,
    depth: number,
    strings: PanelStrings
): void {
    for (const directory of node.directories.values()) {
        container.appendChild(renderDirectory(directory, depth, strings));
    }
    for (const file of node.files) container.appendChild(renderFile(file, false, strings, depth));
}

function renderDirectory(node: DirectoryNode, depth: number, strings: PanelStrings): HTMLElement {
    const details = element('details', 'directory') as HTMLDetailsElement;
    details.open = !collapsedDirectories.has(node.path);
    details.addEventListener('toggle', () => {
        if (details.open) collapsedDirectories.delete(node.path);
        else collapsedDirectories.add(node.path);
        saveViewState();
    });
    const files = collectDirectoryFiles(node);
    const summary = element('summary', 'directory-row');
    summary.style.setProperty('--depth', String(depth));
    summary.appendChild(element('span', 'chevron'));
    summary.appendChild(element('span', 'directory-name', node.name));
    const totals = files.reduce((value, file) => ({
        added: value.added + file.added,
        deleted: value.deleted + file.deleted
    }), { added: 0, deleted: 0 });
    appendStats(summary, totals.added, totals.deleted);
    const actions = element('span', 'row-actions');
    actions.appendChild(actionButton('✕', 'reject', format(strings.rejectPendingUnder, { path: node.path }), () => {
        vscode.postMessage({ command: 'rejectFolder', label: node.path, filePaths: files.map(file => file.filePath) });
    }));
    actions.appendChild(actionButton('✓', 'keep', format(strings.keepPendingUnder, { path: node.path }), () => {
        vscode.postMessage({ command: 'keepFolder', label: node.path, filePaths: files.map(file => file.filePath) });
    }));
    summary.appendChild(actions);
    details.appendChild(summary);
    const children = element('div', 'directory-children');
    appendDirectoryChildren(children, node, depth + 1, strings);
    details.appendChild(children);
    return details;
}

function collectDirectoryFiles(node: DirectoryNode): FileState[] {
    const files = [...node.files];
    for (const child of node.directories.values()) files.push(...collectDirectoryFiles(child));
    return files;
}

function renderFile(file: FileState, showDirectory: boolean, strings: PanelStrings, depth = 0): HTMLElement {
    const group = element('article', 'file-group');
    group.dataset.filePath = file.filePath;
    const row = element('div', `file-row status-${file.status}`);
    row.style.setProperty('--depth', String(depth));
    row.tabIndex = 0;
    row.addEventListener('click', () => {
        if (!file.expandable) {
            vscode.postMessage({ command: 'openFile', filePath: file.filePath });
            return;
        }
        vscode.postMessage({ command: 'toggleFile', filePath: file.filePath, expanded: !file.expanded });
    });
    row.addEventListener('dblclick', () => vscode.postMessage({ command: 'openFile', filePath: file.filePath }));
    row.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') row.click();
    });

    row.appendChild(element(
        'span',
        `chevron ${!file.expandable ? 'placeholder' : ''}`,
        !file.expandable ? '' : undefined
    ));
    if (file.expandable) {
        row.classList.toggle('expanded', file.expanded);
    }
    const name = element('button', 'file-name', file.fileName);
    name.type = 'button';
    name.title = format(strings.openPath, { path: file.relativePath });
    name.addEventListener('click', event => {
        event.stopPropagation();
        vscode.postMessage({ command: 'openFile', filePath: file.filePath });
    });
    row.appendChild(name);
    if (showDirectory && file.directory) row.appendChild(element('span', 'directory-hint', file.directory));
    appendStats(row, file.added, file.deleted);
    const actions = element('span', 'row-actions');
    if (file.knownBaseline) {
        actions.appendChild(actionButton('✕', 'reject', format(strings.rejectPath, { path: file.relativePath }), () => {
            vscode.postMessage({ command: 'rejectFile', filePath: file.filePath });
        }));
    }
    actions.appendChild(actionButton('✓', 'keep', format(strings.keepPath, { path: file.relativePath }), () => {
        vscode.postMessage({ command: 'keepFile', filePath: file.filePath });
    }));
    row.appendChild(actions);
    group.appendChild(row);

    if (file.expanded) {
        const hunks = element('div', 'hunk-list');
        for (const hunk of file.hunks) hunks.appendChild(renderHunk(file, hunk, depth, strings));
        group.appendChild(hunks);
    }
    return group;
}

function renderHunk(file: FileState, hunk: HunkState, depth: number, strings: PanelStrings): HTMLElement {
    const row = element('div', `hunk-row type-${hunk.type}`);
    row.style.setProperty('--depth', String(depth));
    row.dataset.blockId = hunk.blockId;
    row.tabIndex = 0;
    row.addEventListener('click', () => vscode.postMessage({
        command: 'openHunk', filePath: file.filePath, blockId: hunk.blockId
    }));
    row.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') row.click();
    });
    row.appendChild(element('span', 'hunk-marker', '└'));
    row.appendChild(element('span', 'hunk-line', `L${hunk.line}`));
    row.appendChild(element('span', 'hunk-preview', hunk.preview));
    row.appendChild(element('span', 'hunk-words', hunk.words));
    row.title = hunk.preview + ' · ' + hunk.words;
    const actions = element('span', 'row-actions');
    if (file.knownBaseline) {
        actions.appendChild(actionButton('✕', 'reject', format(strings.rejectHunkNumber, { index: hunk.index }), () => vscode.postMessage({
            command: 'rejectHunk', filePath: file.filePath, blockId: hunk.blockId
        })));
        actions.appendChild(actionButton('✓', 'keep', format(strings.keepHunkNumber, { index: hunk.index }), () => vscode.postMessage({
            command: 'keepHunk', filePath: file.filePath, blockId: hunk.blockId
        })));
    }
    row.appendChild(actions);
    return row;
}

function recordingLabel(state: PanelState): string {
    if (state.recordingState === 'building') return state.strings.recordingBuilding;
    if (state.recordingState === 'ready') return state.strings.recordingOn;
    return state.strings.recordingOff;
}

window.addEventListener('message', event => {
    if (event.data?.type === 'update') render(event.data.state as PanelState);
});
window.addEventListener('scroll', rememberScrollPosition, { passive: true });

vscode.postMessage({ command: 'ready' });
