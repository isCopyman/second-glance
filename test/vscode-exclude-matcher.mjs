import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    VSCodeExcludeMatcher,
    analyzeEnabledVSCodeExcludePatterns,
    resolveVSCodeExcludeSourceEnabled
} = require('../out/vscodeExcludeMatcher.js');

function runCase(name, fn) {
    try {
        fn();
        console.log(`PASS ${name}`);
    } catch (error) {
        console.error(`FAIL ${name}`);
        console.error(error);
        process.exitCode = 1;
    }
}

function isEnabled(defaultValue, explicitValue, legacyExplicitValue) {
    return resolveVSCodeExcludeSourceEnabled({
        legacyExplicitValue,
        source: {
            defaultValue,
            explicitValue
        }
    });
}

runCase('default source selection applies files excludes only', () => {
    assert.equal(isEnabled(true, undefined, undefined), true);
    assert.equal(isEnabled(false, undefined, undefined), false);
});

runCase('search and watcher sources can be explicitly enabled', () => {
    assert.equal(isEnabled(false, true, undefined), true);
    assert.equal(isEnabled(false, true, false), true);
});

runCase('legacy false disables unspecified source settings', () => {
    assert.equal(isEnabled(true, undefined, false), false);
    assert.equal(isEnabled(false, undefined, false), false);
    assert.equal(isEnabled(true, true, false), true);
    assert.equal(isEnabled(true, false, false), false);
});

runCase('collects only boolean true exclude patterns', () => {
    const analysis = analyzeEnabledVSCodeExcludePatterns({
        '**/dist': true,
        '**/obj': false,
        '**/*.js': { when: '$(basename).ts' },
        '': true
    });

    assert.deepEqual(analysis.patterns, ['**/dist']);
    assert.equal(analysis.hasInvalidPatterns, false);
});

runCase('invalid glob patterns are rejected before matching or enumeration', () => {
    const backslash = String.fromCharCode(92);
    const analysis = analyzeEnabledVSCodeExcludePatterns({
        '[z-a]': true,
        '**/{[z-a],also-valid}/**': true,
        [`**${backslash}generated${backslash}**`]: true,
        '**/valid': true
    });
    const matcher = new VSCodeExcludeMatcher(['[z-a]', '**/valid'], true);

    assert.deepEqual(analysis.patterns, ['**/valid']);
    assert.equal(analysis.hasInvalidPatterns, true);
    assert.equal(matcher.ignores('anything'), false);
    assert.equal(matcher.ignores('src/valid/file.txt'), true);
});

runCase('workspace-relative patterns match root and nested paths correctly', () => {
    const matcher = new VSCodeExcludeMatcher(['*.log', 'src/**', '**/dist'], true);

    assert.equal(matcher.ignores('app.log'), true);
    assert.equal(matcher.ignores('nested/app.log'), false);
    assert.equal(matcher.ignores('src/app.ts'), true);
    assert.equal(matcher.ignores('lib/src/app.ts'), false);
    assert.equal(matcher.ignores('packages/tool/dist/index.js'), true);
});

runCase('glob path syntax is preserved instead of normalized into active exclusions', () => {
    const analysis = analyzeEnabledVSCodeExcludePatterns({
        ' /src/** ': true,
        './lib/**': true,
        'foo//bar': true,
        'trailing/': true,
        '**/actually-ignored/**': true
    });
    const matcher = new VSCodeExcludeMatcher(analysis.patterns, true);

    assert.deepEqual(analysis.patterns, [
        '/src/**',
        './lib/**',
        'foo//bar',
        'trailing/',
        '**/actually-ignored/**'
    ]);
    assert.equal(analysis.hasInvalidPatterns, false);
    assert.equal(matcher.ignores('src/tracked.txt'), false);
    assert.equal(matcher.ignores('lib/tracked.txt'), false);
    assert.equal(matcher.ignores('foo/bar'), false);
    assert.equal(matcher.ignores('trailing/tracked.txt'), false);
    assert.equal(matcher.ignores('actually-ignored/file.txt'), true);
});

runCase('glob operators match the supported VS Code subset', () => {
    const matcher = new VSCodeExcludeMatcher([
        '{**/*.html,**/*.txt}',
        '**/file?.[ch]',
        '**/asset.[!0-9]'
    ], true);

    assert.equal(matcher.ignores('index.html'), true);
    assert.equal(matcher.ignores('docs/readme.txt'), true);
    assert.equal(matcher.ignores('src/file1.c'), true);
    assert.equal(matcher.ignores('src/file12.c'), false);
    assert.equal(matcher.ignores('asset.a'), true);
    assert.equal(matcher.ignores('asset.1'), false);
});

runCase('caret is literal inside character classes unless exclamation negates the class', () => {
    const patterns = analyzeEnabledVSCodeExcludePatterns({
        '**/literal.[^c]': true,
        '**/middle.[a^]': true,
        '**/negated.[!^c]': true
    }).patterns;
    const matcher = new VSCodeExcludeMatcher(patterns, true);

    assert.equal(matcher.ignores('literal.^'), true);
    assert.equal(matcher.ignores('literal.c'), true);
    assert.equal(matcher.ignores('literal.a'), false);
    assert.equal(matcher.ignores('middle.a'), true);
    assert.equal(matcher.ignores('middle.^'), true);
    assert.equal(matcher.ignores('middle.b'), false);
    assert.equal(matcher.ignores('negated.a'), true);
    assert.equal(matcher.ignores('negated.^'), false);
    assert.equal(matcher.ignores('negated.c'), false);
});

runCase('brace expansion preserves character classes and rejects malformed groups', () => {
    const analysis = analyzeEnabledVSCodeExcludePatterns({
        '**/[{}]/file': true,
        '**/[{},]/file': true,
        '**/[]{}]/file': true,
        '**/{outer/{a,b},plain}/**': true,
        '**/{unclosed': true,
        '**/unopened}': true
    });
    const patterns = analysis.patterns;
    const matcher = new VSCodeExcludeMatcher(patterns, true);

    assert.deepEqual(patterns, [
        '**/[{}]/file',
        '**/[{},]/file',
        '**/[]{}]/file',
        '**/outer/a/**',
        '**/outer/b/**',
        '**/plain/**'
    ]);
    assert.equal(matcher.ignores('src/{/file'), true);
    assert.equal(matcher.ignores('src/}/file'), true);
    assert.equal(matcher.ignores('src/,/file'), true);
    assert.equal(matcher.ignores('src/]/file'), true);
    assert.equal(matcher.ignores('src/outer/a/value.txt'), true);
    assert.equal(matcher.ignores('src/outer/b/value.txt'), true);
    assert.equal(matcher.ignores('src/plain/value.txt'), true);
    assert.equal(matcher.ignores('src/unclosed/value.txt'), false);
    assert.equal(matcher.ignores('src/unopened}/value.txt'), false);
});

runCase('case sensitivity follows the selected platform mode', () => {
    const insensitive = new VSCodeExcludeMatcher(['**/Generated/**'], false);
    const sensitive = new VSCodeExcludeMatcher(['**/Generated/**'], true);

    assert.equal(insensitive.ignores('src/generated/file.cs'), true);
    assert.equal(sensitive.ignores('src/generated/file.cs'), false);
    assert.equal(sensitive.ignores('src/Generated/file.cs'), true);
});
