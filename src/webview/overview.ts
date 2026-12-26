import { PAGE_ROWS, successor, type Summary, type Row, type Action, type Request, type Response } from '../overviewModel';

declare function acquireVsCodeApi(): { postMessage(request: Request): void };
const vscode = acquireVsCodeApi();
const header = document.querySelector('header')!;
const nav = document.querySelector('nav')!;
const main = document.querySelector('main')!;
const status = document.querySelector<HTMLElement>('[role=status]')!;
const canvas = document.createElement('div');
main.append(canvas);
const HEAD = 42;
const BAR = 34;
const LINE = 22;

interface Page {
    index: number;
    start: number;
    top: number;
    height: number;
    node?: HTMLElement;
}
interface FileView extends Summary {
    top: number;
    height: number;
    loading?: boolean;
    pages?: Page[];
    sizes?: number[];
    node?: HTMLElement;
    link?: HTMLButtonElement;
}
let files: FileView[] = [];
let labels: Record<string, string> = {};
let active = { path: '', index: 0 };
let decision: number | undefined;
let pending: Action | 'undo' | undefined;
let lastDecision: typeof active | undefined;
let jump: { path: string; index: number; offset: number } | undefined;
let noticeTimer = 0;

function element(tag: string, cls = '', text = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
}

function button(text: string, title: string, click: () => void, cls = '') {
    const node = document.createElement('button');
    node.title = title;
    node.setAttribute('aria-label', title);
    node.textContent = text;
    node.className = cls;
    node.onclick = event => {
        event.stopPropagation();
        // A pointer click selects the block for subsequent review shortcuts.
        if (event.detail) node.blur();
        click();
    };
    return node;
}

function stats(file: Pick<Summary, 'added' | 'deleted'>) {
    const node = element('span', 'stats');
    if (file.added) node.append(element('span', 'positive', '+' + file.added));
    if (file.deleted) node.append(element('span', 'negative', '−' + file.deleted));
    return node;
}

function notice(text: string) {
    status.textContent = text;
    status.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => status.hidden = true, 3000);
}

function undo() {
    if (pending || decision === undefined) return;
    pending = 'undo';
    vscode.postMessage({ type: 'undo', decision });
}

function act(file: FileView, index: number, action: Action) {
    if (pending) return;
    if (file.status !== 'modified') {
        if (action === 'reject' && file.status === 'unknown') return notice(labels.keepFileSetBaseline);
        if (action === 'keep') action = 'keepFile';
        if (action === 'reject') action = 'rejectFile';
    }
    select(file, index);
    pending = action;
    vscode.postMessage({ type: 'act', path: file.path, revision: file.revision, index, action });
}

function select(file: FileView, index: number) {
    active = { path: file.path, index };
    for (const f of files) {
        f.link?.classList.toggle('selected', f === file);
        f.node?.classList.toggle('selected', f === file);
    }
    for (const page of canvas.querySelectorAll<HTMLElement>('.page')) {
        page.classList.toggle('current', page.parentElement === file.node && Number(page.dataset.index) === index);
    }
    const link = file.link;
    if (link && (link.offsetTop < nav.scrollTop || link.offsetTop + link.offsetHeight > nav.scrollTop + nav.clientHeight)) {
        link.scrollIntoView({ block: 'nearest' });
    }
}

function go(path: string, index = 0, offset = 0) {
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    jump = { path, index, offset };
    render();
}

function move(direction: number) {
    const file = files.find(f => f.path === active.path);
    if (!file || pending || !file.sizes) return;
    const next = active.index + direction;
    if (next >= 0 && next < file.sizes.length) return go(file.path, next);
    const adjacent = files[(files.indexOf(file) + direction + files.length) % files.length];
    go(adjacent.path, direction > 0 ? 0 : -1);
}

function drawNavigation() {
    const total = files.reduce((t, f) => ({ added: t.added + f.added, deleted: t.deleted + f.deleted }), { added: 0, deleted: 0 });
    const undoButton = button('↶ ' + labels.undoDecision, labels.undoDecision + ' (Ctrl+Z)', undo, 'undo');
    undoButton.disabled = decision === undefined;
    header.replaceChildren(button('☰', labels.count, () => nav.classList.toggle('expanded'), 'menu'),
        element('strong', '', labels.overviewTitle), element('span', 'muted', labels.count),
        stats(total), element('span', 'spacer'), undoButton,
        button('↑', labels.previousChange + ' (K / ↑)', () => move(-1), 'arrow'),
        button('↓', labels.nextChange + ' (J / ↓)', () => move(1), 'arrow'));
    nav.replaceChildren();
    for (const file of files) {
        const link = file.link = button('', file.label, () => {
            nav.classList.remove('expanded');
            go(file.path);
        });
        const slash = file.label.lastIndexOf('/');
        const name = element('span', 'name', file.label.slice(slash + 1));
        if (slash >= 0) name.append(element('small', '', file.label.slice(0, slash)));
        link.append(name, stats(file));
        nav.append(link);
    }
}

function mount(file: FileView) {
    const section = file.node = element('section');
    section.classList.toggle('selected', active.path === file.path);
    const head = element('div', 'file-head');
    const name = element('strong', 'path', file.label);
    name.title = file.label;
    const at = () => active.path === file.path ? active.index : 0;
    head.append(name);
    if (file.status !== 'modified') {
        const status = file.status === 'created' ? labels.historyCreated
            : file.status === 'deleted' ? labels.historyDeleted : labels.unknown;
        head.append(element('span', 'muted', status));
    }
    head.append(stats(file), element('span', 'spacer'),
        button('↗', labels.openSingle, () => act(file, at(), 'open'), 'arrow'));
    const keys = file.status !== 'modified';
    if (file.status !== 'unknown') head.append(button('✕ ' + labels.rejectFile, labels.rejectFile + (keys ? ' (Backspace)' : ''),
        () => act(file, at(), 'rejectFile'), 'reject'));
    const keep = file.status === 'unknown' ? labels.keepFileSetBaseline : labels.keepFile;
    head.append(button('✓ ' + keep, keep + (keys ? ' (Enter)' : ''), () => act(file, at(), 'keepFile'), 'keep'));
    section.append(head);
    canvas.append(section);
    if (!file.loading) {
        file.loading = true;
        vscode.postMessage({ type: 'layout', path: file.path, revision: file.revision });
    }
}

function fill(file: FileView, page: Page, rows: Row[]) {
    const node = page.node!;
    node.replaceChildren();
    if (!page.start) {
        const bar = element('div', 'bar');
        bar.append(element('span', 'position', (page.index + 1) + ' / ' + file.sizes!.length),
            element('span', 'muted', 'L' + rows[0].line), element('span', 'spacer'),
            button(labels.copyBlock, labels.copyBlock, () => act(file, page.index, 'copy')));
        if (file.status === 'modified') {
            bar.append(button('✕ ' + labels.reject, labels.reject + ' (Backspace)', () => act(file, page.index, 'reject'), 'reject'),
                button('✓ ' + labels.keep, labels.keep + ' (Enter)', () => act(file, page.index, 'keep'), 'keep'));
        }
        node.append(bar);
    }
    for (const row of rows) {
        const line = element('div', 'row ' + row.kind);
        const sign = row.kind === 'added' ? '+' : row.kind === 'deleted' ? '−' : '±';
        const code = element('code');
        for (const part of row.parts) code.append(element(part.added ? 'ins' : part.removed ? 'del' : 'span', '', part.value));
        line.append(element('span', 'number', String(row.line)), element('span', 'sign', sign), code);
        node.append(line);
    }
    node.style.height = '';
    page.height = node.offsetHeight;
}

function layout(file: FileView) {
    if (!file.pages) return;
    let y = HEAD;
    for (const page of file.pages) {
        page.top = y;
        y += page.height;
    }
    file.height = y + 12;
}

function position() {
    let top = 0;
    for (const file of files) {
        file.top = top;
        top += file.height;
    }
    canvas.style.height = top + 'px';
}

function unmount(file: FileView) {
    file.node?.remove();
    file.node = undefined;
    for (const page of file.pages ?? []) page.node = undefined;
}

// Only keep the viewport and one screen of overscan on either side. Page
// measurements survive unmounting, so jumping back does not reset scroll.
function render() {
    position();
    if (jump) {
        let file = files.find(f => f.path === jump!.path);
        if (file) {
            if (file.sizes && jump.index >= Math.max(1, file.sizes.length)) {
                file = files[(files.indexOf(file) + 1) % files.length];
                jump = { path: file.path, index: 0, offset: 0 };
            }
            const index = jump.index < 0 ? Math.max(0, (file.sizes?.length ?? 1) - 1) : jump.index;
            const page = file.pages?.find(p => p.index === index);
            main.scrollTop = file.top + (page?.top ?? HEAD) - HEAD - jump.offset;
            select(file, index);
            if (file.pages) jump = undefined;
        } else jump = undefined;
    }
    const from = main.scrollTop - main.clientHeight;
    const to = main.scrollTop + 2 * main.clientHeight;
    for (const file of files) {
        if (file.top + file.height < from || file.top > to) {
            if (file.node) unmount(file);
            continue;
        }
        if (!file.node) mount(file);
        const section = file.node!;
        section.style.top = file.top + 'px';
        section.style.height = file.height - 12 + 'px';
        for (const page of file.pages ?? []) {
            const y = file.top + page.top;
            if (y + page.height < from || y > to) {
                page.node?.remove();
                page.node = undefined;
                continue;
            }
            if (!page.node) {
                const node = page.node = element('div', 'page');
                node.classList.toggle('current', active.path === file.path && active.index === page.index);
                node.dataset.index = String(page.index);
                node.style.height = page.height + 'px';
                node.onmousedown = () => select(file, page.index);
                section.append(node);
                vscode.postMessage({ type: 'page', path: file.path, revision: file.revision, index: page.index, start: page.start });
            }
            page.node.style.top = page.top + 'px';
        }
    }
}

function summary(message: Extract<Response, { type: 'summary' }>) {
    const old = files;
    const current = old.find(f => f.path === active.path);
    const offset = current ? current.top + (current.pages?.find(p => p.index === active.index)?.top ?? HEAD) - HEAD - main.scrollTop : 0;
    const languageChanged = labels.overviewTitle !== message.labels.overviewTitle;
    labels = message.labels;
    if (decision !== message.decision && !pending) lastDecision = undefined;
    decision = message.decision;
    const existing = new Map(old.map(f => [f.revision, f]));
    files = message.files.map(info => existing.get(info.revision) ??
        { ...info, top: 0, height: HEAD + BAR + LINE * Math.max(1, info.added, info.deleted) + 12 });
    for (const f of old) if (!files.includes(f) || languageChanged) unmount(f);
    drawNavigation();
    const outcome = message.result;
    const action = outcome ? pending : undefined;
    if (outcome) pending = undefined;
    if (outcome === 'failed') notice(labels.overviewChanged);
    if (outcome === 'ok' && action === 'copy') notice(labels.blockCopied);
    canvas.classList.toggle('empty', !files.length);
    canvas.dataset.empty = labels.overviewDone;
    if (outcome === 'ok' && action && action !== 'open' && action !== 'copy' && action !== 'undo') {
        lastDecision = active;
    }
    if (!files.length) {
        active = { path: '', index: 0 };
        jump = undefined;
        return render();
    }
    if (outcome === 'ok' && action === 'undo' && lastDecision && files.some(f => f.path === lastDecision!.path)) {
        return go(lastDecision.path, lastDecision.index);
    }
    if (!current) return go(files[0].path);
    const same = files.find(f => f.path === current.path);
    if (same !== current) {
        const target = successor(old.map(f => f.path), files.map(f => f.path), current.path, active.index, same ? Infinity : 0);
        return go(target.path, target.index, Math.max(0, offset));
    }
    const oldTop = current.top;
    position();
    main.scrollTop += current.top - oldTop;
    select(current, active.index);
    render();
}

window.addEventListener('message', ({ data }: MessageEvent<Response>) => {
    if (data.type === 'summary') return summary(data);
    const file = files.find(f => f.revision === data.revision);
    if (!file) return;
    const anchor = files.find(f => f.top + f.height > main.scrollTop);
    const anchorPage = anchor?.pages?.find(p => anchor.top + p.top + p.height > main.scrollTop + HEAD);
    const before = (anchor?.top ?? 0) + (anchorPage?.top ?? 0);
    if (data.type === 'layout') {
        file.sizes = data.sizes;
        const pages: Page[] = file.pages = [];
        data.sizes.forEach((size, index) => {
            for (let start = 0; start < size; start += PAGE_ROWS) {
                pages.push({ index, start, top: 0, height: (start ? 0 : BAR) + LINE * Math.min(size - start, PAGE_ROWS) });
            }
        });
    } else {
        const page = file.pages?.find(p => p.index === data.index && p.start === data.start);
        if (!page?.node) return;
        fill(file, page, data.rows);
    }
    layout(file);
    position();
    if (anchor && !jump) main.scrollTop += anchor.top + (anchorPage?.top ?? 0) - before;
    render();
});

let frame = 0;
main.onscroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        render();
        if (pending || jump) return;
        const y = main.scrollTop + HEAD;
        const file = files.find(f => f.top + f.height > y);
        const selected = files.find(f => f.path === active.path);
        const visible = selected?.pages?.some(p => p.index === active.index && selected.top + p.top + p.height > y && selected.top + p.top < main.scrollTop + main.clientHeight);
        if (file && !visible) select(file, file.pages?.find(p => file.top + p.top + p.height > y)?.index ?? 0);
    });
};
window.onresize = () => {
    for (const f of files) {
        for (const page of f.pages ?? []) if (page.node) page.height = page.node.offsetHeight;
        layout(f);
    }
    render();
};
window.addEventListener('keydown', event => {
    if (event.altKey || event.shiftKey || event.metaKey || event.isComposing) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey && key === 'z') {
        event.preventDefault();
        if (!event.repeat) undo();
        return;
    }
    if (event.ctrlKey || !['arrowdown', 'arrowup', 'j', 'k', 'enter', 'backspace'].includes(key)) return;
    // Preserve native activation after Tab, including Reject and file navigation.
    if (event.target instanceof HTMLButtonElement && (key === 'enter' || key === 'backspace')) return;
    event.preventDefault();
    if (key === 'j' || key === 'arrowdown') return move(1);
    if (key === 'k' || key === 'arrowup') return move(-1);
    const file = files.find(f => f.path === active.path);
    const visible = file?.pages?.some(page => page.index === active.index && page.node?.childElementCount &&
        page.top + file.top < main.scrollTop + main.clientHeight && page.top + page.height + file.top > main.scrollTop + HEAD);
    if (file && visible && !jump && !event.repeat) act(file, active.index, key === 'enter' ? 'keep' : 'reject');
});
vscode.postMessage({ type: 'ready' });
