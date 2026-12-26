// node scripts/encode-demo.cjs <capture directory> <output directory>
// ImageMagick 7 with WebP support. Each source frame is a complete VS Code capture.
const { execFileSync } = require('node:child_process');
const { mkdirSync, statSync } = require('node:fs');
const { join } = require('node:path');
const [input, output] = process.argv.slice(2);
const frames = [
    ['01-command', 70], ['02-editing', 75], ['03-changed', 120], ['04-commit', 250],
    ['05-overview', 155], ['06-keep', 115], ['07-enter', 110], ['08-expiry', 150],
    ['09-done', 105], ['10-restored', 200]
];
const args = frames.flatMap(([name, delay]) => ['-delay', String(delay), join(input, name + '.png')]);
mkdirSync(output, { recursive: true });
for (const [format, options] of [
    ['webp', ['-define', 'webp:lossless=true', '-define', 'webp:method=5']],
    ['gif', ['+dither', '-colors', '256', '-layers', 'Optimize']]
]) {
    const file = join(output, 'demo.' + format);
    execFileSync('magick', [...args, '-loop', '0', ...options, file], { windowsHide: true });
    console.log(file, statSync(file).size, 'bytes');
}
