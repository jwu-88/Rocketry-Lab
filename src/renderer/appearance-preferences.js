export const APPEARANCE_OPTIONS = Object.freeze(['dark', 'blue', 'light']);

export function appearanceStorageKey(uid = null) {
  const scope = String(uid || '').trim();
  return `rocketry-lab-appearance:${scope || 'guest'}`;
}

export function readAppearancePreference(uid = null, storage = globalThis.localStorage) {
  try {
    const value = storage?.getItem(appearanceStorageKey(uid));
    return APPEARANCE_OPTIONS.includes(value) ? value : 'dark';
  } catch {
    return 'dark';
  }
}

export function writeAppearancePreference(uid, appearance, storage = globalThis.localStorage) {
  if (!APPEARANCE_OPTIONS.includes(appearance)) return false;
  try {
    storage?.setItem(appearanceStorageKey(uid), appearance);
    return Boolean(storage);
  } catch {
    return false;
  }
}

export function clearAppearancePreference(uid, storage = globalThis.localStorage) {
  try {
    storage?.removeItem(appearanceStorageKey(uid));
    return Boolean(storage);
  } catch {
    return false;
  }
}
