import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { firebaseConfigured } from './firebase-app.js';
import { shouldReloadForAccountChange } from './account-request.js';
import { readAppearancePreference, writeAppearancePreference } from './appearance-preferences.js';
import ProfilePhoto from './profile-photo.jsx';
const DrivePage = React.lazy(() => import('./drive.jsx'));
const FlightSimulation = React.lazy(() => import('./flight-simulation.jsx'));
const AccountPage = React.lazy(() => import('./account.jsx'));
const SettingsPage = React.lazy(() => import('./settings.jsx'));
const FT_PER_M = 3.280839895013123;
const OPENROCKET_PRELOAD_PROFILE_KEY = 'rocketry-openrocket-26.11-cheerpj5-java17';
let runtimePromise;
let classpathPromise;
let runtimeLoaderPromise;
let browserDisplayCreated = false;
let flightWorker = null;
let flightWorkerBusy = false;

function getClasspath() {
  if (!classpathPromise) {
    classpathPromise = fetch('/openrocket/classpath.txt?v=browser-flight-17').then(response => {
      if (!response.ok) throw new Error('OpenRocket files are unavailable.');
      return response.text();
    }).catch(error => { classpathPromise = null; throw error; });
  }
  return classpathPromise;
}

function getOpenRocketPreloadResources() {
  try {
    const profile = JSON.parse(localStorage.getItem(OPENROCKET_PRELOAD_PROFILE_KEY) || 'null');
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return undefined;
    if (!Object.keys(profile).length || !Object.values(profile).every(Array.isArray)) return undefined;
    if (import.meta.env.DEV) console.info('OpenRocket runtime preload profile ready', Object.keys(profile).length, 'resources');
    return profile;
  } catch {
    return undefined;
  }
}

function captureOpenRocketPreloadResources() {
  let previous = '';
  let stableSnapshots = 0;
  let attempts = 0;
  let latest = '';
  const timer = setInterval(() => {
    attempts += 1;
    try {
      const readProfile = window.cjGetRuntimeResources;
      if (typeof readProfile !== 'function') {
        if (attempts > 240) clearInterval(timer);
        return;
      }
      const result = readProfile();
      const profile = typeof result === 'string' ? JSON.parse(result) : result;
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return;
      const serialized = JSON.stringify(profile);
      if (!serialized || serialized === '{}') return;
      latest = serialized;
      stableSnapshots = serialized === previous ? stableSnapshots + 1 : 0;
      previous = serialized;
      if (stableSnapshots >= 5 || attempts > 240) {
        localStorage.setItem(OPENROCKET_PRELOAD_PROFILE_KEY, latest);
        console.info('OpenRocket runtime preload profile saved', Object.keys(profile).length, 'resources');
        clearInterval(timer);
      }
    } catch {
      if (attempts > 240) clearInterval(timer);
    }
  }, 1500);
  return timer;
}

function ensureRuntimeLoader() {
  if (typeof window.cheerpjInit === 'function') return Promise.resolve();
  if (!runtimeLoaderPromise) {
    runtimeLoaderPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cjrtnc.leaningtech.com/5.0/loader.js';
      script.async = true;
      script.onload = () => typeof window.cheerpjInit === 'function' ? resolve() : reject(new Error('The Java runtime loader did not initialize.'));
      script.onerror = () => reject(new Error('Could not load the Java runtime. Check your connection and retry.'));
      document.head.appendChild(script);
    }).catch(error => { runtimeLoaderPromise = null; throw error; });
  }
  return runtimeLoaderPromise;
}

function ensureRuntime() {
  if (!runtimePromise) {
    runtimePromise = ensureRuntimeLoader().then(() => window.cheerpjInit({
      version: 17,
      preloadResources: getOpenRocketPreloadResources(),
      natives: {
        async Java_java_lang_reflect_Field_getTypeAnnotationBytes0(lib, field) {
          return await getTypeAnnotationBytes(lib, field, false);
        },
        async Java_java_lang_reflect_Executable_getTypeAnnotationBytes0(lib, executable) {
          return await getTypeAnnotationBytes(lib, executable, true);
        },
      },
    })).catch(error => { runtimePromise = null; throw error; });
  }
  return runtimePromise;
}

function warmOpenRocket() {
  return Promise.all([ensureRuntime(), getClasspath()]).then(([, classpath]) => classpath);
}

async function describeError(err) {
  const messages = [];
  const seen = new Set();
  let current = err;
  for (let depth = 0; current && depth < 6; depth++) {
    try {
      const rendered = current?.toString ? await current.toString() : current?.message;
      if (rendered && !seen.has(String(rendered))) {
        messages.push(String(rendered));
        seen.add(String(rendered));
      }
      const cause = current?.getCause ? await current.getCause() : null;
      if (!cause || cause === current) break;
      current = cause;
    } catch {
      break;
    }
  }
  return messages.length ? messages.join(' → ') : 'The Java runtime reported an error.';
}

function cleanMessages(value) {
  return String(value || '')
    .replace(/^Messages\[/, '')
    .replace(/\]$/, '')
    .replace(/\.,(?=[A-Z])/g, '. ')
    .trim();
}

async function readSafeOrkBytes(file) {
  if (!file || !String(file.name || '').toLowerCase().endsWith('.ork')) {
    throw new Error('Choose an OpenRocket .ork design.');
  }
  const maxUploadBytes = 100 * 1024 * 1024;
  const maxExpandedBytes = 200 * 1024 * 1024;
  if (file.size > maxUploadBytes) throw new Error('This .ork design is larger than the 100 MB import limit.');
  const original = new Uint8Array(await file.arrayBuffer());
  let contents = original;
  if (contents[0] === 0x1f && contents[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot safely open compressed .ork files.');
    try {
      const stream = new Blob([contents]).stream().pipeThrough(new DecompressionStream('gzip'));
      const reader = stream.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxExpandedBytes) {
          await reader.cancel();
          throw new Error('The expanded .ork design exceeds the 200 MB safety limit.');
        }
        chunks.push(value);
      }
      contents = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) { contents.set(chunk, offset); offset += chunk.byteLength; }
    } catch (error) {
      if (error?.message?.includes('safety limit')) throw error;
      throw new Error('This compressed .ork design is invalid or damaged.');
    }
  }

  const view = new DataView(contents.buffer, contents.byteOffset, contents.byteLength);
  const isZip = contents.length >= 4 && view.getUint32(0, true) === 0x04034b50;
  if (isZip) {
    const minEnd = Math.max(0, contents.length - 65_557);
    let endRecord = -1;
    for (let offset = contents.length - 22; offset >= minEnd; offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) { endRecord = offset; break; }
    }
    if (endRecord < 0) throw new Error('This .ork archive is incomplete.');
    const disk = view.getUint16(endRecord + 4, true);
    const directoryDisk = view.getUint16(endRecord + 6, true);
    const entriesOnDisk = view.getUint16(endRecord + 8, true);
    const entryCount = view.getUint16(endRecord + 10, true);
    const directorySize = view.getUint32(endRecord + 12, true);
    const directoryOffset = view.getUint32(endRecord + 16, true);
    const commentLength = view.getUint16(endRecord + 20, true);
    if (endRecord + 22 + commentLength !== contents.length || disk !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount || entryCount > 4096 || directoryOffset + directorySize > endRecord) {
      throw new Error('This .ork archive has an unsupported or invalid directory.');
    }
    let position = directoryOffset;
    let expandedSize = 0;
    for (let index = 0; index < entryCount; index++) {
      if (position + 46 > directoryOffset + directorySize || view.getUint32(position, true) !== 0x02014b50) throw new Error('This .ork archive has an invalid file entry.');
      const flags = view.getUint16(position + 8, true);
      const compressedSize = view.getUint32(position + 20, true);
      const uncompressedSize = view.getUint32(position + 24, true);
      const nameLength = view.getUint16(position + 28, true);
      const extraLength = view.getUint16(position + 30, true);
      const entryCommentLength = view.getUint16(position + 32, true);
      if (flags & 1) throw new Error('Encrypted .ork archives are not supported.');
      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) throw new Error('ZIP64 .ork files are not supported.');
      expandedSize += uncompressedSize;
      if (expandedSize > maxExpandedBytes) throw new Error('The expanded .ork design exceeds the 200 MB safety limit.');
      position += 46 + nameLength + extraLength + entryCommentLength;
    }
    if (position > directoryOffset + directorySize) throw new Error('This .ork archive has an invalid directory size.');
  } else {
    const xml = new TextDecoder().decode(contents.subarray(0, 512));
    if (!/<openrocket\b/i.test(xml)) throw new Error('This file is not a valid OpenRocket .ork design.');
  }
  return contents;
}

async function flightInputBytes(file) {
  const source = await readSafeOrkBytes(file);
  if (source[0] === 0x50 && source[1] === 0x4b) return source.buffer;
  const xml = new TextDecoder().decode(source);
  if (!/<openrocket\b/i.test(xml.slice(0, 512))) return source.buffer;
  const trimmed = xml
    .replace(/<flightdata\b[^>]*>[\s\S]*?<\/flightdata\s*>/gi, '')
    .replace(/<flightdata\b[^>]*\/\s*>/gi, '');
  return trimmed === xml ? source.buffer : new TextEncoder().encode(trimmed).buffer;
}

function toFeet(value) {
  return Number(value) * FT_PER_M;
}

function imperialText(value) {
  return String(value || '')
    .replace(/(-?\d+(?:\.\d+)?)\s*m\/s(?:²|\^2)/g, (_, number) =>
      (Number(number) * FT_PER_M).toFixed(1) + ' ft/s²',
    )
    .replace(/(-?\d+(?:\.\d+)?)\s*m\/s\b/g, (_, number) =>
      (Number(number) * FT_PER_M).toFixed(1) + ' ft/s',
    )
    .replace(/(-?\d+(?:\.\d+)?)\s*m\b/g, (_, number) =>
      (Number(number) * FT_PER_M).toFixed(1) + ' ft',
    );
}

function formatFlightEvent(value) {
  const match = String(value).match(/^FlightEvent\[type=([^,]+),time=([^,]+),source=([^,]+),data=(.*)\]$/);
  if (!match) return imperialText(value);
  const [, type, rawTime, source, data] = match;
  const labels = {
    LAUNCH: 'Launch',
    IGNITION: 'Motor ignition',
    LIFTOFF: 'Liftoff',
    LAUNCHROD: 'Launch rod cleared',
    BURNOUT: 'Motor burnout',
    APOGEE: 'Apogee',
    EJECTION_CHARGE: 'Ejection charge',
    SIM_WARN: 'Warning',
    RECOVERY_DEVICE_DEPLOYMENT: 'Recovery deployed',
    GROUND_HIT: 'Ground hit',
    SIMULATION_END: 'Flight ended',
  };
  const time = Number(rawTime).toFixed(2);
  const detail =
    type === 'IGNITION' && data !== 'null'
      ? ' · ' + data
      : type === 'RECOVERY_DEVICE_DEPLOYMENT' && source !== 'null'
        ? ' · ' + source
        : type === 'SIM_WARN' && data !== 'null'
          ? ' · ' + data
          : '';
  return imperialText((labels[type] || type.replaceAll('_', ' ')) + ' · ' + time + ' s' + detail);
}

const typeAnnotationCache = new Map();

function decodeModifiedUtf8(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length; ) {
    const a = bytes[i];
    if ((a & 0xe0) === 0xc0) {
      text += String.fromCharCode(((a & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
      i += 2;
    } else if ((a & 0xf0) === 0xe0) {
      text += String.fromCharCode(((a & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f));
      i += 3;
    } else {
      text += String.fromCharCode(a);
      i++;
    }
  }
  return text;
}

function parseTypeAnnotationIndex(fileBytes) {
  let offset = 0;
  const view = new DataView(fileBytes.buffer, fileBytes.byteOffset, fileBytes.byteLength);
  const readU1 = () => view.getUint8(offset++);
  const readU2 = () => {
    const value = view.getUint16(offset);
    offset += 2;
    return value;
  };
  const readU4 = () => {
    const value = view.getUint32(offset);
    offset += 4;
    return value;
  };
  const skip = (length) => {
    offset += length;
    if (offset > fileBytes.length) throw new Error('Invalid class resource');
  };
  if (readU4() !== 0xcafebabe) throw new Error('Invalid class resource');
  skip(4);
  const count = readU2();
  const pool = new Array(count);
  for (let i = 1; i < count; i++) {
    const tag = readU1();
    switch (tag) {
      case 1: {
        const length = readU2();
        pool[i] = decodeModifiedUtf8(fileBytes.subarray(offset, offset + length));
        skip(length);
        break;
      }
      case 3:
      case 4:
        skip(4);
        break;
      case 5:
      case 6:
        skip(8);
        i++;
        break;
      case 7:
      case 8:
      case 16:
      case 19:
      case 20:
        skip(2);
        break;
      case 9:
      case 10:
      case 11:
      case 12:
      case 17:
      case 18:
        skip(4);
        break;
      case 15:
        skip(3);
        break;
      default:
        throw new Error('Unsupported class resource');
    }
  }
  skip(6);
  skip(2 * readU2());
  function readMembers() {
    const entries = new Map();
    const members = readU2();
    for (let i = 0; i < members; i++) {
      skip(2);
      const name = pool[readU2()];
      const descriptor = pool[readU2()];
      const attributes = readU2();
      let data = null;
      for (let j = 0; j < attributes; j++) {
        const attribute = pool[readU2()];
        const length = readU4();
        if (attribute === 'RuntimeVisibleTypeAnnotations') data = fileBytes.slice(offset, offset + length);
        skip(length);
      }
      if (data) entries.set(name + '\0' + descriptor, data);
    }
    return entries;
  }
  return { fields: readMembers(), methods: readMembers() };
}

async function getTypeAnnotationBytes(lib, member, isMethod) {
  const owner = await member.getDeclaringClass();
  const className = await owner.getName();
  let index = typeAnnotationCache.get(className);
  if (!index) {
    const resource = '/' + className.replaceAll('.', '/') + '.class';
    const stream = await owner.getResourceAsStream(resource);
    if (!stream) throw new Error('Class bytes unavailable: ' + className);
    try {
      const raw = await stream.readAllBytes();
      let bytes;
      if (ArrayBuffer.isView(raw)) {
        bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      } else if (Array.isArray(raw) || typeof raw?.length === 'number') {
        bytes = Uint8Array.from({ length: raw.length }, (_, i) => Number(raw[i]));
      } else {
        throw new Error('Unsupported class byte array');
      }
      index = parseTypeAnnotationIndex(bytes);
      typeAnnotationCache.set(className, index);
    } finally {
      await stream.close();
    }
  }
  let name;
  let descriptor;
  if (!isMethod) {
    name = await member.getName();
    descriptor = await typeDescriptor(await member.getType());
  } else {
    const Constructor = await lib.java.lang.reflect.Constructor;
    const isConstructor = member instanceof Constructor;
    name = isConstructor ? '<init>' : await member.getName();
    descriptor = '(';
    const params = await member.getParameterTypes();
    for (let i = 0; i < params.length; i++) descriptor += await typeDescriptor(params[i]);
    descriptor += ')';
    descriptor += isConstructor ? 'V' : await typeDescriptor(await member.getReturnType());
  }
  const data = (isMethod ? index.methods : index.fields).get(name + '\0' + descriptor);
  return data ? new Int8Array(data) : null;
}

async function typeDescriptor(clazz) {
  const name = await clazz.getName();
  if (name[0] === '[') return name.replaceAll('.', '/');
  const primitives = {
    boolean: 'Z',
    byte: 'B',
    char: 'C',
    short: 'S',
    int: 'I',
    long: 'J',
    float: 'F',
    double: 'D',
    void: 'V',
  };
  return primitives[name] || 'L' + name.replaceAll('.', '/') + ';';
}

function accountInitials(user) {
 const name=String(user?.displayName||'').trim();
 if(name){const parts=name.split(/\s+/);return (parts.length>1?parts[0][0]+parts[parts.length-1][0]:parts[0][0]).toUpperCase();}
 return String(user?.email||'A').slice(0,1).toUpperCase();
}

function rocketDisplayName(name){
 const cleaned=String(name||'Untitled Rocket').replace(/\.ork$/i,'').replaceAll('/','-').replaceAll('\\','-').replace(/[<>:"|?*\u0000-\u001f]/g,'-').trim().slice(0,90);
 return cleaned||'Untitled Rocket';
}

function RocketCover(){
 return <svg className="workspace-rocket-cover-art" viewBox="0 0 720 360" aria-hidden="true" focusable="false">
  <defs><pattern id="rocket-cover-grid" width="36" height="36" patternUnits="userSpaceOnUse"><path d="M36 0H0V36" fill="none" stroke="#23445d" strokeWidth="1" opacity=".42"/></pattern></defs>
  <rect width="720" height="360" fill="#0a141e"/>
  <rect width="720" height="360" fill="url(#rocket-cover-grid)"/>
  <path d="M0 286H720M0 322H720" stroke="#315776" strokeWidth="1" opacity=".5"/>
  <path d="M360 46c-25 30-37 66-37 112v86h74v-86c0-46-12-82-37-112Z" fill="#3886b6"/>
  <path d="M360 46c-25 30-37 66-37 112h37V46Z" fill="#73b8e4"/>
  <path d="M323 222 284 273v21l76-22v-57Zm74 0 39 51v21l-76-22v-57Z" fill="#28658e"/>
  <path d="M323 222 284 273v21l76-22v-57Z" fill="#4d9bc9"/>
  <path d="M349 241h22v47h-22z" fill="#173e59"/>
  <circle cx="360" cy="158" r="13" fill="#102d43" stroke="#acd9f3" strokeWidth="3"/>
  <path d="M345 184h30M349 196h22" stroke="#173e59" strokeWidth="5" strokeLinecap="round"/>
  <path d="M271 316h178" stroke="#5c9bc1" strokeWidth="1" strokeDasharray="4 8" opacity=".65"/>
 </svg>;
}

 function App() {
 const [page,setPage]=useState('workspace'); const [state,setState]=useState('idle'); const [accountUser,setAccountUser]=useState(null); const [authStatus,setAuthStatus]=useState(firebaseConfigured?'checking':'unavailable'); const [entryCompleted,setEntryCompleted]=useState(()=>{try{const reopen=sessionStorage.getItem('rocketry-open-workspace-after-delete')==='1';if(reopen)sessionStorage.removeItem('rocketry-open-workspace-after-delete');return reopen;}catch{return false;}}); const [signInOpen,setSignInOpen]=useState(false); const [shareFile,setShareFile]=useState(null); const [shareStatus,setShareStatus]=useState(''); const shareSequence=useRef(0); const [home,setHome]=useState(false); const [rocketName,setRocketName]=useState('Untitled Rocket'); const [rocketMenuOpen,setRocketMenuOpen]=useState(false); const [homeShareOpen,setHomeShareOpen]=useState(false); const [workspaceActionStatus,setWorkspaceActionStatus]=useState(''); const [deleteRocketOpen,setDeleteRocketOpen]=useState(false); const rocketMenuRef=useRef(null); const rocketMenuButtonRef=useRef(null); const deleteRocketDialogRef=useRef(null); const [simulationOpened,setSimulationOpened]=useState(false); const [message,setMessage]=useState('Choose a design or start a new rocket.'); const [driveToolbarTarget,setDriveToolbarTarget]=useState(null); const started=useRef(false); const retryDesign=useRef(null); const importSequence=useRef(0);
 const [appearance,setAppearance]=useState('dark'); const newRocketMenuRef=useRef(null); const newRocketOrkInputRef=useRef(null);
 const authIdentity=useRef({initialized:false,uid:null});
 function showFlights(){setPage("simulation");setHome(false);setSimulationOpened(true);}
 function updateAccountUser(user){setAccountUser(user||null);setAuthStatus(user?'signed-in':firebaseConfigured?'signed-out':'unavailable');}
 function enterDashboard(user){updateAccountUser(user);setEntryCompleted(true);setSignInOpen(false);setPage('workspace');setHome(false);}
 function changeAppearance(next){setAppearance(next);document.documentElement.dataset.appearance=next;writeAppearancePreference(accountUser?.uid||null,next);}
 function prewarmOpenRocket(){if(!started.current)void warmOpenRocket().catch(()=>{});}
 useEffect(()=>{
  if(!rocketMenuOpen)return;
  function handlePointerDown(event){if(!rocketMenuRef.current?.contains(event.target))setRocketMenuOpen(false);}
  function handleKeyDown(event){if(event.key==='Escape'){setRocketMenuOpen(false);rocketMenuButtonRef.current?.focus();}}
  document.addEventListener('pointerdown',handlePointerDown);
  document.addEventListener('keydown',handleKeyDown);
  return()=>{document.removeEventListener('pointerdown',handlePointerDown);document.removeEventListener('keydown',handleKeyDown);};
 },[rocketMenuOpen]);
 useEffect(()=>{
  function closeOnOutsideClick(event){if(newRocketMenuRef.current?.open&&!newRocketMenuRef.current.contains(event.target))newRocketMenuRef.current.open=false;}
  function closeOnEscape(event){if(event.key==='Escape'&&newRocketMenuRef.current?.open){newRocketMenuRef.current.open=false;newRocketMenuRef.current.querySelector('summary')?.focus();}}
  document.addEventListener('pointerdown',closeOnOutsideClick);
  document.addEventListener('keydown',closeOnEscape);
  return()=>{document.removeEventListener('pointerdown',closeOnOutsideClick);document.removeEventListener('keydown',closeOnEscape);};
 },[]);
 useEffect(()=>{
  const dialog=deleteRocketDialogRef.current;
  if(!dialog)return;
  if(deleteRocketOpen&&!dialog.open)dialog.showModal();
  if(!deleteRocketOpen&&dialog.open)dialog.close();
 },[deleteRocketOpen]);
 useEffect(() => {
  if(!firebaseConfigured)return;
  let active=true;let unsubscribe=()=>{};
  import('./firebase-auth.js').then(({subscribeToAccount,firebaseReady})=>{
   if(!active)return;
   if(!firebaseReady){setAuthStatus('unavailable');return;}
   unsubscribe=subscribeToAccount(user=>{
    const uid=user?.uid||null;
    const previous=authIdentity.current;
    if(previous.initialized&&shouldReloadForAccountChange(previous.uid,uid)){window.location.reload();return;}
    authIdentity.current={initialized:true,uid};
    setAccountUser(user||null);
    setAuthStatus(user?'signed-in':'signed-out');
   });
  }).catch(()=>{if(active)setAuthStatus('unavailable');});
  return ()=>{active=false;unsubscribe();};
 },[]);
 useEffect(()=>{
  const next=readAppearancePreference(accountUser?.uid||null);
  setAppearance(next);
  document.documentElement.dataset.appearance=next;
 },[accountUser?.uid]);
 if(!entryCompleted||authStatus!=='signed-in'){
  return <IntroductionPage user={accountUser} authStatus={authStatus} signInOpen={signInOpen} onOpenSignIn={()=>setSignInOpen(true)} onCloseSignIn={()=>setSignInOpen(false)} onUserChange={updateAccountUser} onAuthenticated={enterDashboard} onContinue={()=>enterDashboard(accountUser)}/>;
 }
 async function exportWorkspaceRocket(){
  if(state!=='running')throw new Error('Open a rocket in Workspace first.');
  const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  window.cheerpOSAddStringFile(`/str/share-${++shareSequence.current}`,token);
  for(let i=0;i<120;i++){
   await new Promise(resolve=>setTimeout(resolve,500));
   try {
    const status=await window.cjFileBlob(`/files/share-${token}.status`);
    const text=await status.text();
    if(text!=='OK')throw new Error(text||'OpenRocket could not export the current design.');
    const blob=await window.cjFileBlob(`/files/share-${token}.ork`);
    return new File([blob],`${rocketDisplayName(rocketName)}.ork`,{type:'application/octet-stream'});
   } catch(error) {
    if(String(error).includes('ERROR:'))throw new Error('OpenRocket could not export the current design.');
   }
  }
  throw new Error('OpenRocket did not finish exporting the current design. Try again.');
 }
 async function prepareShare(){
  setShareFile(null); setShareStatus('Preparing rocket…');
  try{setShareFile(await exportWorkspaceRocket());setShareStatus('Ready to share');}
  catch{setShareStatus('Could not prepare rocket.');}
 }
 function downloadShare(){if(!shareFile)return;const url=URL.createObjectURL(shareFile);const a=document.createElement('a');a.href=url;a.download=shareFile.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 function openWorkspaceLibrary(){
  setRocketMenuOpen(false);setHomeShareOpen(false);setWorkspaceActionStatus('');setHome(true);
 }
 async function downloadCurrentRocket(){
  setRocketMenuOpen(false);setWorkspaceActionStatus('Preparing download…');
  try{
   const file=await exportWorkspaceRocket();
   const url=URL.createObjectURL(file);const anchor=document.createElement('a');anchor.href=url;anchor.download=file.name;anchor.click();
   setTimeout(()=>URL.revokeObjectURL(url),1000);setWorkspaceActionStatus('Download started.');
  }catch(error){setWorkspaceActionStatus(error?.message||'Could not download this rocket.');}
 }
 function startHomeShare(){setRocketMenuOpen(false);setWorkspaceActionStatus('');setHomeShareOpen(true);prepareShare();}
 function requestRocketDelete(){setRocketMenuOpen(false);setHomeShareOpen(false);setDeleteRocketOpen(true);}
 function deleteWorkspaceRocket(){
  try{sessionStorage.setItem('rocketry-open-workspace-after-delete','1');}catch{}
  window.location.reload();
 }
 async function shareDesign(file){
  if(!file)return;
  if(!navigator.share || !navigator.canShare?.({files:[file]})){setMessage('File sharing is unavailable here. Share the saved .ork file using your device.');return;}
  try {await navigator.share({files:[file],title:file.name});setMessage('Share sheet opened.');}
  catch(error){if(error.name!=='AbortError')setMessage('Could not share this file: '+await describeError(error));}
 }
 async function importDesign(file){
  if(!file)return;
  try{
   const bytes=await readSafeOrkBytes(file);
   setRocketName(rocketDisplayName(file.name));
   if(!started.current){setPage('workspace');start(file,bytes);return;}
   const sequence=++importSequence.current;
   window.cheerpOSAddStringFile(`/str/import-${sequence}.ork`,bytes);
   setMessage(`Opening ${file.name}…`);setPage('workspace');setHome(false);
  }catch(error){setMessage('Could not open design: '+(error.message||await describeError(error)));setPage('workspace');}
 }
 async function start(file,preparedBytes=null){
  if(started.current)return; retryDesign.current=file||null; setRocketName(rocketDisplayName(file?.name)); started.current=true; setState('loading'); setMessage('Starting OpenRocket…');
  let resourceCaptureTimer;
  try { const classpath=await warmOpenRocket(); if(!browserDisplayCreated){window.cheerpjCreateDisplay(-1,-1,document.getElementById('openrocket-display'));browserDisplayCreated=true;} const args=[]; if(file){const bytes=preparedBytes||await readSafeOrkBytes(file);window.cheerpOSAddStringFile('/str/design.ork',bytes);args.push('/str/design.ork');} setState('running');setMessage('Edit your rocket in Workspace.'); resourceCaptureTimer=captureOpenRocketPreloadResources(); const code=await window.cheerpjRunMain('info.openrocket.swing.startup.BrowserStartup',classpath,...args);clearInterval(resourceCaptureTimer);if(code!==0)started.current=false;setState(code===0?'closed':'error');setMessage(code===0?'OpenRocket closed. Reload to start again.':'OpenRocket stopped. Retry or reload to start again.'); }
  catch(error){clearInterval(resourceCaptureTimer);started.current=false;setState('error');setMessage('OpenRocket could not start: '+await describeError(error));}
 }
 async function runFlightSimulation(file,conditions,onProgress=()=>{}){
  if(flightWorkerBusy)throw new Error('A flight simulation is already running.');
  flightWorkerBusy=true;
  try{
   const id=`${Date.now()}-${Math.random().toString(36).slice(2,8)}`;
   const classpath=await getClasspath();
   const designBytes=await flightInputBytes(file);
   return await new Promise((resolve,reject)=>{
    const worker=flightWorker||(flightWorker=new Worker('/flight-runner.worker.js?v=flight-runner-13'));
    let settled=false;
    const timeout=setTimeout(()=>finishError(new Error('OpenRocket did not return flight results within 5 minutes.')),300000);
    function finish(){if(settled)return false;settled=true;clearTimeout(timeout);flightWorkerBusy=false;return true;}
    function stopWorker(){worker.terminate();if(flightWorker===worker)flightWorker=null;}
    function finishError(error){if(!finish())return;stopWorker();reject(error);}
    worker.onmessage=event=>{
     const message=event.data||{};
     if(message.id!==id)return;
     if(message.type==='progress'){onProgress(message.phase);return;}
     if(message.type==='error'){finishError(new Error(message.message||'OpenRocket could not run this flight.'));return;}
     if(message.type==='result'){
      if(!finish())return;
      stopWorker();
      const result=message.result;
      if(result?.error){
       console.error('OpenRocket browser flight simulation failed', {phase:result.phase,errorType:result.errorType,stack:result.stack});
       reject(new Error(`Simulation failed while ${result.phase||'calculating the flight'}: ${result.error}`));return;
      }
      result.warnings=cleanMessages(result.warnings);resolve(result);
     }
    };
    worker.onerror=event=>{
     const location=event.filename?` (${event.filename}:${event.lineno||0}:${event.colno||0})`:'';
     const stack=event.error?.stack?`\n${event.error.stack}`:'';
     finishError(new Error((event.message||'OpenRocket could not start its flight worker.')+location+stack));
    };
    try{worker.postMessage({id,classpath,conditions,designBytes},[designBytes]);onProgress('Loading OpenRocket Java…');}
    catch(error){finishError(error);}
   });
  }catch(error){flightWorkerBusy=false;throw error;}
 }
 return <div className={"app " + (state === "idle" || home ? "" : "workspace-expanded") + (page === "workspace" && state !== "idle" && !home ? " workspace-screen" : "")}>
  <main>
  <header className="dashboard-topbar">
   <nav className="dashboard-tabs" aria-label="Dashboard tabs">
    <button type="button" aria-current={page==="workspace"?"page":undefined} className={page==="workspace"?"active":""} onClick={()=>setPage("workspace")}>Workspace</button>
    <button type="button" aria-current={page==="simulation"?"page":undefined} className={page==="simulation"?"active":""} onClick={showFlights}>Flight Simulator</button>
   </nav>
   <div className="dashboard-workspace-tools">
    {page==="workspace"&&(state==="idle"||home)&&<>
     <div className="dashboard-workspace-actions">
      <div className="dashboard-drive-toolbar-target" ref={setDriveToolbarTarget}/>
      <div className="workspace-topbar-actions" onPointerEnter={prewarmOpenRocket} onFocus={prewarmOpenRocket}>
       {state==="idle"&&<details ref={newRocketMenuRef} className="drive-import-dropdown new-rocket-dropdown">
        <summary className="drive-import-trigger workspace-topbar-button new-rocket-trigger">New rocket<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4"/></svg></summary>
        <div className="drive-import-menu" aria-label="New rocket options">
         <button type="button" onClick={()=>{newRocketMenuRef.current.open=false;start(null);}}>New blank rocket</button>
         <button type="button" onClick={()=>newRocketOrkInputRef.current?.click()}>Import .ork file</button>
        </div>
       </details>}
      </div>
     </div>
    </>}
    <button type="button" className={"dashboard-settings "+(page==="settings"?"active":"")} aria-label="Settings" title="Settings" aria-current={page==="settings"?"page":undefined} onClick={()=>setPage("settings")}>
     <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9.7 3.3h4.6l.5 2a7.2 7.2 0 0 1 1.7 1l2-.5 2.3 4-1.5 1.5a7.6 7.6 0 0 1 0 2l1.5 1.5-2.3 4-2-.5a7.2 7.2 0 0 1-1.7 1l-.5 2H9.7l-.5-2a7.2 7.2 0 0 1-1.7-1l-2 .5-2.3-4 1.5-1.5a7.6 7.6 0 0 1 0-2L3.2 9.8l2.3-4 2 .5a7.2 7.2 0 0 1 1.7-1z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>
   </div>
  </header>
  <input ref={newRocketOrkInputRef} className="drive-hidden-input" type="file" accept=".ork" aria-label="Choose an OpenRocket design" tabIndex={-1} hidden onChange={event=>{const file=event.target.files?.[0];event.target.value="";if(!file)return;if(newRocketMenuRef.current)newRocketMenuRef.current.open=false;importDesign(file);}}/>
  <section className="editor-view active" aria-hidden={page !== "workspace" ? "true" : undefined} inert={page !== "workspace"} style={page !== "workspace" ? {display:"flex",position:"fixed",left:"-100vw",top:0,width:"100vw",height:"100vh",visibility:"hidden",pointerEvents:"none",zIndex:-1} : undefined}>
    {!home&&state!=='idle'&&<div className="editor-toolbar"><div><h1>Rocket workspace</h1><span className={'editor-state '+state} role="status">{message}</span></div></div>}
    {state==='idle'&&!home&&page==='workspace'&&<section className="workspace-overview" aria-label="Workspace files">
     <React.Suspense fallback={<div className="route-loading" role="status" aria-live="polite">Loading files…</div>}><DrivePage embedded toolbarTarget={driveToolbarTarget} onOpen={importDesign} user={accountUser} onUserChange={setAccountUser}/></React.Suspense>
    </section>}
    {home&&page==='workspace'&&<section className="workspace-library" aria-label="Rocket workspace">
     <div className="workspace-library-grid">
      <article className="workspace-rocket-card" ref={rocketMenuRef}>
       <button type="button" className="workspace-rocket-open" onClick={()=>{setHome(false);setRocketMenuOpen(false);setHomeShareOpen(false);}} aria-label={`Open ${rocketName} in OpenRocket`}>
        <span className="workspace-rocket-cover"><RocketCover/></span>
        <span className="workspace-rocket-details"><strong>{rocketName}</strong><span>Open in workspace</span></span>
       </button>
       <div className="workspace-rocket-menu-wrap">
        <button ref={rocketMenuButtonRef} type="button" className="workspace-rocket-menu-trigger" aria-label={`${rocketName} options`} aria-haspopup="menu" aria-expanded={rocketMenuOpen} aria-controls={rocketMenuOpen?"workspace-rocket-menu":undefined} onClick={()=>setRocketMenuOpen(value=>!value)}>⋯</button>
        {rocketMenuOpen&&<div id="workspace-rocket-menu" className="workspace-rocket-menu" role="menu" aria-label={`${rocketName} options`}>
         <button type="button" role="menuitem" onClick={()=>{setHome(false);setRocketMenuOpen(false);}}>Open rocket</button>
         <button type="button" role="menuitem" onClick={startHomeShare}>Share .ork</button>
         <button type="button" role="menuitem" onClick={downloadCurrentRocket}>Download .ork</button>
         <button type="button" role="menuitem" className="workspace-delete-option" onClick={requestRocketDelete}>Delete rocket</button>
        </div>}
       </div>
      </article>
     </div>
     <React.Suspense fallback={<div className="route-loading" role="status" aria-live="polite">Loading files…</div>}><DrivePage embedded toolbarTarget={driveToolbarTarget} onOpen={importDesign} user={accountUser} onUserChange={setAccountUser}/></React.Suspense>
     {workspaceActionStatus&&<p className="workspace-action-status" role="status">{workspaceActionStatus}</p>}
     {homeShareOpen&&<div className="workspace-home-share" role="group" aria-label="Share rocket">
      <span role="status">{shareStatus}</span>
      {shareFile&&<>
       <button type="button" onClick={async()=>{if(!navigator.share||!navigator.canShare?.({files:[shareFile]})){setShareStatus('File sharing is unavailable here. Download the .ork instead.');return;}try{await navigator.share({files:[shareFile],title:shareFile.name});}catch(error){if(error.name!=='AbortError')setShareStatus('Could not open the share sheet. Download the .ork instead.');}}}>Share file</button>
       <button type="button" className="secondary" onClick={downloadShare}>Download .ork</button>
       <button type="button" className="secondary" onClick={async()=>{try{const {saveDriveFile}=await import('./drive.jsx');await saveDriveFile(shareFile,{},accountUser?.uid||null);setShareStatus('Saved to Drive on this device.');}catch(error){setShareStatus('Could not save to Drive: '+error.message);}}}>Save to Drive</button>
      </>}
      <button type="button" className="secondary" onClick={()=>{setHomeShareOpen(false);setShareFile(null);setShareStatus('');}}>Close</button>
     </div>}
     {deleteRocketOpen&&<dialog ref={deleteRocketDialogRef} className="workspace-delete-dialog" aria-labelledby="workspace-delete-title" onCancel={event=>{event.preventDefault();setDeleteRocketOpen(false);}} onClick={event=>{if(event.target===event.currentTarget)setDeleteRocketOpen(false);}}>
      <span className="workspace-delete-label">DELETE ROCKET</span>
      <h2 id="workspace-delete-title">Clear this workspace?</h2>
      <p>This removes the active rocket and reloads OpenRocket. Saved .ork files in Drive are not deleted.</p>
      <div className="workspace-delete-actions"><button type="button" className="secondary" onClick={()=>setDeleteRocketOpen(false)}>Cancel</button><button type="button" className="danger-button" onClick={deleteWorkspaceRocket}>Delete rocket</button></div>
     </dialog>}
    </section>}
    {state!=='idle'&&!home&&<div className="workspace-controls"><button className="workspace-back" onClick={openWorkspaceLibrary} aria-label="Back to workspace">← Back</button>
    {state==='running'&&<div className="editor-share"><button className="share-trigger" onClick={prepareShare}>Share</button>{shareStatus&&<div className="share-popover"><span role="status">{shareStatus}</span>{shareFile&&<><button onClick={async()=>{if(!navigator.share||!navigator.canShare?.({files:[shareFile]})){setShareStatus("File sharing unavailable here. Download the .ork instead.");return;}try{await navigator.share({files:[shareFile],title:shareFile.name});}catch(error){if(error.name!=="AbortError")setShareStatus("Could not open share sheet. Download the .ork instead.");}}}>Share file</button><button className="secondary" onClick={downloadShare}>Download .ork</button><button className="secondary" onClick={async()=>{try{const {saveDriveFile}=await import('./drive.jsx');await saveDriveFile(shareFile,{},accountUser?.uid||null);setShareStatus("Saved to Drive on this device.");}catch(e){setShareStatus("Could not save to Drive: "+e.message);}}}>Save to Drive</button></>}<button className="secondary" onClick={()=>{setShareFile(null);setShareStatus('');}}>Close</button></div>}</div>}
    </div>}
    <div id="openrocket-display" className="openrocket-display" style={{display:state==='idle'||home||state==='error'||state==='closed'?'none':undefined}}></div>
    {state==='error'&&!home&&<div className="openrocket-recovery" role="alert"><div><strong>OpenRocket could not start</strong><p>{message.replace(/^OpenRocket could not start:\s*/, '')}</p></div><div className="recovery-actions"><button type="button" onClick={()=>start(retryDesign.current)}>Retry</button><label className="secondary file-button">Open another file<input type="file" accept=".ork" onChange={e=>{const file=e.target.files?.[0];e.target.value="";if(file)importDesign(file);}}/></label></div></div>}
    {state==='closed'&&!home&&<div className="openrocket-recovery"><div><strong>OpenRocket session ended</strong><p>Reload the workspace to start another session.</p></div><button type="button" onClick={()=>window.location.reload()}>Reload workspace</button></div>}
   </section>
   <React.Suspense fallback={<div className="route-loading" role="status" aria-live="polite">Loading…</div>}>
    {page==="settings"&&<SettingsPage user={accountUser} appearance={appearance} onAppearanceChange={changeAppearance} onUserChange={updateAccountUser} getWorkspaceRocket={exportWorkspaceRocket} workspaceAvailable={state==='running'} onOpenRocket={importDesign}/>}
    {simulationOpened&&<FlightSimulation active={page==='simulation'} userId={accountUser?.uid||null} onRun={runFlightSimulation} getWorkspaceRocket={exportWorkspaceRocket} workspaceAvailable={state==='running'} onOpenWorkspace={()=>{setPage('workspace');setHome(false);}}/>}
   </React.Suspense>
  </main>
 </div>;
}

function ProductScreenshot({src,alt}){
 return <img src={src} alt={alt} loading="lazy" decoding="async"/>;
}

function IntroductionProductScreen({mode,label}){
 const [visible,setVisible]=useState(false); const screenRef=useRef(null);
 useEffect(()=>{
  const element=screenRef.current;
  if(!element)return;
  if(!('IntersectionObserver' in window)){setVisible(true);return;}
  const observer=new IntersectionObserver(entries=>{
   if(entries.some(entry=>entry.isIntersecting)){setVisible(true);observer.disconnect();}
  },{rootMargin:'320px 0px'});
  observer.observe(element);
  return()=>observer.disconnect();
 },[]);
 return <div ref={screenRef} className={`intro-product-screen intro-product-screen--${mode}`} role="img" aria-label={label}>
  {visible?<IntroductionPreviewBoundary mode={mode}><IntroductionProductPreview mode={mode}/></IntroductionPreviewBoundary>:<div className="intro-product-screen-placeholder" aria-hidden="true"/>}
 </div>;
}

class IntroductionPreviewBoundary extends React.Component {
 constructor(props){super(props);this.state={failed:false};}
 static getDerivedStateFromError(){return {failed:true};}
 componentDidCatch(error){console.error(`Introduction ${this.props.mode} preview failed`,error);}
 render(){return this.state.failed?<div className="intro-product-screen-placeholder" aria-hidden="true"/>:this.props.children;}
}

function IntroductionProductPreview({mode}){
 const [toolbarTarget,setToolbarTarget]=useState(null);
 const organizing=mode==='organize';
 return <div className="intro-product-preview" aria-hidden="true" inert={true}>
  <header className="dashboard-topbar">
   <nav className="dashboard-tabs" aria-label="Preview dashboard tabs">
    <button type="button" className={organizing?'active':''}>Workspace</button>
    <button type="button" className={!organizing?'active':''}>Flight Simulator</button>
   </nav>
   <div className="dashboard-workspace-tools">
    {organizing&&<div className="dashboard-workspace-actions"><div className="dashboard-drive-toolbar-target" ref={setToolbarTarget}/></div>}
    <button type="button" className="dashboard-settings" aria-label="Settings" tabIndex={-1}>
     <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9.7 3.3h4.6l.5 2a7.2 7.2 0 0 1 1.7 1l2-.5 2.3 4-1.5 1.5a7.6 7.6 0 0 1 0 2l1.5 1.5-2.3 4-2-.5a7.2 7.2 0 0 1-1.7 1l-.5 2H9.7l-.5-2a7.2 7.2 0 0 1-1.7-1l-2 .5-2.3-4 1.5-1.5a7.6 7.6 0 0 1 0-2L3.2 9.8l2.3-4 2 .5a7.2 7.2 0 0 1 1.7-1z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>
   </div>
  </header>
  {organizing
   ?<React.Suspense fallback={<div className="intro-product-screen-placeholder"/>}><DrivePage embedded toolbarTarget={toolbarTarget} user={null} previewMode/></React.Suspense>
   :<React.Suspense fallback={<div className="intro-product-screen-placeholder"/>}><FlightSimulation onRun={async()=>null} getWorkspaceRocket={()=>null} workspaceAvailable={false} onOpenWorkspace={()=>{}} active userId={null} previewMode/></React.Suspense>}
 </div>;
}

function IntroductionPage({user,authStatus,signInOpen,onOpenSignIn,onCloseSignIn,onUserChange,onAuthenticated,onContinue}){
 return <div className="intro-shell">
  <header className="intro-topbar">
   <div className="intro-brand"><span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M12 2.8c-3.1 3-4.1 6.2-4.1 10.1L12 10.7l4.1 2.2c0-3.9-1-7.1-4.1-10.1Z"/><circle cx="12" cy="7.2" r="1.35"/><path d="m7.9 10.8-3 3.6v3.2l4.4-2.1m6.8-4.7 3 3.6v3.2l-4.4-2.1M12 14.7v4"/></svg></span><strong>Rocketry Lab</strong></div>
   <div className="intro-top-actions">
    {user&&<button type="button" className="intro-continue" onClick={onContinue}>Dashboard</button>}
    {authStatus==='checking'&&<span className="intro-auth-status" role="status">Checking…</span>}
    <button type="button" className={`intro-account${user?' intro-account--signed-in':''}`} onClick={onOpenSignIn} disabled={authStatus==='checking'} aria-label={user?'Open account options':'Sign in'}>
     {user&&<span className="intro-account-avatar"><ProfilePhoto user={user} alt="" fallback={accountInitials(user)}/></span>}
     <span>{user?'Account':'Sign in'}</span>
    </button>
   </div>
  </header>
  <main className="intro-main">
   <section className="intro-hero" aria-labelledby="intro-title">
    <img className="intro-hero-photo" src="https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Artemis_I_Liftoff.jpg/1280px-Artemis_I_Liftoff.jpg" alt="" fetchPriority="high" />
    <div className="intro-hero-shade" aria-hidden="true"/>
    <div className="intro-copy">
     <span className="intro-eyebrow">OpenRocket 26.11</span>
     <h1 id="intro-title">Design a rocket.<br/>Model its flight.</h1>
     <p>Build in OpenRocket, then simulate a flight with local weather.</p>
    </div>
    <a className="intro-image-credit" href="https://commons.wikimedia.org/wiki/File:Artemis_I_Liftoff.jpg" target="_blank" rel="noreferrer">Artemis I launch · NASA / Isaac Watson</a>
   </section>
   <section className="intro-features" aria-label="Rocketry Lab features">
    <article className="intro-feature">
     <figure className="intro-feature-image intro-feature-image--wide"><ProductScreenshot src="/intro/openrocket-editor.webp" alt="OpenRocket rocket design editor showing the component library and design workspace"/></figure>
     <div className="intro-feature-copy"><span>01 · DESIGN</span><h2>Build in OpenRocket</h2><p>Edit and save .ork designs in the OpenRocket 26.11 editor, right in your browser.</p></div>
    </article>
    <article className="intro-feature">
     <div className="intro-feature-copy"><span>02 · ORGANIZE</span><h2>Keep project files together</h2><p>Store rocket designs, CSV data, and OBJ, SVG, or 3MF parts in one drive.</p></div>
     <figure className="intro-feature-image"><IntroductionProductScreen mode="organize" label="Rocketry Lab Workspace Drive screen"/></figure>
    </article>
    <article className="intro-feature">
     <figure className="intro-feature-image"><IntroductionProductScreen mode="simulate" label="Rocketry Lab Flight Simulator screen with launch map and forecast"/></figure>
     <div className="intro-feature-copy"><span>03 · SIMULATE</span><h2>Check the flight</h2><p>Choose a launch site and forecast, then review apogee, ejection altitude, flight time, and trajectory.</p></div>
    </article>
   </section>
  </main>
  <footer className="intro-legal"><a href="/terms.html" target="_blank" rel="noreferrer">Terms of Service</a><a href="/privacy.html" target="_blank" rel="noreferrer">Privacy Policy</a></footer>
  {signInOpen&&<SignInDialog user={user} entryMode={!user} onUserChange={onUserChange} onAuthenticated={onAuthenticated} onClose={onCloseSignIn}/>}
 </div>;
}

function SignInDialog({user,entryMode,onUserChange,onAuthenticated,onClose}){
 const dialogRef=useRef(null);
 useEffect(()=>{
  const dialog=dialogRef.current;
  if(!dialog)return;
  if(!dialog.open)dialog.showModal();
  return()=>{if(dialog.open)dialog.close();};
 },[]);
 return <dialog ref={dialogRef} className="signin-dialog" aria-label="Sign in to Rocketry Lab" onCancel={event=>{event.preventDefault();onClose();}} onClick={event=>{if(event.target===event.currentTarget)onClose();}}>
  <button type="button" className="signin-dialog-close" aria-label="Close sign-in window" onClick={onClose}>×</button>
  <React.Suspense fallback={<div className="entry-loading" role="status">Loading sign-in…</div>}><AccountPage user={user} entryMode={entryMode} onUserChange={onUserChange} onAuthenticated={onAuthenticated}/></React.Suspense>
 </dialog>;
}

class AppErrorBoundary extends React.Component {
 constructor(props){super(props);this.state={error:null};}
 static getDerivedStateFromError(error){return {error};}
 componentDidCatch(error){console.error('Rocketry Lab failed to load',error);}
 render(){
  if(this.state.error)return <main role="alert" style={{minHeight:'100vh',display:'grid',placeContent:'center',padding:24,color:'#e6ebf3',background:'#080b10'}}><h1>Rocketry Lab could not load</h1><p>Refresh the page to try again.</p></main>;
  return this.props.children;
 }
}

createRoot(document.getElementById('root')).render(<AppErrorBoundary><App/></AppErrorBoundary>);
