export function isCurrentAccountFilesRequest(requestId, activeRequestId, requestUid, activeUid, emailVerified) {
  return requestId === activeRequestId && requestUid === activeUid && emailVerified === true;
}

export function isCurrentVerifiedAccount(ownerUid, activeUid, emailVerified) {
  return typeof ownerUid === 'string'
    && ownerUid.length > 0
    && ownerUid === String(activeUid || '')
    && emailVerified === true;
}

export function shouldReloadForAccountChange(previousUid, nextUid) {
  return Boolean(previousUid) && previousUid !== (nextUid || null);
}
