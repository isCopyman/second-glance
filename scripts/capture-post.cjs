// Windows, Node 22, installed Code + Chinese pack. npm ci && npm run compile
// node scripts/capture-post.cjs <output directory> <Code.exe> [--stills | --modes]
// Run scripts/encode-demo.cjs on the numbered frames to generate WebP and GIF.
// One isolated Extension Test Host. No settings or installations in the normal profile.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');
const project = path.resolve(__dirname, '..');
const write = (p, text) => fs.writeFileSync(p, text);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
async function wait(fn, description) {
    for (let i = 0; i < 100; i++) {
        const result = await fn();
        if (result) return result;
        await sleep(120);
    }
    throw new Error('Timeout: ' + description);
}
async function launch() {
    const output = path.resolve(process.argv[2]);
    fs.mkdirSync(output, { recursive: true });
    const cache = path.join(project, '.vscode-test-ui');
    fs.mkdirSync(cache, { recursive: true });
    const run = fs.mkdtempSync(path.join(cache, 'post-'));
    const root = path.join(run, 'session-api'),
        profile = path.join(run, 'profile');
    fs.cpSync(path.join(project, 'fixtures', 'session-api'), root, { recursive: true });
    fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
    const packs = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, 'Code', 'languagepacks.json'), 'utf8'));
    const lang = packs['zh-cn'];
    const pack = path.dirname(path.dirname(lang.translations.vscode));
    fs.cpSync(pack, path.join(run, 'extensions', path.basename(pack)), { recursive: true });
    write(path.join(profile, 'languagepacks.json'), JSON.stringify({ 'zh-cn': lang }));
    write(
        path.join(profile, 'User', 'settings.json'),
        JSON.stringify({
            'workbench.colorTheme': 'Default Dark Modern',
            'workbench.startupEditor': 'none',
            'workbench.activityBar.location': 'hidden',
            'workbench.statusBar.visible': false,
            'workbench.secondarySideBar.defaultVisibility': 'hidden',
            'workbench.tips.enabled': false,
            'window.commandCenter': false,
            'window.menuBarVisibility': 'hidden',
            'chat.disableAIFeatures': true,
            'editor.fontSize': 16,
            'editor.lineHeight': 24,
            'editor.wordWrap': 'on',
            'editor.minimap.enabled': false,
            'editor.scrollBeyondLastLine': false,
            'diffEditor.renderOverviewRuler': false,
            'editor.renderLineHighlight': 'none',
            'editor.stickyScroll.enabled': false,
            'breadcrumbs.enabled': false,
            'editor.unicodeHighlight.nonBasicASCII': false,
            'editor.unicodeHighlight.ambiguousCharacters': false,
            'editor.guides.indentation': false,
            'editor.codeLensFontSize': 15,
            'editor.lightbulb.enabled': 'off',
            'diffEditor.renderSideBySide': false,
            'diffEditor.wordWrap': 'on',
            'diffEditor.ignoreTrimWhitespace': false,
            'diffEditor.renderMarginRevertIcon': false,
            'diffEditor.hideUnchangedRegions.enabled': false,
            'scm.showInputActionButton': false,
            'git.openRepositoryInParentFolders': 'never',
            'git.autofetch': false,
            'git.showProgress': false,
            'git.decorations.enabled': false,
            'terminal.integrated.fontSize': 16,
            'terminal.integrated.lineHeight': 1.25,
            'terminal.integrated.shellIntegration.enabled': false,
            'terminal.integrated.gpuAcceleration': 'off',
            'secondGlance.uiLanguage': 'zh-CN',
            'secondGlance.confirmFileAccepts': false,
            'secondGlance.confirmFolderAccepts': false,
            'git.showActionButton': { publish: false, sync: false },
            'editor.fontFamily': "Consolas, 'Microsoft YaHei UI', monospace",
            'secondGlance.sortOrder': 'name',
            'secondGlance.reviewMode': 'gitDiff',
            'telemetry.telemetryLevel': 'off',
            'update.mode': 'none',
            ...(process.argv.includes('--modes') && {
                'editor.fontSize': 20,
                'editor.lineHeight': 32,
                'editor.codeLensFontSize': 18,
                'diffEditor.codeLens': true,
                'secondGlance.gitDiffCodeLens': true,
                '[markdown]': { 'editor.wordWrap': 'bounded', 'editor.wordWrapColumn': 68 }
            })
        })
    );
    process.env.GIT_CONFIG_GLOBAL = path.join(run, 'gitconfig');
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    git(root, 'init', '-b', 'main');
    git(root, 'config', 'user.name', 'agent');
    git(root, 'config', 'user.email', 'agent@example.invalid');
    git(root, 'add', '--', 'README.md', 'design.md', 'package.json', 'src', 'test', 'update.mjs');
    git(root, 'commit', '-m', 'Add session middleware');
    await require('@vscode/test-electron').runTests({
        vscodeExecutablePath: path.resolve(process.argv[3]),
        extensionDevelopmentPath: project,
        extensionTestsPath: __filename,
        extensionTestsEnv: {
            POST_RUN: run,
            POST_OUT: output,
            POST_ROOT: root,
            POST_STILLS: process.argv.includes('--stills') ? '1' : '0',
            POST_MODES: process.argv.includes('--modes') ? '1' : '0',
            SECOND_GLANCE_SCOPE: path.join(run, 'scope'),
            SECOND_GLANCE_COMMENTS: path.join(run, 'comments')
        },
        launchArgs: [
            root,
            '--disable-workspace-trust',
            '--skip-welcome',
            '--skip-release-notes',
            '--locale=zh-cn',
            '--enable-proposed-api=highbro.second-glance',
            '--remote-debugging-port=0',
            '--user-data-dir=' + profile,
            '--extensions-dir=' + path.join(run, 'extensions')
        ]
    });
}
if (require.main === module)
    launch().catch((e) => {
        console.error(e);
        process.exitCode = 1;
    });

// Use the test profile's own DevTools socket. Capture native pixels, no image edits.
async function camera(cmd) {
    const port = parseInt(fs.readFileSync(path.join(process.env.POST_RUN, 'profile', 'DevToolsActivePort'), 'utf8'));
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const page = targets.find((t) => t.type === 'page' && t.url.includes('workbench'));
    const socket = new (require('ws'))(page.webSocketDebuggerUrl);
    await new Promise((resolve) => socket.once('open', resolve));
    let seq = 0;
    const call = (method, params = {}) =>
        new Promise((resolve, reject) => {
            const id = ++seq;
            function receive(raw) {
                const msg = JSON.parse(raw);
                if (msg.id !== id) return;
                socket.off('message', receive);
                if (msg.error) reject(Error(msg.error.message));
                else resolve(msg.result);
            }
            socket.on('message', receive);
            socket.send(JSON.stringify({ method, params, id }));
        });
    const read = async (expression) =>
        (await call('Runtime.evaluate', { expression, returnByValue: true })).result.value;
    const bounds = async (selector) =>
        read('document.querySelector(' + JSON.stringify(selector) + ')?.getBoundingClientRect().toJSON()');
    async function size(width, height, deviceScaleFactor = 1) {
        await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
        await sleep(450);
    }
    async function snap(name, clip) {
        await cmd('notifications.clearAll');
        await sleep(240);
        const { data } = await call('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
        write(path.join(process.env.POST_OUT, name + '.png'), Buffer.from(data, 'base64'));
    }
    const mouse = (type, x, y, down = false) =>
        call('Input.dispatchMouseEvent', {
            type,
            x,
            y,
            button: 'left',
            buttons: down ? 1 : 0,
            clickCount: 1
        });
    async function click(x, y) {
        await mouse('mouseMoved', x, y);
        await mouse('mousePressed', x, y, true);
        await mouse('mouseReleased', x, y);
    }
    async function key(key) {
        for (const type of ['keyDown', 'keyUp'])
            await call('Input.dispatchKeyEvent', {
                type,
                key,
                code: key,
                windowsVirtualKeyCode: key === 'Enter' ? 13 : 8
            });
    }
    return { size, snap, key, read, bounds, mouse, click, close: () => socket.close() };
}

async function stills(v, root, api, photo) {
    const cmd = v.commands.executeCommand;
    const { size, snap, bounds } = photo;
    const open = async (name, mode) => {
        await v.workspace.getConfiguration('secondGlance').update('reviewMode', mode, v.ConfigurationTarget.Global);
        await cmd('workbench.action.closeAllEditors');
        return v.window.showTextDocument(v.Uri.file(path.join(root, name)));
    };
    const capture = async (name, height) => {
        const { x, y, width } = await bounds('.part.editor');
        await sleep(750);
        await snap(name, { x, y, width, height });
    };
    await size(1112, 724, 1.45);
    await cmd('workbench.action.closeSidebar');
    await cmd('secondGlance.openOverview');
    await capture('overview', 690);

    await size(1008, 684, 1.6);
    await v.workspace.getConfiguration('editor').update('fontSize', 19, v.ConfigurationTarget.Global);
    await v.workspace.getConfiguration('editor').update('lineHeight', 30, v.ConfigurationTarget.Global);
    const code = await open('src/rateLimit.ts', 'blocks');
    code.selection = new v.Selection(2, 15, 2, 15);
    await wait(() => api.getInlineReviewStatus().activeInsets > 0, 'inline original text');
    await capture('inline', 450);

    const design = path.join(root, 'design.md');
    const revised = fs.readFileSync(design, 'utf8').replace('每分钟', '每小时').replace('遍历会话表', '扫描会话表');
    write(design, revised);
    await wait(
        async () => (await api.getTrackedChangesAfterFlush()).some((d) => d.fileName === 'design.md'),
        'design changes'
    );
    const markdown = v.workspace.getConfiguration('editor', { languageId: 'markdown' });
    await markdown.update('wordWrapColumn', 72, v.ConfigurationTarget.Global, true);
    await markdown.update('wordWrap', 'bounded', v.ConfigurationTarget.Global, true);
    await open('design.md', 'trackChanges');
    await capture('word', 422);
}

async function modes(v, root, api, photo) {
    const cmd = v.commands.executeCommand;
    await photo.size(1008, 594);
    await cmd('workbench.action.closeSidebar');
    const { x, y, width, height } = await photo.bounds('.part.editor');
    const clip = { x, y, width, height };
    const file = (name) => path.join(root, name);
    const read = (name) => fs.readFileSync(name, 'utf8').replaceAll('\r\n', '\n');
    async function open(name, mode) {
        await cmd('workbench.action.closeAllEditors');
        await v.workspace.getConfiguration('secondGlance').update('reviewMode', mode, v.ConfigurationTarget.Global);
        return v.window.showTextDocument(v.Uri.file(name));
    }
    async function keepPoint() {
        const button = await wait(() => photo.read(`
            [...document.querySelectorAll('.codelens-decoration a')]
                .find(a => a.offsetWidth && a.innerText.includes('保留'))?.getBoundingClientRect().toJSON()
        `), 'Keep button');
        return [Math.round(button.x + 10), Math.round(button.y + button.height / 2)];
    }
    async function act(name, done, point) {
        await sleep(750);
        await photo.snap(name + '-before', clip);
        const [cx, cy] = point ?? await keepPoint();
        await photo.mouse('mouseMoved', cx, cy);
        // CDP captures omit the system pointer. Mark the actual click in the test window.
        await photo.read(`(() => {
            const dot = document.createElement('div');
            dot.id = 'click-marker';
            dot.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;left:${cx - 10}px;top:${cy - 10}px;width:16px;height:16px;border:2px solid #ffcc5e;border-radius:50%;background:#ffc55538';
            document.body.appendChild(dot);
        })()`);
        await photo.snap(name + '-press', clip);
        await photo.click(cx, cy);
        await photo.read("document.getElementById('click-marker').remove()");
        await photo.mouse('mouseMoved', 650, 12);
        await wait(done, name + ' decision');
        await sleep(650);
        await photo.snap(name + '-after', clip);
    }

    const session = file('src/session.ts');
    const original = read(path.join(project, 'fixtures/session-api/src/session.ts'));
    const changed = original.replace('1800', '3600').replace('!session || ', '!session) return null;\n  if (');
    write(session, changed);
    await wait(async () => {
        await api.getTrackedChangesAfterFlush();
        return api.getChangeBlocks(session).length === 2;
    }, 'two session changes');
    await cmd('secondGlance.openDiffDefault', session);
    await act('git-style', () => api.getChangeBlocks(session).length === 1);
    assert.equal(read(session), changed);

    const limit = file('src/rateLimit.ts');
    const editor = await open(limit, 'blocks');
    editor.selection = new v.Selection(2, 15, 2, 15);
    await wait(() => api.getInlineReviewStatus().activeInsets > 0, 'inline original text');
    // The floating Reject button sits inside the inset, below three lines of old code.
    await act('cursor-style', () => !api.getChangeBlocks(limit).length, [x + width - 118, y + 208]);
    assert.equal(read(limit), read(path.join(project, 'fixtures/session-api/src/rateLimit.ts')));

    const design = file('design.md');
    const revised = read(design).replace('每分钟', '每小时').replace('遍历会话表', '扫描会话表');
    write(design, revised);
    await wait(async () => (await api.getTrackedChangesAfterFlush()).some(d => d.fileName === 'design.md'), 'design changes');
    await open(design, 'trackChanges');
    await act('word-style', () => !api.getChangeBlocks(design).length);
    assert.equal(read(design), revised);
}

exports.run = async () => {
    const v = require('vscode'),
        cmd = v.commands.executeCommand;
    const root = v.workspace.workspaceFolders[0].uri.fsPath;
    assert.equal(path.relative(process.env.POST_ROOT, root), '');
    const api = await v.extensions.getExtension('highbro.second-glance').activate();
    await wait(() => api.getBaselineState() === 'ready', 'baseline');
    const gitApi = (await v.extensions.getExtension('vscode.git').activate()).getAPI(1);
    const repo = await wait(() => gitApi.repositories[0], 'git');
    const pending = async () =>
        (await api.getTrackedChangesAfterFlush())
            .map(({ fileName, originalContent, currentContent }) => [fileName, originalContent, currentContent])
            .sort();

    const photo = await camera(cmd);
    if (process.env.POST_STILLS === '1' || process.env.POST_MODES === '1') {
        await import(require('node:url').pathToFileURL(path.join(root, 'update.mjs')).href);
        await wait(async () => (await pending()).length === 4, 'four edits');
        if (process.env.POST_MODES === '1') await modes(v, root, api, photo);
        else await stills(v, root, api, photo);
        photo.close();
        return;
    }
    const { size, snap, mouse, bounds, click, key } = photo;
    // 960 x 600 at 125% zoom gives 768 x 480 CSS pixels. Record at 1200 x 750.
    await size(776, 514, 1.5625);
    await cmd('vscode.moveViews', { viewIds: ['workbench.scm.history'], destinationId: 'workbench.view.explorer' });
    await cmd('vscode.moveViews', { viewIds: ['secondGlance.changesView'], destinationId: 'workbench.view.scm' });
    await sleep(650);
    const side = await bounds('.part.sidebar');
    const panelTop = () =>
        photo.read(
            `[...document.querySelectorAll('.part.sidebar .pane-header')].find(n=>n.innerText.includes('待审')).getBoundingClientRect().top`
        );
    await mouse('mouseMoved', side.right, 80);
    await mouse('mousePressed', side.right, 80, true);
    await mouse('mouseMoved', side.left + 245, 80, true);
    await mouse('mouseReleased', side.left + 245, 80);
    await sleep(350);
    const y = await panelTop();
    await mouse('mouseMoved', 100, y);
    await mouse('mousePressed', 100, y, true);
    await mouse('mouseMoved', 100, side.top + 252, true);
    await mouse('mouseReleased', 100, side.top + 252);
    await mouse('mouseMoved', 350, 10);
    const frame = async (name) => snap(name, { x: side.x, y: side.y, width: 768, height: 480 });
    const terminal = v.window.createTerminal({
        name: 'session-api',
        cwd: root,
        shellPath: 'pwsh.exe',
        location: { viewColumn: v.ViewColumn.One },
        shellArgs: [
            '-NoLogo',
            '-NoProfile',
            '-NoExit',
            '-Command',
            'Remove-Module PSReadLine -ErrorAction SilentlyContinue; function prompt { "session-api > " }; Clear-Host'
        ]
    });
    terminal.show();
    await sleep(1300);
    terminal.sendText('node update.mjs', false);
    await frame('01-command');
    terminal.sendText('');
    await wait(async () => (await pending()).length >= 2, 'first edits');
    await repo.status();
    await frame('02-editing');
    await wait(async () => (await pending()).length === 4, 'four files');
    const before = await pending();
    for (const [file] of before) console.log(file);
    await repo.status();
    assert.equal(repo.state.workingTreeChanges.length, 4);
    await sleep(450);
    terminal.sendText('git commit -am "Tighten login limits"', false);
    await frame('03-changed');
    terminal.sendText('');
    await wait(() => git(root, 'status', '--porcelain') === '', 'commit');
    await repo.status();
    await sleep(900);
    assert.equal(repo.state.workingTreeChanges.length + repo.state.indexChanges.length, 0);
    assert.deepEqual(await pending(), before);
    console.log('Git clean, Pending unchanged', git(root, 'rev-parse', '--short', 'HEAD'));
    const countY = (await panelTop()) + 44;
    await mouse('mouseMoved', 51, countY);
    await frame('04-commit');
    await click(51, countY);
    await wait(() => v.window.tabGroups.activeTabGroup.activeTab?.label === '全部待审', 'overview click');
    await sleep(850);
    const editor = await bounds('.part.editor');
    const keepX = editor.right - 62,
        keepY = editor.top + 35 + 48 + 12 + 42 + 17;
    await mouse('mouseMoved', keepX, keepY);
    await frame('05-overview');
    await click(keepX, keepY);
    await mouse('mouseMoved', 400, 10);
    await wait(async () => (await pending()).length === 3, 'Keep');
    await sleep(400);
    await frame('06-keep');
    await key('Enter');
    await wait(async () => (await pending()).length === 2, 'first Enter');
    await sleep(350);
    await frame('07-enter');
    await key('Enter');
    await wait(async () => (await pending()).length === 1, 'second Enter');
    const [[last, original, changed]] = await pending();
    assert.equal(last, 'session.ts');
    assert.ok(changed.includes('ttlSeconds / 1000'));
    await sleep(350);
    await mouse('mouseMoved', editor.right - 105, keepY);
    await frame('08-expiry');
    await key('Backspace');
    await wait(async () => (await pending()).length === 0, 'Reject');
    await repo.status();
    const file = path.join(root, 'src', 'session.ts');
    assert.equal(fs.readFileSync(file, 'utf8'), original);
    assert.equal(git(root, 'diff', '--name-only'), 'src/session.ts');
    console.log(git(root, 'diff', '-U0'));
    await sleep(550);
    await frame('09-done');
    const restored = await v.window.showTextDocument(v.Uri.file(file));
    const start = restored.document.positionAt(original.indexOf('ttlSeconds * 1000'));
    restored.selection = new v.Selection(start, start.translate(0, 'ttlSeconds * 1000'.length));
    await sleep(620);
    await frame('10-restored');
    console.log('Captured in', root);
    terminal.dispose();
    photo.close();
};
