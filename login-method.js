const LAST_LOGIN_METHOD_KEY = 'rocketry-lab-last-login-method';
const VALID_METHODS = new Set(['google', 'email']);

function resolveStorage(storage) {
  if (storage) return storage;
  try { return globalThis.localStorage || null; }
  catch { return null; }
}

export function readLastLoginMethod(storage) {
  try {
    const method = resolveStorage(storage)?.getItem(LAST_LOGIN_METHOD_KEY);
    return VALID_METHODS.has(method) ? method : null;
  } catch { return null; }
}

export function writeLastLoginMethod(method, storage) {
  if (!VALID_METHODS.has(method)) return false;
  try {
    const target = resolveStorage(storage);
    if (!target) return false;
    target.setItem(LAST_LOGIN_METHOD_KEY, method);
    return true;
  } catch { return false; }
}
