(() => {
  const vscode = acquireVsCodeApi();
  const includeTextarea = document.getElementById('include-patterns');
  const excludeTextarea = document.getElementById('exclude-patterns');
  const btnSave = document.getElementById('save');
  const btnReload = document.getElementById('reload');
  const testInput = document.getElementById('test-path');
  const testBtn = document.getElementById('test-btn');
  const testResult = document.getElementById('test-result');
  const copy = document.body.dataset;

  function normalizeLines(text) {
    const normalized = text.replaceAll('\r', '');
    return normalized
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  function renderLines(textarea, lines) {
    textarea.value = lines.join('\n');
  }

  btnSave.addEventListener('click', () => {
    vscode.postMessage({
      command: 'save',
      includePatterns: normalizeLines(includeTextarea.value),
      excludePatterns: normalizeLines(excludeTextarea.value)
    });
  });

  btnReload.addEventListener('click', () => {
    vscode.postMessage({ command: 'reload' });
  });

  testBtn.addEventListener('click', () => {
    const value = testInput.value.trim();
    testResult.textContent = copy.testing;
    testResult.style.color = 'var(--vscode-descriptionForeground)';
    vscode.postMessage({ command: 'testPath', testPath: value });
  });

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (message.command === 'setScope') {
      renderLines(includeTextarea, message.includePatterns || []);
      renderLines(excludeTextarea, message.excludePatterns || []);
    }
    if (message.command === 'testResult') {
      const state = message.ignored
        ? copy.ignored
        : copy.notIgnored;
      testResult.textContent = message.reason ? `${state}: ${message.reason}` : state;
      testResult.style.color = message.ignored
        ? 'var(--vscode-testing-iconPassed, #2ea043)'
        : 'var(--vscode-testing-iconFailed, #f85149)';
    }
    if (message.command === 'focusSection') {
      const target = message.section === 'include' ? includeTextarea : excludeTextarea;
      target.focus();
      target.scrollIntoView({ block: 'center' });
    }
  });

  const initialTarget = copy.focus === 'include' ? includeTextarea : excludeTextarea;
  initialTarget.focus();
  vscode.postMessage({ command: 'reload' });
})();
