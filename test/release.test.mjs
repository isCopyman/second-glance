import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseNotes, verifyTag } from '../scripts/release.mjs';

const changelog = `## English
### 1.2.30
Wrong version
### 1.2.3
- New feature
### 1.2.2
Old release
## 中文
### 1.2.3
- 新功能
### 1.2.2
旧版`;

test('notes include only the tagged release in both languages', () => {
    assert.equal(releaseNotes(changelog.replaceAll('\n', '\r\n'), '1.2.3'),
        '## 中文\n\n- 新功能\n\n## English\n\n- New feature\n');
    assert.throws(() => releaseNotes(changelog, '1.2.30'), /中文/);
    assert.throws(() => releaseNotes(changelog.replace('- New feature', ''), '1.2.3'), /English/);
});

test('the version and ancestry gates both have to pass', () => {
    assert.doesNotThrow(() => verifyTag('v1.2.3', '1.2.3', true));
    assert.throws(() => verifyTag('v1.2.4', '1.2.3', true), /version/);
    assert.throws(() => verifyTag('v1.2.3', '1.2.3', false), /main/);
});
