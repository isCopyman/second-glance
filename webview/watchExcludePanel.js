(() => {
  const vscode = acquireVsCodeApi();
  const get = id => document.getElementById(id);
  const zh = document.documentElement.lang === 'zh-CN';
  const copy = document.body.dataset;
  const root = get('root');
  const patterns = get('patterns');
  const post = (command, fields) => vscode.postMessage({ command, root: root.value, ...fields });

  function focus(section) {
    patterns.placeholder = section === 'include' ? '*.md\n*.tex' : 'output/\n*.tmp';
    patterns.focus();
  }

  root.onchange = () => {
    patterns.value = '';
    get('test-result').textContent = '';
    post('reload');
  };
  get('global').onclick = () => post('global');
  for (const option of ['on', 'off']) {
    get('git-' + option).onclick = () => post('add', { kind: 'gitignore', patterns: [option] });
  }
  for (const kind of ['ignore', 'track', 'only']) {
    get(kind).onclick = () => {
      const lines = patterns.value.split(/\r?\n/).filter(line => line.trim() && !line.startsWith('#'));
      if (!lines.length) return;
      post('add', { kind, patterns: lines });
      patterns.value = '';
    };
  }
  get('test-btn').onclick = () => {
    const testPath = get('test-path').value.trim();
    if (!testPath) return;
    get('test-result').textContent = copy.testing;
    post('testPath', { testPath });
  };

  window.addEventListener('message', ({ data }) => {
    if (data.command === 'focusSection') focus(data.section);
    if (data.command === 'testResult') {
      get('test-result').textContent = [data.ignored ? copy.ignored : copy.notIgnored, data.reason].join(' · ');
    }
    if (data.command !== 'setScope') return;
    root.replaceChildren(...data.roots.map(name => new Option(name, name)));
    root.value = data.root;
    const rules = get('rules');
    rules.replaceChildren();
    for (const rule of data.rules) {
      const item = document.createElement('li');
      const kind = rule.kind === 'gitignore' ? '.gitignore' : get(rule.kind).textContent;
      const author = rule.author === 'user' ? (zh ? '我' : 'Me') : rule.author;
      item.textContent = [kind, rule.pattern, author, new Date(rule.time).toLocaleString(), rule.reason]
        .filter(Boolean).join(' · ');
      const remove = document.createElement('button');
      remove.className = 'secondary';
      remove.textContent = zh ? '删除' : 'Remove';
      remove.onclick = () => post('delete', { kind: rule.kind, patterns: [rule.pattern], time: rule.time });
      item.appendChild(remove);
      rules.appendChild(item);
    }
    if (!data.rules.length) rules.textContent = zh ? '沿用现有设置' : 'Using existing settings';
  });
  focus(copy.focus);
  post('reload');
})();
