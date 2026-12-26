import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { appendGitignoreRule, exclusionRuleFor } = require('../out/reviewExclusion.js');

const root = path.resolve('/work/sample');
const at = (...segments) => path.join(root, ...segments);

// Rules are anchored to the workspace folder, so a same-named path elsewhere stays reviewable.
assert.equal(exclusionRuleFor(root, at('analysis', 'results'), true), '/analysis/results/');
assert.equal(exclusionRuleFor(root, at('notes.md'), false), '/notes.md');
assert.equal(exclusionRuleFor(root, at('runs', 'a[1]*?.csv'), false), '/runs/a\\[1\\]\\*\\?.csv');
assert.equal(exclusionRuleFor(root, at('#draft', '!keep.txt'), false), '/#draft/!keep.txt');
assert.equal(exclusionRuleFor(root, root, true), undefined);
assert.equal(exclusionRuleFor(root, path.resolve('/work/other/file.txt'), false), undefined);

// The rule goes on its own line, once, with the file's own line ending.
assert.equal(appendGitignoreRule('', '/out/'), '/out/\n');
assert.equal(appendGitignoreRule('*.log\n', '/out/'), '*.log\n/out/\n');
assert.equal(appendGitignoreRule('*.log', '/out/'), '*.log\n/out/\n');
assert.equal(appendGitignoreRule('*.log\r\n', '/out/'), '*.log\r\n/out/\r\n');
assert.equal(appendGitignoreRule('*.log\n/out/\n', '/out/'), '*.log\n/out/\n');

console.log('PASS review exclusion rules');
