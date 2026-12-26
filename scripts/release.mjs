import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function releaseNotes(changelog, version) {
    const sections = changelog.replaceAll('\r\n', '\n').split(/^## /m);
    return ['中文', 'English'].map(language => {
        const section = sections.find(text => text.startsWith(language + '\n'));
        const entry = section?.split(/^### /m).find(text => text.startsWith(version + '\n'));
        const body = entry?.slice(version.length).trim();
        if (!body) throw new Error(`Missing CHANGELOG.md entry for ${version} (${language})`);
        return `## ${language}\n\n${body}`;
    }).join('\n\n') + '\n';
}

export function verifyTag(tag, version, onMain) {
    if (!onMain) throw new Error(`${tag} is not on main`);
    if (tag !== 'v' + version) throw new Error(`${tag} does not match package.json version ${version}`);
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function check(tag) {
    if (!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag)) throw new Error('Expected a version tag such as v0.23.0');
    const commit = git('rev-parse', '--verify', `refs/tags/${tag}^{commit}`);
    const main = spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/remotes/origin/main']).status === 0
        ? 'refs/remotes/origin/main' : 'refs/heads/main';
    const { version } = JSON.parse(git('show', commit + ':package.json'));
    verifyTag(tag, version, spawnSync('git', ['merge-base', '--is-ancestor', commit, main]).status === 0);
    const notes = releaseNotes(git('show', commit + ':CHANGELOG.md'), version);
    return { commit, version, notes };
}

function run([command, tag, output]) {
    if (command !== 'check' && command !== 'prepare') {
        throw new Error('Usage: node scripts/release.mjs check <tag> | prepare <tag> <output-directory>');
    }
    const { commit, version, notes } = check(tag);
    if (command === 'check') {
        console.log(`Verified ${tag} at ${commit} on main\n\n${notes}`);
        return;
    }
    if (git('rev-parse', 'HEAD') !== commit) throw new Error('Check out the tagged commit before packaging');
    const name = `second-glance-${version}.vsix`;
    const digest = createHash('sha256').update(readFileSync(name)).digest('hex');
    mkdirSync(output, { recursive: true });
    copyFileSync(name, join(output, name));
    writeFileSync(join(output, name + '.sha256'), digest + '  ' + name + '\n');
    writeFileSync(join(output, 'notes.md'), notes);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {
        run(process.argv.slice(2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
