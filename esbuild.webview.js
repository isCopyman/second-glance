const esbuild = require('esbuild');
const path = require('path');

async function build() {
  try {
    for (const [entryName, outputName] of [
      ['review-entry.ts', 'review-bundle.js'],
      ['pending-panel-entry.ts', 'pending-panel.js'],
      ['overview.ts', 'overview.js'],
    ]) {
      await esbuild.build({
        entryPoints: [path.join(__dirname, 'src', 'webview', entryName)],
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: ['es2020'],
        outfile: path.join(__dirname, 'webview', outputName),
        sourcemap: false,
        minify: true,
        logLevel: 'info',
      });
    }
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}

build();
