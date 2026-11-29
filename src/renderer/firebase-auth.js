import {
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  getAdditionalUserInfo,
  getAuth,
  getIdToken,
  GoogleAuthProvider,
  inMemoryPersistence,
  initializeAuth,
  linkWithCredential,
  linkWithPopup,
  linkWithRedirect,
  onAuthStateChanged,
  reauthenticateWithPopup,
  reauthenticateWithCredential,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithCredential,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  verifyBeforeUpdateEmail,
} from 'firebase/auth';
import { firebaseApp, getFirebaseSetupError } from './firebase-app.js';

const GOOGLE_SHEET_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

function isDesktopApp() {
  return Boolean(window.rocketryDesktop?.isDesktop);
}

const authPersistence = isDesktopApp() ? inMemoryPersistence : browserLocalPersistence;

async function prepareAuth() {
  if (auth) await setPersistence(auth, authPersistence);
}

async function desktopGoogleCredential({ sheets = false } = {}) {
  const result = await window.rocketryDesktop.authorizeGoogle({ includeSheets: sheets });
  if (!result?.idToken || (sheets && !result?.accessToken)) throw new Error('Google did not return the required sign-in data. Try again.');
  const accessToken = sheets ? String(result.accessToken) : '';
  return {
    credential: GoogleAuthProvider.credential(String(result.idToken), accessToken || null),
    accessToken,
    expiresIn: Math.max(0, Number(result.expiresIn) || 0),
  };
}

let auth = null;
let authSetupError = '';
try {
  if (firebaseApp) {
    if (isDesktopApp()) {
      try { auth = initializeAuth(firebaseApp, { persistence: inMemoryPersistence }); }
      catch (error) {
        if (error?.code !== 'auth/already-initialized') throw error;
        auth = getAuth(firebaseApp);
      }
    } else auth = getAuth(firebaseApp);
    setPersistence(auth, authPersistence).catch(() => {});
  }
} catch (error) {
  authSetupError = error?.message || 'Firebase Authentication could not be initialized.';
}

export const firebaseReady = Boolean(auth);
export function getFirebaseAuthError() { return authSetupError || getFirebaseSetupError(); }
export function subscribeToAccount(callback) {
  if (!auth) return () => {};
  return onAuthStateChanged(auth, callback);
}

export async function createAccount(email, password, displayName) {
  if (!auth) throw new Error('Firebase is not configured for this app.');
  await prepareAuth();
  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName.trim()) await updateProfile(credential.user, { displayName: displayName.trim().slice(0, 80) });
  await sendEmailVerification(credential.user);
  return credential.user;
}

export async function signInAccount(email, password) {
  if (!auth) throw new Error('Firebase is not configured for this app.');
  await prepareAuth();
  return (await signInWithEmailAndPassword(auth, email.trim(), password)).user;
}

function googleProvider({ sheets = false } = {}) {
  const provider = new GoogleAuthProvider();
  // Grants full control only over files the user opens with Rocketry Lab through Google Picker.
  if (sheets) provider.addScope(GOOGLE_SHEET_FILE_SCOPE);
  provider.setCustomParameters({ prompt: sheets ? 'consent select_account' : 'select_account' });
  return provider;
}

export async function signInWithGoogle() {
  if (!auth) throw new Error('Firebase is not configured for this app.');
  await prepareAuth();
  if (isDesktopApp()) {
    const { credential } = await desktopGoogleCredential();
    const result = await signInWithCredential(auth, credential);
    return { user: result.user, isNewUser: Boolean(getAdditionalUserInfo(result)?.isNewUser) };
  }
  const provider = googleProvider();
  try {
    const result = await signInWithPopup(auth, provider);
    return { user: result.user, isNewUser: Boolean(getAdditionalUserInfo(result)?.isNewUser) };
  } catch (error) {
    if (error?.code !== 'auth/popup-blocked') throw error;
    await signInWithRedirect(auth, provider);
    return null;
  }
}

export async function connectGoogleSheets(user) {
  if (!auth) throw new Error('Firebase is not configured for this app.');
  await prepareAuth();
  if (isDesktopApp()) {
    const { credential, accessToken, expiresIn } = await desktopGoogleCredential({ sheets: true });
    const activeUser = auth.currentUser || user || null;
    let result;
    if (!activeUser) result = await signInWithCredential(auth, credential);
    else if (activeUser.providerData?.some(item => item.providerId === 'google.com')) result = await reauthenticateWithCredential(activeUser, credential);
    else result = await linkWithCredential(activeUser, credential);
    return {
      user: result.user,
      accessToken,
      expiresIn,
      isNewUser: Boolean(getAdditionalUserInfo(result)?.isNewUser),
    };
  }
  const provider = googleProvider({ sheets: true });
  const activeUser = auth.currentUser || user || null;
  let result;
  if (!activeUser) {
    result = await signInWithPopup(auth, provider);
  } else if (activeUser.providerData?.some(item => item.providerId === 'google.com')) {
    result = await reauthenticateWithPopup(activeUser, provider);
  } else {
    result = await linkWithPopup(activeUser, provider);
  }
  const oauthCredential = GoogleAuthProvider.credentialFromResult(result);
  if (!oauthCredential?.accessToken) throw new Error('Google did not return an access token for the selected sheet.');
  return {
    user: result.user,
    accessToken: oauthCredential.accessToken,
    expiresIn: 3600,
    isNewUser: Boolean(getAdditionalUserInfo(result)?.isNewUser),
  };
}

export async function linkGoogleAccount(user) {
  if (!auth || !user) throw new Error('Sign in before connecting Google.');
  await prepareAuth();
  if (isDesktopApp()) {
    const { credential } = await desktopGoogleCredential();
    return (await linkWithCredential(user, credential)).user;
  }
  const provider = googleProvider();
  try {
    return (await linkWithPopup(user, provider)).user;
  } catch (error) {
    if (error?.code !== 'auth/popup-blocked') throw error;
    await linkWithRedirect(user, provider);
    return null;
  }
}

export async function refreshAccount(user) {
  if (!user) return null;
  await reload(user);
  const refreshed = auth?.currentUser || user;
  await getIdToken(refreshed, true);
  return refreshed;
}

export async function reauthenticateAccount(user, password = '') {
  if (!auth || !user?.uid) throw new Error('Sign in before changing account settings.');
  if (auth.currentUser?.uid !== user.uid) throw new Error('Your account changed. Reload and try again.');
  const providers = new Set((user.providerData || []).map(item => item.providerId));
  if (providers.has('password') && String(password || '')) {
    const credential = EmailAuthProvider.credential(user.email || '', String(password));
    return (await reauthenticateWithCredential(user, credential)).user;
  }
  if (providers.has('google.com')) {
    if (isDesktopApp()) {
      const { credential } = await desktopGoogleCredential();
      return (await reauthenticateWithCredential(user, credential)).user;
    }
    return (await reauthenticateWithPopup(user, googleProvider())).user;
  }
  if (providers.has('password')) throw new Error('Enter your current password to continue.');
  throw new Error('This sign-in method cannot confirm your identity here. Sign out and sign in again, then retry.');
}

export async function updateAccountProfile(user, profile) {
  if (!auth || !user?.uid || auth.currentUser?.uid !== user.uid) throw new Error('Your account changed. Reload and try again.');
  const updates = {};
  if (Object.hasOwn(profile || {}, 'displayName')) {
    const displayName = String(profile.displayName || '').trim();
    if (!displayName || displayName.length > 80) throw new Error('Name must be between 1 and 80 characters.');
    updates.displayName = displayName;
  }
  if (Object.hasOwn(profile || {}, 'photoURL')) {
    const photoURL = profile.photoURL == null ? null : String(profile.photoURL);
    const privatePhoto = [
      `rocket-profile:storage:${user.uid}`,
      `rocket-profile:firestore:${user.uid}`,
      `rocket-profile:${user.uid}`,
    ].includes(photoURL);
    if (photoURL && !privatePhoto && (!photoURL.startsWith('https://') || photoURL.length > 2048)) throw new Error('This profile photo link is invalid.');
    updates.photoURL = photoURL;
  }
  if (!Object.keys(updates).length) return user;
  await updateProfile(user, updates);
  return auth.currentUser?.uid === user.uid ? auth.currentUser : user;
}

export async function requestAccountEmailChange(user, newEmail, password = '') {
  if (!auth || !user?.uid || auth.currentUser?.uid !== user.uid) throw new Error('Your account changed. Reload and try again.');
  const email = String(newEmail || '').trim();
  if (!email || email.length > 254) throw new Error('Enter a valid email address.');
  await reauthenticateAccount(user, password);
  await verifyBeforeUpdateEmail(user, email);
}

export async function deleteAuthenticatedAccount(user) {
  if (!auth || !user?.uid || auth.currentUser?.uid !== user.uid) throw new Error('Your account changed. Reload and try again.');
  await deleteUser(user);
}

export async function resendAccountVerification(user) {
  if (!user) throw new Error('Sign in to resend the verification email.');
  await sendEmailVerification(user);
}

export async function requestPasswordReset(email) {
  if (!auth) throw new Error('Firebase is not configured for this app.');
  await sendPasswordResetEmail(auth, email.trim());
}

export async function signOutAccount() {
  if (auth) await signOut(auth);
}
