import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
const docsRoot = path.join(repositoryRoot, 'docs');
const imageRoot = path.join(docsRoot, 'images');
const guidePaths = [
    path.join(docsRoot, 'illustrated-guide.md'),
    path.join(docsRoot, 'illustrated-guide.en.md')
];

for (const guidePath of guidePaths) {
    const guide = await readFile(guidePath, 'utf8');
    const guideReferences = [...guide.matchAll(/!\[[^\]]*\]\(\.\/images\/([^\s)]+)\)/g)]
        .map(match => match[1]);
    if (guideReferences.length === 0) {
        throw new Error(`${path.basename(guidePath)} does not reference any local images.`);
    }
    const duplicates = guideReferences.filter((name, index) => guideReferences.indexOf(name) !== index);
    if (duplicates.length > 0) {
        throw new Error(`Duplicate image references in ${path.basename(guidePath)}: ${[...new Set(duplicates)].join(', ')}`);
    }
}

// Other documentation pages may reuse the same screenshots; nothing versioned may be orphaned.
const markdownNames = (await readdir(docsRoot)).filter(name => name.endsWith('.md'));
const referenced = new Set();
for (const name of markdownNames) {
    const text = await readFile(path.join(docsRoot, name), 'utf8');
    for (const match of text.matchAll(/!\[[^\]]*\]\(\.?\/?images\/([^\s)]+)\)/g)) {
        referenced.add(match[1]);
    }
}
for (const name of ['README.md', 'README_CN.md']) {
    const text = await readFile(path.join(repositoryRoot, name), 'utf8');
    for (const match of text.matchAll(/!\[[^\]]*\]\(docs\/images\/([^\s)]+)\)/g)) {
        referenced.add(match[1]);
    }
}
const references = [...referenced];

for (const name of references) {
    const filePath = path.join(imageRoot, name);
    const bytes = await readFile(filePath);
    if (name.endsWith('.webp')) {
        if (bytes.toString('ascii', 8, 12) !== 'WEBP' || !bytes.includes('ANIM')) {
            throw new Error(`${name} must be an animated WebP.`);
        }
        continue;
    }
    const image = PNG.sync.read(bytes);
    if (image.width < 100 || image.height < 100) {
        throw new Error(`${name} is unexpectedly small: ${image.width}x${image.height}`);
    }
    console.log(`${name}: ${image.width}x${image.height}`);
}

const availablePngs = (await readdir(imageRoot))
    .filter(name => name.toLowerCase().endsWith('.png'))
    .sort();
const unreferenced = availablePngs.filter(name => !references.includes(name));
if (unreferenced.length > 0) {
    throw new Error(`Unreferenced documentation PNGs: ${unreferenced.join(', ')}`);
}

console.log(`Verified ${references.length} documentation images.`);
