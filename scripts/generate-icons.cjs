const { execFileSync } = require('node:child_process');
const { copyFile, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const iconDir = path.join(root, 'build', 'icons');
const iconsetDir = path.join(iconDir, 'rocketry-lab.iconset');
const catalogDir = path.join(iconDir, 'rocketry-lab.xcassets');
const appIconSetDir = path.join(catalogDir, 'AppIcon.appiconset');
const assetOutputDir = path.join(iconDir, 'mac-assets');
const partialInfoPath = path.join(iconDir, 'mac-assets-info.plist');

function makeIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  const frames = images.map(({ size, png }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += png.length;
    return png;
  });
  return Buffer.concat([header, ...frames]);
}

async function main() {
  await mkdir(iconDir, { recursive: true });
  await rm(iconsetDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
  await rm(assetOutputDir, { recursive: true, force: true });
  await mkdir(iconsetDir, { recursive: true });

  execFileSync('swift', [
    '-module-cache-path', '/private/tmp/rocketry-lab-icon-swift-cache',
    path.join(__dirname, 'render-icons.swift'),
    path.join(root, 'build', 'rocketry-lab-icon.svg'),
    path.join(root, 'build', 'rocketry-lab-icon-light.svg'),
    iconDir,
  ], { stdio: 'inherit' });

  const iconImages = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) {
    iconImages.push({ size, png: await readFile(path.join(iconDir, `${size}x${size}.png`)) });
  }

  const macSizes = [
    ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
  ];
  for (const [filename, size] of macSizes) {
    await writeFile(path.join(iconsetDir, filename), await readFile(path.join(iconDir, `${size}x${size}.png`)));
  }

  await mkdir(appIconSetDir, { recursive: true });
  await mkdir(assetOutputDir, { recursive: true });
  const assetSlots = macSizes.map(([filename]) => {
    const match = filename.match(/^icon_(\d+)x\d+(?:@2x)?\.png$/);
    const points = Number(match[1]);
    return {
      filename,
      idiom: 'mac',
      scale: filename.endsWith('@2x.png') ? '2x' : '1x',
      size: `${points}x${points}`,
    };
  });
  await writeFile(path.join(catalogDir, 'Contents.json'), JSON.stringify({ info: { author: 'xcode', version: 1 } }, null, 2));
  await writeFile(path.join(appIconSetDir, 'Contents.json'), JSON.stringify({
    images: assetSlots,
    info: { author: 'xcode', version: 1 },
  }, null, 2));
  for (const [filename] of macSizes) {
    await copyFile(path.join(iconsetDir, filename), path.join(appIconSetDir, filename));
  }
  execFileSync('xcrun', [
    'actool', '--compile', assetOutputDir,
    '--platform', 'macosx',
    '--minimum-deployment-target', '13.0',
    '--app-icon', 'AppIcon',
    '--output-partial-info-plist', partialInfoPath,
    catalogDir,
  ], { stdio: 'ignore' });
  await copyFile(path.join(assetOutputDir, 'AppIcon.icns'), path.join(iconDir, 'rocketry-lab.icns'));

  await writeFile(path.join(iconDir, 'rocketry-lab.ico'), makeIco(iconImages));
  console.log(`Rocketry Lab 1024 px icons and macOS asset catalog written to ${iconDir}`);
}

main().catch(error => {
  console.error('Could not generate Rocketry Lab icons:', error?.message || error);
  process.exitCode = 1;
});
