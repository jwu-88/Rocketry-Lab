import React, { useEffect, useRef, useState } from 'react';
import {
  createAccount,
  firebaseReady,
  linkGoogleAccount,
  refreshAccount,
  requestPasswordReset,
  resendAccountVerification,
  signInAccount,
  signInWithGoogle,
  signOutAccount,
} from './firebase-auth.js';
import { firebaseStorageConfigured } from './firebase-app.js';
import { driveRecordAsFile, listDriveFiles, saveDriveFile } from './drive.jsx';
import { isCurrentAccountFilesRequest, isCurrentVerifiedAccount } from './account-request.js';
import { readLastLoginMethod, writeLastLoginMethod } from './login-method.js';
import ProfilePhoto from './profile-photo.jsx';

const GOOGLE_DESKTOP_ERROR_MESSAGES = new Set([
  'Google sign-in was canceled. You can try again.',
  'Your Google account policy blocked this sign-in. Try another account or contact your administrator.',
  'Google requires sign-in to open in your default browser. Return to Rocketry Lab after choosing an account.',
  'The Google Desktop sign-in client is no longer active. Restore or replace it in Google Cloud.',
  'Google could not verify the Desktop sign-in client. Rebuild the app with the current client settings.',
  'Google could not verify this sign-in code. Start again; if it keeps happening, check the Desktop client setup.',
  'Google rejected the sign-in request. Check the Desktop client and its callback settings.',
  'Google requires the Desktop client credential to finish sign-in. The app needs updated sign-in settings.',
  'Google rejected the requested sign-in permissions. Review the app’s OAuth permissions.',
  'This Google app is limited to accounts in its organization. Check the app audience settings.',
  'Google rejected the app’s return address. Check that the app is using a Desktop OAuth client.',
  'Google sign-in is temporarily unavailable. Check your connection and try again.',
  'Google has not authorized this Desktop client. Review its status in Google Cloud.',
  'Google could not finish sign-in. Try again.',
  'Google could not finish sign-in. Try again, and check the Desktop OAuth client if it continues.',
  'Google sign-in timed out while checking your account. Check your connection and try again.',
  'Could not reach Google to finish sign-in. Check your connection and try again.',
]);

function humanError(error, authMethod = '') {
  const code = error?.code || '';
  const message = String(error?.message || '');
  if (authMethod === 'google' && code === 'auth/invalid-credential') return 'Firebase rejected the Google sign-in. Check that Google sign-in is enabled for this app’s Firebase project.';
  if (!code) {
    const desktopMessage = message.replace(/^Error invoking remote method 'rocketry:authorize-google': Error: /, '');
    if (GOOGLE_DESKTOP_ERROR_MESSAGES.has(desktopMessage)) return desktopMessage;
    if (message.includes('Google sign-in is not configured for this app')) return 'Google sign-in is not set up in this app build. Use email or update the desktop sign-in settings.';
    if (message.includes('Google sign-in timed out')) return 'Google sign-in timed out. Try again.';
    if (message.includes('Google sign-in was cancelled')) return 'Google sign-in was canceled. You can try again any time.';
    if (message.includes('Google sign-in setup is invalid')) return 'Google sign-in could not validate the desktop OAuth client. Check its type and redirect settings.';
    if (message.includes('Google could not complete sign-in')) return 'Google did not finish the sign-in. Check your connection and desktop OAuth settings, then try again.';
    if (message.includes('Google returned an incomplete or unverified')) return 'Google returned an incomplete sign-in response. Try again.';
    if (message.includes('Google did not return the required sign-in data')) return 'Google did not return the sign-in details. Try again, and check the desktop OAuth client if it keeps happening.';
    if (message.includes('Could not open your web browser')) return 'Could not open your browser for Google sign-in.';
    if (message.includes('Could not start the local sign-in return point')) return 'Could not start the secure sign-in return point. Restart Rocketry Lab and try again.';
    if (message.includes('Google sign-in expired')) return 'Google sign-in expired. Try again.';
    if (message.includes('Firebase is not configured for this app')) return 'Account sign-in is not configured in this app build.';
    if (message.includes('Firebase Authentication could not be initialized')) return 'Firebase sign-in could not start. Check the app’s Firebase settings.';
  }
  if (String(error?.message || '').includes('Google sign-in is not configured for this app')) return 'Google sign-in is not available in this app build. Use email to continue.';
  if (code === 'auth/configuration-not-found') return 'Google sign-in is not configured yet. Firebase needs a public support email to finish setup.';
  if (code === 'auth/invalid-api-key') return 'Firebase app settings are invalid. Check the Firebase app configuration.';
  if (code === 'auth/email-already-in-use') return 'Could not create the account. Try signing in or use another email.';
  if (code === 'auth/invalid-email') return 'Enter a valid email address.';
  if (code === 'auth/invalid-credential' || code === 'auth/user-not-found' || code === 'auth/wrong-password') return 'Email or password is incorrect.';
  if (code === 'auth/weak-password') return 'Use a password with at least 6 characters.';
  if (code === 'auth/too-many-requests') return 'Too many attempts. Try again later.';
  if (code === 'auth/operation-not-allowed') return 'Enable this sign-in method in Firebase Authentication.';
  if (code === 'auth/unauthorized-domain') return 'Add this app’s domain to Firebase Authentication’s authorized domains.';
  if (code === 'auth/popup-closed-by-user') return 'Google sign-in was canceled.';
  if (code === 'auth/popup-blocked') return 'Allow pop-ups for Google sign-in, then try again.';
  if (code === 'auth/cancelled-popup-request') return 'A Google sign-in window is already open.';
  if (code === 'auth/account-exists-with-different-credential') return 'This email already has an account. Sign in with it, then connect Google from Account.';
  if (code === 'auth/provider-already-linked') return 'Google is already connected to this account.';
  if (code === 'auth/credential-already-in-use') return 'This Google account is connected to another Rocketry Lab account.';
  if (code === 'auth/network-request-failed') return 'Network error. Check your connection and try again.';
  if (code === 'storage/unauthorized' || code === 'permission-denied') return 'Firebase access rules blocked this transfer. Check the account rules.';
  if (code === 'storage/bucket-not-found' || code === 'storage/unknown') return 'Firebase Storage is not available for this project yet.';
  if (code === 'storage/quota-exceeded') return 'Firebase Storage quota is unavailable. Check the project billing plan.';
  if (code) return 'Firebase could not complete this request. Try again.';
  return 'Something went wrong. Try again.';
}

function fileSize(bytes) {
  if (!Number.isFinite(Number(bytes))) return '—';
  const size = Number(bytes);
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function isRocket(item) { return String(item.name || '').toLowerCase().endsWith('.ork'); }
function hasGoogleProvider(user) { return user?.providerData?.some(provider => provider.providerId === 'google.com'); }

function GoogleMark() {
  return <svg className="google-mark" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#4285F4" d="M43.6 24.5c0-1.4-.1-2.7-.4-4H24v7.6h11a9.5 9.5 0 0 1-4.1 6.2v5h6.6c3.9-3.6 6.1-8.7 6.1-14.8Z"/>
    <path fill="#34A853" d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.6-5c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2C9.2 39.6 16 44 24 44Z"/>
    <path fill="#FBBC05" d="M12.6 27.8a12 12 0 0 1 0-7.6V15H5.8a20 20 0 0 0 0 18Z"/>
    <path fill="#EA4335" d="M24 11.8c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 5.8 29.5 4 24 4 16 4 9.2 8.4 5.8 15l6.8 5.2c1.6-4.8 6.1-8.4 11.4-8.4Z"/>
  </svg>;
}

export default function AccountPage({ user, onUserChange, onAuthenticated, entryMode = false, getWorkspaceRocket, workspaceAvailable, onOpenRocket, embedded = false }) {
  const [mode, setMode] = useState('signin');
  const [emailExpanded, setEmailExpanded] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState('');
  const [lastMethod, setLastMethod] = useState(readLastLoginMethod);
  const [googleSetup, setGoogleSetup] = useState(() => window.rocketryDesktop?.isDesktop ? 'checking' : 'ready');
  const [busy, setBusy] = useState(false);
  const [cloudFiles, setCloudFiles] = useState([]);
  const [cloudFilesUser, setCloudFilesUser] = useState(null);
  const [cloudLoading, setCloudLoading] = useState(false);
  const [operation, setOperation] = useState('');
  const [progress, setProgress] = useState(0);
  const cloudRequest = useRef(0);
  const currentUser = useRef(user);
  currentUser.current = user;
  const visibleCloudFiles = user?.emailVerified && cloudFilesUser === user?.uid ? cloudFiles : [];

  useEffect(() => {
    const api = window.rocketryDesktop;
    if (!api?.isDesktop || typeof api.getGoogleOAuthStatus !== 'function') return;
    let active = true;
    api.getGoogleOAuthStatus().then(result => {
      if (!active) return;
      setGoogleSetup(result?.configured ? 'ready' : 'unavailable');
    }).catch(() => { if (active) setGoogleSetup('unavailable'); });
    return () => { active = false; };
  }, []);

  async function refreshCloud(uid = user?.uid) {
    if (!uid || !user?.emailVerified) return;
    const request = ++cloudRequest.current;
    const isCurrent = () => isCurrentAccountFilesRequest(request, cloudRequest.current, uid, currentUser.current?.uid, currentUser.current?.emailVerified);
    setCloudLoading(true);
    try {
      const { listAccountFiles } = await import('./firebase-client.js');
      const files = await listAccountFiles(uid);
      if (!isCurrent()) return;
      setCloudFiles(files);
      setCloudFilesUser(uid);
      setStatus('');
    } catch (error) {
      if (isCurrent()) setStatus(humanError(error));
    } finally {
      if (isCurrent()) setCloudLoading(false);
    }
  }

  useEffect(() => {
    cloudRequest.current += 1;
    setStatus('');
    if (user?.emailVerified) refreshCloud(user.uid);
    else {
      setCloudFiles([]);
      setCloudFilesUser(null);
      setCloudLoading(false);
    }
    return () => { cloudRequest.current += 1; };
  }, [user?.uid, user?.emailVerified]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true); setStatus('');
    try {
      const account = mode === 'signup'
        ? await createAccount(email, password, name)
        : await signInAccount(email, password);
      writeLastLoginMethod('email');
      setLastMethod('email');
      onUserChange(account);
      if (!entryMode) onAuthenticated?.(account);
      setPassword('');
      if (mode === 'signup') setStatus('Check your email to verify this account.');
    } catch (error) { setStatus(humanError(error)); }
    finally { setBusy(false); }
  }

  async function googleSignIn() {
    setBusy(true); setStatus('');
    try {
      const result = await signInWithGoogle();
      if (result?.user) {
        writeLastLoginMethod('google');
        setLastMethod('google');
        onUserChange(result.user);
        if (!entryMode) onAuthenticated?.(result.user);
        if (result.isNewUser) setStatus('Account created.');
      }
      else {
        writeLastLoginMethod('google');
        setLastMethod('google');
        setStatus('Opening Google sign-in…');
      }
    } catch (error) {
      const message = humanError(error, 'google');
      setStatus(message);
    }
    finally { setBusy(false); }
  }

  async function connectGoogle() {
    setBusy(true); setStatus('');
    try {
      const account = await linkGoogleAccount(user);
      if (account) { onUserChange(account); setStatus('Google connected.'); }
      else setStatus('Opening Google sign-in…');
    } catch (error) { setStatus(humanError(error, 'google')); }
    finally { setBusy(false); }
  }

  async function resendVerification() {
    setBusy(true); setStatus('');
    try { await resendAccountVerification(user); setStatus('Verification email sent.'); }
    catch (error) { setStatus(humanError(error)); }
    finally { setBusy(false); }
  }

  async function reloadVerification() {
    setBusy(true); setStatus('');
    try {
      const account = await refreshAccount(user);
      onUserChange(account ? { ...account } : null);
      if (account?.emailVerified) setStatus('Email verified. Account sync is ready.');
      else setStatus('Email is not verified yet.');
    } catch (error) { setStatus(humanError(error)); }
    finally { setBusy(false); }
  }

  async function resetPassword() {
    if (!email.trim()) { setStatus('Enter your email first.'); return; }
    setBusy(true); setStatus('');
    try { await requestPasswordReset(email); setStatus('Password reset email sent.'); }
    catch (error) { setStatus(humanError(error)); }
    finally { setBusy(false); }
  }

  async function saveWorkspace() {
    setOperation('workspace'); setProgress(0); setStatus('');
    try {
      const file = await getWorkspaceRocket();
      const { uploadAccountFile } = await import('./firebase-client.js');
      await uploadAccountFile(user, { id: 'workspace-current', name: file.name, type: file.type, modified: Date.now(), lastModified: file.lastModified }, file, setProgress);
      await refreshCloud();
      setStatus('Workspace rocket saved to your account.');
    } catch (error) { setStatus(humanError(error)); }
    finally { setOperation(''); setProgress(0); }
  }

  async function syncDrive() {
    setOperation('sync'); setProgress(0); setStatus('');
    try {
      const local = await listDriveFiles(user.uid);
      if (!local.length) { setStatus('Drive on this device is empty.'); return; }
      const known = new Map(visibleCloudFiles.map(item => [item.id, item]));
      const changed = local.filter(item => {
        const remote = known.get(item.id);
        return !remote || Number(remote.size) !== Number(item.size) || Number(remote.modified) !== Number(item.modified);
      });
      if (!changed.length) { setStatus('Drive is already up to date.'); return; }
      const { uploadAccountFile } = await import('./firebase-client.js');
      let completed = 0;
      let saved = 0;
      let conflicts = 0;
      for (const item of changed) {
        const remote = known.get(item.id);
        if (remote && Number(remote.modified) > Number(item.modified)) { conflicts++; completed++; setProgress(completed / changed.length); continue; }
        const file = await driveRecordAsFile(item,user.uid);
        await uploadAccountFile(user, item, file, fraction => setProgress((completed + fraction) / changed.length));
        saved++; completed++; setProgress(completed / changed.length);
      }
      await refreshCloud();
      setStatus(`${saved} file${saved === 1 ? '' : 's'} saved${conflicts ? ` · ${conflicts} newer cloud file${conflicts === 1 ? '' : 's'} kept` : ''}.`);
    } catch (error) { setStatus(humanError(error)); }
    finally { setOperation(''); setProgress(0); }
  }

  async function restoreDrive() {
    setOperation('restore'); setProgress(0); setStatus('');
    try {
      const local = new Map((await listDriveFiles(user.uid)).map(item => [item.id, item]));
      const restore = visibleCloudFiles.filter(remote => {
        const current = local.get(remote.id);
        return !current || Number(remote.modified) > Number(current.modified) || (Number(remote.modified) === Number(current.modified) && Number(remote.size) !== Number(current.size));
      });
      if (!restore.length) { setStatus('Drive on this device is already up to date.'); return; }
      const { downloadAccountFile } = await import('./firebase-client.js');
      let restored = 0;
      let conflicts = 0;
      for (const item of restore) {
        const current = local.get(item.id);
        if (current && Number(current.modified) > Number(item.modified)) { conflicts++; restored++; setProgress(restored / restore.length); continue; }
        const file = await downloadAccountFile(user, item);
        await saveDriveFile(file, { id: item.id, modified: item.modified, lastModified: item.lastModified }, user.uid);
        restored++; setProgress(restored / restore.length);
      }
      setStatus(`${restored - conflicts} file${restored - conflicts === 1 ? '' : 's'} restored${conflicts ? ` · ${conflicts} newer local file${conflicts === 1 ? '' : 's'} kept` : ''}.`);
    } catch (error) { setStatus(humanError(error)); }
    finally { setOperation(''); setProgress(0); }
  }

  async function openRocket(item) {
    const ownerUid = user?.uid;
    if (!ownerUid || !user?.emailVerified) return;
    setOperation(`open:${item.id}`); setStatus('');
    try {
      const { downloadAccountFile } = await import('./firebase-client.js');
      const file = await downloadAccountFile(user, item);
      if (isCurrentVerifiedAccount(ownerUid, currentUser.current?.uid, currentUser.current?.emailVerified)) onOpenRocket(file);
    }
    catch (error) { if (currentUser.current?.uid === ownerUid) setStatus(humanError(error)); }
    finally { if (currentUser.current?.uid === ownerUid) setOperation(''); }
  }

  if (!firebaseReady) {
    return <section className="account-page signin-page">
      <div className="signin-brand"><span className="brand-mark"><img src="/rocketry-lab-mark.svg" alt="" width="19" height="19" /></span><strong>Rocketry Lab</strong></div>
      <header className="signin-intro"><span>ACCOUNT</span><h1>Sign in to Rocketry Lab</h1><p>Account sign-in is not available yet.</p></header>
      <div className="signin-config-error" role="status"><strong>Account sign-in is unavailable</strong><p>Please check the account connection and try again later.</p></div>
      <LegalLinks />
    </section>;
  }

  if (entryMode && user?.emailVerified) {
    const lastMethodLabel = lastMethod === 'google' ? 'Google' : lastMethod === 'email' ? 'Email' : '';
    return <section className="account-page signin-page">
      <div className="signin-success-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12.5 4.2 4.2L19 7"/></svg></div>
      <header className="signin-intro signin-success-intro"><span>ACCOUNT READY</span><h1>You’re signed in</h1><p>Your Rocketry Lab workspace is ready.</p></header>
      <div className="signin-return-profile"><span className="signin-return-avatar"><ProfilePhoto user={user} alt="" fallback={(user.displayName || user.email || 'R')[0].toUpperCase()}/></span><span className="signin-return-copy"><strong>{user.displayName || user.email}</strong>{user.displayName && user.email && <small>{user.email}</small>}{lastMethodLabel && <small className="signin-last-method"><span className="last-login-marker">Last used</span>{lastMethodLabel}</small>}</span></div>
      <div className="signin-options"><button type="button" className="google-signin" onClick={() => onAuthenticated?.(user)}>Continue to dashboard</button><button type="button" className="email-signin" onClick={async () => { setBusy(true); setStatus(''); try { await signOutAccount(); onUserChange(null); } catch (error) { setStatus(humanError(error)); } finally { setBusy(false); } }} disabled={busy}>Use another account</button></div>
      {status && <p className="account-status signin-status" role="status">{status}</p>}
      <LegalLinks />
    </section>;
  }

  if (entryMode && user) {
    return <section className="account-page signin-page">
      <header className="signin-intro signin-success-intro"><span>VERIFY EMAIL</span><h1>Check your inbox</h1><p>Verify {user.email} to finish setting up your account.</p></header>
      <div className="signin-options">
        <button type="button" className="google-signin" onClick={reloadVerification} disabled={busy}>I’ve verified my email</button>
        <button type="button" className="email-signin" onClick={resendVerification} disabled={busy}>Resend verification email</button>
        <button type="button" className="account-link" onClick={async () => { setBusy(true); try { await signOutAccount(); onUserChange(null); setStatus(''); } catch (error) { setStatus(humanError(error)); } finally { setBusy(false); } }} disabled={busy}>Use another account</button>
      </div>
      {status && <p className="account-status signin-status" role="status">{status}</p>}
      <LegalLinks />
    </section>;
  }

  if (!user) {
    return <section className="account-page signin-page">
      <div className="signin-brand"><span className="brand-mark"><img src="/rocketry-lab-mark.svg" alt="" width="19" height="19" /></span><strong>Rocketry Lab</strong></div>
      <header className="signin-intro"><span>ACCOUNT</span><h1>{emailExpanded ? mode === 'signup' ? 'Create your account' : 'Sign in with email' : 'Sign in to Rocketry Lab'}</h1><p>{emailExpanded ? 'Use your email and password to continue.' : 'Open your rocket workspace and saved files.'}</p></header>
      {!emailExpanded ? <div className="signin-options">
        {googleSetup === 'ready' || !window.rocketryDesktop?.isDesktop
          ? <button type="button" className="google-signin" onClick={googleSignIn} disabled={busy}><GoogleMark/><span>Continue with Google</span>{lastMethod === 'google' && <small className="last-login-marker">Last used</small>}</button>
          : <p className="signin-google-unavailable" role="status">{googleSetup === 'checking' ? 'Checking Google sign-in…' : 'Google sign-in is unavailable in this app build. Use email to continue.'}</p>}
        <button type="button" className="email-signin" onClick={() => { setEmailExpanded(true); setStatus(''); }} disabled={busy}><span>Continue with email</span>{lastMethod === 'email' && <small className="last-login-marker">Last used</small>}</button>
      </div> : <div className="signin-email-flow">
        <button type="button" className="signin-back" onClick={() => { setEmailExpanded(false); setStatus(''); setPassword(''); }}>← Sign-in options</button>
        {lastMethod === 'email' && <span className="last-login-marker email-last-used">Last used</span>}
        <form className="account-auth" onSubmit={submit}>
          {mode === 'signup' && <label>Name<input autoComplete="name" value={name} onChange={event => setName(event.target.value)} maxLength={80} required /></label>}
          <label>Email<input type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} maxLength={254} required /></label>
          <label>Password<input type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} minLength={6} required /></label>
          {mode === 'signin' && <button type="button" className="account-link" onClick={resetPassword} disabled={busy}>Reset password</button>}
          <button className="account-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Continue'}</button>
        </form>
        <button type="button" className="account-link account-mode-toggle" onClick={() => { setMode(mode === 'signin' ? 'signup' : 'signin'); setStatus(''); setPassword(''); }}>{mode === 'signin' ? 'Create an account' : 'Already have an account? Sign in'}</button>
      </div>}
      {status && <p className="account-status signin-status" role="status">{status}</p>}
      <LegalLinks />
    </section>;
  }

  return <section className={`account-page${embedded ? ' account-page-embedded' : ''}`} aria-labelledby={embedded ? 'settings-account-title' : undefined}>
    <div className="account-heading">{embedded ? <h2 id="settings-account-title">Account</h2> : <h1>Account</h1>}<button className="secondary account-signout" onClick={async () => { try { await signOutAccount(); onUserChange(null); setStatus(''); } catch (error) { setStatus(humanError(error)); } }}>Sign out</button></div>
    <div className="account-card account-profile"><div className="account-avatar"><ProfilePhoto user={user} alt="" fallback={(user.displayName || user.email || 'R')[0].toUpperCase()}/></div><div className="account-identity"><strong>{user.displayName || user.email}</strong><span>{user.emailVerified ? 'Verified' : 'Verify email to sync'}</span></div><div className="account-verify-actions">{!hasGoogleProvider(user) && <button className="secondary" onClick={connectGoogle} disabled={busy}>Connect Google</button>}{!user.emailVerified && <><button className="secondary" onClick={resendVerification} disabled={busy}>Resend email</button><button onClick={reloadVerification}>I verified</button></>}</div></div>
    {user.emailVerified && <>
      <div className="account-card account-sync-card">
        <div className="account-card-heading"><h2>Cloud saves</h2><span>{cloudLoading ? 'Loading…' : `${visibleCloudFiles.length} files`}</span></div>
        <div className="account-actions">
          <button onClick={saveWorkspace} disabled={!workspaceAvailable || Boolean(operation)}>Save current rocket</button>
          <button className="secondary" onClick={syncDrive} disabled={Boolean(operation)}>Sync Drive</button>
          <button className="secondary" onClick={restoreDrive} disabled={Boolean(operation) || visibleCloudFiles.length === 0}>Restore Drive</button>
        </div>
        {operation && <div className="account-progress" aria-label="Transfer progress"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>}
        <div className="account-files">
          {cloudLoading ? <p className="account-empty">Loading account files…</p> : visibleCloudFiles.length === 0 ? <p className="account-empty">No cloud files yet.</p> : visibleCloudFiles.map(item => <div className="account-file" key={item.id}><div><strong title={item.name}>{item.name}</strong><span>{fileSize(item.size)}</span></div>{isRocket(item) && <button className="secondary" onClick={() => openRocket(item)} disabled={Boolean(operation)}>Open</button>}</div>)}
        </div>
      </div>
      <p className="account-note">{firebaseStorageConfigured ? 'Small saves use Firestore; large files use Firebase Storage.' : 'Account saves are limited to 650 KB per file.'}</p>
    </>}
    {status && <p className="account-status" role="status">{status}</p>}
  </section>;
}

function LegalLinks() {
  return <footer className="signin-legal"><a href="/terms.html" target="_blank" rel="noreferrer">Terms of Service</a><a href="/privacy.html" target="_blank" rel="noreferrer">Privacy Policy</a></footer>;
}
