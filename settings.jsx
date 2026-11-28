import React, { useEffect, useRef, useState } from 'react';
import {
  deleteAuthenticatedAccount,
  reauthenticateAccount,
  requestAccountEmailChange,
  updateAccountProfile,
} from './firebase-auth.js';
import { APPEARANCE_OPTIONS } from './appearance-preferences.js';
import ProfilePhoto from './profile-photo.jsx';

const AccountPage = React.lazy(() => import('./account.jsx'));

function initials(user) {
  const name = String(user?.displayName || '').trim();
  if (name) {
    const parts = name.split(/\s+/);
    return (parts.length > 1 ? parts[0][0] + parts.at(-1)[0] : parts[0][0]).toUpperCase();
  }
  return String(user?.email || 'A').slice(0, 1).toUpperCase();
}

function explainError(error) {
  const code = error?.code || '';
  if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') return 'The password did not match this account.';
  if (code === 'auth/requires-recent-login') return 'Confirm your identity and try again.';
  if (code === 'auth/email-already-in-use') return 'That email is already connected to another account.';
  if (code === 'auth/invalid-email') return 'Enter a valid email address.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Try again later.';
  if (code === 'auth/popup-closed-by-user') return 'Identity confirmation was canceled.';
  if (code === 'auth/popup-blocked') return 'Allow the Google sign-in window, then try again.';
  if (code === 'storage/unauthorized' || code === 'permission-denied') return 'Firebase rules blocked this change. Check the account rules.';
  if (code === 'storage/bucket-not-found' || code === 'storage/unknown') return 'Firebase Storage is not available for this project.';
  return error?.message || 'Could not save this setting. Try again.';
}

function hasProvider(user, id) {
  return user?.providerData?.some(provider => provider.providerId === id) || false;
}

const APPEARANCE_LABELS = { dark: 'Black', blue: 'Night blue', light: 'Light' };

export default function SettingsPage({ user, appearance, onAppearanceChange, onUserChange, getWorkspaceRocket, workspaceAvailable, onOpenRocket }) {
  const [settingsView, setSettingsView] = useState('preferences');
  const [displayName, setDisplayName] = useState(user?.displayName || '');
  const [email, setEmail] = useState('');
  const [emailPassword, setEmailPassword] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [status, setStatus] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePhrase, setDeletePhrase] = useState('');
  const [deleting, setDeleting] = useState(false);
  const dialogRef = useRef(null);
  const photoInputRef = useRef(null);
  const currentUser = useRef(user);
  currentUser.current = user;
  const passwordProvider = hasProvider(user, 'password');
  const googleProvider = hasProvider(user, 'google.com');

  useEffect(() => {
    setDisplayName(user?.displayName || '');
    setEmail('');
    setStatus('');
    setErrorMessage('');
  }, [user?.uid]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (deleteOpen && !dialog.open) dialog.showModal();
    if (!deleteOpen && dialog.open) dialog.close();
  }, [deleteOpen]);

  async function saveProfile(event) {
    event.preventDefault();
    setSavingProfile(true);
    setStatus('');
    setErrorMessage('');
    const uid = user?.uid;
    try {
      const updated = await updateAccountProfile(user, { displayName });
      if (currentUser.current?.uid !== uid) return;
      onUserChange?.({ ...updated, displayName: displayName.trim() });
      setStatus('Name saved.');
    } catch (error) {
      if (currentUser.current?.uid === uid) setErrorMessage(explainError(error));
    } finally {
      if (currentUser.current?.uid === uid) setSavingProfile(false);
    }
  }

  async function saveEmail(event) {
    event.preventDefault();
    const normalizedEmail = email.trim();
    if (normalizedEmail.toLowerCase() === String(user?.email || '').toLowerCase()) {
      setStatus('This is already your account email.');
      setErrorMessage('');
      return;
    }
    setSavingEmail(true);
    setStatus('');
    setErrorMessage('');
    const uid = user?.uid;
    try {
      await requestAccountEmailChange(user, normalizedEmail, emailPassword);
      if (currentUser.current?.uid !== uid) return;
      setEmailPassword('');
      setStatus(`Check ${normalizedEmail} to confirm the change. Your current email stays active until then.`);
    } catch (error) {
      if (currentUser.current?.uid === uid) setErrorMessage(explainError(error));
    } finally {
      if (currentUser.current?.uid === uid) setSavingEmail(false);
    }
  }

  async function uploadPhoto(file) {
    if (!file || !user?.uid) return;
    const uid = user.uid;
    setUploadingPhoto(true);
    setStatus('');
    setErrorMessage('');
    try {
      const { uploadProfilePhoto } = await import('./firebase-client.js');
      const photoURL = await uploadProfilePhoto(user, file);
      if (currentUser.current?.uid !== uid) return;
      const updated = await updateAccountProfile(user, { photoURL });
      if (currentUser.current?.uid !== uid) return;
      onUserChange?.({ ...updated, photoURL });
      setStatus('Profile photo saved.');
    } catch (error) {
      if (currentUser.current?.uid === uid) setErrorMessage(explainError(error));
    } finally {
      if (currentUser.current?.uid === uid) setUploadingPhoto(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  }

  async function deleteAccount(event) {
    event.preventDefault();
    if (deletePhrase !== 'DELETE') return;
    const uid = user?.uid;
    setDeleting(true);
    setStatus('');
    setErrorMessage('');
    try {
      await reauthenticateAccount(user, deletePassword);
      if (currentUser.current?.uid !== uid) throw new Error('Your account changed. Reload and try again.');
      setStatus('Removing account files…');
      const { deleteAccountCloudData } = await import('./firebase-client.js');
      await deleteAccountCloudData(user);
      if (currentUser.current?.uid !== uid) throw new Error('Your account changed. Reload and try again.');
      setStatus('Removing this browser’s Drive…');
      const { deleteLocalDriveDatabase } = await import('./drive.jsx');
      await deleteLocalDriveDatabase(uid);
      if (currentUser.current?.uid !== uid) throw new Error('Your account changed. Reload and try again.');
      setStatus('Closing account…');
      const { clearAppearancePreference } = await import('./appearance-preferences.js');
      clearAppearancePreference(uid);
      await deleteAuthenticatedAccount(user);
      onUserChange?.(null);
      setDeleteOpen(false);
    } catch (error) {
      if (currentUser.current?.uid === uid) setErrorMessage(explainError(error));
    } finally {
      if (currentUser.current?.uid === uid) setDeleting(false);
      setDeletePassword('');
    }
  }

  function closeDeleteDialog() {
    if (deleting) return;
    setDeleteOpen(false);
    setDeletePhrase('');
    setDeletePassword('');
    setErrorMessage('');
  }

  return <section className="settings-page" aria-labelledby="settings-title">
    <header className="settings-title"><h1 id="settings-title">Settings</h1>
      <nav className="settings-tabs" aria-label="Settings sections">
        <button type="button" aria-current={settingsView === 'preferences' ? 'page' : undefined} className={settingsView === 'preferences' ? 'active' : ''} onClick={() => setSettingsView('preferences')}>Preferences</button>
        <button type="button" aria-current={settingsView === 'account' ? 'page' : undefined} className={settingsView === 'account' ? 'active' : ''} onClick={() => setSettingsView('account')}>Account</button>
      </nav>
    </header>
    {settingsView === 'account' ? <div className="settings-account-view">
      <React.Suspense fallback={<div className="route-loading" role="status">Loading account…</div>}>
        <AccountPage user={user} onUserChange={onUserChange} getWorkspaceRocket={getWorkspaceRocket} workspaceAvailable={workspaceAvailable} onOpenRocket={onOpenRocket} embedded/>
      </React.Suspense>
    </div> : user ? <div className="settings-sections">
      <section className="settings-section appearance-panel" aria-labelledby="appearance-title">
        <div className="settings-section-title"><h2 id="appearance-title">Appearance</h2></div>
        <fieldset className="appearance-options">
          <legend className="sr-only">Choose an appearance</legend>
          {APPEARANCE_OPTIONS.map(option => <label className={`appearance-option ${appearance === option ? 'selected' : ''}`} key={option}>
            <input type="radio" name="appearance" value={option} checked={appearance === option} onChange={() => onAppearanceChange?.(option)}/>
            <span className={`appearance-swatch ${option}`} aria-hidden="true"/>
            <span className="appearance-option-copy"><strong>{APPEARANCE_LABELS[option]}</strong></span>
          </label>)}
        </fieldset>
      </section>

      <section className="settings-section profile-panel" aria-labelledby="profile-title">
        <div className="settings-section-title"><h2 id="profile-title">Profile</h2><p>{user.emailVerified ? 'Verified account' : 'Email not verified'}</p></div>
        <div className="settings-profile-fields">
          <div className="settings-photo-row">
            <span className="settings-avatar"><ProfilePhoto user={user} alt="" fallback={initials(user)}/></span>
            <div className="settings-photo-copy"><strong>{user.displayName || user.email || 'Rocketry Lab account'}</strong></div>
            <label className={`secondary settings-photo-button ${!user.emailVerified ? 'disabled' : ''}`}>
              {uploadingPhoto ? 'Saving…' : user.photoURL ? 'Change photo' : 'Add photo'}
              <input ref={photoInputRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={event => uploadPhoto(event.target.files?.[0])} disabled={uploadingPhoto || !user.emailVerified}/>
            </label>
          </div>
          <form className="settings-form settings-name-form" onSubmit={saveProfile}>
            <label>Display name<input value={displayName} onChange={event => setDisplayName(event.target.value)} maxLength={80} autoComplete="name" required/></label>
            <button type="submit" disabled={savingProfile || displayName.trim() === String(user.displayName || '').trim()}>{savingProfile ? 'Saving…' : 'Save name'}</button>
          </form>
        </div>
      </section>

      <section className="settings-section email-panel" aria-labelledby="email-title">
        <div className="settings-section-title"><h2 id="email-title">Email</h2></div>
        <div className="settings-email-fields">
          <div className="settings-current-email"><span>Current</span><strong>{user.email || 'No email on file'}</strong></div>
          {!user.emailVerified && <p className="settings-help">Verify your email to save cloud data.</p>}
          <form className="settings-form" onSubmit={saveEmail}>
            <label>New email<input type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" maxLength={254} required/></label>
            {passwordProvider&&<label>Current password<input type="password" value={emailPassword} onChange={event => setEmailPassword(event.target.value)} autoComplete="current-password" required={!googleProvider}/></label>}
            {googleProvider&&<p className="settings-help">Confirm this change with Google.</p>}
            <button type="submit" disabled={savingEmail || email.trim().toLowerCase() === String(user.email || '').toLowerCase()}>{savingEmail ? 'Sending…' : 'Send verification'}</button>
          </form>
        </div>
      </section>

      <section className="settings-section settings-section-danger delete-panel" aria-labelledby="delete-title">
        <div className="settings-section-title"><h2 id="delete-title">Delete account</h2></div>
        <div className="settings-delete-copy">
          <p>Removes the account and cloud saves. Local copies on other devices remain.</p>
          <button type="button" className="danger-button" onClick={() => { setDeletePhrase(''); setDeletePassword(''); setErrorMessage(''); setDeleteOpen(true); }}>Delete account</button>
        </div>
      </section>
    </div> : <p className="settings-status" role="status">Sign in from Account to change your settings.</p>}
    {!deleteOpen && (status || errorMessage) && <p className={`settings-feedback ${errorMessage ? 'error' : ''}`} role={errorMessage ? 'alert' : 'status'}>{errorMessage || status}</p>}

    {user && <dialog ref={dialogRef} className="settings-delete-dialog" aria-labelledby="delete-dialog-title" onCancel={event => { event.preventDefault(); closeDeleteDialog(); }} onClick={event => { if (event.target === event.currentTarget) closeDeleteDialog(); }}>
      <form onSubmit={deleteAccount}>
        <span className="settings-danger-label">PERMANENT ACTION</span>
        <h2 id="delete-dialog-title">Delete this account?</h2>
        <p>This removes the account, cloud saves, and this browser’s Drive. Other devices keep local copies. Enter <strong>DELETE</strong> to continue.</p>
        <label>Type DELETE<input value={deletePhrase} onChange={event => setDeletePhrase(event.target.value)} autoComplete="off" autoFocus required/></label>
        {passwordProvider&&<label>Current password<input type="password" value={deletePassword} onChange={event => setDeletePassword(event.target.value)} autoComplete="current-password" required={!googleProvider}/></label>}
        {googleProvider&&<p className="settings-help">Google will ask you to confirm your identity.</p>}
        {errorMessage&&<p className="settings-feedback error" role="alert">{errorMessage}</p>}
        <div className="settings-delete-actions"><button type="button" className="secondary" onClick={closeDeleteDialog} disabled={deleting}>Cancel</button><button type="submit" className="danger-button" disabled={deleting || deletePhrase !== 'DELETE'}>{deleting ? 'Deleting…' : 'Delete account'}</button></div>
      </form>
    </dialog>}
  </section>;
}
