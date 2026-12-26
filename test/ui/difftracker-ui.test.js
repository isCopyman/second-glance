const assert = require('node:assert/strict');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { By, SideBarView, TextEditor, VSBrowser, Workbench } = require('vscode-extension-tester');
const { Key } = require('selenium-webdriver');

const workspacePath = path.resolve(process.cwd(), 'fixtures', 'ui-workspace');
const modifiedPath = path.join(workspacePath, 'modified.md');
const deletedPath = path.join(workspacePath, 'deleted.md');
const secondaryPath = path.join(workspacePath, 'secondary.md');
const createdPath = path.join(workspacePath, 'created.md');
const splitReviewPath = path.join(workspacePath, 'split-review.md');
const nestedDirectoryPath = path.join(workspacePath, 'deep', 'review');
const nestedReviewPath = path.join(nestedDirectoryPath, 'nested.md');
const workspaceSettingsPath = path.join(workspacePath, '.vscode', 'settings.json');
const modifiedBaseline = '# Modified fixture\n\nBaseline content.\n';
const modifiedCurrent = '# Modified fixture\n\nChanged content.\n';
const deletedBaseline = '# Deleted fixture\n\nRestore this file.\n';
const secondaryBaseline = '# Secondary fixture\n\nBaseline content.\n';
const secondaryCurrent = '# Secondary fixture\n\nChanged content.\n';
const createdCurrent = '# Created fixture\n\nNew content.\n';
const splitReviewBaseline = `# Split review fixture

## First section

Baseline alpha.

Stable line 1.
Stable line 2.
Stable line 3.
Stable line 4.
Stable line 5.
Stable line 6.

## Second section

Baseline omega.
`;
const splitReviewCurrent = splitReviewBaseline
  .replace('Baseline alpha.', 'Accepted alpha.')
  .replace('Baseline omega.', 'Rejected omega.');
const splitReviewAfterKeepAndReject = splitReviewBaseline
  .replace('Baseline alpha.', 'Accepted alpha.');

describe('Second Glance workbench Pending UI', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    const workbench = new Workbench();
    await writeWorkspaceSettings({
      'secondGlance.checkpoints.enabled': false,
      'secondGlance.uiLanguage': 'en'
    });
    await workbench.getEditorView().closeAllEditors();
    await writeFile(modifiedPath, modifiedBaseline, 'utf8');
    await writeFile(deletedPath, deletedBaseline, 'utf8');
    await writeFile(secondaryPath, secondaryBaseline, 'utf8');
    await writeFile(splitReviewPath, splitReviewBaseline, 'utf8');
    await rm(createdPath, { force: true });
    await rm(path.join(workspacePath, 'deep'), { recursive: true, force: true });
    await executeWorkbenchCommand(workbench, 'Second Glance: Reset Review Baseline');
    await openChangesSection(workbench);
    await waitForPendingPanelReady();
    await dismissAllNotifications(workbench);
  });

  afterEach(async function () {
    if (this.currentTest?.state === 'failed') {
      await VSBrowser.instance.takeScreenshot(`second-glance-ui-${Date.now()}`);
    }
    const workbench = new Workbench();
    await VSBrowser.instance.driver.actions().sendKeys(Key.ESCAPE).perform();
    await dismissAllNotifications(workbench);
    try { await new TextEditor().save(); } catch { }
    await executeWorkbenchCommand(workbench, 'View: Close All Editors');
    await writeFile(modifiedPath, modifiedBaseline, 'utf8');
    await writeFile(deletedPath, deletedBaseline, 'utf8');
    await writeFile(secondaryPath, secondaryBaseline, 'utf8');
    await rm(createdPath, { force: true });
    await rm(splitReviewPath, { force: true });
    await rm(path.join(workspacePath, 'deep'), { recursive: true, force: true });
    await rm(workspaceSettingsPath, { force: true });
  });

  it('activates the focused overview Reject button on Enter instead of keeping the block', async () => {
    await writeFile(modifiedPath, modifiedCurrent, 'utf8');
    await waitForPendingFile('modified.md');
    await clickPendingButton('.summary .overview');
    const driver = VSBrowser.instance.driver;
    try {
      const reject = await driver.wait(async () => {
        await driver.switchTo().defaultContent();
        for (const frame of await driver.findElements(By.css('iframe.webview'))) {
          await driver.switchTo().frame(frame);
          const [content] = await driver.findElements(By.id('active-frame'));
          if (content) await driver.switchTo().frame(content);
          const [button] = await driver.findElements(By.css('.current .bar .reject'));
          if (button) return button;
          await driver.switchTo().defaultContent();
        }
      }, 10000, 'overview Reject button');
      await reject.sendKeys(Key.ENTER);
    } finally {
      await driver.switchTo().defaultContent();
    }
    await waitForPendingFileAbsent('modified.md');
    assert.equal(await readFile(modifiedPath, 'utf8'), modifiedBaseline);
  });

  it('keeps only file actions in the editor title and retains Webview access', async () => {
    await writeWorkspaceSettings({ 'secondGlance.defaultOpenMode': 'original' });
    await writeFile(modifiedPath, modifiedCurrent, 'utf8');
    await waitForPendingFile('modified.md');
    await clickPendingFileName('modified.md');
    const driver = VSBrowser.instance.driver;
    await driver.switchTo().defaultContent();
    await driver.wait(async () => {
      try {
        for (const label of ['Reject All', 'Keep All']) {
          const buttons = await driver.findElements(By.css(`.editor-actions [aria-label="${label}"]`));
          if (buttons.length !== 1 || !(await buttons[0].isDisplayed())) return false;
        }
        return true;
      } catch (error) {
        if (error.name === 'StaleElementReferenceError') return false;
        throw error;
      }
    }, 10_000, 'Expected visible Reject All and Keep All title buttons');
    // Settings live in the sidebar; other viewers stay in the Command Palette.
    for (const label of ['Review Mode', 'Show Webview Diff (Active File)', 'Show Side-by-Side Diff (Active File)', 'Show Review Projection (Active File)']) {
      assert.equal((await driver.findElements(By.css(`.editor-actions [aria-label="${label}"]`))).length, 0);
    }
    await executeWorkbenchCommand(new Workbench(), 'Second Glance: Show Webview Diff (Active File)');
    assert.equal(await waitForWebviewHunkCount(1), 1);
    assert.equal(await readFile(modifiedPath, 'utf8'), modifiedCurrent);
  });

  it('shows Created Modified and Deleted files and synchronizes per-file Keep and Reject', async () => {
    const workbench = new Workbench();
    const section = await openChangesSection(workbench);
    await writeFile(modifiedPath, modifiedCurrent, 'utf8');
    await rm(deletedPath);
    await writeFile(createdPath, createdCurrent, 'utf8');

    await waitForPendingFile('modified.md');
    await waitForPendingFile('created.md');
    await waitForPendingFile('deleted.md');
    const colors = await readPendingStatColors('modified.md');
    assert.notEqual(colors.added, colors.deleted, 'Added and deleted statistics must use distinct theme colors');
    assert.equal(colors.statFontSize, colors.rowFontSize, 'Pending statistics should use the normal row font size');
    assert.equal(colors.statFontWeight, '400', 'Pending statistics should use regular font weight');

    await clickPendingFileName('modified.md');
    await waitForEditorTitle(workbench, 'modified.md');
    await executeWorkbenchCommand(workbench, 'View: Close All Editors');

    await clickPendingFileName('modified.md');
    await waitForEditorTitle(workbench, 'modified.md');
    await executeWorkbenchCommand(workbench, 'View: Close All Editors');

    await clickPendingFileAction('modified.md', 'Reject');
    await waitForFileContent(modifiedPath, modifiedBaseline);
    await waitForPendingFileAbsent('modified.md');
    assert.equal(await readFile(modifiedPath, 'utf8'), modifiedBaseline);
    await dismissAllNotifications(workbench);

    await clickPendingFileAction('created.md', 'Keep');
    await waitForPendingFileAbsent('created.md');
    assert.equal(await readFile(createdPath, 'utf8'), createdCurrent);
    await dismissAllNotifications(workbench);

    await clickPendingFileAction('deleted.md', 'Reject');
    await waitForPendingFileAbsent('deleted.md');
    assert.equal(await readFile(deletedPath, 'utf8'), deletedBaseline);
  });

  it('expands a Pending file into hunks and opens the selected hunk review', async () => {
    const workbench = new Workbench();
    await writeFile(splitReviewPath, splitReviewCurrent, 'utf8');
    await waitForPendingFile('split-review.md');
    await togglePendingFile('split-review.md');
    await waitForPendingHunk('split-review.md', 'L5');
    await clickPendingHunk('split-review.md', 'L5');
    await waitForEditorTitle(workbench, 'split-review.md (Review)');
  });

  it('preserves folder collapse across refreshes and stays after the current file is resolved', async () => {
    const workbench = new Workbench();
    await mkdir(nestedDirectoryPath, { recursive: true });
    await writeFile(nestedReviewPath, '# Nested review\n\nCreated after baseline.\n', 'utf8');
    await waitForPendingFile('nested.md');

    // Workspace settings, like the other cases: a user settings write can stall under ExTester.
    await writeWorkspaceSettings({ 'secondGlance.showFolders': true });
    await waitForPendingFolderGrouping(true);
    await collapsePendingDirectory('deep');
    await writeFile(secondaryPath, secondaryCurrent, 'utf8');
    await waitForPendingDirectoryState('deep', false);
    await writeWorkspaceSettings({ 'secondGlance.showFolders': false });
    await waitForPendingFolderGrouping(false);

    await writeFile(modifiedPath, modifiedCurrent, 'utf8');
    await waitForPendingFile('modified.md');
    await waitForPendingFile('secondary.md');
    await clickPendingFileName('modified.md');
    await waitForEditorTitle(workbench, 'modified.md');
    await clickPendingFileAction('modified.md', 'Keep');
    await waitForPendingFileAbsent('modified.md');
    await delay(500);
    const openTitles = await workbench.getEditorView().getOpenEditorTitles();
    assert.ok(openTitles.some(title => title.includes('modified.md')));
    assert.equal(openTitles.some(title => title.includes('secondary.md')), false);
  });

  it('resumes with paused edits and only clears Pending on a fresh start', async () => {
    const workbench = new Workbench();
    await writeFile(modifiedPath, modifiedCurrent, 'utf8');
    await waitForPendingFile('modified.md');

    await stopFromPendingMenu(workbench);
    await writeFile(secondaryPath, secondaryCurrent, 'utf8');
    await clickPendingButton('.start-recording');
    await waitForPendingPanelReady();
    await waitForPendingFile('modified.md');
    await waitForPendingFile('secondary.md');

    await stopFromPendingMenu(workbench);
    await clickPendingButton('.start-fresh');
    await waitForPendingPanelReady();
    await waitForPendingFileAbsent('modified.md');
  });

  it('leaves a dirty conflicting file Pending while Reject All safely restores another file', async () => {
    const workbench = new Workbench();
    const section = await openChangesSection(workbench);
    await writeFile(modifiedPath, modifiedCurrent, 'utf8');
    await writeFile(secondaryPath, secondaryCurrent, 'utf8');
    await waitForPendingFile('modified.md');
    await waitForPendingFile('secondary.md');

    await openWorkbenchFile(workbench, 'modified.md');
    const editor = new TextEditor();
    await editor.typeText('unsaved conflict ');
    await executeWorkbenchCommand(workbench, 'Second Glance: Reject All Changes');

    await waitForNotificationMessage(workbench, 'Second Glance: Skipping');
    await waitForNotificationMessage(workbench, 'Rejected 1 file(s); skipped 0; failed 0.');
    await waitForPendingFile('modified.md');
    await waitForFileContent(secondaryPath, secondaryBaseline);
    await waitForPendingFileAbsent('secondary.md');
    assert.equal(await readFile(secondaryPath, 'utf8'), secondaryBaseline);
  });

  it('keeps rejects and corrects Webview hunks while Split stays synchronized', async () => {
    const workbench = new Workbench();
    const section = await openChangesSection(workbench);
    await openWorkbenchFile(workbench, 'split-review.md');

    await writeFile(splitReviewPath, splitReviewCurrent, 'utf8');
    await waitForPendingFile('split-review.md');

    await executeWorkbenchCommand(workbench, 'Second Glance: Show Split: Original | Webview');
    assert.equal(await waitForWebviewHunkCount(2), 2);
    const toolbar = await readWebviewToolbarState();
    assert.deepEqual(toolbar.hunkActions, ['Reject', 'Keep']);
    assert.notEqual(
      toolbar.hunkActionStyles.reject.borderColor,
      toolbar.hunkActionStyles.keep.borderColor,
      'Reject and Keep must retain distinct semantic colors in the packaged Webview'
    );
    assert.notEqual(
      toolbar.hunkActionStyles.keep.backgroundColor,
      'rgba(0, 0, 0, 0)',
      'Keep must remain visibly filled in the packaged Webview'
    );
    assert.equal(toolbar.hunkActionStyles.navigation.height, toolbar.hunkActionStyles.reject.height);
    assert.equal(toolbar.hunkActionStyles.reject.height, toolbar.hunkActionStyles.keep.height);
    assert.equal(toolbar.hunkActionStyles.navigation.borderRadius, toolbar.hunkActionStyles.reject.borderRadius);
    assert.equal(toolbar.hunkActionStyles.reject.borderRadius, toolbar.hunkActionStyles.keep.borderRadius);
    assert.equal(toolbar.splitPressed, 'true');
    assert.equal(toolbar.unifiedPressed, 'false');
    assert.ok(toolbar.controls.every(control => control.hasIcon && control.tooltip.length > 0));

    await clickWebviewHunkAction('keep');
    assert.equal(await waitForWebviewHunkCount(1), 1);
    assert.equal(await readFile(splitReviewPath, 'utf8'), splitReviewCurrent);
    await waitForPendingFile('split-review.md');

    await clickPendingButton('.undo');
    assert.equal(await waitForWebviewHunkCount(2), 2);
    assert.equal(await readFile(splitReviewPath, 'utf8'), splitReviewCurrent);

    await clickWebviewHunkAction('keep');
    assert.equal(await waitForWebviewHunkCount(1), 1);

    // The editor converges with the Webview: one block CodeLens remains in the Split original.
    await waitForBlockCodeLensCount(1);
    await delay(500);
    await clickWebviewHunkAction('reject');

    assert.equal(await waitForWebviewHunkCount(0), 0);
    await clickPendingButton('.undo');
    await waitForFileContent(splitReviewPath, splitReviewCurrent);
    assert.equal(await waitForWebviewHunkCount(1), 1);

    await clickWebviewHunkAction('reject');
    assert.equal(await waitForWebviewHunkCount(0), 0);
    await waitForPendingFileAbsent('split-review.md');
    await waitForFileContent(splitReviewPath, splitReviewAfterKeepAndReject);

    await waitForBlockCodeLensCount(0);
  });

  it('captures an independent workspace checkpoint and compares a later saved edit', async () => {
    const workbench = new Workbench();
    const settingsSection = await openSettingsSection(workbench);
    const settingsActions = await settingsSection.getActions();
    assert.equal(settingsActions.length, 1, 'Settings should expose one header search action');
    await settingsActions[0].click();
    const settingsSearch = await waitForQuickInputPlaceholder(
      'Search settings by name, category, or description'
    );
    await settingsSearch.click();
    await settingsSearch.sendKeys('Workspace checkpoints');
    const checkpointSettings = await readVisibleQuickPickItems();
    assert.ok(checkpointSettings.some(label => label.includes('Workspace checkpoints')));
    await VSBrowser.instance.driver.actions().sendKeys(Key.ESCAPE).perform();
    await writeWorkspaceSettings({
      'secondGlance.checkpoints.enabled': true,
      'secondGlance.uiLanguage': 'en'
    });
    await waitForJsonSetting(workspaceSettingsPath, 'secondGlance.checkpoints.enabled', true);
    const checkpoints = await openCheckpointSection(workbench);
    await waitForTreeItemAbsent(checkpoints, 'Checkpoints are disabled');
    await executeWorkbenchCommand(workbench, 'Second Glance: Create Workspace Checkpoint');
    const input = await waitForVisibleQuickInput();
    await input.click();
    await input.sendKeys(Key.chord(Key.CONTROL, 'a'), 'UI checkpoint before edit', Key.ENTER);
    await waitForNotificationMessage(workbench, 'Checkpoint “UI checkpoint before edit” captured');

    let checkpoint = await waitForTreeItem(checkpoints, 'UI checkpoint before edit');
    await writeFile(modifiedPath, modifiedCurrent, 'utf8');
    checkpoint = await waitForTreeItem(checkpoints, 'UI checkpoint before edit');
    await checkpoint.expand();
    const file = await waitForTreeItem(checkpoints, 'modified.md [Modified]');
    await file.select();
    await waitForEditorTitle(workbench, 'modified.md');
    assert.equal(await readFile(modifiedPath, 'utf8'), modifiedCurrent);
  });

  it('shows categorized settings and applies the selected language to every runtime view', async () => {
    const workbench = new Workbench();
    const settingsSection = await openSettingsSection(workbench);
    // The settings tree is taller than its share of the test window; give it the sidebar.
    const otherSections = [];
    for (const section of await new SideBarView().getContent().getSections()) {
      if (await section.getTitle() !== 'Settings' && await section.isExpanded()) {
        await section.collapse();
        otherSections.push(section);
      }
    }
    const scopeGroup = await waitForTreeItem(settingsSection, 'Tracking scope & ignores');
    await scopeGroup.expand();
    await waitForTreeItem(settingsSection, 'Skip known binary files');
    const includes = await waitForTreeItem(settingsSection, 'Edit included file patterns');
    await includes.select();
    await waitForEditorTitle(workbench, 'Second Glance: Tracking Scope');
    await VSBrowser.instance.driver.actions().sendKeys(Key.chord(Key.CONTROL, 'w')).perform();
    await scopeGroup.collapse();
    for (const section of otherSections) await section.expand();

    const generalGroup = await waitForTreeItem(settingsSection, 'General');
    await generalGroup.expand();
    const languageSetting = await waitForTreeItem(settingsSection, 'Interface language');
    await languageSetting.select();
    const languagePicker = await waitForQuickInputPlaceholder('Select Second Glance interface language');
    await languagePicker.click();
    const choices = await readVisibleQuickPickItems();
    assert.ok(choices.some(label => label.includes('Follow VS Code')));
    assert.ok(choices.some(label => label.includes('Chinese (Simplified)')));
    assert.ok(choices.some(label => label.includes('English')));
    await VSBrowser.instance.driver.actions().sendKeys(Key.ESCAPE).perform();
    await writeWorkspaceSettings({
      'secondGlance.checkpoints.enabled': false,
      'secondGlance.uiLanguage': 'zh-CN'
    });
    await waitForJsonSetting(workspaceSettingsPath, 'secondGlance.uiLanguage', 'zh-CN');
    await waitForSectionTitle(workbench, '待审变更');
    await waitForSectionTitle(workbench, '设置');
    const sections = await new SideBarView().getContent().getSections();
    assert.deepEqual(await Promise.all(sections.map(section => section.getTitle())), ['待审变更', '设置']);
    await waitForPendingPanelValue(() => `
      return document.documentElement.lang === 'zh-CN' &&
        document.body.innerText.includes('正在监听') &&
        document.body.innerText.includes('没有待审变更');
    `, value => value === true, 'Chinese runtime copy');
  });
});

async function openChangesSection(workbench) {
  // The view container appears once the extension has activated, which can lag the first test.
  let control;
  const deadline = Date.now() + 15_000;
  while (!control && Date.now() < deadline) {
    control = await workbench.getActivityBar().getViewControl('Second Glance');
    if (!control) await delay(250);
  }
  assert.ok(control, 'Second Glance should be visible in the Activity Bar');
  const sideBar = await control.openView();
  const sections = await sideBar.getContent().getSections();
  for (const section of sections) {
    if (['Change Recording', 'Pending Changes'].includes(await section.getTitle())) {
      await section.expand();
      return section;
    }
  }
  throw new Error('Change Recording section not found');
}

async function openSettingsSection(workbench) {
  const control = await workbench.getActivityBar().getViewControl('Second Glance');
  assert.ok(control, 'Second Glance should be visible in the Activity Bar');
  const sideBar = await control.openView();
  const sections = await sideBar.getContent().getSections();
  for (const section of sections) {
    if (await section.getTitle() === 'Settings') {
      await section.expand();
      return section;
    }
  }
  throw new Error('Settings section not found');
}

async function openCheckpointSection(workbench) {
  const section = await waitForSectionTitle(workbench, 'Workspace Checkpoints');
  await section.expand();
  return section;
}

async function executeWorkbenchCommand(workbench, title) {
  const driver = VSBrowser.instance.driver;
  await focusOuterWorkbench(driver);
  await driver.actions().sendKeys(Key.F1).perform();
  await waitForVisibleQuickInput();
  // VS Code can replace the input DOM node while the command palette opens.
  // The command palette owns keyboard focus after the shortcut; send through
  // the focused Workbench instead of clicking or retaining that element.
  await driver.actions().sendKeys(Key.chord(Key.CONTROL, 'a'), `>${title}`).perform();
  await delay(250);
  // Quick-pick filtering may replace its input element. Confirm through the
  // Workbench keyboard focus instead of reusing a potentially stale handle.
  await driver.actions().sendKeys(Key.ENTER).perform();
}

async function focusOuterWorkbench(driver) {
  await driver.executeScript(() => {
    window.focus();
    const workbench = document.querySelector('.monaco-workbench');
    if (workbench instanceof HTMLElement) {
      workbench.tabIndex = -1;
      workbench.focus();
    }
  });
}

async function waitForVisibleQuickInput() {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const inputs = await driver.findElements(By.css('.quick-input-widget input'));
    for (const input of inputs) {
      if (await input.isDisplayed() && await input.isEnabled()) return input;
    }
    await delay(50);
  }
  throw new Error('Timed out waiting for an interactable VS Code quick input');
}

async function waitForQuickInputPlaceholder(fragment) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const inputs = await driver.findElements(By.css('.quick-input-widget input'));
    for (const input of inputs) {
      if (
        await input.isDisplayed() &&
        await input.isEnabled() &&
        (await input.getAttribute('placeholder')).includes(fragment)
      ) {
        return input;
      }
    }
    await delay(50);
  }
  throw new Error(`Timed out waiting for quick input placeholder: ${fragment}`);
}

async function readVisibleQuickPickItems() {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const rows = await driver.findElements(By.css('.quick-input-list .monaco-list-row'));
    const labels = [];
    for (const row of rows) {
      if (await row.isDisplayed()) {
        labels.push(await row.getText());
      }
    }
    if (labels.length > 0) return labels;
    await delay(50);
  }
  throw new Error('Timed out waiting for visible quick input items');
}

async function waitForSectionTitle(workbench, title) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const control = await workbench.getActivityBar().getViewControl('Second Glance');
    const sideBar = await control.openView();
    const sections = await sideBar.getContent().getSections();
    for (const section of sections) {
      if (await section.getTitle() === title) return section;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for section title: ${title}`);
}

async function openWorkbenchFile(workbench, relativePath) {
  const driver = VSBrowser.instance.driver;
  await driver.actions()
    .keyDown(Key.CONTROL)
    .sendKeys('p')
    .keyUp(Key.CONTROL)
    .perform();
  const quickOpen = await waitForVisibleQuickInput();
  await quickOpen.click();
  await quickOpen.sendKeys(Key.chord(Key.CONTROL, 'a'), relativePath);
  await delay(200);
  await quickOpen.sendKeys(Key.ENTER);
  await waitForEditorTitle(workbench, relativePath);
}

async function waitForTreeItem(section, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const item = await section.findItem(label, 3);
      if (item) return item;
    } catch (error) {
      if (!['ElementNotInteractableError', 'StaleElementReferenceError'].includes(error?.name)) {
        throw error;
      }
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for tree item: ${label}`);
}

async function waitForTreeItemAbsent(section, label) {
  const deadline = Date.now() + 10_000;
  let absentSince = 0;
  while (Date.now() < deadline) {
    let item;
    try {
      item = await section.findItem(label, 3);
    } catch (error) {
      if (['ElementNotInteractableError', 'StaleElementReferenceError'].includes(error?.name)) {
        absentSince = 0;
        await delay(100);
        continue;
      }
      throw error;
    }
    if (!item) {
      absentSince ||= Date.now();
      if (Date.now() - absentSince >= 300) return;
    } else {
      absentSince = 0;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for tree item to disappear: ${label}`);
}

async function waitForFileContent(filePath, expected) {
  const deadline = Date.now() + 5_000;
  let actual = '';
  while (Date.now() < deadline) {
    actual = await readFile(filePath, 'utf8');
    if (actual === expected) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${path.basename(filePath)} content; received ${JSON.stringify(actual)}`);
}

async function waitForJsonSetting(filePath, key, expected) {
  const deadline = Date.now() + 10_000;
  let actual;
  while (Date.now() < deadline) {
    try {
      const settings = JSON.parse(await readFile(filePath, 'utf8'));
      actual = settings[key];
      if (actual === expected) return;
    } catch { }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${key}=${JSON.stringify(expected)}; received ${JSON.stringify(actual)}`);
}

async function writeWorkspaceSettings(settings) {
  await mkdir(path.dirname(workspaceSettingsPath), { recursive: true });
  await writeFile(workspaceSettingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
}

async function waitForNotificationMessage(workbench, fragment) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const notifications = await workbench.getNotifications();
    for (const notification of notifications) {
      try {
        if ((await notification.getMessage()).includes(fragment)) return notification;
      } catch (error) {
        if (error?.name !== 'StaleElementReferenceError') throw error;
      }
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for notification containing: ${fragment}`);
}

async function dismissAllNotifications(workbench) {
  for (const notification of await workbench.getNotifications()) {
    try { await notification.dismiss(); } catch { }
  }
}

async function waitForPendingPanelReady() {
  await waitForPendingPanelValue(() => `
    return Boolean(document.querySelector('#app .recording-dot.ready'));
  `, value => value === true, 'recording-ready state');
}

async function waitForPendingFile(fileName) {
  return waitForPendingPanelValue(() => `
    return Array.from(document.querySelectorAll('.file-group')).some(group =>
      group.querySelector('.file-name')?.textContent === arguments[0]
    );
  `, value => value === true, `Pending file ${fileName}`, fileName);
}

async function waitForPendingFileAbsent(fileName) {
  let absentSince = 0;
  await waitForPendingPanelValue(() => `
    return Array.from(document.querySelectorAll('.file-group')).some(group =>
      group.querySelector('.file-name')?.textContent === arguments[0]
    );
  `, value => {
    if (value === false) {
      absentSince ||= Date.now();
      return Date.now() - absentSince >= 300;
    }
    absentSince = 0;
    return false;
  }, `Pending file ${fileName} to disappear`, fileName);
}

async function stopFromPendingMenu(workbench) {
  const section = await openChangesSection(workbench);
  const actions = await section.getActions();
  assert.equal(actions.length, 1);
  await actions[0].click();
  const driver = VSBrowser.instance.driver;
  const stop = await driver.wait(async () => {
    for (const host of await driver.findElements(By.css('.shadow-root-host'))) {
      const menu = await host.getShadowRoot();
      for (const item of await menu.findElements(By.css('[role=menuitem]'))) {
        if ((await item.getText()).includes('Stop Recording')) return item;
      }
    }
  }, 5000, 'Stop Recording in the Pending menu');
  await driver.actions().move({ origin: stop }).pause(150).click().perform();
  await waitForPendingPanelValue(() => `
    return document.querySelector('.start-recording')?.textContent === 'Resume from saved baseline' &&
      document.querySelector('.start-fresh')?.textContent === 'Start fresh from now';
  `, Boolean, 'both recording choices');
}

async function clickPendingButton(selector) {
  await clickPendingPanelElement(`
    const button = document.querySelector(arguments[0]);
    if (!button || button.disabled) return false;
    button.click();
    return true;
  `, selector, selector);
}

async function clickPendingFileName(fileName) {
  await clickPendingPanelElement(`
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    const target = group?.querySelector('.file-name');
    if (!target) return false;
    target.click();
    return true;
  `, `file ${fileName}`, fileName);
}

async function clickPendingFileAction(fileName, action) {
  await clickPendingPanelElement(`
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    const target = Array.from(group?.querySelectorAll('.row-actions button') || []).find(button =>
      button.title.startsWith(arguments[1])
    );
    if (!target) return false;
    target.click();
    return true;
  `, `${action} action for ${fileName}`, fileName, action);
}

async function collapsePendingDirectory(directoryName) {
  await clickPendingPanelElement(`
    const directory = Array.from(document.querySelectorAll('details.directory')).find(item =>
      item.querySelector(':scope > summary .directory-name')?.textContent === arguments[0]
    );
    if (!directory?.open) return directory ? true : false;
    directory.querySelector(':scope > summary')?.click();
    return directory.open === false;
  `, `collapse directory ${directoryName}`, directoryName);
}

async function waitForPendingFolderGrouping(showFolders) {
  await waitForPendingPanelValue(
    () => 'return document.querySelectorAll("details.directory").length > 0;',
    value => value === showFolders,
    showFolders ? 'folder tree' : 'flat list',
    { timeoutMs: 30_000 }
  );
}

async function waitForPendingDirectoryState(directoryName, open) {
  await waitForPendingPanelValue(() => `
    const directory = Array.from(document.querySelectorAll('details.directory')).find(item =>
      item.querySelector(':scope > summary .directory-name')?.textContent === arguments[0]
    );
    return directory ? directory.open : null;
  `, value => value === open, `directory ${directoryName} open=${open}`, directoryName);
}

async function togglePendingFile(fileName) {
  await clickPendingPanelElement(`
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    const target = group?.querySelector('.file-row');
    if (!target) return false;
    if (target.classList.contains('expanded')) return true;
    target.click();
    return true;
  `, `expand ${fileName}`, fileName);
}

async function waitForPendingHunk(fileName, label) {
  await waitForPendingPanelValue(() => `
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    return Array.from(group?.querySelectorAll('.hunk-line') || []).some(item => item.textContent === arguments[1]);
  `, value => value === true, `${label} in ${fileName}`, fileName, label);
}

async function clickPendingHunk(fileName, label) {
  await clickPendingPanelElement(`
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    const line = Array.from(group?.querySelectorAll('.hunk-line') || []).find(item => item.textContent === arguments[1]);
    const target = line?.closest('.hunk-row');
    if (!target) return false;
    target.click();
    return true;
  `, `${label} in ${fileName}`, fileName, label);
}

async function readPendingStatColors(fileName) {
  return waitForPendingPanelValue(() => `
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    const added = group?.querySelector('.file-row > .stats .stat-added');
    const deleted = group?.querySelector('.file-row > .stats .stat-deleted');
    const row = group?.querySelector('.file-row');
    if (!added || !deleted || !row) return null;
    const addedStyle = getComputedStyle(added);
    return {
      added: addedStyle.color,
      deleted: getComputedStyle(deleted).color,
      statFontSize: addedStyle.fontSize,
      statFontWeight: addedStyle.fontWeight,
      rowFontSize: getComputedStyle(row).fontSize
    };
  `, value => Boolean(value?.added && value?.deleted), `colored statistics for ${fileName}`, fileName);
}

async function clickPendingPanelElement(script, description, ...args) {
  await waitForPendingPanelValue(() => script, value => value === true, description, ...args);
}

async function waitForPendingPanelValue(scriptFactory, predicate, description, ...args) {
  const options = typeof args[args.length - 1] === 'object' && args[args.length - 1] !== null
    ? args.pop()
    : {};
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + (options.timeoutMs ?? 12_000);
  let lastValue;
  while (Date.now() < deadline) {
    const frames = await driver.findElements(By.css('iframe.webview'));
    for (const frame of frames) {
      try {
        if (!await frame.isDisplayed()) continue;
        await driver.switchTo().frame(frame);
        const contentFrames = await driver.findElements(By.id('active-frame'));
        if (contentFrames.length > 0) await driver.switchTo().frame(contentFrames[0]);
        const isPendingPanel = await driver.executeScript(
          'return Boolean(document.querySelector("#app .summary .summary-stats"));'
        );
        if (isPendingPanel) {
          lastValue = await driver.executeScript(scriptFactory(), ...args);
          await driver.switchTo().defaultContent();
          if (predicate(lastValue)) return lastValue;
          break;
        }
      } catch { }
      await driver.switchTo().defaultContent();
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for Pending panel ${description}; received ${JSON.stringify(lastValue)}`);
}

async function waitForWebviewHunkCount(expectedCount) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const frames = await driver.findElements(By.css('iframe.webview'));
    for (const frame of frames) {
      try {
        await driver.switchTo().frame(frame);
        const contentFrames = await driver.findElements(By.id('active-frame'));
        if (contentFrames.length > 0) {
          await driver.switchTo().frame(contentFrames[0]);
        }
        const count = await driver.executeScript(
          'return document.querySelectorAll(".hunk-actions").length'
        );
        if (count === expectedCount) {
          await driver.switchTo().defaultContent();
          return count;
        }
      } catch { }
      await driver.switchTo().defaultContent();
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for Webview hunk count ${expectedCount}`);
}

async function clickWebviewHunkAction(action) {
  const className = action === 'keep' ? 'btn-keep' : 'btn-revert';
  const driver = VSBrowser.instance.driver;
  const frames = await driver.findElements(By.css('iframe.webview'));
  for (const frame of frames) {
    try {
      if (!await frame.isDisplayed()) continue;
      await driver.switchTo().frame(frame);
      const contentFrames = await driver.findElements(By.id('active-frame'));
      if (contentFrames.length > 0) {
        await driver.switchTo().frame(contentFrames[0]);
      }
      const buttons = await driver.findElements(By.css(`.hunk-actions .${className}`));
      for (const button of buttons) {
        if (!await button.isDisplayed() || !await button.isEnabled()) continue;
        await driver.executeScript('arguments[0].click()', button);
        await driver.switchTo().defaultContent();
        return;
      }
    } catch { }
    await driver.switchTo().defaultContent();
  }
  throw new Error(`Could not find Webview ${action} button`);
}

async function readWebviewToolbarState() {
  const driver = VSBrowser.instance.driver;
  const frames = await driver.findElements(By.css('iframe.webview'));
  for (const frame of frames) {
    try {
      if (!await frame.isDisplayed()) continue;
      await driver.switchTo().frame(frame);
      const contentFrames = await driver.findElements(By.id('active-frame'));
      if (contentFrames.length > 0) {
        await driver.switchTo().frame(contentFrames[0]);
      }
      const state = await driver.executeScript(`
        const ids = ['btn-split', 'btn-unified', 'btn-wrap', 'btn-expand', 'btn-reject-all', 'btn-keep-all'];
        return {
          isDiffTrackerWebview: Boolean(document.getElementById('btn-split')),
          hunkActions: Array.from(document.querySelectorAll('.hunk-actions .btn-revert, .hunk-actions .btn-keep'))
            .slice(0, 2)
            .map(button => button.textContent.trim()),
          hunkActionStyles: (() => {
            const reject = getComputedStyle(document.querySelector('.hunk-actions .btn-revert'));
            const keep = getComputedStyle(document.querySelector('.hunk-actions .btn-keep'));
            const navigation = getComputedStyle(document.querySelector('.hunk-actions .hunk-block-nav'));
            return {
              navigation: { height: navigation.height, borderRadius: navigation.borderRadius },
              reject: { color: reject.color, backgroundColor: reject.backgroundColor, borderColor: reject.borderColor, height: reject.height, borderRadius: reject.borderRadius },
              keep: { color: keep.color, backgroundColor: keep.backgroundColor, borderColor: keep.borderColor, height: keep.height, borderRadius: keep.borderRadius }
            };
          })(),
          splitPressed: document.getElementById('btn-split')?.getAttribute('aria-pressed'),
          unifiedPressed: document.getElementById('btn-unified')?.getAttribute('aria-pressed'),
          controls: ids.map(id => {
            const button = document.getElementById(id);
            return {
              id,
              hasIcon: Boolean(button?.querySelector('svg')),
              tooltip: button?.dataset.tooltip || button?.title || ''
            };
          })
        };
      `);
      await driver.switchTo().defaultContent();
      if (state.isDiffTrackerWebview) return state;
    } catch { }
    await driver.switchTo().defaultContent();
  }
  throw new Error('Could not read Webview toolbar state');
}

async function waitForWorkbenchText(fragment) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    await driver.switchTo().defaultContent();
    const bodyText = await driver.executeScript('return document.body.innerText');
    if (bodyText.includes(fragment)) return bodyText;
    await delay(100);
  }
  throw new Error(`Timed out waiting for Workbench text containing: ${fragment}`);
}

async function waitForBlockCodeLensCount(expected) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 8_000;
  let count;
  while (Date.now() < deadline) {
    await driver.switchTo().defaultContent();
    count = await driver.executeScript(() => Array.from(document.querySelectorAll('.codelens-decoration a'))
      .filter(link => link.textContent.trim() === '\u2713 Keep').length);
    if (count === expected) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${expected} block Keep CodeLens; saw ${count}`);
}

async function waitForWorkbenchTextAbsent(fragment) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    await driver.switchTo().defaultContent();
    const bodyText = await driver.executeScript('return document.body.innerText');
    if (!bodyText.includes(fragment)) return bodyText;
    await delay(100);
  }
  throw new Error(`Timed out waiting for Workbench text to omit: ${fragment}`);
}

async function waitForEditorTitle(workbench, title) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const titles = await workbench.getEditorView().getOpenEditorTitles();
    if (titles.some(candidate => candidate.includes(title))) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for editor tab: ${title}`);
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}
