import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, '..');
const captureRoot = path.join(repositoryRoot, '.vscode-test-ui', 'resources', 'screenshots');
const outputRoot = path.join(repositoryRoot, 'docs', 'images');

// Only the images the illustrated guides use are versioned. The capture still opens the other
// review surfaces as an executable UI check.
const crops = [
    ['ours-01-pending-overview.png', 'pending-overview.png', 85, 60, 560, 620],
    ['ours-04-webview-hunks.png', 'webview-review.png', 620, 200, 2800, 1100],
    ['ours-08-file-timeline.png', 'file-timeline.png', 85, 60, 560, 480],
    ['ours-09-timeline-tool-diff.png', 'timeline-tool-diff.png', 85, 60, 2700, 420],
    ['ours-10-workspace-checkpoints.png', 'workspace-checkpoints.png', 85, 60, 560, 450]
];

const requestedCapture = process.argv[2];
const requestedOutput = process.argv[3];
const selectedCrops = requestedOutput
    ? crops.filter(([, outputName]) => outputName === requestedOutput)
    : crops;
if (selectedCrops.length === 0) {
    throw new Error(`Unknown documentation image: ${requestedOutput}`);
}
const sourceDirectory = requestedCapture
    ? path.resolve(repositoryRoot, requestedCapture)
    : await findLatestCompleteCapture(selectedCrops);

await mkdir(outputRoot, { recursive: true });

for (const [sourceName, outputName, x, y, width, height] of selectedCrops) {
    const sourcePath = path.join(sourceDirectory, sourceName);
    const source = PNG.sync.read(await readFile(sourcePath));
    if (x + width > source.width || y + height > source.height) {
        throw new Error(
            `${sourceName}: crop ${x},${y},${width},${height} exceeds ${source.width}x${source.height}`
        );
    }

    const output = new PNG({ width, height });
    PNG.bitblt(source, output, x, y, width, height, 0, 0);
    await writeFile(path.join(outputRoot, outputName), PNG.sync.write(output));
    console.log(`${outputName} <= ${path.basename(sourceDirectory)}/${sourceName} (${width}x${height})`);
}

async function findLatestCompleteCapture(requiredCrops) {
    if (!existsSync(captureRoot)) {
        throw new Error(`Capture root does not exist: ${captureRoot}`);
    }

    const entries = await readdir(captureRoot, { withFileTypes: true });
    const directories = entries
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .sort((left, right) => right.localeCompare(left));

    const requiredSources = [...new Set(requiredCrops.map(([sourceName]) => sourceName))];
    for (const directory of directories) {
        const candidate = path.join(captureRoot, directory);
        if (requiredSources.every(sourceName => existsSync(path.join(candidate, sourceName)))) {
            return candidate;
        }
    }

    throw new Error(`No complete documentation capture found under ${captureRoot}`);
}
