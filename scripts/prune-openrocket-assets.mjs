import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const output = resolve(process.argv[2] || 'dist');
const engineDirectory = join(output, 'openrocket');
const classpath = await readFile(join(engineDirectory, 'classpath.txt'), 'utf8');
const referencedJars = new Set(
  [...classpath.matchAll(/\/app\/openrocket\/lib\/([^:]+\.jar)/g)].map((match) => match[1]),
);
const libraryDirectory = join(engineDirectory, 'lib');
const entries = await readdir(libraryDirectory, { withFileTypes: true });
let removedCount = 0;
let removedBytes = 0;

for (const entry of entries) {
  if (!entry.isFile() || !entry.name.endsWith('.jar') || referencedJars.has(entry.name)) continue;
  const path = join(libraryDirectory, entry.name);
  removedBytes += (await stat(path)).size;
  await rm(path);
  removedCount += 1;
}

await rm(join(engineDirectory, 'classpath 3.txt'), { force: true });
console.info(`Removed ${removedCount} unused OpenRocket jars (${(removedBytes / 1024 / 1024).toFixed(1)} MiB) from the production build.`);
