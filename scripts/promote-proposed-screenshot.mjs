import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const captureRoot = path.join(repositoryRoot, '.vscode-test-ui', 'resources', 'screenshots');
const outputRoot = path.join(repositoryRoot, 'docs', 'images');

// Capture at a documentation-friendly window size, then remove the outer chrome. The editor
// crops keep the tab and the title-bar actions; the sidebar crops keep only the panel.
const crops = [
    ['ours-11-cursor-style-blocks.png', 'in-file-cursor-style.png', 620, 55, 2800, 1255],
    ['ours-11-cursor-style-blocks.png', 'editor-title-actions.png', 620, 55, 2800, 190],
    ['ours-12-word-style-track-changes.png', 'in-file-word-style.png', 620, 55, 2800, 1255],
    ['ours-13-unsaved-draft.png', 'draft-preview.png', 620, 55, 2800, 1255],
    ['ours-14-git-style-review-tab.png', 'review-tab-git-style.png', 620, 55, 2800, 1255],
    ['ours-15-settings-review-mode.png', 'settings-review-mode.png', 85, 420, 560, 580]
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
    const source = PNG.sync.read(await readFile(path.join(sourceDirectory, sourceName)));
    if (x + width > source.width || y + height > source.height) {
        throw new Error(
            `${sourceName}: crop ${x},${y},${width},${height} exceeds ${source.width}x${source.height}`
        );
    }

    const cropped = new PNG({ width, height });
    PNG.bitblt(source, cropped, x, y, width, height, 0, 0);
    const output = resizeToWidth(cropped, 1900);
    await writeFile(path.join(outputRoot, outputName), PNG.sync.write(output));
    console.log(`${outputName} <= ${path.basename(sourceDirectory)}/${sourceName} (${output.width}x${output.height})`);
}

function resizeToWidth(input, maximumWidth) {
    if (input.width <= maximumWidth) return input;
    const scale = maximumWidth / input.width;
    const width = maximumWidth;
    const height = Math.max(1, Math.round(input.height * scale));
    const output = new PNG({ width, height });

    for (let y = 0; y < height; y++) {
        const sourceY = Math.min(input.height - 1, Math.floor(y / scale));
        for (let x = 0; x < width; x++) {
            const sourceX = Math.min(input.width - 1, Math.floor(x / scale));
            const sourceOffset = (sourceY * input.width + sourceX) * 4;
            const outputOffset = (y * width + x) * 4;
            input.data.copy(output.data, outputOffset, sourceOffset, sourceOffset + 4);
        }
    }
    return output;
}

async function findLatestCompleteCapture(requiredCrops) {
    if (!existsSync(captureRoot)) throw new Error(`Capture root does not exist: ${captureRoot}`);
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
    throw new Error(`No complete review mode capture found under ${captureRoot}`);
}
