export const DEFAULT_LAUNCH_SITE = Object.freeze({
  name: 'Griffin, GA',
  latitude: 33.2468,
  longitude: -84.2641,
});

const STORAGE_PREFIX = 'rocketry-flight-site-bookmarks';
const MAX_BOOKMARKS = 40;

export function locationBookmarksStorageKey(userId) {
  const scope = userId ? `account:${encodeURIComponent(String(userId)).slice(0, 160)}` : 'guest';
  return `${STORAGE_PREFIX}:${scope}`;
}

export function normalizeLocationBookmark(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const name = String(value.name || '').trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
  const latitude = Number(value.latitude);
  const longitude = Number(value.longitude);
  if (!name || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null;
  return {name, latitude:Number(latitude.toFixed(5)), longitude:Number(longitude.toFixed(5))};
}

export function locationBookmarkId(value) {
  const location = normalizeLocationBookmark(value);
  return location ? `${location.latitude.toFixed(5)},${location.longitude.toFixed(5)}` : '';
}

export function isLocationBookmarked(bookmarks, location) {
  const id = locationBookmarkId(location);
  return !!id && Array.isArray(bookmarks) && bookmarks.some(bookmark => locationBookmarkId(bookmark) === id);
}

export function toggleLocationBookmark(bookmarks, location) {
  const item = normalizeLocationBookmark(location);
  if (!item) return Array.isArray(bookmarks) ? bookmarks : [];
  const current = Array.isArray(bookmarks) ? bookmarks.map(normalizeLocationBookmark).filter(Boolean) : [];
  const id = locationBookmarkId(item);
  if (current.some(bookmark => locationBookmarkId(bookmark) === id)) return current.filter(bookmark => locationBookmarkId(bookmark) !== id);
  return [item, ...current.filter(bookmark => locationBookmarkId(bookmark) !== id)].slice(0, MAX_BOOKMARKS);
}

export function readLocationBookmarks(userId, storage) {
  try {
    const target = storage || globalThis.localStorage;
    const parsed = JSON.parse(target.getItem(locationBookmarksStorageKey(userId)) || '[]');
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    return parsed.map(normalizeLocationBookmark).filter(bookmark => {
      if (!bookmark) return false;
      const id = locationBookmarkId(bookmark);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }).slice(0, MAX_BOOKMARKS);
  } catch {
    return [];
  }
}

export function writeLocationBookmarks(userId, bookmarks, storage) {
  try {
    const target = storage || globalThis.localStorage;
    const normalized = [];
    const seen = new Set();
    for (const value of Array.isArray(bookmarks) ? bookmarks : []) {
      const bookmark = normalizeLocationBookmark(value);
      if (!bookmark) continue;
      const id = locationBookmarkId(bookmark);
      if (seen.has(id)) continue;
      seen.add(id);
      normalized.push(bookmark);
      if (normalized.length >= MAX_BOOKMARKS) break;
    }
    target.setItem(locationBookmarksStorageKey(userId), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}
