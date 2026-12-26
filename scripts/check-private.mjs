import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Never echo the matching text. CI logs may be public.
const rules = [
    ['drive path', /(?<![\w\\])[a-z]:[\\/]/i],
    ['home directory', /(?:^|[\\/])(?:users|home|documents and settings)[\\/]+(?!\$\{|%|<)[\w.\-\p{L}]+/iu],
    ['personal email', /@qq\.com\b/i],
    ['private key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
    ['access token', /\b(?:gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|sk-(?:proj-)?[\w-]{20,}|xox[baprs]-[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|npm_[\w]{30,})/],
    ['hardcoded secret', /(?:api[_-]?key|access[_-]?token|client[_-]?secret|password)["']?\s*[:=]\s*["'][a-z0-9+/_=.-]{12,}["']/i]
];
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
let hits = 0;
for (const file of files) {
    const bytes = readFileSync(file);
    if (bytes.includes(0)) continue;
    const lines = bytes.toString('utf8').split('\n');
    for (const [index, line] of lines.entries()) {
        for (const [reason, pattern] of rules) {
            if (pattern.test(line)) {
                console.error(file + ':' + (index + 1) + ' ' + reason);
                hits++;
            }
        }
    }
}
if (hits) process.exitCode = 1;
else console.log('Privacy check passed for tracked text files.');
