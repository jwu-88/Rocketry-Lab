const { app, BrowserWindow, ipcMain, nativeTheme, protocol, screen, session, shell } = require('electron');
const { createServer } = require('node:http');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const path = require('node:path');

const APP_SCHEME = 'rocketlab';
const APP_ORIGIN = `${APP_SCHEME}://app`;
const APP_DIRECTORY = path.join(__dirname, '..', 'dist');
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
let mainWindow;

const EXTERNAL_HOSTS = new Set([
  'commons.wikimedia.org',
  'docs.google.com',
  'open-meteo.com',
  'openstreetmap.org',
  'www.open-meteo.com',
  'www.openstreetmap.org',
]);

const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.jar': 'application/java-archive',
  '.ork': 'application/octet-stream',
});

protocol.registerSchemesAsPrivileged([{
  scheme: APP_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}]);

function validClientId(value) {
  return /^[0-9]+-[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(String(value || ''));
}

function tokenNonce(token) {
  try {
    const payload = String(token).split('.')[1];
    if (!payload) return '';
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).nonce || '';
  } catch {
    return '';
  }
}

function safeEqual(a, b) {
  const first = Buffer.from(String(a || ''));
  const second = Buffer.from(String(b || ''));
  return first.length === second.length && timingSafeEqual(first, second);
}

function trustedExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && EXTERNAL_HOSTS.has(url.hostname.toLowerCase()) ? url : null;
  } catch {
    return null;
  }
}

function openTrustedExternal(value) {
  const url = trustedExternalUrl(value);
  if (url) shell.openExternal(url.toString()).catch(() => {});
}

function configureSessionSecurity() {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

function authorizationPage(message) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Rocketry Lab</title></head><body style="font:16px system-ui;background:#080d12;color:#e8eef5;padding:40px"><h1>Rocketry Lab</h1><p>${message}</p><p>You can close this tab and return to the app.</p></body></html>`;
}

async function authorizeGoogle(options = {}) {
  const clientId = String(options.clientId || '');
  if (!validClientId(clientId)) {
    throw new Error('Add a Google Desktop OAuth client ID to the app setup before using Google sign-in.');
  }
  const includeSheets = options.includeSheets === true;
  const scopes = ['openid', 'email', 'profile'];
  if (includeSheets) scopes.push('https://www.googleapis.com/auth/spreadsheets.readonly');

  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const result = await new Promise((resolve, reject) => {
    let settled = false;
    let timeout;
    let redirectUri = '';
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      server.close();
      error ? reject(error) : resolve(value);
    };
    const server = createServer((request, response) => {
      const callback = new URL(request.url || '/', 'http://127.0.0.1');
      if (callback.pathname !== '/' && callback.pathname !== '/oauth2callback') {
        response.writeHead(404).end('Not found');
        return;
      }
      if (!safeEqual(callback.searchParams.get('state'), state)) {
        response.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(authorizationPage('The sign-in response could not be verified.'));
        return;
      }
      const error = callback.searchParams.get('error');
      const code = callback.searchParams.get('code');
      response.writeHead(error || !code ? 400 : 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end(authorizationPage(error ? 'Google sign-in was cancelled.' : 'Sign-in complete.'));
      if (error || !code) finish(new Error('Google sign-in was cancelled or did not return a code.'));
      else finish(null, { code, redirectUri });
    });
    server.on('error', error => finish(error));
    server.listen(0, '127.0.0.1', async () => {
      const address = server.address();
      if (!address || typeof address === 'string') return finish(new Error('Could not start the local sign-in return point.'));
      redirectUri = `http://127.0.0.1:${address.port}`;
      const authorization = new URL(GOOGLE_AUTH_URL);
      authorization.searchParams.set('client_id', clientId);
      authorization.searchParams.set('redirect_uri', redirectUri);
      authorization.searchParams.set('response_type', 'code');
      authorization.searchParams.set('scope', scopes.join(' '));
      authorization.searchParams.set('state', state);
      authorization.searchParams.set('nonce', nonce);
      authorization.searchParams.set('code_challenge', challenge);
      authorization.searchParams.set('code_challenge_method', 'S256');
      authorization.searchParams.set('prompt', includeSheets ? 'consent select_account' : 'select_account');
      try {
        await shell.openExternal(authorization.toString());
        timeout = setTimeout(() => finish(new Error('Google sign-in timed out. Try again.')), 180000);
      } catch {
        finish(new Error('Could not open your web browser for Google sign-in.'));
      }
    });
  });

  const tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: 'authorization_code',
      code: result.code,
      redirect_uri: result.redirectUri,
      code_verifier: verifier,
    }),
    signal: AbortSignal.timeout(30000),
  });
  const tokens = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok) {
    throw new Error(String(tokens.error_description || tokens.error || 'Google could not complete sign-in.').slice(0, 240));
  }
  if (!tokens.id_token || !tokens.access_token || tokenNonce(tokens.id_token) !== nonce) {
    throw new Error('Google returned an incomplete or unverified sign-in response. Try again.');
  }
  return {
    idToken: String(tokens.id_token),
    accessToken: String(tokens.access_token),
    expiresIn: Math.max(0, Number(tokens.expires_in) || 0),
  };
}

async function serveApp(request) {
  const url = new URL(request.url);
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== 'app') return new Response('Not found', { status: 404 });
  let relative;
  try {
    relative = decodeURIComponent(url.pathname || '/').replace(/^\/+/, '') || 'index.html';
  } catch {
    return new Response('Bad path', { status: 400 });
  }
  const filePath = path.resolve(APP_DIRECTORY, relative);
  if (!filePath.startsWith(`${APP_DIRECTORY}${path.sep}`) && filePath !== path.join(APP_DIRECTORY, 'index.html')) {
    return new Response('Not found', { status: 404 });
  }
  try {
    const body = await readFile(filePath);
    const hashedAsset = relative.startsWith('assets/') && /-[a-z0-9_-]{8,}\./i.test(path.basename(filePath));
    const headers = new Headers({
      'content-type': CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'cache-control': hashedAsset ? 'public, max-age=31536000, immutable' : 'no-store',
    });
    headers.set('Content-Security-Policy', [
      "default-src 'self' rocketlab:",
      "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://cjrtnc.leaningtech.com https://apis.google.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https://thumb.wikimedia.org https://tile.openstreetmap.org https://www.gstatic.com https://*.googleusercontent.com",
      "connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com https://tile.openstreetmap.org https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com wss://firestore.googleapis.com https://firebaseinstallations.googleapis.com https://firebaseappcheck.googleapis.com https://firebasestorage.googleapis.com https://sheets.googleapis.com https://www.googleapis.com https://content.googleapis.com https://apis.google.com https://docs.google.com https://cjrtnc.leaningtech.com",
      "worker-src 'self' blob:",
      "child-src 'self' blob: https://cjrtnc.leaningtech.com https://accounts.google.com",
      "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://docs.google.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join('; '));
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'no-referrer');
    return new Response(body, { status: 200, headers });
  } catch (error) {
    console.error('Unable to load packaged app resource', { path: relative, error: error?.message || String(error) });
    return new Response('Not found', { status: 404 });
  }
}

function isLocalAppUrl(value) {
  try {
    const url = new URL(value);
    return (url.protocol === `${APP_SCHEME}:` && url.hostname === 'app') || (!app.isPackaged && url.origin === 'http://127.0.0.1:5174');
  } catch {
    return false;
  }
}

function createMainWindow() {
  const { width: displayWidth, height: displayHeight } = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(1440, Math.floor(displayWidth * 0.94));
  const height = Math.min(960, Math.floor(displayHeight * 0.92));
  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: Math.min(760, width),
    minHeight: Math.min(600, height),
    center: true,
    backgroundColor: '#080b10',
    title: 'Rocketry Lab',
    icon: path.join(__dirname, '..', 'build', 'icons', 'rocketry-lab-512.png'),
    autoHideMenuBar: true,
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 15, y: 18 },
    } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openTrustedExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isLocalAppUrl(url)) return;
    event.preventDefault();
    openTrustedExternal(url);
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (!isLocalAppUrl(url)) event.preventDefault();
  });
  const target = !app.isPackaged && process.argv.includes('--dev')
    ? 'http://127.0.0.1:5174/'
    : `${APP_ORIGIN}/index.html`;
  mainWindow.loadURL(target);
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.setName('Rocketry Lab');
app.whenReady().then(() => {
  configureSessionSecurity();
  const updateDockIcon = () => {
    if (process.platform !== 'darwin' || !app.dock) return;
    const appearance = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    app.dock.setIcon(path.join(__dirname, '..', 'build', 'icons', `rocketry-lab-${appearance}.png`));
  };
  updateDockIcon();
  nativeTheme.on('updated', updateDockIcon);
  protocol.handle(APP_SCHEME, serveApp);
  ipcMain.handle('rocketry:authorize-google', async (event, options) => {
    const frameUrl = event.senderFrame?.url || '';
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || !isLocalAppUrl(frameUrl)) {
      throw new Error('Google sign-in was requested by an untrusted page.');
    }
    return authorizeGoogle(options);
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', event => event.preventDefault());
  });
  createMainWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
