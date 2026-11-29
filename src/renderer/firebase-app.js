import { getApp, getApps, initializeApp } from 'firebase/app';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
};

export const firebaseConfigured = Boolean(config.apiKey && config.authDomain && config.projectId && config.appId);
export const firebaseStorageConfigured = Boolean(config.storageBucket);
let firebaseApp = null;
let firebaseSetupError = '';

if (firebaseConfigured) {
  try {
    firebaseApp = getApps().length ? getApp() : initializeApp(config);
  } catch (error) {
    firebaseSetupError = error?.message || 'Firebase could not be initialized.';
  }
}

export { firebaseApp };
export function getFirebaseSetupError() { return firebaseSetupError; }
export function getGooglePickerConfig() {
  const appId = String(firebaseApp?.options?.appId || '');
  return {
    apiKey: String(firebaseApp?.options?.apiKey || ''),
    projectNumber: appId.split(':')[1] || '',
  };
}
