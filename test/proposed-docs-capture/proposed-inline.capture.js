const assert = require('node:assert/strict');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { By, VSBrowser, Workbench } = require('vscode-extension-tester');
const { Key } = require('selenium-webdriver');

const workspacePath = path.resolve(process.cwd(), 'fixtures', 'docs-workspace');
const reviewPath = path.join(workspacePath, 'proposed-review.md');
const workspaceSettingsPath = path.join(workspacePath, '.vscode', 'settings.json');

// A short event guide. It is deliberately long enough to fill the editor viewport:
// see docs/testing.md on the ExTester text-model duplication.
const baseline = `# Saturday book fair

## Opening

Please open the garden gate at nine for visitors with tickets.

## Supplies

- A box of bookmarks for each table.
- Bring two folding chairs for the welcome desk.
- A spare roll of tickets for the afternoon.

## Set up

1. Put the maps beside the front door.
2. Arrange the books by title.
3. Leave a sign near the stairs.

## Open questions

- Who has the key to the side entrance?
- Where should we put the empty boxes?
- Check that the ramps are clear.

## Closing time

Return the borrowed chairs before sunset.

## Status

Waiting for the volunteers.
`;

const current = `# Saturday book fair

## Opening

Please unlock the garden gate at eight for visitors with tickets.

## Supplies

- A box of bookmarks for each table.
- Bring three folding chairs for the welcome desk.
- A spare roll of tickets for the afternoon.

## Set up

1. Put the maps beside the front door.
2. Arrange the books by title and author.
3. Leave a sign near the lift.

## Open questions

- Who has the key to the side entrance?
- Where should we put the empty boxes?
- Check that the ramps are clear.

## Closing time

Return the borrowed chairs before sunset.

## Status

Ready for the weekend.
`;

describe('Second Glance review mode documentation capture', function () {
  this.timeout(120_000);

  before(async () => {
    const workbench = new Workbench();
    await workbench.getEditorView().closeAllEditors();
    await rm(workspaceSettingsPath, { force: true });
    await writeFile(reviewPath, baseline, 'utf8');
    await executeWorkbenchCommand(workbench, 'Second Glance: Reset Review Baseline');
    await openChangesSection(workbench);
    await waitForPendingPanelReady();
    await writeFile(reviewPath, current, 'utf8');
    await waitForPendingFile('proposed-review.md');
  });

  after(async () => {
    const workbench = new Workbench();
    await discardOpenEditors(workbench);
    await writeFile(reviewPath, baseline, 'utf8');
    await rm(workspaceSettingsPath, { force: true });
  });

  it('captures the Cursor style blocks in the file itself', async () => {
    const workbench = new Workbench();
    await setReviewMode(workbench, 'blocks');
    await openWorkbenchFile(workbench, 'proposed-review.md');

    const surface = await waitForProposedInlineSurface();
    assert.equal(surface.fileToolbar, false, 'file actions belong to the editor title bar, not the text');
    assert.equal(surface.hunkToolbarCount, 1, 'expected only the active block toolbar');
    assert.ok(surface.deletedLineCount >= 3, `expected deleted-line insets, got ${surface.deletedLineCount}`);
    assert.deepEqual(surface.actions, ['Reject', 'Keep']);
    assert.notEqual(surface.actionStyles.rejectBackground, surface.actionStyles.keepBackground);
    assert.equal(surface.layoutFits, true, 'the block toolbar must stay inside its inset viewport');
    assert.deepEqual(await editorTitleActionLabels(), ['Reject All', 'Keep All']);

    await scrollToTop();
    await assertNoDuplicatedTextVisible(reviewPath);
    await delay(900);
    await dismissNotifications(workbench);
    await VSBrowser.instance.takeScreenshot('ours-11-cursor-style-blocks');
  });

  it('captures the Word style struck-through changes and an unsaved draft', async () => {
    const workbench = new Workbench();
    await setReviewMode(workbench, 'trackChanges');
    await openWorkbenchFile(workbench, 'proposed-review.md');

    const saved = await waitForEditorState(state => state.struck.includes('open'));
    assert.ok(saved.struck.length >= 1, `expected struck-through removed words, got ${JSON.stringify(saved.struck)}`);
    await scrollToTop();
    await assertNoDuplicatedTextVisible(reviewPath);
    await delay(700);
    await dismissNotifications(workbench);
    await VSBrowser.instance.takeScreenshot('ours-12-word-style-track-changes');
  });

  it('captures the live draft preview of an unsaved edit', async () => {
    const workbench = new Workbench();
    await setReviewMode(workbench, 'trackChanges');
    await openWorkbenchFile(workbench, 'proposed-review.md');
    await removeRepeatedText(reviewPath);

    // One unsaved reviewer note on top of the saved Agent changes.
    await goToLine(23);
    const area = await editorInputArea();
    await area.sendKeys(Key.END);
    await area.sendKeys(Key.ENTER, '- Save a table for the book exchange.');
    await delay(1200);

    const editor = await workbench.getEditorView().openEditor('proposed-review.md');
    assert.equal(await editor.isDirty(), true, 'the draft screenshot needs an unsaved buffer');
    const draft = await waitForEditorState(state => state.struck.includes('two'));
    assert.ok(draft.struck.length >= 2, 'saved changes must stay visible next to the draft');
    await scrollToTop();
    await delay(800);
    await dismissNotifications(workbench);
    await VSBrowser.instance.takeScreenshot('ours-13-unsaved-draft');
  });

  it('captures the Git style review tab with its gutter actions', async () => {
    const workbench = new Workbench();
    await setReviewMode(workbench, 'gitDiff');
    await openWorkbenchFile(workbench, 'proposed-review.md');
    await waitForEditorTitle(workbench, 'proposed-review.md (Review)');

    // The diff compares the baseline against the real file, so the repeated text has to go
    // before the screenshot. Saving it back would only make VS Code read it twice again.
    await removeRepeatedText(reviewPath);
    await scrollToTop();
    await delay(1500);

    const gutter = await waitForDiffGutterActions();
    assert.ok(gutter.includes('Keep Change'), `diff gutter actions: ${JSON.stringify(gutter)}`);
    // The review tab keeps the file actions and adds VS Code's own change navigation.
    assert.deepEqual(await editorTitleActionLabels(),
      ['Reject All', 'Keep All', 'Previous Change', 'Next Change']);
    await delay(700);
    await dismissNotifications(workbench);
    await VSBrowser.instance.takeScreenshot('ours-14-git-style-review-tab');
  });

  it('captures the Settings tree with the review mode in use', async () => {
    const workbench = new Workbench();
    await discardOpenEditors(workbench);
    const settings = await openSettingsSection(workbench);
    const reviewMode = await waitForTreeItem(settings, 'Review mode');
    await reviewMode.expand();
    await delay(400);
    for (const label of ['Git style display', 'Cursor style display', 'Word style display']) {
      await waitForTreeItem(settings, label);
    }
    await delay(800);
    await dismissNotifications(workbench);
    await VSBrowser.instance.takeScreenshot('ours-15-settings-review-mode');
    await reviewMode.collapse();
  });
});

async function openSettingsSection(workbench) {
  const control = await workbench.getActivityBar().getViewControl('Second Glance');
  assert.ok(control, 'Second Glance should be visible in the Activity Bar');
  const sideBar = await control.openView();
  const sections = await sideBar.getContent().getSections();
  let settings;
  for (const section of sections) {
    const title = await section.getTitle();
    if (title === 'Settings') settings = section;
    else if (title !== 'Pending Changes') { try { await section.collapse(); } catch { } }
  }
  assert.ok(settings, 'Settings section not found');
  await settings.expand();
  return settings;
}

async function waitForTreeItem(section, label) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const item = await section.findItem(label, 3);
    if (item) return item;
    await delay(150);
  }
  throw new Error(`Timed out waiting for tree item: ${label}`);
}

/** Write the workspace setting that selects one review mode and wait for it to apply. */
async function setReviewMode(workbench, mode, extraSettings = {}) {
  await discardOpenEditors(workbench);
  await mkdir(path.dirname(workspaceSettingsPath), { recursive: true });
  const settings = { 'secondGlance.reviewMode': mode, ...extraSettings };
  await writeFile(workspaceSettingsPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
  await delay(2000);
}

/**
 * ExTester's VS Code loads every file's text twice into the editor model, while disk,
 * the extension, and Pending all hold one copy (see docs/testing.md). The fixture is
 * long enough that the repeated text stays below the viewport; assert that before
 * publishing a screenshot of it.
 */
async function assertNoDuplicatedTextVisible(filePath) {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  const diskLines = (await readFile(filePath, 'utf8')).split('\n').length;
  const state = await driver.executeScript(`
    const numbers = Array.from(document.querySelectorAll('.editor-instance .margin-view-overlays .line-numbers'))
      .map(element => Number(element.textContent)).filter(Number.isFinite);
    return { maxLineNumber: numbers.length ? Math.max(...numbers) : 0, rendered: numbers.length };
  `);
  console.log(`VIEWPORT disk=${diskLines} ${JSON.stringify(state)}`);
  assert.ok(
    state.maxLineNumber > 0 && state.maxLineNumber < diskLines,
    `repeated text would be visible: line ${state.maxLineNumber} of ${diskLines} on disk`
  );
}

async function scrollToTop() {
  const area = await editorInputArea();
  if (area) await area.sendKeys(Key.chord(Key.CONTROL, Key.HOME));
  await delay(500);
}

/** The writable text surface of the active editor, including a review diff's modified side. */
async function editorInputArea() {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  const selectors = [
    '.monaco-diff-editor .editor.modified textarea.inputarea, .monaco-diff-editor .editor.modified .native-edit-context',
    '.editor-instance textarea.inputarea, .editor-instance .native-edit-context'
  ];
  for (const selector of selectors) {
    const areas = await driver.findElements(By.css(selector));
    if (areas.length > 0) return areas[0];
  }
  return undefined;
}

/**
 * Delete the repeated copy of the file that ExTester's VS Code loads into every editor
 * model, leaving a buffer that matches the bytes on disk. The buffer stays unsaved on
 * purpose: saving makes VS Code re-read the file and repeat it again.
 */
async function removeRepeatedText(filePath) {
  const diskLines = (await readFile(filePath, 'utf8')).split('\n').length;
  const modelLines = await modelLineCount();
  if (modelLines === diskLines) return false;
  assert.equal(modelLines, diskLines * 2 - 1,
    `unexpected editor model: ${modelLines} lines for ${diskLines} on disk`);
  await goToLine(diskLines);
  const area = await editorInputArea();
  await area.sendKeys(Key.HOME);
  await area.sendKeys(Key.chord(Key.CONTROL, Key.SHIFT, Key.END));
  await area.sendKeys(Key.DELETE);
  await delay(500);
  return true;
}

async function modelLineCount() {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  await driver.actions().keyDown(Key.CONTROL).sendKeys('g').keyUp(Key.CONTROL).perform();
  await waitForVisibleQuickInput();
  await delay(250);
  const message = await driver.executeScript(() =>
    document.querySelector('.quick-input-widget')?.innerText || '');
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await delay(200);
  const match = /(?:between 1 and|from 1 to) (\d+)/.exec(message);
  assert.ok(match, `could not read the editor line count: ${message.replace(/\s+/g, ' ').slice(0, 80)}`);
  return Number(match[1]);
}

async function goToLine(line) {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  await driver.actions().keyDown(Key.CONTROL).sendKeys('g').keyUp(Key.CONTROL).perform();
  const input = await waitForVisibleQuickInput();
  await input.sendKeys(String(line));
  await delay(200);
  await input.sendKeys(Key.ENTER);
  await delay(400);
}

/** Close every editor, discarding unsaved draft buffers instead of prompting. */
async function discardOpenEditors(workbench) {
  const driver = VSBrowser.instance.driver;
  const titles = await workbench.getEditorView().getOpenEditorTitles();
  if (titles.length > 0) {
    await executeWorkbenchCommand(workbench, 'File: Revert File');
    await delay(800);
  }
  await executeWorkbenchCommand(workbench, 'View: Close All Editors');
  await delay(800);
  await driver.switchTo().defaultContent();
  const dialogs = await driver.findElements(By.css('.monaco-dialog-box .monaco-button'));
  for (const button of dialogs) {
    const label = (await button.getText()).trim();
    if (/Don't Save|Discard/i.test(label)) {
      await button.click();
      await delay(600);
      break;
    }
  }
}

/** Labels of the diff editor gutter toolbar, hovering the first changed line so it is shown. */
async function waitForDiffGutterActions() {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 15_000;
  let labels = [];
  while (Date.now() < deadline) {
    await driver.switchTo().defaultContent();
    const changed = await driver.findElements(By.css('.monaco-diff-editor .editor.modified .view-overlays .line-insert, .monaco-diff-editor .gutter'));
    if (changed.length > 0) {
      try { await driver.actions().move({ origin: changed[0] }).perform(); } catch { }
    }
    labels = await driver.executeScript(() => Array.from(
      document.querySelectorAll('.monaco-diff-editor .gutter .action-label, .monaco-diff-editor .gutterItem .action-label')
    ).map(element => (element.getAttribute('aria-label') || element.title || '').split(' (')[0].trim()));
    if (labels.includes('Keep Change')) return labels;
    await delay(200);
  }
  return labels;
}

async function waitForEditorState(predicate) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 15_000;
  let state;
  while (Date.now() < deadline) {
    await driver.switchTo().defaultContent();
    state = await driver.executeScript(`
      const lines = document.querySelector('.editor-instance .view-lines');
      if (!lines) return { struck: [], wrappedRows: 0 };
      const spans = Array.from(lines.querySelectorAll('span'));
      const struck = spans
        .filter(span => getComputedStyle(span, '::before').textDecorationLine.includes('line-through')
          || getComputedStyle(span).textDecorationLine.includes('line-through'))
        .map(span => (span.textContent || getComputedStyle(span, '::before').content || '').replace(/[\\u00a0"]/g, ' ').trim());
      return { struck, wrappedRows: lines.querySelectorAll('.view-line').length };
    `);
    if (predicate(state)) return state;
    await delay(150);
  }
  throw new Error(`Timed out waiting for editor decorations; last state ${JSON.stringify(state)}`);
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
  await driver.actions().keyDown(Key.CONTROL).sendKeys('p').keyUp(Key.CONTROL).perform();
  const quickOpen = await waitForVisibleQuickInput();
  await quickOpen.click();
  await quickOpen.sendKeys(Key.chord(Key.CONTROL, 'a'), relativePath);
  await delay(250);
  await quickOpen.sendKeys(Key.ENTER);
  await waitForEditorTitle(workbench, relativePath);
  await delay(1200);
}

async function waitForEditorTitle(workbench, title) {
  const deadline = Date.now() + 15_000;
  let titles = [];
  while (Date.now() < deadline) {
    titles = await workbench.getEditorView().getOpenEditorTitles();
    if (titles.some(candidate => candidate.includes(title))) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for editor tab ${title}; open tabs ${JSON.stringify(titles)}`);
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

async function waitForPendingPanelValue(script, predicate, description, ...args) {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 15_000;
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

async function waitForProposedInlineSurface() {
  const driver = VSBrowser.instance.driver;
  const deadline = Date.now() + 20_000;
  let lastState = {
    fileToolbar: false,
    hunkToolbarCount: 0,
    deletedLineCount: 0,
    actions: [],
    actionStyles: {},
    layoutFits: true
  };
  while (Date.now() < deadline) {
    const frames = await driver.findElements(By.css('iframe.webview'));
    const state = {
      fileToolbar: false,
      hunkToolbarCount: 0,
      deletedLineCount: 0,
      actions: [],
      actionStyles: {},
      layoutFits: true
    };
    for (const frame of frames) {
      try {
        await driver.switchTo().defaultContent();
        if (!await frame.isDisplayed()) continue;
        await driver.switchTo().frame(frame);
        const contentFrames = await driver.findElements(By.id('active-frame'));
        if (contentFrames.length > 0) await driver.switchTo().frame(contentFrames[0]);
        const frameState = await driver.executeScript(`
          const text = document.body?.innerText || '';
          const labels = Array.from(document.querySelectorAll('button')).map(button => button.textContent.trim());
          const reject = document.querySelector('button.reject');
          const keep = document.querySelector('button.keep');
          const rejectStyle = reject ? getComputedStyle(reject) : null;
          const keepStyle = keep ? getComputedStyle(keep) : null;
          const bar = document.querySelector('.bar');
          const viewportWidth = document.documentElement.clientWidth;
          const barRect = bar?.getBoundingClientRect();
          const keepRect = keep?.getBoundingClientRect();
          return {
            fileToolbar: text.includes('Files') && text.includes('Keep File'),
            hunkToolbar: Boolean(bar) && getComputedStyle(bar).visibility === 'visible' &&
              labels.includes('Reject') && labels.includes('Keep'),
            deletedLines: document.querySelectorAll('.deleted-line').length,
            labels,
            layoutFits: (!barRect || (barRect.left >= -1 && barRect.right <= viewportWidth + 1)) &&
              (!keepRect || (keepRect.left >= -1 && keepRect.right <= viewportWidth + 1)),
            actionStyles: rejectStyle && keepStyle ? {
              rejectBackground: rejectStyle.backgroundColor,
              keepBackground: keepStyle.backgroundColor,
              keepHeight: keepStyle.height,
              keepFontSize: keepStyle.fontSize
            } : null
          };
        `);
        state.fileToolbar ||= frameState.fileToolbar;
        state.layoutFits &&= frameState.layoutFits;
        if (frameState.hunkToolbar) {
          state.hunkToolbarCount += 1;
          if (state.actions.length === 0) {
            state.actions = frameState.labels.filter(label => label === 'Reject' || label === 'Keep');
            state.actionStyles = frameState.actionStyles || {};
          }
        }
        state.deletedLineCount += frameState.deletedLines;
      } catch { }
    }
    await driver.switchTo().defaultContent();
    lastState = state;
    if (state.hunkToolbarCount === 1 && state.deletedLineCount >= 3) return state;
    await delay(150);
  }
  throw new Error(`Timed out waiting for Cursor style inline surfaces; received ${JSON.stringify(lastState)}`);
}

async function editorTitleActionLabels() {
  const driver = VSBrowser.instance.driver;
  await driver.switchTo().defaultContent();
  const wanted = ['Previous Change', 'Next Change', 'Reject Change at Cursor', 'Keep Change at Cursor', 'Reject All', 'Keep All'];
  return driver.executeScript(`
    const wanted = ${JSON.stringify(wanted)};
    const labels = Array.from(document.querySelectorAll('.editor-actions .action-label'))
      .map(element => (element.getAttribute('aria-label') || element.textContent || '').split(' (')[0].trim());
    return labels.filter(label => wanted.includes(label));
  `);
}

async function dismissNotifications(workbench) {
  for (const notification of await workbench.getNotifications()) {
    try { await notification.dismiss(); } catch { }
  }
  await delay(400);
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}
