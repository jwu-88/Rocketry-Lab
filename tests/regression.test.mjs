import test from 'node:test';
import assert from 'node:assert/strict';
import {isCurrentAccountFilesRequest,isCurrentVerifiedAccount,shouldReloadForAccountChange} from '../src/renderer/account-request.js';
import {driveDatabaseName} from '../src/renderer/drive-scope.js';
import {defaultForecastMinute,nextForecastSelection} from '../src/renderer/forecast-selection.js';
import {forecastClockAt,forecastDateKeyAt,interpolateForecastValue,localForecastTimeToEpoch} from '../src/renderer/forecast-time.js';
import {DEFAULT_LAUNCH_SITE,isLocationBookmarked,locationBookmarksStorageKey,readLocationBookmarks,toggleLocationBookmark,writeLocationBookmarks} from '../src/renderer/location-bookmarks.js';
import {readLastLoginMethod,writeLastLoginMethod} from '../src/renderer/login-method.js';
import {canContinueSheetConnection,ownsSheetAccess,sheetImportRange} from '../src/renderer/sheet-import.js';

test('cloud file results are accepted only for the current verified account', () => {
  assert.equal(isCurrentAccountFilesRequest(4, 4, 'user-a', 'user-a', true), true);
  assert.equal(isCurrentAccountFilesRequest(3, 4, 'user-a', 'user-a', true), false);
  assert.equal(isCurrentAccountFilesRequest(4, 4, 'user-a', 'user-b', true), false);
  assert.equal(isCurrentAccountFilesRequest(4, 4, 'user-a', 'user-a', false), false);
});

test('account file actions require the same verified account after async reads', () => {
  assert.equal(isCurrentVerifiedAccount('user-a', 'user-a', true), true);
  assert.equal(isCurrentVerifiedAccount('user-a', 'user-b', true), false);
  assert.equal(isCurrentVerifiedAccount('user-a', 'user-a', false), false);
});

test('switching away from a signed-in account reloads its in-memory workspace', () => {
  assert.equal(shouldReloadForAccountChange('user-a', 'user-b'), true);
  assert.equal(shouldReloadForAccountChange('user-a', null), true);
  assert.equal(shouldReloadForAccountChange(null, 'user-a'), false);
  assert.equal(shouldReloadForAccountChange('user-a', 'user-a'), false);
});

test('local Drive databases are isolated by account and guest scope', () => {
  assert.notEqual(driveDatabaseName('user-a'), driveDatabaseName('user-b'));
  assert.notEqual(driveDatabaseName('user-a'), driveDatabaseName(null));
  assert.match(driveDatabaseName('user/with:reserved'), /%2F/);
});

test('Google Sheet import range covers the tab grid and escapes apostrophes', () => {
  assert.equal(sheetImportRange('Rocket Data', {rowCount: 1000, columnCount: 26}), "'Rocket Data'!A1:Z1000");
  assert.equal(sheetImportRange("O'Brien", {rowCount: 10000, columnCount: 100}), "'O''Brien'!A1:CV10000");
});

test('Google Sheet import rejects tabs whose full grid exceeds the supported range', () => {
  assert.throws(() => sheetImportRange('Large', {rowCount: 10001, columnCount: 26}), /10,000-row/);
  assert.throws(() => sheetImportRange('Wide', {rowCount: 1000, columnCount: 101}), /100-column/);
  assert.throws(() => sheetImportRange('Unknown', {}), /Could not read/);
});

test('Google Sheet access cannot be reused by a different account', () => {
  assert.equal(ownsSheetAccess('user-a', 'user-a'), true);
  assert.equal(ownsSheetAccess('user-a', 'user-b'), false);
  assert.equal(ownsSheetAccess('user-a', null), false);
  assert.equal(ownsSheetAccess('', 'user-a'), false);
});

test('Google Sheets connection results are accepted only for the account that started them', () => {
  assert.equal(canContinueSheetConnection('user-a', 'user-a', 'user-a'), true);
  assert.equal(canContinueSheetConnection('user-a', 'user-a', null), false);
  assert.equal(canContinueSheetConnection('user-a', 'user-a', 'user-b'), false);
  assert.equal(canContinueSheetConnection('user-a', 'user-b', 'user-b'), false);
  assert.equal(canContinueSheetConnection(null, 'user-a', null), true);
  assert.equal(canContinueSheetConnection(null, 'user-a', 'user-a'), true);
  assert.equal(canContinueSheetConnection(null, 'user-a', 'user-b'), false);
});

test('flight time selection advances when its selected forecast expires', () => {
  assert.equal(nextForecastSelection([1000, 1900], '1000'), null);
  assert.equal(nextForecastSelection([1900, 2800], '1000'), '1900');
  assert.equal(nextForecastSelection([1900, 2800], ''), '1900');
  assert.equal(nextForecastSelection([], '1000'), null);
});

test('forecast defaults to the next minute and stays inside available forecast data', () => {
  assert.equal(defaultForecastMinute([900, 1800], 1001), '1020');
  assert.equal(defaultForecastMinute([900, 1800], 600), '900');
  assert.equal(defaultForecastMinute([900, 1800], 1790), '1800');
  assert.equal(defaultForecastMinute([900, 1800], 2000), null);
  assert.equal(defaultForecastMinute([], 1000), null);
});

test('Griffin, GA is the default launch site', () => {
  assert.equal(DEFAULT_LAUNCH_SITE.name, 'Griffin, GA');
  assert.ok(Math.abs(DEFAULT_LAUNCH_SITE.latitude - 33.2468) < 0.01);
  assert.ok(Math.abs(DEFAULT_LAUNCH_SITE.longitude - (-84.2641)) < 0.01);
});

test('bookmarked launch sites persist in separate guest and account scopes', () => {
  const values = new Map();
  const storage = {getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)};
  const griffin = DEFAULT_LAUNCH_SITE;
  const denver = {name:'Denver, CO',latitude:39.7392,longitude:-104.9903};
  const saved = toggleLocationBookmark([], griffin);
  assert.equal(writeLocationBookmarks('user-a', saved, storage), true);
  assert.equal(readLocationBookmarks('user-a', storage)[0].name, 'Griffin, GA');
  assert.deepEqual(readLocationBookmarks('user-b', storage), []);
  assert.deepEqual(readLocationBookmarks(null, storage), []);
  assert.equal(locationBookmarksStorageKey('user-a')===locationBookmarksStorageKey(null), false);
  assert.equal(isLocationBookmarked(saved, griffin), true);
  assert.deepEqual(toggleLocationBookmark(saved, griffin), []);
  assert.equal(writeLocationBookmarks(null, toggleLocationBookmark([], denver), storage), true);
  assert.equal(readLocationBookmarks(null, storage)[0].name, 'Denver, CO');
});

test('local forecast date and hour/minute convert through the launch timezone', () => {
  const epoch = localForecastTimeToEpoch('2025-11-05', '13', '07', 'America/New_York');
  assert.equal(forecastDateKeyAt(epoch, 'America/New_York'), '2025-11-05');
  assert.deepEqual(forecastClockAt(epoch, 'America/New_York'), {hour: '13', minute: '07'});
  assert.ok(Number.isNaN(localForecastTimeToEpoch('2025-03-09', '2', '30', 'America/New_York')));
  assert.ok(Number.isNaN(localForecastTimeToEpoch('2025-11-05', '', '07', 'America/New_York')));
});

test('minute forecast values interpolate inside 15-minute data and wrap wind direction', () => {
  assert.equal(interpolateForecastValue([0, 900, 1800], [0, 15, 30], 600), 10);
  assert.equal(interpolateForecastValue([0, 900], [350, 10], 450, true), 0);
  assert.equal(interpolateForecastValue([0, 900], [1, 2], 901), NaN);
});

test('last login method stores only the method name and ignores unknown values', () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.equal(writeLastLoginMethod('google', storage), true);
  assert.equal(readLastLoginMethod(storage), 'google');
  assert.equal(writeLastLoginMethod('password', storage), false);
  values.set('rocketry-lab-last-login-method', 'password');
  assert.equal(readLastLoginMethod(storage), null);
  assert.equal(readLastLoginMethod({getItem(){throw new Error('storage disabled');}}), null);
});
