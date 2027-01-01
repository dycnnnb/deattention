import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { studioAssets } from './studio-assets.mjs';
import { simulatorAssets } from './simulator-assets.mjs';

const flags = process.argv.slice(2);
if (flags.some(flag => !['--include-samples', '--licensed-pool'].includes(flag))) throw new Error('Usage: npm run build -- [--include-samples] [--licensed-pool]');
const includeSamples = flags.includes('--include-samples');
const licensedPool = flags.includes('--licensed-pool');
const root = new URL('./', import.meta.url);
const output = new URL(includeSamples ? './dist-with-samples/' : './dist/', root);
const assets = ['404.html', 'site.css', 'source-ui.css', 'site.js', 'navigation.js', 'mark.svg', 'optical-scan-v2.png', 'THIRD_PARTY_NOTICES.md'];
const media = new URL('web/media/', output);

if (!includeSamples) {
  const existing = await lstat(new URL('web/', output)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (existing) throw new Error('dist already contains a web directory; use a clean public output.');
}

await mkdir(output, { recursive: true });
assets.push('models.shell.js');
assets.push('models.html','models.css','models.js','deploy/session-model.mjs','deploy/session-model-weights.mjs');
await mkdir(new URL('deploy/', output), { recursive: true });
await Promise.all(assets.map(name => copyFile(new URL(name, root), new URL(name, output))));
await mkdir(new URL('simulator/', output), { recursive: true });
await Promise.all(simulatorAssets.map(async name => {
  const from = new URL(name, root);
  const to = new URL(name, output);
  if (name === 'simulator/index.html') {
    const markup = await readFile(from, 'utf8');
    await writeFile(to, markup.replace('data-samples="enabled"', licensedPool
      ? 'data-samples="research" data-pool-source="vps"'
      : `data-samples="${includeSamples ? 'enabled' : 'withheld'}"`));
  } else {
    await copyFile(from, to);
  }
}));
await Promise.all([...studioAssets].map(async ([name, source]) => {
  const to = new URL(name, output);
  await mkdir(new URL('./', to), { recursive: true });
  if (name === 'studio/index.html') {
    const studio = await readFile(new URL(source, root), 'utf8');
    await writeFile(to, studio.replace('data-gaze-endpoint="/api/gaze"',
      'data-gaze-endpoint="https://gaze-api.dycproject.dpdns.org/api/gaze"'));
  } else {
    await copyFile(new URL(source, root), to);
  }
}));
await copyFile(new URL('deploy/pages-headers.txt', root), new URL('_headers', output));
await copyFile(new URL('simulator/recommend-api.mjs', root), new URL('_worker.js', output));
await copyFile(new URL('deploy/pages-routes.json', root), new URL('_routes.json', output));
await copyFile(new URL('site.js', root), new URL('home-comments.js', output));
await copyFile(new URL('source-ui.css', root), new URL('home-voices.css', output));
const html = await readFile(new URL('index.html', root), 'utf8');
const page = html.replace('data-media-base="../web/media/"', 'data-media-base="./web/media/"')
  .replace('./site.js?v=motion5', './home-comments.js?v=2')
  .replace('./source-ui.css', './home-voices.css')
  .replace('data-samples="enabled"', `data-samples="${includeSamples ? 'enabled' : 'withheld'}"`);
if (includeSamples) {
  await mkdir(media, { recursive: true });
  const names = Array.from({ length: 10 }, (_, i) => [`poster-${i + 1}.webp`, `video-${i + 1}-gaze.mp4`]).flat();
  await Promise.all(names.map(name => copyFile(new URL(`../web/media/${name}`, root), new URL(name, media))));
}
await writeFile(new URL('index.html', output), page);
console.log(`${fileURLToPath(output)} (${includeSamples ? 'with research samples: verify rights before publishing' : 'no research media included'})`);
