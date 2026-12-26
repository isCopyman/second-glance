const assert = require('node:assert/strict');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { By, InputBox, TextEditor, VSBrowser, Workbench } = require('vscode-extension-tester');
const { Key } = require('selenium-webdriver');

const workspacePath = path.resolve(process.cwd(), 'fixtures', 'docs-workspace');
const researchPath = path.join(workspacePath, 'research-plan.md');
const appendixPath = path.join(workspacePath, 'appendix.md');
const legacyPath = path.join(workspacePath, 'notes', 'legacy-note.md');
const summaryPath = path.join(workspacePath, 'agent-summary.md');
const wrapReviewPath = path.join(workspacePath, 'webview-wrap-review.md');

const researchBaseline = `# Library tour

## Goal

Meet the guide at the entrance.

## Supplies

- Bring a visitor pass.
- Bring a pencil and a notebook.

## Route

1. Start in the main hall.
2. Visit the gallery upstairs.
3. Finish in the garden.

## Review notes

- Check the opening times.
- Keep the stairways clear.

## Status

Waiting for the guide.
`;

const researchCurrent = `# Library tour — revised

## Goal

Meet the guide at the south entrance.

## Supplies

- Bring a visitor pass.
- Bring a pencil and a notebook.
- Take a map of the reading rooms.

## Route

1. Start in the main hall.
2. Visit the gallery upstairs.
3. Explore the print room.
4. Finish in the courtyard.

## Review notes

- Check the opening times.
- Keep the stairways and entrances clear.

## Status

Ready for the morning tour.
`;

const appendixBaseline = `# Appendix

The appendix lists the reading rooms.

Check the dates before printing.
`;

const appendixCurrent = `# Appendix

The appendix lists the reading rooms and their opening hours.

Check the dates and times before printing.
`;

const legacyBaseline = `# Legacy note

This note will be removed by the documentation scenario.
`;

const summaryCurrent = `# Agent summary

- Added a map.
- Updated the stops on the tour.
- Preserved the human review checklist.
`;

const wrapReviewBaseline = `# Long-line review

## Reporting rule

Describe the route in one short sentence.
`;

const wrapReviewCurrent = `# Long-line review

## Reporting rule

Describe the route from the entrance to the first reading room, including the location of the staircase, the nearest lift, the lockers for coats and umbrellas, the signs for the print room and the return path to the main hall after the tour ends.
`;

describe('Second Glance documentation capture', function () {
  this.timeout(90_000);

  before(async () => {
    const workbench = new Workbench();
    await closeEditorsDiscardingDrafts(workbench);
    await restoreFixture();
    await executeWorkbenchCommand(workbench, 'Second Glance: Reset Review Baseline');
    await openChangesSection(workbench);
    await waitForPendingPanelReady();
  });

  after(async () => {
    const workbench = new Workbench();
    await closeEditorsDiscardingDrafts(workbench);
    await restoreFixture();
  });

  it('captures the current extension review workflow', async () => {
    const workbench = new Workbench();
    const section = await openChangesSection(workbench);

    await executeWorkbenchCommand(workbench, 'Second Glance: Create Workspace Checkpoint');
    const checkpointName = await InputBox.create(10_000);
    await checkpointName.setText('Before Agent edits');
    await checkpointName.confirm();
    await waitForNotificationMessage(workbench, 'Checkpoint “Before Agent edits” captured');
    await dismissNotifications(workbench);

    await writeFile(researchPath, researchCurrent, 'utf8');
    await writeFile(appendixPath, appendixCurrent, 'utf8');
    await rm(legacyPath);
    await writeFile(summaryPath, summaryCurrent, 'utf8');

    await waitForPendingFile('research-plan.md');
    await waitForPendingFile('appendix.md');
    await waitForPendingFile('agent-summary.md');
    await waitForPendingFile('legacy-note.md');
    await togglePendingFile('research-plan.md');
    await waitForPendingHunk('research-plan.md', 'L1');
    await dismissNotifications(workbench);
    await collapseOtherSections(workbench, 'Pending Changes');
    await delay(800);
    await VSBrowser.instance.takeScreenshot('ours-01-pending-overview');
    await openChangesSection(workbench);

    await section.collapse();
    const checkpoints = await openCheckpointSection(workbench);
    const beforeAgent = await waitForTreeItem(checkpoints, 'Before Agent edits');
    await beforeAgent.expand();
    await waitForTreeItem(checkpoints, 'research-plan.md [Modified]');
    await delay(600);
    await VSBrowser.instance.takeScreenshot('ours-10-workspace-checkpoints');
    await checkpoints.collapse();
    await section.expand();

    await openWorkbenchFile(workbench, 'research-plan.md');
    await executeWorkbenchCommand(workbench, 'Second Glance: Show Side-by-Side Diff (Active)');
    await waitForEditorTitle(workbench, 'research-plan.md');
    await delay(2500);
    await VSBrowser.instance.takeScreenshot('ours-02-side-by-side');
    await closeEditorsDiscardingDrafts(workbench);
    await delay(500);

    await openWorkbenchFile(workbench, 'research-plan.md');
    await executeWorkbenchCommand(workbench, 'Second Glance: Review Changes');
    await waitForEditorTitle(workbench, 'research-plan.md');
    await delay(1500);
    await VSBrowser.instance.takeScreenshot('ours-12-native-inline-diff');
    await executeWorkbenchCommand(workbench, 'Toggle Inline View');
    await closeEditorsDiscardingDrafts(workbench);
    await delay(500);

    await clickPendingFileName('research-plan.md');
    await waitForEditorTitle(workbench, 'research-plan.md');
    await delay(1500);
    await VSBrowser.instance.takeScreenshot('ours-03-inline-multi-hunk');
    await closeEditorsDiscardingDrafts(workbench);
    await delay(500);

    await openWorkbenchFile(workbench, 'research-plan.md');
    await executeWorkbenchCommand(workbench, 'Second Glance: Show Webview Diff (Active)');
    await waitForEditorTitle(workbench, 'research-plan.md');
    const webviewState = await waitForRenderedWebview();
    assert.equal(webviewState.hunkActionCount, 6);
    assert.equal(webviewState.navigationText, '1 of 6');
    assert.deepEqual(webviewState.hunkNavigationTexts, [
      '1 of 6', '2 of 6', '3 of 6', '4 of 6', '5 of 6', '6 of 6'
    ]);
    assert.deepEqual(webviewState.firstHunkActions, ['Reject', 'Keep']);
    assert.notEqual(webviewState.hunkActionStyles.reject.borderColor, webviewState.hunkActionStyles.keep.borderColor);
    assert.notEqual(webviewState.hunkActionStyles.keep.backgroundColor, 'rgba(0, 0, 0, 0)');
    assert.equal(webviewState.hunkActionStyles.navigation.height, webviewState.hunkActionStyles.reject.height);
    assert.equal(webviewState.hunkActionStyles.reject.height, webviewState.hunkActionStyles.keep.height);
    assert.equal(webviewState.hunkActionStyles.navigation.borderRadius, webviewState.hunkActionStyles.reject.borderRadius);
    assert.equal(webviewState.hunkActionStyles.reject.borderRadius, webviewState.hunkActionStyles.keep.borderRadius);
    await verifyWebviewNavigation();
    await verifyPerHunkNavigation();
    await VSBrowser.instance.takeScreenshot('ours-04-webview-hunks');
    await closeEditorsDiscardingDrafts(workbench);
    await delay(500);

    await openWorkbenchFile(workbench, 'research-plan.md');
    await executeWorkbenchCommand(workbench, 'Second Glance: Show Split: Original | Webview');
    await waitForEditorTitle(workbench, 'research-plan.md');
    await waitForRenderedWebview();
    await delay(800);
    await VSBrowser.instance.takeScreenshot('ours-05-split-original-webview');
    await closeEditorsDiscardingDrafts(workbench);
    await delay(500);

    await openWorkbenchFile(workbench, 'research-plan.md');
    await waitForEditorTitle(workbench, 'research-plan.md');
    await delay(1200);
    await VSBrowser.instance.takeScreenshot('ours-06-original-codelens');
    await closeEditorsDiscardingDrafts(workbench);
    await delay(500);

    await openWorkbenchFile(workbench, 'appendix.md');
    // Type the note instead of pasting it: ExTester's setText goes through the system
    // clipboard, which is not reliably available in this isolated profile.
    await typeAtDocumentStart('UNSAVED HUMAN REVIEW NOTE');
    await executeWorkbenchCommand(workbench, 'Second Glance: Reject All Changes');
    await waitForNotificationMessage(workbench, 'Second Glance: Skipping');
    await waitForNotificationMessage(workbench, 'Rejected 3 file(s)');
    await delay(800);
    await VSBrowser.instance.takeScreenshot('ours-07-dirty-conflict');

    await executeWorkbenchCommand(workbench, 'File: Save');
    await delay(1000);
    await dismissNotifications(workbench);

    await closeEditorsDiscardingDrafts(workbench);
    await openChangesSection(workbench);
    await waitForPendingPanelReady();
    await writeFile(wrapReviewPath, wrapReviewCurrent, 'utf8');
    await waitForPendingFile('webview-wrap-review.md');
    await openWorkbenchFile(workbench, 'webview-wrap-review.md');
    await executeWorkbenchCommand(workbench, 'Second Glance: Show Webview Diff (Active)');
    await waitForEditorTitle(workbench, 'webview-wrap-review.md');
    await waitForRenderedWebview();
    const unifiedWrapState = await enableUnifiedWrap();
    assert.deepEqual(unifiedWrapState, {
      splitPressed: 'false',
      unifiedPressed: 'true',
      wrapPressed: 'true'
    });
    await delay(800);
    await VSBrowser.instance.takeScreenshot('ours-13-webview-unified-wrap');
  });
});

/** Close every editor, answering the save prompt that an unsaved draft would raise. */
async function closeEditorsDiscardingDrafts(workbench) {
  await dismissModalDialog();
  await executeWorkbenchCommand(workbench, 'View: Close All Editors');
  await delay(900);
  await dismissModalDialog();
}

async function dismissModalDialog() {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  const buttons = await driver.findElements(By.css('.monaco-dialog-box .monaco-button'));
  for (const button of buttons) {
    const label = (await button.getText()).trim();
    if (/Don't Save|Discard/i.test(label)) {
      await button.click();
      await delay(700);
      return;
    }
  }
  if (buttons.length > 0) {
    await buttons[buttons.length - 1].click();
    await delay(700);
  }
}

/** Insert one unsaved line at the top of the active editor without using the clipboard. */
async function typeAtDocumentStart(text) {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  const selectors = [
    '.monaco-diff-editor .editor.modified textarea.inputarea, .monaco-diff-editor .editor.modified .native-edit-context',
    '.editor-instance textarea.inputarea, .editor-instance .native-edit-context'
  ];
  for (const selector of selectors) {
    for (const area of await driver.findElements(By.css(selector))) {
      try {
        await area.sendKeys(Key.chord(Key.CONTROL, Key.HOME));
        await area.sendKeys(text, Key.ENTER, Key.ENTER);
        await delay(600);
        return;
      } catch { }
    }
  }
  throw new Error('No editable editor surface accepted the typed note');
}

async function restoreFixture() {
  await mkdir(path.dirname(legacyPath), { recursive: true });
  await writeFile(researchPath, researchBaseline, 'utf8');
  await writeFile(appendixPath, appendixBaseline, 'utf8');
  await writeFile(legacyPath, legacyBaseline, 'utf8');
  await writeFile(wrapReviewPath, wrapReviewBaseline, 'utf8');
  await rm(summaryPath, { force: true });
}

async function openChangesSection(workbench) {
  const control = await workbench.getActivityBar().getViewControl('Second Glance');
  assert.ok(control, 'Second Glance should be visible in the Activity Bar');
  const sideBar = await control.openView();
  const sections = await sideBar.getContent().getSections();
  for (const section of sections) {
    if (['Change Recording', 'Pending Changes'].includes(await section.getTitle())) {
      await section.expand();
      return section;
    }
  }
  throw new Error('Pending Changes section not found');
}

/** Give one sidebar section the whole panel so its screenshot shows the full list. */
async function collapseOtherSections(workbench, keptTitle) {
  const control = await workbench.getActivityBar().getViewControl('Second Glance');
  const sideBar = await control.openView();
  for (const section of await sideBar.getContent().getSections()) {
    const title = await section.getTitle();
    try {
      if (title === keptTitle) await section.expand();
      else await section.collapse();
    } catch { }
  }
}

async function openCheckpointSection(workbench) {
  const control = await workbench.getActivityBar().getViewControl('Second Glance');
  assert.ok(control, 'Second Glance should be visible in the Activity Bar');
  const sideBar = await control.openView();
  const sections = await sideBar.getContent().getSections();
  let checkpointSection;
  for (const section of sections) {
    if (await section.getTitle() === 'Workspace Checkpoints') {
      checkpointSection = section;
    } else {
      try { await section.collapse(); } catch { }
    }
  }
  if (checkpointSection) {
    await checkpointSection.expand();
    return checkpointSection;
  }
  throw new Error('Workspace Checkpoints section not found');
}

async function executeWorkbenchCommand(workbench, title) {
  const driver = VSBrowser.instance.driver;
  await focusOuterWorkbench(driver);
  await driver.actions().sendKeys(Key.F1).perform();
  await waitForVisibleQuickInput();
  await driver.actions().sendKeys(Key.chord(Key.CONTROL, 'a'), `>${title}`).perform();
  await delay(250);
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
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const item = await section.findItem(label, 3);
    if (item) return item;
    await delay(100);
  }
  throw new Error(`Timed out waiting for tree item: ${label}`);
}

async function waitForChild(parent, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const items = await parent.getChildren();
    for (const item of items) {
      if (await item.getLabel() === label) return item;
    }
    await delay(100);
  }
  throw new Error(`Child tree item not found: ${label}`);
}

async function waitForPendingPanelReady() {
  await waitForPendingPanelValue(
    'return Boolean(document.querySelector("#app .recording-dot.ready"));',
    value => value === true,
    'recording-ready state'
  );
}

async function waitForPendingFile(fileName) {
  await waitForPendingPanelValue(`
    return Array.from(document.querySelectorAll('.file-group')).some(group =>
      group.querySelector('.file-name')?.textContent === arguments[0]
    );
  `, value => value === true, `Pending file ${fileName}`, fileName);
}

async function togglePendingFile(fileName) {
  await waitForPendingPanelValue(`
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    const target = group?.querySelector('.file-row');
    if (!target) return false;
    target.click();
    return true;
  `, value => value === true, `expand ${fileName}`, fileName);
}

async function waitForPendingHunk(fileName, label) {
  await waitForPendingPanelValue(`
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    return Array.from(group?.querySelectorAll('.hunk-line') || []).some(item => item.textContent === arguments[1]);
  `, value => value === true, `${label} in ${fileName}`, fileName, label);
}

async function clickPendingFileName(fileName) {
  await waitForPendingPanelValue(`
    const group = Array.from(document.querySelectorAll('.file-group')).find(item =>
      item.querySelector('.file-name')?.textContent === arguments[0]
    );
    const target = group?.querySelector('.file-name');
    if (!target) return false;
    target.click();
    return true;
  `, value => value === true, `open ${fileName}`, fileName);
}

async function waitForPendingPanelValue(script, predicate, description, ...args) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 12_000;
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
          lastValue = await driver.executeScript(script, ...args);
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

async function waitForEditorTitle(workbench, title) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const titles = await workbench.getEditorView().getOpenEditorTitles();
    if (titles.some(candidate => candidate.includes(title))) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for editor tab: ${title}`);
}

async function waitForNotificationMessage(workbench, fragment) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const notifications = await workbench.getNotifications();
    for (const notification of notifications) {
      if ((await notification.getMessage()).includes(fragment)) return;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for notification containing: ${fragment}`);
}

async function dismissNotifications(workbench) {
  for (const notification of await workbench.getNotifications()) {
    try { await notification.dismiss(); } catch { }
  }
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function waitForRenderedWebview() {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const frames = await driver.findElements(By.css('iframe.webview'));
    for (const frame of frames) {
      try {
        await driver.switchTo().defaultContent();
        await driver.switchTo().frame(frame);
        const contentFrames = await driver.findElements(By.id('active-frame'));
        if (contentFrames.length > 0) {
          await driver.switchTo().frame(contentFrames[0]);
        }
        const hunkActionCount = await driver.executeScript('return document.querySelectorAll(".hunk-actions").length');
        const navigationText = await driver.executeScript('return document.getElementById("toolbar-nav-count")?.textContent ?? ""');
        if (!(hunkActionCount > 0 && navigationText.includes(' of '))) {
          continue;
        }
        const firstHunkActions = await driver.executeScript(`
          const firstHunk = document.querySelector('.hunk-actions');
          return Array.from(firstHunk ? firstHunk.querySelectorAll('.btn-revert, .btn-keep') : [])
            .map(button => button.textContent.trim());
        `);
        const hunkNavigationTexts = await driver.executeScript(`
          return Array.from(document.querySelectorAll('.hunk-actions .nav-count'))
            .map(count => count.textContent.trim());
        `);
        const hunkActionStyles = await driver.executeScript(`
          const reject = getComputedStyle(document.querySelector('.hunk-actions .btn-revert'));
          const keep = getComputedStyle(document.querySelector('.hunk-actions .btn-keep'));
          const navigation = getComputedStyle(document.querySelector('.hunk-actions .hunk-block-nav'));
          return {
            navigation: { height: navigation.height, borderRadius: navigation.borderRadius },
            reject: { color: reject.color, backgroundColor: reject.backgroundColor, borderColor: reject.borderColor, height: reject.height, borderRadius: reject.borderRadius },
            keep: { color: keep.color, backgroundColor: keep.backgroundColor, borderColor: keep.borderColor, height: keep.height, borderRadius: keep.borderRadius }
          };
        `);
        await driver.switchTo().defaultContent();
        return { hunkActionCount, navigationText, firstHunkActions, hunkNavigationTexts, hunkActionStyles };
      } catch {
        // Frame detached or not the diff review webview; try the next one.
      } finally {
        await driver.switchTo().defaultContent();
      }
    }
    await delay(100);
  }
  throw new Error('Timed out waiting for Webview hunk actions to render');
}

async function verifyWebviewNavigation() {
  const driver = VSBrowser.instance.driver;
  await switchToReviewWebview();
  const nextText = await driver.executeScript(`
    document.getElementById('btn-toolbar-next').click();
    return document.getElementById('toolbar-nav-count').textContent;
  `);
  assert.equal(nextText, '2 of 6');
  const previousText = await driver.executeScript(`
    document.getElementById('btn-toolbar-prev').click();
    return document.getElementById('toolbar-nav-count').textContent;
  `);
  assert.equal(previousText, '1 of 6');
  await driver.switchTo().defaultContent();
}

async function verifyPerHunkNavigation() {
  const driver = VSBrowser.instance.driver;
  await switchToReviewWebview();
  const navigationState = await driver.executeScript(`
    const firstNext = document.querySelector('.hunk-actions[data-change-block-index="0"] .btn-nav-next');
    firstNext.click();
    return {
      toolbar: document.getElementById('toolbar-nav-count').textContent,
      firstPreviousDisabled: document.querySelector('.hunk-actions[data-change-block-index="0"] .btn-nav-prev').disabled,
      lastNextDisabled: document.querySelector('.hunk-actions[data-change-block-index="5"] .btn-nav-next').disabled
    };
  `);
  assert.deepEqual(navigationState, {
    toolbar: '2 of 6',
    firstPreviousDisabled: true,
    lastNextDisabled: true
  });
  const resetToolbar = await driver.executeScript(`
    document.querySelector('.hunk-actions[data-change-block-index="1"] .btn-nav-prev').click();
    return document.getElementById('toolbar-nav-count').textContent;
  `);
  assert.equal(resetToolbar, '1 of 6');
  await driver.switchTo().defaultContent();
}

async function enableUnifiedWrap() {
  const driver = VSBrowser.instance.driver;
  await switchToReviewWebview();
  return driver.executeScript(`
    const split = document.getElementById('btn-split');
    const unified = document.getElementById('btn-unified');
    const wrap = document.getElementById('btn-wrap');
    if (unified.getAttribute('aria-pressed') !== 'true') unified.click();
    if (wrap.getAttribute('aria-pressed') !== 'true') wrap.click();
    return {
      splitPressed: split.getAttribute('aria-pressed'),
      unifiedPressed: unified.getAttribute('aria-pressed'),
      wrapPressed: wrap.getAttribute('aria-pressed')
    };
  `).finally(() => driver.switchTo().defaultContent());
}

async function switchToReviewWebview() {
  const driver = VSBrowser.instance.driver;
  const frames = await driver.findElements(By.css('iframe.webview'));
  for (const frame of frames) {
    try {
      await driver.switchTo().defaultContent();
      await driver.switchTo().frame(frame);
      const contentFrames = await driver.findElements(By.id('active-frame'));
      if (contentFrames.length > 0) {
        await driver.switchTo().frame(contentFrames[0]);
      }
      const isReview = await driver.executeScript(`
        return Boolean(document.getElementById('toolbar-nav-count') && document.querySelector('.hunk-actions'));
      `);
      if (isReview) return;
    } catch {
      // Detached or unrelated Webview; continue searching.
    }
  }
  await driver.switchTo().defaultContent();
  throw new Error('Could not locate the rendered review Webview');
}
