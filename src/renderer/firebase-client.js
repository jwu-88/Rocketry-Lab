import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import { firebaseApp, firebaseStorageConfigured } from './firebase-app.js';

const MAX_FIRESTORE_FILE_BYTES = 650 * 1024;
const MAX_FIRESTORE_BASE64_CHARS = 890000;

let services = null;
let storageServicesPromise = null;
if (firebaseApp) {
  try {
    services = { db: getFirestore(firebaseApp), auth: getAuth(firebaseApp) };
  } catch {
    services = null;
  }
}

function assertCurrentVerifiedUser(uid) {
  const current = services?.auth.currentUser;
  if (!uid || current?.uid !== uid || !current.emailVerified) {
    throw new Error('Verify your email and stay signed in to this account, then try again.');
  }
}

function loadStorageServices() {
  if (!firebaseApp || !firebaseStorageConfigured) return Promise.reject(new Error('Firebase Storage is not configured for this app.'));
  if (!storageServicesPromise) {
    storageServicesPromise = import('firebase/storage').then(storage => ({
      ...storage,
      instance: storage.getStorage(firebaseApp),
    })).catch(error => {
      storageServicesPromise = null;
      throw error;
    });
  }
  return storageServicesPromise;
}

function accountFilePath(uid, id) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(id || ''))) throw new Error('This file has an invalid account ID.');
  return `users/${uid}/drive/${id}`;
}

export async function listAccountFiles(uid) {
  if (!services) throw new Error('Firebase is not configured for this app.');
  const ownerUid = String(uid || '');
  assertCurrentVerifiedUser(ownerUid);
  const snapshot = await getDocs(collection(services.db, 'users', ownerUid, 'driveFiles'));
  assertCurrentVerifiedUser(ownerUid);
  return snapshot.docs.map(entry => {
    const { dataBase64, ...metadata } = entry.data();
    return { id: entry.id, ...metadata };
  }).sort((a, b) => Number(b.modified || 0) - Number(a.modified || 0));
}

export async function uploadAccountFile(user, metadata, file, onProgress = () => {}) {
  if (!services) throw new Error('Firebase is not configured for this app.');
  const ownerUid = String(user?.uid || '');
  if (!ownerUid || !user?.emailVerified) throw new Error('Verify your email before saving files to your account.');
  assertCurrentVerifiedUser(ownerUid);
  if (!file || file.size > 1024 * 1024 * 1024) throw new Error('Account files are limited to 1 GB each.');
  const storagePath = accountFilePath(ownerUid, metadata.id);
  if (file.size > MAX_FIRESTORE_FILE_BYTES && !firebaseStorageConfigured) {
    throw new Error('Files over 650 KB need Firebase Storage. This project needs the Blaze plan for Storage.');
  }
  const metadataRef = doc(services.db, 'users', ownerUid, 'driveFiles', String(metadata.id));
  const contentRef = doc(services.db, 'users', ownerUid, 'driveFileContents', String(metadata.id));
  const previousRecord = await getDoc(metadataRef);
  assertCurrentVerifiedUser(ownerUid);
  const record = {
    id: String(metadata.id),
    name: String(metadata.name || file.name || 'rocket-file').slice(0, 240),
    type: String(metadata.type || file.type || 'application/octet-stream').slice(0, 127),
    size: file.size,
    modified: Number(metadata.modified) || Date.now(),
    lastModified: Number(metadata.lastModified) || Number(metadata.modified) || Date.now(),
  };
  if (file.size <= MAX_FIRESTORE_FILE_BYTES) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    assertCurrentVerifiedUser(ownerUid);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 32768, bytes.length)));
    }
    const dataBase64 = btoa(binary);
    if (dataBase64.length > MAX_FIRESTORE_BASE64_CHARS) throw new Error('This file is too large for a Firestore account save.');
    const embedded = { ...record, storagePath: '', firestoreContent: true, updatedAt: serverTimestamp() };
    const batch = writeBatch(services.db);
    batch.set(contentRef, { dataBase64, updatedAt: serverTimestamp() });
    batch.set(metadataRef, embedded);
    await batch.commit();
    assertCurrentVerifiedUser(ownerUid);
    const previousPath = previousRecord.exists() ? previousRecord.data().storagePath : '';
    if (previousPath === storagePath && firebaseStorageConfigured) {
      try {
        const storage = await loadStorageServices();
        assertCurrentVerifiedUser(ownerUid);
        await storage.deleteObject(storage.ref(storage.instance, previousPath));
      } catch {}
    }
    onProgress(1);
    return embedded;
  }

  const storage = await loadStorageServices();
  assertCurrentVerifiedUser(ownerUid);
  const destination = storage.ref(storage.instance, storagePath);
  const task = storage.uploadBytesResumable(destination, file, {
    contentType: record.type,
    customMetadata: { ownerUid, fileId: record.id },
  });
  await new Promise((resolve, reject) => {
    task.on('state_changed', snapshot => {
      if (services?.auth.currentUser?.uid !== ownerUid) {
        task.cancel();
        reject(new Error('Your account changed. The upload was stopped.'));
        return;
      }
      onProgress(snapshot.totalBytes ? snapshot.bytesTransferred / snapshot.totalBytes : 0);
    }, reject, resolve);
  });
  assertCurrentVerifiedUser(ownerUid);
  const storedRecord = { ...record, storagePath, updatedAt: serverTimestamp() };
  try {
    await setDoc(metadataRef, storedRecord);
    assertCurrentVerifiedUser(ownerUid);
  } catch (error) {
    if (!previousRecord.exists()) {
      try { await storage.deleteObject(destination); } catch {}
    }
    throw error;
  }
  if (previousRecord.exists() && previousRecord.data().firestoreContent) {
    try { await deleteDoc(contentRef); } catch {}
  }
  assertCurrentVerifiedUser(ownerUid);
  onProgress(1);
  return storedRecord;
}

function makeAvatarBlob(file) {
  return createImageBitmap(file).then(bitmap => new Promise((resolve, reject) => {
    try {
      const edge = 384;
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('This browser could not prepare the profile photo.');
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('This browser could not prepare the profile photo.')), 'image/webp', 0.86);
    } catch (error) {
      reject(error);
    } finally {
      bitmap.close?.();
    }
  }));
}

async function avatarBlobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 32768, bytes.length)));
  }
  return btoa(binary);
}

function avatarBase64ToBlob(dataBase64) {
  if (typeof dataBase64 !== 'string' || dataBase64.length > 700000) throw new Error('This profile photo is invalid.');
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: 'image/webp' });
}

export async function uploadProfilePhoto(user, file) {
  if (!services) throw new Error('Firebase is not configured for this app.');
  if (!user?.emailVerified) throw new Error('Verify your email before uploading a profile photo.');
  if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw new Error('Choose a JPEG, PNG, or WebP image under 10 MB.');
  }
  assertCurrentVerifiedUser(user.uid);
  if (typeof createImageBitmap !== 'function') throw new Error('This browser cannot resize profile photos.');
  const blob = await makeAvatarBlob(file);
  if (blob.size > 512 * 1024) throw new Error('This photo is too detailed. Choose a smaller image.');
  assertCurrentVerifiedUser(user.uid);
  if (firebaseStorageConfigured) {
    const storage = await loadStorageServices();
    assertCurrentVerifiedUser(user.uid);
    const avatarRef = storage.ref(storage.instance, `users/${user.uid}/profile/avatar.webp`);
    await storage.uploadBytes(avatarRef, blob, {
      contentType: 'image/webp',
      customMetadata: { ownerUid: user.uid, purpose: 'profile-photo' },
    });
  } else {
    const dataBase64 = await avatarBlobToBase64(blob);
    assertCurrentVerifiedUser(user.uid);
    await setDoc(doc(services.db, 'users', user.uid, 'profile', 'avatar'), {
      dataBase64,
      contentType: 'image/webp',
      updatedAt: serverTimestamp(),
    });
  }
  assertCurrentVerifiedUser(user.uid);
  return `rocket-profile:${firebaseStorageConfigured ? 'storage' : 'firestore'}:${user.uid}`;
}

export async function getProfilePhotoBlob(user) {
  if (!services) throw new Error('Profile photos are not available.');
  if (!user?.emailVerified) throw new Error('Verify your email to load this profile photo.');
  assertCurrentVerifiedUser(user.uid);
  const photoURL = String(user.photoURL || '');
  if (photoURL === `rocket-profile:firestore:${user.uid}`) {
    const snapshot = await getDoc(doc(services.db, 'users', user.uid, 'profile', 'avatar'));
    assertCurrentVerifiedUser(user.uid);
    if (!snapshot.exists()) throw new Error('This profile photo is no longer available.');
    const record = snapshot.data();
    if (record.contentType !== 'image/webp') throw new Error('This profile photo is invalid.');
    return avatarBase64ToBlob(record.dataBase64);
  }
  if (!firebaseStorageConfigured || (photoURL !== `rocket-profile:storage:${user.uid}` && photoURL !== `rocket-profile:${user.uid}`)) {
    throw new Error('This profile photo is no longer available.');
  }
  const storage = await loadStorageServices();
  assertCurrentVerifiedUser(user.uid);
  const avatarRef = storage.ref(storage.instance, `users/${user.uid}/profile/avatar.webp`);
  const blob = await storage.getBlob(avatarRef, 512 * 1024);
  assertCurrentVerifiedUser(user.uid);
  return blob;
}

export async function deleteAccountCloudData(user) {
  if (!services) throw new Error('Firebase is not configured for this app.');
  const uid = String(user?.uid || '');
  if (!uid) throw new Error('Sign in before deleting account data.');
  // App cloud saves and profile photos are only available to verified accounts.
  if (!user.emailVerified) return { filesDeleted: 0 };
  assertCurrentVerifiedUser(uid);
  const [fileSnapshot, contentSnapshot, profileSnapshot] = await Promise.all([
    getDocs(collection(services.db, 'users', uid, 'driveFiles')),
    getDocs(collection(services.db, 'users', uid, 'driveFileContents')),
    getDoc(doc(services.db, 'users', uid, 'profile', 'avatar')),
  ]);
  assertCurrentVerifiedUser(uid);

  const hasStoredDriveObjects = fileSnapshot.docs.some(entry => Boolean(entry.data().storagePath));
  const photoURL = String(user.photoURL || '');
  const hasStorageProfilePhoto = photoURL === `rocket-profile:storage:${uid}` || photoURL === `rocket-profile:${uid}`;
  if (!firebaseStorageConfigured && (hasStoredDriveObjects || hasStorageProfilePhoto)) {
    throw new Error('Firebase Storage is not available, so some account files could not be removed safely. Configure Storage and try again.');
  }

  if (firebaseStorageConfigured) {
    const storage = await loadStorageServices();
    assertCurrentVerifiedUser(uid);
    const objects = [];
    for (const entry of fileSnapshot.docs) {
      const metadata = entry.data();
      if (!metadata.storagePath) continue;
      const expectedPath = accountFilePath(uid, entry.id);
      if (metadata.storagePath !== expectedPath) throw new Error('An account file has an unexpected storage path. No account data was deleted.');
      objects.push(storage.ref(storage.instance, expectedPath));
    }
    objects.push(storage.ref(storage.instance, `users/${uid}/profile/avatar.webp`));
    for (let start = 0; start < objects.length; start += 8) {
      assertCurrentVerifiedUser(uid);
      await Promise.all(objects.slice(start, start + 8).map(async item => {
        try { await storage.deleteObject(item); }
        catch (error) { if (error?.code !== 'storage/object-not-found') throw error; }
      }));
    }
  }

  const references = [
    ...fileSnapshot.docs.map(entry => entry.ref),
    ...contentSnapshot.docs.map(entry => entry.ref),
    ...(profileSnapshot.exists() ? [profileSnapshot.ref] : []),
  ];
  for (let start = 0; start < references.length; start += 400) {
    assertCurrentVerifiedUser(uid);
    const batch = writeBatch(services.db);
    for (const reference of references.slice(start, start + 400)) batch.delete(reference);
    await batch.commit();
  }
  assertCurrentVerifiedUser(uid);
  return { filesDeleted: fileSnapshot.size };
}

export async function downloadAccountFile(user, metadata) {
  if (!services) throw new Error('Firebase is not configured for this app.');
  const ownerUid = String(user?.uid || '');
  if (!ownerUid || !user?.emailVerified) throw new Error('Verify your email before restoring account files.');
  assertCurrentVerifiedUser(ownerUid);
  const expectedPath = accountFilePath(ownerUid, metadata.id);
  if (metadata.storagePath === '') {
    if (!metadata.firestoreContent) throw new Error('This file is not stored in your account.');
    const snapshot = await getDoc(doc(services.db, 'users', ownerUid, 'driveFileContents', String(metadata.id)));
    assertCurrentVerifiedUser(ownerUid);
    if (!snapshot.exists()) throw new Error('This account file is no longer available.');
    const document = snapshot.data();
    const dataBase64 = document.dataBase64;
    if (typeof dataBase64 !== 'string' || dataBase64.length > MAX_FIRESTORE_BASE64_CHARS) throw new Error('This account file is invalid.');
    const binary = atob(dataBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return new File([bytes], String(metadata.name || 'rocket-file'), {
      type: String(metadata.type || 'application/octet-stream'),
      lastModified: Number(metadata.lastModified || metadata.modified) || Date.now(),
    });
  }
  if (metadata.storagePath !== expectedPath) throw new Error('This file is not stored in your account.');
  const storage = await loadStorageServices();
  assertCurrentVerifiedUser(ownerUid);
  const bytes = await storage.getBytes(storage.ref(storage.instance, expectedPath), 1024 * 1024 * 1024);
  assertCurrentVerifiedUser(ownerUid);
  return new File([bytes], String(metadata.name || 'rocket-file'), {
    type: String(metadata.type || 'application/octet-stream'),
    lastModified: Number(metadata.lastModified || metadata.modified) || Date.now(),
  });
}
