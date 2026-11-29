const DB_NAME = 'rocketry-lab-drive';

export function driveDatabaseName(ownerUid) {
  if (ownerUid === null || ownerUid === undefined || ownerUid === '') return `${DB_NAME}-guest`;
  const uid = String(ownerUid);
  if (uid.length > 128) throw new Error('This account has an invalid Drive ID.');
  return `${DB_NAME}-user-${encodeURIComponent(uid)}`;
}
