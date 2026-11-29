const { app, BrowserWindow, ipcMain, protocol, screen, session, shell } = require('electron');
const { createServer } = require('node:http');
const { createReadStream } = require('node:fs');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { stat } = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');

const APP_SCHEME = 'rocketlab';
const APP_ORIGIN = `${APP_SCHEME}://app`;
const APP_DIRECTORY = path.join(__dirname, '..', 'dist');
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
let DESKTOP_GOOGLE_CLIENT_ID = '';
let DESKTOP_GOOGLE_CLIENT_SECRET = '';
try {
  const configDirectory = app.isPackaged ? APP_DIRECTORY : __dirname;
  const config = require(path.join(configDirectory, 'desktop-oauth-config.cjs'));
  DESKTOP_GOOGLE_CLIENT_ID = String(config?.desktopClientId || '').trim();
  DESKTOP_GOOGLE_CLIENT_SECRET = String(config?.desktopClientSecret || '').trim();
} catch {}
let mainWindow;

const EXTERNAL_HOSTS = new Set([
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

function assertTrustedAppFrame(event) {
  const frameUrl = event.senderFrame?.url || '';
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || !isLocalAppUrl(frameUrl)) {
    throw new Error('This Rocketry Lab action was blocked.');
  }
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

const GOOGLE_OAUTH_ERRORS = new Set([
  'access_denied',
  'admin_policy_enforced',
  'disallowed_useragent',
  'deleted_client',
  'invalid_client',
  'invalid_grant',
  'invalid_request',
  'invalid_scope',
  'org_internal',
  'redirect_uri_mismatch',
  'server_error',
  'temporarily_unavailable',
  'unauthorized_client',
]);

function safeGoogleOAuthError(value) {
  const code = String(value || '').trim().toLowerCase();
  return GOOGLE_OAUTH_ERRORS.has(code) ? code : 'other';
}

function googleOAuthErrorMessage(value) {
  switch (safeGoogleOAuthError(value)) {
    case 'access_denied': return 'Google sign-in was canceled. You can try again.';
    case 'admin_policy_enforced': return 'Your Google account policy blocked this sign-in. Try another account or contact your administrator.';
    case 'disallowed_useragent': return 'Google requires sign-in to open in your default browser. Return to Rocketry Lab after choosing an account.';
    case 'deleted_client': return 'The Google Desktop sign-in client is no longer active. Restore or replace it in Google Cloud.';
    case 'invalid_client': return 'Google could not verify the Desktop sign-in client. Rebuild the app with the current client settings.';
    case 'invalid_grant': return 'Google could not verify this sign-in code. Start again; if it keeps happening, check the Desktop client setup.';
    case 'invalid_request': return 'Google rejected the sign-in request. Check the Desktop client and its callback settings.';
    case 'invalid_scope': return 'Google rejected the requested sign-in permissions. Review the app’s OAuth permissions.';
    case 'org_internal': return 'This Google app is limited to accounts in its organization. Check the app audience settings.';
    case 'redirect_uri_mismatch': return 'Google rejected the app’s return address. Check that the app is using a Desktop OAuth client.';
    case 'server_error':
    case 'temporarily_unavailable': return 'Google sign-in is temporarily unavailable. Check your connection and try again.';
    case 'unauthorized_client': return 'Google has not authorized this Desktop client. Review its status in Google Cloud.';
    default: return 'Google could not finish sign-in. Try again, and check the Desktop OAuth client if it continues.';
  }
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

function authorizationPage(message, scriptNonce = randomBytes(18).toString('base64url'), returned = false) {
  const safeMessage = String(message).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark"><meta name="referrer" content="no-referrer"><title>Rocketry Lab · Sign-in</title><style>
    *{box-sizing:border-box}html,body{width:100%;min-height:100%;margin:0}body{min-height:100vh;min-height:100svh;display:grid;place-items:center;overflow:auto;padding:28px;background:radial-gradient(ellipse at 50% 42%,#102438 0%,#0a1119 42%,#070a0f 78%);color:#edf3f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.auth-page{position:relative;width:min(100%,700px);display:grid;justify-items:center;padding:46px 28px 52px;text-align:center}.brand{display:flex;align-items:center;gap:10px;margin-bottom:50px;color:#eaf2f9;font-size:14px;font-weight:700;letter-spacing:-.02em}.brand-mark{width:34px;height:34px;display:grid;place-items:center;border:1px solid #345570;border-radius:9px;background:#101d2a;color:#90c8ef}.brand-mark svg{width:21px;height:21px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}.status-mark{width:62px;height:62px;display:grid;place-items:center;margin-bottom:22px;border:1px solid #3a7398;border-radius:50%;background:#132a3d;color:#a6dafa;box-shadow:0 0 55px rgb(47 128 181 / .15)}.status-mark svg{width:29px;height:29px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}.eyebrow{margin:0 0 12px;color:#8fc5eb;font-size:10px;font-weight:750;letter-spacing:.17em}.auth-page h1{margin:0;font-size:clamp(34px,6vw,52px);line-height:1.04;letter-spacing:-.05em}.message{max-width:520px;margin:16px 0 0;color:#b9c8d6;font-size:15px;line-height:1.6}.return-note{margin-top:28px;padding-top:16px;border-top:1px solid #223446;color:#8fa4b6;font-size:12px}.wordmark{position:fixed;right:24px;bottom:20px;color:#63798e;font-size:9px;font-weight:700;letter-spacing:.14em}@media(max-width:520px){body{padding:18px}.auth-page{padding:24px 12px 48px}.brand{margin-bottom:38px}.message{font-size:13px}.wordmark{right:14px;bottom:14px}}
    </style></head><body><main class="auth-page"><div class="brand"><span class="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3c3.1 2.6 4.6 5.8 4.6 9.3v3.3L12 18l-4.6-2.4v-3.3C7.4 8.8 8.9 5.6 12 3Z"/><path d="m7.4 13-3 2.4v3.4l4.2-2.1M16.6 13l3 2.4v3.4l-4.2-2.1M9.7 18.3 12 21l2.3-2.7"/><circle cx="12" cy="10.2" r="1.2"/></svg></span><span>Rocketry Lab</span></div><div class="status-mark" aria-hidden="true"><svg viewBox="0 0 24 24">${returned ? '<path d="m5 12.5 4.2 4.2L19 7"/>' : '<path d="M12 8v5m0 4h.01"/><circle cx="12" cy="12" r="9"/>'}</svg></div><p class="eyebrow">${returned ? 'GOOGLE SIGN-IN' : 'ACCOUNT'}</p><h1>${returned ? 'Return to Rocketry Lab' : 'Sign-in could not finish'}</h1><p class="message">${returned ? 'Google returned you to the app. Rocketry Lab is finishing account verification.' : safeMessage}</p><p class="return-note">You may close this window and continue in the app.</p></main><div class="wordmark">ROCKETRY LAB</div><script nonce="${scriptNonce}">history.replaceState(null,document.title,location.pathname)</script></body></html>`;
}

async function authorizeGoogle(options = {}) {
  const clientId = DESKTOP_GOOGLE_CLIENT_ID;
  if (!validClientId(clientId)) {
    throw new Error('Google sign-in is not configured for this app. Add a Google Desktop OAuth client ID to the app setup, then rebuild.');
  }
  const includeSheets = options?.includeSheets === true;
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
      if (server.listening) server.close();
      error ? reject(error) : resolve(value);
    };
    const server = createServer((request, response) => {
      const callback = new URL(request.url || '/', 'http://127.0.0.1');
      if (callback.pathname !== '/' && callback.pathname !== '/oauth2callback') {
        response.writeHead(404).end('Not found');
        return;
      }
      if (!safeEqual(callback.searchParams.get('state'), state)) {
        const scriptNonce = randomBytes(18).toString('base64url');
        response.writeHead(400, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store, private',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${scriptNonce}'; base-uri 'none'; form-action 'none'`,
          'connection': 'close',
        }).end(authorizationPage('The sign-in response could not be verified.', scriptNonce));
        return;
      }
      const providerError = callback.searchParams.get('error');
      const hasProviderError = Boolean(providerError);
      const error = safeGoogleOAuthError(providerError);
      const code = callback.searchParams.get('code');
      const scriptNonce = randomBytes(18).toString('base64url');
      response.writeHead(hasProviderError || !code ? 400 : 200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store, private',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${scriptNonce}'; base-uri 'none'; form-action 'none'`,
        'connection': 'close',
      });
      response.once('finish', () => {
        if (hasProviderError) finish(new Error(googleOAuthErrorMessage(error)));
        else if (!code) finish(new Error('Google could not finish sign-in. Try again.'));
        else {
          finish(null, { code, redirectUri });
          if (mainWindow && !mainWindow.isDestroyed()) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        }
      });
      response.end(authorizationPage(
        hasProviderError ? googleOAuthErrorMessage(error) : code ? 'Sign-in complete.' : 'Google could not finish sign-in. Try again.',
        scriptNonce,
        !hasProviderError && Boolean(code),
      ));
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
        timeout = setTimeout(() => finish(new Error('Google sign-in took too long. Return to Rocketry Lab and try again.')), 300000);
        await shell.openExternal(authorization.toString());
      } catch {
        finish(new Error('Could not open your web browser for Google sign-in.'));
      }
    });
  });

  let tokenResponse;
  try {
    tokenResponse = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        ...(DESKTOP_GOOGLE_CLIENT_SECRET ? { client_secret: DESKTOP_GOOGLE_CLIENT_SECRET } : {}),
        grant_type: 'authorization_code',
        code: result.code,
        redirect_uri: result.redirectUri,
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    console.warn('[Rocketry Lab] Google token exchange unavailable', {
      status: 0,
      errorCode: timedOut ? 'network_timeout' : 'network_error',
    });
    throw new Error(timedOut
      ? 'Google sign-in timed out while checking your account. Check your connection and try again.'
      : 'Could not reach Google to finish sign-in. Check your connection and try again.');
  }
  const payload = await tokenResponse.json().catch(() => ({}));
  const tokens = payload && typeof payload === 'object' ? payload : {};
  if (!tokenResponse.ok) {
    const errorCode = safeGoogleOAuthError(tokens.error);
    const missingClientSecret = errorCode === 'invalid_request' && /^client_secret is missing\.?$/i.test(String(tokens.error_description || '').trim());
    console.warn('[Rocketry Lab] Google token exchange rejected', {
      status: tokenResponse.status,
      errorCode,
    });
    throw new Error(missingClientSecret
      ? 'Google requires the Desktop client credential to finish sign-in. The app needs updated sign-in settings.'
      : googleOAuthErrorMessage(errorCode));
  }
  if (!tokens.id_token || (includeSheets && !tokens.access_token) || tokenNonce(tokens.id_token) !== nonce) {
    throw new Error('Google returned an incomplete or unverified sign-in response. Try again.');
  }
  return {
    idToken: String(tokens.id_token),
    ...(includeSheets ? {
      accessToken: String(tokens.access_token),
      expiresIn: Math.max(0, Number(tokens.expires_in) || 0),
    } : {}),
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
    const fileInfo = await stat(filePath);
    if (!fileInfo.isFile()) return new Response('Not found', { status: 404 });
    const size = fileInfo.size;
    const hashedAsset = relative.startsWith('assets/') && /-[a-z0-9_-]{8,}\./i.test(path.basename(filePath));
    const openRocketAsset = relative.startsWith('openrocket/') && /\.(?:jar|wasm|js)$/i.test(relative);
    const etag = `"${size.toString(16)}-${Math.trunc(fileInfo.mtimeMs).toString(16)}"`;
    const headers = new Headers({
      'content-type': CONTENT_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'cache-control': hashedAsset ? 'public, max-age=31536000, immutable' : openRocketAsset ? 'public, max-age=86400, must-revalidate' : 'no-store',
      'accept-ranges': 'bytes',
      'etag': etag,
      'last-modified': fileInfo.mtime.toUTCString(),
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    let status = 200;
    let start = 0;
    let end = size - 1;
    const rangeHeader = request.headers.get('range');
    const ifRange = request.headers.get('if-range');
    const useRange = rangeHeader && (!ifRange || ifRange === etag);
    if (useRange) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match || size === 0) {
        headers.set('content-range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      if (!match[1]) {
        const suffixLength = Number(match[2]);
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
          headers.set('content-range', `bytes */${size}`);
          return new Response(null, { status: 416, headers });
        }
        start = Math.max(0, size - suffixLength);
      } else {
        start = Number(match[1]);
        end = match[2] ? Number(match[2]) : size - 1;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) {
          headers.set('content-range', `bytes */${size}`);
          return new Response(null, { status: 416, headers });
        }
        end = Math.min(end, size - 1);
      }
      status = 206;
      headers.set('content-range', `bytes ${start}-${end}/${size}`);
    } else if (!rangeHeader && request.headers.get('if-none-match') === etag) {
      return new Response(null, { status: 304, headers });
    }
    headers.set('content-length', String(Math.max(0, end - start + 1)));
    headers.set('Content-Security-Policy', [
      "default-src 'self' rocketlab:",
      "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://cjrtnc.leaningtech.com https://apis.google.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cjrtnc.leaningtech.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https://tile.openstreetmap.org https://www.gstatic.com https://*.googleusercontent.com https://planetary.s3.amazonaws.com",
      "connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com https://tile.openstreetmap.org https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com wss://firestore.googleapis.com https://firebaseinstallations.googleapis.com https://firebaseappcheck.googleapis.com https://firebasestorage.googleapis.com https://sheets.googleapis.com https://www.googleapis.com https://content.googleapis.com https://apis.google.com https://docs.google.com https://cjrtnc.leaningtech.com",
      "worker-src 'self' blob:",
      "child-src 'self' blob: https://cjrtnc.leaningtech.com https://accounts.google.com",
      "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://docs.google.com https://cjrtnc.leaningtech.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join('; '));
    const body = request.method === 'HEAD' || status === 304 || size === 0
      ? null
      : Readable.toWeb(createReadStream(filePath, { start, end }));
    return new Response(body, { status, headers });
  } catch (error) {
    console.error('Unable to load packaged app resource', { path: relative, error: error?.message || String(error) });
    return new Response('Not found', { status: 404 });
  }
}

function isLocalAppUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === `${APP_SCHEME}:` && url.hostname === 'app';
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
  mainWindow.loadURL(`${APP_ORIGIN}/index.html`);
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.setName('Rocketry Lab');
app.whenReady().then(() => {
  configureSessionSecurity();
  protocol.handle(APP_SCHEME, serveApp);
  ipcMain.handle('rocketry:authorize-google', async (event, options) => {
    assertTrustedAppFrame(event);
    return authorizeGoogle(options);
  });
  ipcMain.handle('rocketry:google-oauth-status', async event => {
    assertTrustedAppFrame(event);
    return { configured: validClientId(DESKTOP_GOOGLE_CLIENT_ID) };
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', event => event.preventDefault());
  });
  createMainWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
