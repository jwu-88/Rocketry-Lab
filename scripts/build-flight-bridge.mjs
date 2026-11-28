import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(process.cwd());
const source = join(root, 'src-java/info/openrocket/swing/startup/BrowserFlightSimulation.java');
const moduleSource = join(root, 'src-java/info/openrocket/swing/startup/BrowserFlightCoreModule.java');
const libraryDirectory = join(root, 'public/openrocket/lib');
const jarPath = join(libraryDirectory, 'browser-flight-bridge-v17.jar');
const classpathPath = join(root, 'public/openrocket/classpath.txt');
const buildDirectory = await mkdtemp(join(tmpdir(), 'rocketry-flight-bridge-'));

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
}

try {
  run('javac', [
    '--release', '17', '-encoding', 'UTF-8',
    '-cp', join(libraryDirectory, '*'),
    '-d', buildDirectory,
    source,
    moduleSource,
  ]);
  run('jar', [
    '--create', '--file', jarPath,
    '-C', buildDirectory, 'info/openrocket/swing/startup/BrowserFlightSimulation.class',
    '-C', buildDirectory, 'info/openrocket/swing/startup/BrowserFlightSimulation$1.class',
    '-C', buildDirectory, 'info/openrocket/swing/startup/BrowserFlightCoreModule.class',
    '-C', buildDirectory, 'info/openrocket/swing/startup/BrowserFlightCoreModule$1.class',
  ]);

  const classpath = await readFile(classpathPath, 'utf8');
  const previous = '/app/openrocket/lib/browser-flight-bridge-v16.jar:';
  const updated = '/app/openrocket/lib/browser-flight-bridge-v17.jar:' + previous;
  if (!classpath.startsWith(updated)) {
    if (!classpath.startsWith(previous)) throw new Error('Could not find the expected OpenRocket bridge entry in classpath.txt.');
    await writeFile(classpathPath, updated + classpath.slice(previous.length));
  }
} finally {
  await rm(buildDirectory, { recursive: true, force: true });
}

console.info('Built the Java 17 multi-level wind bridge.');
