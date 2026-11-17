// Run from this project: node scripts/generate-responsive-images.mjs [--check]
// Requires the already installed ImageMagick identify/convert commands, not an npm service.
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const config = JSON.parse(await readFile(path.join(root, 'responsive-images.config.json'), 'utf8'));
const check = process.argv.includes('--check');
const manifest = {};
const dimensions = config.dimensionsFile ? JSON.parse(await readFile(path.join(root, config.dimensionsFile), 'utf8')) : null;
const descriptions = config.descriptionsFile ? JSON.parse(await readFile(path.join(root, config.descriptionsFile), 'utf8')) : null;
const previous = await readFile(path.join(root, config.manifest), 'utf8').then(JSON.parse).catch(() => ({}));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const publicFile = src => {
  if (!src.startsWith('/') || src.includes('..')) throw new Error('Invalid image path: ' + src);
  return path.join(root, config.publicRoot, src.slice(1));
};
let cursor = 0;
const originals = [...new Set(config.images)].sort((a, b) => a.localeCompare(b));
await Promise.all(Array.from({length: 4}, async () => {
  while (cursor < originals.length) {
    const src = originals[cursor++];
    const file = publicFile(src), bytes = await readFile(file), hash = sha(bytes);
    if (check) {
      const entry = previous[src];
      if (!entry || entry.sha256 !== hash) throw new Error('Stale responsive manifest: ' + src);
      for (const variant of entry.sources) {
        if (!(await stat(publicFile(variant.src))).size) throw new Error('Missing variant: ' + variant.src);
      }
      continue;
    }
    const {stdout} = await exec('identify', ['-auto-orient', '-format', '%w %h', file], {timeout: 30000});
    const [width, height] = stdout.trim().split(/\s+/).map(Number);
    if (!width || !height) throw new Error('Missing dimensions: ' + src);
    const sources = [];
    for (const target of config.widths) {
      if (target >= width) continue; // Never enlarge the original photograph.
      const name = sha(src + hash + target + ':webp86').slice(0, 16) + '-' + target + '.webp';
      const webPath = config.outputUrl + '/' + name, destination = publicFile(webPath);
      await mkdir(path.dirname(destination), {recursive: true});
      try { await stat(destination); } catch {
        await exec('convert', [file, '-auto-orient', '-resize', target + 'x>', '-quality', '86', '-define', 'webp:method=6', destination], {timeout: 30000});
      }
      if ((await stat(destination)).size >= bytes.length) continue; // Avoid advertising a larger re-encode.
      sources.push({src: webPath, width: target});
      if (dimensions) dimensions[webPath] = [target, Math.round(height * target / width)];
      if (descriptions) descriptions[webPath] = descriptions[src];
    }
    sources.push({src, width});
    manifest[src] = {width, height, sha256: hash, sources};
  }
}));
if (!check) {
  const sorted = Object.fromEntries(Object.keys(manifest).sort((a, b) => a.localeCompare(b)).map(key => [key, manifest[key]]));
  await mkdir(path.dirname(path.join(root, config.manifest)), {recursive: true});
  await writeFile(path.join(root, config.manifest), JSON.stringify(sorted, null, 2) + '\n');
  if (dimensions) await writeFile(path.join(root, config.dimensionsFile), JSON.stringify(dimensions, null, 2) + '\n');
  if (descriptions) await writeFile(path.join(root, config.descriptionsFile), JSON.stringify(descriptions, null, 2) + '\n');
}
console.log((check ? 'Verified' : 'Generated') + ' responsive variants for ' + originals.length + ' original images; originals preserved.');
