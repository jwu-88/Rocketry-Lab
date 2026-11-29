export const MAX_SHEET_ROWS = 10_000;
export const MAX_SHEET_COLUMNS = 100;

export function ownsSheetAccess(authorizedUid, activeUid) {
  return typeof authorizedUid === 'string' && authorizedUid.length > 0 && authorizedUid === String(activeUid || '');
}

export function canContinueSheetConnection(startingUid, authorizedUid, activeUid) {
  const starting = String(startingUid || '');
  const authorized = String(authorizedUid || '');
  const active = String(activeUid || '');
  if (!authorized) return false;
  if (starting) return starting === authorized && active === starting;
  return !active || active === authorized;
}

function columnName(value) {
  let column = Math.trunc(Number(value));
  let name = '';
  while (column > 0) {
    const remainder = (column - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    column = Math.floor((column - 1) / 26);
  }
  return name;
}

export function sheetImportRange(title, gridProperties) {
  const rowCount = Number(gridProperties?.rowCount);
  const columnCount = Number(gridProperties?.columnCount);
  if (!Number.isInteger(rowCount) || !Number.isInteger(columnCount) || rowCount < 1 || columnCount < 1) {
    throw new Error('Could not read this tab’s size. Choose another tab and try again.');
  }
  if (rowCount > MAX_SHEET_ROWS || columnCount > MAX_SHEET_COLUMNS) {
    throw new Error('This tab exceeds the 10,000-row or 100-column import limit. Trim it before importing.');
  }
  const escapedTitle = String(title || 'Sheet').replaceAll("'", "''");
  return `'${escapedTitle}'!A1:${columnName(columnCount)}${rowCount}`;
}
