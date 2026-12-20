import { build, context } from 'esbuild';

const watch = process.argv.includes('--watch');

const common = {
  bundle: true,
  sourcemap: true,
  target: 'chrome120',
  logLevel: 'info',
};

// Service worker: ESM (manifest declares background type: module).
const swOptions = {
  ...common,
  entryPoints: ['src/sw.ts'],
  outfile: 'dist/sw.js',
  format: 'esm',
};

// Content script: classic script (content_scripts never support ESM).
const contentOptions = {
  ...common,
  entryPoints: ['src/content/index.ts'],
  outfile: 'dist/content.js',
  format: 'iife',
};

if (watch) {
  const swCtx = await context(swOptions);
  const contentCtx = await context(contentOptions);
  await Promise.all([swCtx.watch(), contentCtx.watch()]);
  console.log('watching…');
} else {
  await Promise.all([build(swOptions), build(contentOptions)]);
}
