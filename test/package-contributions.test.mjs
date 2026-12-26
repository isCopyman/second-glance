import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(await readFile(path.join(repositoryRoot, 'package.json'), 'utf8'));
const defaultNls = JSON.parse(await readFile(path.join(repositoryRoot, 'package.nls.json'), 'utf8'));
const chineseNls = JSON.parse(await readFile(path.join(repositoryRoot, 'package.nls.zh-cn.json'), 'utf8'));
const sourceFiles = await collectTypeScriptFiles(path.join(repositoryRoot, 'src'));
const sourceText = (await Promise.all(sourceFiles.map(file => readFile(file, 'utf8')))).join('\n');

const contributedCommands = new Set(
    (packageJson.contributes?.commands ?? []).map(command => command.command)
);
const registeredCommands = new Set(
    [...sourceText.matchAll(/registerCommand\(\s*['"]([^'"]+)['"]/g)].map(match => match[1])
);
const internalCommands = new Set([
    'secondGlance.startFresh',
    'secondGlance.toggleSetting',
    'secondGlance.keepDraftBlock',
    'secondGlance.rejectDraftBlock',
    'secondGlance.provideHistoryTimeline',
    'secondGlance.provideComments'
]);

runCase('every contributed command has a literal runtime registration', () => {
    assert.deepEqual(
        [...contributedCommands].filter(command => !registeredCommands.has(command)),
        []
    );
});

runCase('every runtime command is contributed or explicitly internal', () => {
    assert.deepEqual(
        [...registeredCommands].filter(command =>
            !contributedCommands.has(command) && !internalCommands.has(command)
        ),
        []
    );
});

runCase('menus keybindings and command activation events reference contributed commands', () => {
    const referencedCommands = new Set();
    for (const items of Object.values(packageJson.contributes?.menus ?? {})) {
        for (const item of items) {
            if (typeof item.command === 'string') {
                referencedCommands.add(item.command);
            }
        }
    }
    for (const binding of packageJson.contributes?.keybindings ?? []) {
        if (typeof binding.command === 'string') {
            referencedCommands.add(binding.command);
        }
    }
    for (const event of packageJson.activationEvents ?? []) {
        if (typeof event === 'string' && event.startsWith('onCommand:')) {
            referencedCommands.add(event.slice('onCommand:'.length));
        }
    }

    assert.deepEqual(
        [...referencedCommands].filter(command => !contributedCommands.has(command)),
        []
    );
});

runCase('review commands keep editor undo and redo shortcuts untouched', () => {
    const reservedEditorKeys = new Set(['ctrl+z', 'ctrl+y', 'ctrl+shift+z', 'cmd+z', 'cmd+shift+z']);
    const claimed = (packageJson.contributes?.keybindings ?? []).filter(binding =>
        reservedEditorKeys.has(String(binding.key ?? '').toLowerCase()) ||
        reservedEditorKeys.has(String(binding.mac ?? '').toLowerCase())
    );
    assert.deepEqual(claimed, []);
});

runCase('static VS Code contributions resolve in English and Simplified Chinese', () => {
    const tokens = [...JSON.stringify(packageJson).matchAll(/%([^%]+)%/g)].map(match => match[1]);
    assert.ok(tokens.length > 0, 'Expected localized package contribution tokens');
    assert.deepEqual([...new Set(tokens.filter(token => !(token in defaultNls)))], []);
    assert.deepEqual([...new Set(tokens.filter(token => !(token in chineseNls)))], []);
    assert.deepEqual(Object.keys(chineseNls).sort(), Object.keys(defaultNls).sort());
});

runCase('visible views commands and native settings use localization tokens', () => {
    const visibleStrings = [
        packageJson.description,
        packageJson.contributes.viewsContainers.activitybar[0].title,
        ...packageJson.contributes.views.secondGlance.map(view => view.name),
        packageJson.contributes.configuration.title,
        ...(packageJson.contributes.submenus ?? []).map(menu => menu.label),
        ...packageJson.contributes.commands.flatMap(command => [command.title, command.category]),
        ...Object.values(packageJson.contributes.configuration.properties).flatMap(setting => [
            setting.description,
            setting.deprecationMessage,
            ...(setting.enumDescriptions ?? [])
        ].filter(Boolean))
    ];
    assert.equal(visibleStrings.every(value => /^%[^%]+%$/.test(value)), true);
});

runCase('Timeline uses the stable VS Code API', () => {
    assert.equal(packageJson.enabledApiProposals.includes('timeline'), false);
});

runCase('Settings starts collapsed and opens from the Pending menu', () => {
    assert.equal(packageJson.contributes.views.secondGlance.find(view => view.id === 'secondGlance.settingsView').visibility, 'collapsed');
    assert.ok(packageJson.contributes.menus['view/title'].some(item =>
        item.command === 'secondGlance.showSettings' && item.when === 'view == secondGlance.changesView'));
});

runCase('Workspace Checkpoints is hidden until enabled in settings', () => {
    const view = packageJson.contributes.views.secondGlance.find(view => view.id === 'secondGlance.checkpointsView');
    assert.equal(view.when, 'secondGlance.checkpointsEnabled');
    assert.equal(packageJson.contributes.configuration.properties['secondGlance.checkpoints.enabled'].default, false);
});

runCase('Pending defaults to the flat file list for deep workspace readability', () => {
    assert.equal(packageJson.contributes.configuration.properties['secondGlance.showFolders'].default, false);
    assert.equal(packageJson.contributes.configuration.properties['secondGlance.autoAdvancePendingFile'], undefined);
});

runCase('Pending title keeps actions in the overflow menu and reserves undo for corrections', () => {
    const titleItems = packageJson.contributes?.menus?.['view/title'] ?? [];
    const crowdedItems = titleItems.filter(item =>
        item.when.includes('view == secondGlance.changesView') && item.group?.startsWith('navigation')
    );
    assert.deepEqual(crowdedItems, []);
    assert.equal(sourceText.includes("actionButton('↶', 'reject'"), false);
    assert.ok(sourceText.includes("actionButton('↶', 'undo'"));
    assert.ok(sourceText.includes("actionButton('✕', 'reject'"));
});

runCase('the editor title bar only acts on the current file', () => {
    const titleItems = packageJson.contributes.menus['editor/title'];
    // Settings and review modes live in the sidebar, other viewers in the Command Palette. The title
    // bar switches between the file and its review diff and offers file-level Reject All / Keep All,
    // ordered first so other extensions' actions never push them into the overflow menu.
    const pendingWhen = 'secondGlance.isRecording && secondGlance.activeEditorHasPending';
    assert.deepEqual(titleItems, [
        {
            command: 'secondGlance.showNativeInlineDiffActive',
            when: 'secondGlance.isRecording && resourceScheme == file && !isInDiffEditor',
            group: 'navigation@-40'
        },
        {
            command: 'secondGlance.openOriginalFile',
            when: 'secondGlance.isRecording && isInDiffEditor && diffEditorOriginalUri =~ /^second-glance-original:/',
            group: 'navigation@-30'
        },
        { command: 'secondGlance.rejectActiveFile', when: pendingWhen, group: 'navigation@-20' },
        { command: 'secondGlance.keepActiveFile', when: pendingWhen, group: 'navigation@-10' },
        { command: 'secondGlance.nextPendingFile', when: 'secondGlance.isRecording && secondGlance.activeReviewFinished && secondGlance.hasPending', group: 'navigation@-10' }
    ]);
    // File-level actions have no icon, so the title bar shows them as visible text buttons.
    for (const command of ['secondGlance.rejectActiveFile', 'secondGlance.keepActiveFile']) {
        assert.equal(packageJson.contributes.commands.find(item => item.command === command).icon, undefined);
    }
    // Keep and Copy sit next to the diff editor's built-in Revert in the gutter of our review diffs only.
    assert.ok(packageJson.enabledApiProposals.includes('contribDiffEditorGutterToolBarMenus'));
    const reviewDiff = 'diffEditorOriginalUri =~ /^second-glance-original:/';
    assert.deepEqual(packageJson.contributes.menus['diffEditor/gutter/hunk'], [
        { command: 'secondGlance.keepDiffHunk', when: reviewDiff, group: 'primary@20' },
        { command: 'secondGlance.copyDiffHunk', when: reviewDiff, group: 'primary@30' }
    ]);
    assert.deepEqual(packageJson.contributes.menus['diffEditor/gutter/selection'], [
        { command: 'secondGlance.keepDiffHunk', when: reviewDiff, group: 'primary@20' },
        { command: 'secondGlance.copyDiffHunk', when: reviewDiff, group: 'primary@30' }
    ]);
    assert.equal(packageJson.contributes.menus['secondGlance.reviewModes'], undefined);
});

async function collectTypeScriptFiles(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    const nested = await Promise.all(entries.map(entry => {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            return collectTypeScriptFiles(entryPath);
        }
        return entry.isFile() && entry.name.endsWith('.ts') ? [entryPath] : [];
    }));
    return nested.flat();
}

function runCase(name, callback) {
    try {
        callback();
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        console.error(error);
        process.exitCode = 1;
    }
}
