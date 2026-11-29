import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadEnv } from 'vite';

const mode = process.argv[2] === 'development' ? 'development' : 'production';
const outputDirectory = process.argv[3] === 'dist' ? 'dist' : 'electron';
const env = loadEnv(mode, process.cwd(), 'VITE_');
const desktopEnv = loadEnv(mode, process.cwd(), 'ROCKETRY_DESKTOP_');
const clientId = String(env.VITE_GOOGLE_DESKTOP_CLIENT_ID || process.env.VITE_GOOGLE_DESKTOP_CLIENT_ID || '').trim();
const clientSecret = String(desktopEnv.ROCKETRY_DESKTOP_CLIENT_SECRET || process.env.ROCKETRY_DESKTOP_CLIENT_SECRET || '').trim();
const validClientId = /^[0-9]+-[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(clientId);
const configPath = path.join(process.cwd(), outputDirectory, 'desktop-oauth-config.cjs');
const contents = `module.exports = Object.freeze({ desktopClientId: ${JSON.stringify(validClientId ? clientId : '')}, desktopClientSecret: ${JSON.stringify(validClientId ? clientSecret : '')} });\n`;

await writeFile(configPath, contents, { mode: 0o600 });
await chmod(configPath, 0o600);
process.stdout.write(validClientId ? 'Desktop sign-in config ready.\n' : 'Desktop sign-in config is empty; Google sign-in is disabled.\n');
