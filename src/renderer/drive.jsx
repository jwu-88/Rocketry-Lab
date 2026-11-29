import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {getGooglePickerConfig} from './firebase-app.js';
import {driveDatabaseName} from './drive-scope.js';
import {canContinueSheetConnection,ownsSheetAccess,sheetImportRange} from './sheet-import.js';

const MAX_FILE_BYTES = 1024 * 1024 * 1024;
const MAX_BATCH_BYTES = 1024 * 1024 * 1024;
const MAX_SHEET_CELLS = 500_000;
const MAX_SHEET_CSV_BYTES = 10 * 1024 * 1024;
const MIME_BY_EXTENSION = Object.freeze({
  ork:'application/octet-stream',obj:'text/plain',svg:'image/svg+xml','3mf':'model/3mf',
  stl:'model/stl',gltf:'model/gltf+json',glb:'model/gltf-binary',step:'model/step',stp:'model/step',
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',pdf:'application/pdf',csv:'text/csv',
});
let pickerApiPromise = null;

function extension(name){const base=String(name||'').split(/[\\/]/).pop()||'';const dot=base.lastIndexOf('.');return dot>0?base.slice(dot+1).toLowerCase():'';}
function mimeType(name,declared=''){
  const known=MIME_BY_EXTENSION[extension(name)];
  if(known)return known;
  const candidate=String(declared||'').trim().toLowerCase();
  return candidate.length<=127&&/^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/.test(candidate)?candidate:'application/octet-stream';
}
function database(ownerUid=null){
  return new Promise((resolve,reject)=>{
    let blocked=false;
  const request=indexedDB.open(driveDatabaseName(ownerUid),2);
    request.onupgradeneeded=event=>{
      const db=request.result;
      if(event.oldVersion===0){db.createObjectStore('files',{keyPath:'id'});db.createObjectStore('fileData',{keyPath:'id'});return;}
      if(event.oldVersion<2&&db.objectStoreNames.contains('designs')){
        const metadata=db.createObjectStore('files',{keyPath:'id'});
        const contents=db.createObjectStore('fileData',{keyPath:'id'});
        const cursorRequest=request.transaction.objectStore('designs').openCursor();
        cursorRequest.onsuccess=()=>{
          const cursor=cursorRequest.result;
          if(!cursor){db.deleteObjectStore('designs');return;}
          const item=cursor.value;
          const type=mimeType(item.name,item.type);
          const blob=item.data instanceof Blob?item.data:new Blob([item.data||new ArrayBuffer(0)],{type});
          metadata.put({id:item.id,name:String(item.name||'untitled'),type,size:item.size??blob.size,modified:Number(item.modified)||Date.now(),lastModified:Number(item.lastModified)||Number(item.modified)||Date.now()});
          contents.put({id:item.id,blob});
          cursor.continue();
        };
      }
    };
    request.onsuccess=()=>{if(blocked){request.result.close();return;}request.result.onversionchange=()=>request.result.close();resolve(request.result);};
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>{blocked=true;reject(new Error('Close another Rocketry Lab tab to update Drive storage.'));};
  });
}
async function transact(stores,mode,action,ownerUid=null){
  const db=await database(ownerUid);
  try{return await new Promise((resolve,reject)=>{
    let tx;let value;
    try{
      tx=db.transaction(stores,mode);
      const objectStores=Object.fromEntries(stores.map(name=>[name,tx.objectStore(name)]));
      const request=action(objectStores);
      if(request){request.onsuccess=()=>{value=request.result;};request.onerror=()=>reject(request.error);}
    }catch(error){reject(error);return;}
    tx.oncomplete=()=>resolve(value);
    tx.onerror=()=>reject(tx.error);
    tx.onabort=()=>reject(tx.error||new Error('Storage transaction cancelled.'));
  });}finally{db.close();}
}
export async function saveDriveRecords(records,ownerUid=null){
  const files=Array.from(records||[]).map(record=>record?.file).filter(Boolean);
  if(!files.length)return;
  const totalBytes=files.reduce((sum,file)=>sum+file.size,0);
  if(files.some(file=>file.size>MAX_FILE_BYTES)||totalBytes>MAX_BATCH_BYTES)throw new Error('Uploads are limited to 1 GB per file and per batch.');
  if(navigator.storage?.estimate){
    try{
      const estimate=await navigator.storage.estimate();
      const available=Number(estimate.quota)-Number(estimate.usage||0);
      if(Number.isFinite(available)&&totalBytes>available)throw new Error('There is not enough local storage for these files. Remove files or choose a smaller batch.');
    }catch(error){if(error?.message?.includes('not enough local storage'))throw error;}
  }
  const entries=Array.from(records||[]).filter(record=>record?.file).map(record=>{
    const file=record.file;
    const type=mimeType(file.name,file.type);
    const id=String(record.id||crypto.randomUUID());
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw new Error('This file has an invalid Drive ID.');
    const modified=Number(record.modified)||Date.now();
    return {metadata:{id,name:String(record.name||file.name||'untitled'),type,size:file.size,modified,lastModified:Number(record.lastModified)||Number(file.lastModified)||modified},blob:file.slice(0,file.size,type)};
  });
  await transact(['files','fileData'],'readwrite',stores=>{
    for(const entry of entries){stores.files.put(entry.metadata);stores.fileData.put({id:entry.metadata.id,blob:entry.blob});}
  },ownerUid);
}
export async function saveDriveFiles(selectedFiles,ownerUid=null){return saveDriveRecords(Array.from(selectedFiles||[]).map(file=>({file})),ownerUid);}
export async function saveDriveFile(file,metadata={},ownerUid=null){return saveDriveRecords([{...metadata,file}],ownerUid);}
export function deleteLocalDriveDatabase(ownerUid){
  if(!ownerUid)throw new Error('An account is required to remove its local Drive files.');
  return new Promise((resolve,reject)=>{
    const request=indexedDB.deleteDatabase(driveDatabaseName(ownerUid));
    request.onsuccess=()=>resolve();
    request.onerror=()=>reject(new Error('Could not remove this account’s local Drive files.'));
    request.onblocked=()=>reject(new Error('Close other Rocketry Lab tabs before deleting this account.'));
  });
}
export async function listDriveFiles(ownerUid=null){
  const all=await transact(['files'],'readonly',stores=>stores.files.getAll(),ownerUid);
  return all.sort((a,b)=>b.modified-a.modified);
}
export async function driveRecordAsFile(item,ownerUid=null){
  const content=await transact(['fileData'],'readonly',stores=>stores.fileData.get(item.id),ownerUid);
  if(!content?.blob)throw new Error('This file is no longer available in Drive.');
  return new File([content.blob],item.name,{type:mimeType(item.name,item.type),lastModified:item.lastModified||item.modified||Date.now()});
}
async function deleteDriveFile(id,ownerUid=null){await transact(['files','fileData'],'readwrite',stores=>{stores.files.delete(id);stores.fileData.delete(id);},ownerUid);}
function safeDownloadName(name){return String(name||'rocket-file').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g,'_').replace(/[. ]+$/,'').slice(0,240)||'rocket-file';}
function download(file){const url=URL.createObjectURL(file);const link=document.createElement('a');link.href=url;link.download=safeDownloadName(file.name);link.click();setTimeout(()=>URL.revokeObjectURL(url),30_000);}
function isRocketFile(item){return String(item.name||'').toLowerCase().endsWith('.ork');}
function fileSize(bytes){if(!Number.isFinite(bytes)||bytes<0)return '—';if(bytes<1024)return `${bytes} B`;const units=['KB','MB','GB'];let size=bytes/1024,index=0;while(size>=1024&&index<units.length-1){size/=1024;index++;}return `${size.toFixed(size>=10?0:1)} ${units[index]}`;}

function DriveFileIcon({name}){
 const type=extension(name);
 if(type==='ork')return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3c-2.8 2.6-3.7 5.4-3.7 8.7v6.1L12 16l3.7 1.8v-6.1C15.7 8.4 14.8 5.6 12 3Z"/><path d="m8.3 11-3 3.2v3l4.1-1.8m6.3-4.4 3 3.2v3l-4.1-1.8M12 17.3v3"/></svg>;
 if(type==='csv')return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 4h14v16H5zM5 9h14M5 14h14M10 4v16M15 4v16"/></svg>;
 if(type==='svg')return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m5 17 5-5 3 3 2-2 4 4"/></svg>;
 if(['obj','3mf','stl','gltf','glb','step','stp'].includes(type))return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4.5 7.8 7.5 4.3 7.5-4.3M12 12v8.4M8 5.2l8 4.6"/></svg>;
 return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 3h8l5 5v13H6zM14 3v5h5M9 13h7M9 17h7"/></svg>;
}

function loadGooglePicker(){
 if(window.google?.picker?.PickerBuilder)return Promise.resolve(window.google.picker);
 if(pickerApiPromise)return pickerApiPromise;
 pickerApiPromise=new Promise((resolve,reject)=>{
  const loadPicker=()=>window.gapi.load('picker',{
   callback:()=>window.google?.picker?.PickerBuilder?resolve(window.google.picker):reject(new Error('Google Picker did not finish loading.')),
   onerror:()=>reject(new Error('Google Picker could not load. Check your connection and try again.')),
   timeout:12000,
   ontimeout:()=>reject(new Error('Google Picker timed out. Try again.')),
  });
  if(window.gapi?.load){loadPicker();return;}
  let script=document.querySelector('script[data-rocketry-google-picker]');
  if(!script){script=document.createElement('script');script.src='https://apis.google.com/js/api.js';script.async=true;script.dataset.rocketryGooglePicker='true';}
  script.addEventListener('load',loadPicker,{once:true});
  script.addEventListener('error',()=>reject(new Error('Google Picker could not load. Check your connection and try again.')),{once:true});
  if(!script.isConnected)document.head.appendChild(script);
 }).catch(error=>{pickerApiPromise=null;throw error;});
 return pickerApiPromise;
}

async function googleApiJson(url,accessToken){
 let response;
 try{response=await fetch(url,{headers:{Authorization:`Bearer ${accessToken}`},credentials:'omit',cache:'no-store'});}
 catch{throw new Error('Could not reach Google Sheets. Check your connection and try again.');}
 const body=await response.json().catch(()=>({}));
 if(!response.ok){
  if(response.status===401)throw new Error('Google access expired. Reconnect and choose the sheet again.');
  if(response.status===403)throw new Error('Google could not read this sheet. Check its access and enable the Sheets API for this project.');
  if(response.status===404)throw new Error('The selected Google Sheet is no longer available.');
  throw new Error(body?.error?.message||'Google Sheets could not return this data.');
 }
 return body;
}

function safeSheetTitle(title){return String(title||'Sheet').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g,'_').replace(/[. ]+$/,'').slice(0,100)||'Sheet';}
function sheetIdFromInput(value){
 const text=String(value||'').trim();
 if(/^[A-Za-z0-9_-]{10,128}$/.test(text))return text;
 try{
  const url=new URL(text);
  const match=url.hostname==='docs.google.com'&&url.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]{10,128})(?:\/|$)/);
  if(match)return match[1];
 }catch{}
 throw new Error('Paste a Google Sheets link or spreadsheet ID.');
}
function csvCell(value){
 let text=value==null?'':String(value);
 if(typeof value!=='number'&&/^[\s]*[=+\-@]/.test(text))text=`'${text}`;
 return `"${text.replaceAll('"','""')}"`;
}
function sheetValuesToCsv(values){
 const rows=Array.isArray(values)?values.map(row=>Array.isArray(row)?row:[]):[];
 const cells=rows.reduce((count,row)=>count+row.length,0);
 if(!rows.length||!cells)throw new Error('This sheet tab has no data to import.');
 if(cells>MAX_SHEET_CELLS)throw new Error('This tab is too large. Keep the import under 500,000 cells.');
 const csv=rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
 if(new Blob([csv]).size>MAX_SHEET_CSV_BYTES)throw new Error('This tab is too large. Keep the CSV under 10 MB.');
 return csv;
}

export default function Drive({onOpen,user,onUserChange,embedded=false,toolbarTarget=null,previewMode=false}) {
 const ownerUid=previewMode?null:(user?.uid||null);
 const [files,setFiles]=useState([]); const [filesOwnerUid,setFilesOwnerUid]=useState(ownerUid); const [status,setStatus]=useState(''); const [loading,setLoading]=useState(true); const [uploading,setUploading]=useState(false); const [orkOnly,setOrkOnly]=useState(false);
 const [csvBusy,setCsvBusy]=useState(false); const [sheetOpen,setSheetOpen]=useState(false); const [sheetBusy,setSheetBusy]=useState(false); const [sheetNeedsLink,setSheetNeedsLink]=useState(false); const [sheetLink,setSheetLink]=useState('');
 const [selectedSheet,setSelectedSheet]=useState(null); const [sheetTabs,setSheetTabs]=useState([]); const [selectedTabId,setSelectedTabId]=useState(''); const sheetAccessToken=useRef(''); const sheetAccessUid=useRef(''); const sheetAccessExpiresAt=useRef(0); const sheetRequest=useRef(0); const pendingSheetConnection=useRef(0); const pendingSheetOwnerUid=useRef(''); const pickerRef=useRef(null); const pickerResolve=useRef(null); const importMenuRef=useRef(null); const uploadInputRef=useRef(null); const csvInputRef=useRef(null);
 const currentOwner=useRef(ownerUid); currentOwner.current=ownerUid;
 const fileReadRequest=useRef(0);
 const visibleFiles=filesOwnerUid===ownerUid?files:[];
 const filteredFiles=orkOnly?visibleFiles.filter(isRocketFile):visibleFiles;
 const filesLoading=loading||filesOwnerUid!==ownerUid;
 const previousOwner=useRef(ownerUid);
 function closeImportMenu(){if(importMenuRef.current)importMenuRef.current.open=false;}
 async function refresh(scope=ownerUid){
  if(scope!==currentOwner.current)return;
  const request=++fileReadRequest.current;setLoading(true);
  try{const nextFiles=await listDriveFiles(scope);if(request!==fileReadRequest.current||scope!==currentOwner.current)return;setFiles(nextFiles);setFilesOwnerUid(scope);setStatus('');}
  catch(error){if(request===fileReadRequest.current&&scope===currentOwner.current)setStatus(error.message||'Could not access Drive.');}
  finally{if(request===fileReadRequest.current&&scope===currentOwner.current)setLoading(false);}
 }
 useEffect(()=>{
  if(previewMode){
   setFiles([]);setFilesOwnerUid(null);setLoading(false);setStatus('');
   return()=>{fileReadRequest.current++;};
  }
  const previousOwnerUid=previousOwner.current;
  const ownerChanged=previousOwnerUid!==ownerUid;
  const pendingGuestSignIn=previousOwnerUid===null&&ownerUid&&pendingSheetConnection.current===sheetRequest.current&&(!pendingSheetOwnerUid.current||pendingSheetOwnerUid.current===ownerUid);
  previousOwner.current=ownerUid;
  if(ownerChanged){if(!pendingGuestSignIn)closeSheetImport();setUploading(false);setCsvBusy(false);}
  setFiles([]);setFilesOwnerUid(ownerUid);
  setStatus('');
  void refresh();
  return()=>{fileReadRequest.current++;};
 },[ownerUid,previewMode]);
 useEffect(()=>{
  function closeOnOutsideClick(event){if(importMenuRef.current?.open&&!importMenuRef.current.contains(event.target))closeImportMenu();}
  function closeOnEscape(event){if(event.key==='Escape'&&importMenuRef.current?.open){closeImportMenu();importMenuRef.current.querySelector('summary')?.focus();}}
  document.addEventListener('pointerdown',closeOnOutsideClick);
  document.addEventListener('keydown',closeOnEscape);
  return()=>{document.removeEventListener('pointerdown',closeOnOutsideClick);document.removeEventListener('keydown',closeOnEscape);};
 },[]);
 useEffect(()=>()=>{
  fileReadRequest.current++;sheetRequest.current++;
  pendingSheetConnection.current=0;pendingSheetOwnerUid.current='';
  try{pickerRef.current?.setVisible(false);}catch{}
  pickerRef.current=null;
  const resolve=pickerResolve.current;pickerResolve.current=null;resolve?.(null);
  sheetAccessToken.current='';sheetAccessUid.current='';sheetAccessExpiresAt.current=0;
 },[]);
 async function upload(event){
  closeImportMenu();const scope=ownerUid;const selected=Array.from(event.target.files||[]);event.target.value='';if(!selected.length)return;
  setUploading(true);setStatus('');
  try{await saveDriveFiles(selected,scope);await refresh();}
  catch(error){if(scope===currentOwner.current)setStatus(error?.name==='QuotaExceededError'?'Browser storage is full. Remove files or try a smaller upload.':error.message||'Could not save the selected files.');}
  finally{if(scope===currentOwner.current)setUploading(false);}
 }
 async function uploadCsv(event){
  closeImportMenu();const scope=ownerUid;const file=event.target.files?.[0];event.target.value='';if(!file)return;
  if(extension(file.name)!=='csv'){setStatus('Choose a .csv file.');return;}
  setCsvBusy(true);setStatus('');
  try{await saveDriveFile(file,{},scope);await refresh();if(scope===currentOwner.current)setStatus('CSV saved to Drive on this device.');}
  catch(error){if(scope===currentOwner.current)setStatus(error?.name==='QuotaExceededError'?'Browser storage is full. Remove files or try a smaller upload.':error.message||'Could not save this CSV.');}
  finally{if(scope===currentOwner.current)setCsvBusy(false);}
 }
 function sheetAccessIsFresh(uid,activeUid=currentOwner.current){return Date.now()+15000<sheetAccessExpiresAt.current&&ownsSheetAccess(uid,String(activeUid||''));}
 function closeSheetImport(){sheetRequest.current++;pendingSheetConnection.current=0;pendingSheetOwnerUid.current='';try{pickerRef.current?.setVisible(false);}catch{}pickerRef.current=null;const resolve=pickerResolve.current;pickerResolve.current=null;resolve?.(null);setSheetOpen(false);setSheetBusy(false);setSheetNeedsLink(false);setSheetLink('');setSelectedSheet(null);setSheetTabs([]);setSelectedTabId('');sheetAccessToken.current='';sheetAccessUid.current='';sheetAccessExpiresAt.current=0;}
 async function loadDesktopSheet(){
  const request=sheetRequest.current;
  const token=sheetAccessToken.current;
  const authorizedUid=sheetAccessUid.current;
  const activeUid=String(currentOwner.current||'');
  let id;
  try{id=sheetIdFromInput(sheetLink);}catch(error){setStatus(error.message);return;}
  if(!token||!sheetAccessIsFresh(authorizedUid,activeUid)){closeSheetImport();setStatus('Reconnect Google Sheets with this account.');return;}
  setSheetBusy(true);setStatus('Loading sheet…');
  try{
   const fields=encodeURIComponent('properties(title),sheets(properties(sheetId,title,index,gridProperties(rowCount,columnCount)))');
   const details=await googleApiJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=${fields}`,token);
   if(request!==sheetRequest.current||sheetAccessUid.current!==authorizedUid||!sheetAccessIsFresh(authorizedUid,currentOwner.current))return;
   const tabs=(details.sheets||[]).map(item=>item.properties).filter(item=>item&&Number.isFinite(Number(item.sheetId))&&item.title).sort((a,b)=>Number(a.index||0)-Number(b.index||0));
   if(!tabs.length)throw new Error('This spreadsheet does not contain an importable tab.');
   setSelectedSheet({id,title:String(details.properties?.title||'Google Sheet')});setSheetTabs(tabs);setSelectedTabId(String(tabs[0].sheetId));setSheetNeedsLink(false);setStatus('Choose a tab to import.');
  }catch(error){if(request===sheetRequest.current&&ownsSheetAccess(authorizedUid,currentOwner.current))setStatus(error?.message||'Could not load this sheet.');}
  finally{if(request===sheetRequest.current)setSheetBusy(false);}
 }
 async function chooseGoogleSheet(){
  const config=getGooglePickerConfig();
  if(!config.apiKey||!config.projectNumber){setStatus('Google Sheets is not configured for this Firebase app.');return;}
  const request=++sheetRequest.current;
  pendingSheetConnection.current=request;
  const startingUid=String(currentOwner.current||'');
  try{pickerRef.current?.setVisible(false);}catch{}
  pickerRef.current=null;const resolveOldPicker=pickerResolve.current;pickerResolve.current=null;resolveOldPicker?.(null);sheetAccessToken.current='';sheetAccessUid.current='';sheetAccessExpiresAt.current=0;
  setSheetOpen(true);setSheetBusy(true);setSheetNeedsLink(false);setSheetLink('');setStatus('');setSelectedSheet(null);setSheetTabs([]);setSelectedTabId('');
  try{
   const {connectGoogleSheets}=await import('./firebase-auth.js');
   const connection=await connectGoogleSheets(user);
   if(request!==sheetRequest.current)return;
   const authorizedUid=String(connection.user?.uid||'');
   if(!authorizedUid||!connection.accessToken)throw new Error('Google did not return a signed-in account and access token.');
   pendingSheetOwnerUid.current=authorizedUid;
   if(!canContinueSheetConnection(startingUid,authorizedUid,currentOwner.current)){
    closeSheetImport();setStatus('Your account changed. Reconnect Google Sheets.');return;
   }
   sheetAccessUid.current=authorizedUid;
   sheetAccessExpiresAt.current=Date.now()+Math.max(60,(Number(connection.expiresIn)||3600)-30)*1000;
   if(connection.user)onUserChange?.(connection.user);
   if(window.rocketryDesktop?.isDesktop){
    sheetAccessToken.current=connection.accessToken;
    setSheetNeedsLink(true);
    setStatus('Paste a Google Sheets link shared with your Google account.');
    return;
   }
   const pickerApi=await loadGooglePicker();
   if(request!==sheetRequest.current)return;
   const picked=await new Promise((resolve,reject)=>{
    try{
     pickerResolve.current=resolve;
     const picker=new pickerApi.PickerBuilder()
      .addView(new pickerApi.DocsView(pickerApi.ViewId.SPREADSHEETS))
      .setOAuthToken(connection.accessToken)
      .setDeveloperKey(config.apiKey)
      .setAppId(config.projectNumber)
      .setOrigin(window.location.origin)
      .setTitle('Select a Google Sheet')
      .setMaxItems(1)
      .setCallback(data=>{
       if(pickerResolve.current!==resolve)return;
       if(data.action===pickerApi.Action.PICKED){pickerRef.current=null;pickerResolve.current=null;resolve(data.docs?.[0]||null);}
       else if(data.action===pickerApi.Action.CANCEL){pickerRef.current=null;pickerResolve.current=null;resolve(null);}
      })
      .build();
     pickerRef.current=picker;
     picker.setVisible(true);
    }catch(error){reject(error);}
   });
   if(request!==sheetRequest.current||sheetAccessUid.current!==authorizedUid)return;
   const activeUid=String(currentOwner.current||'');
   if(activeUid&&!ownsSheetAccess(authorizedUid,activeUid))throw new Error('Your account changed. Reconnect Google Sheets.');
   if(!picked){setStatus('No Google Sheet selected.');return;}
   const id=String(picked.id||'');
   if(!/^[A-Za-z0-9_-]{10,128}$/.test(id))throw new Error('Google returned an invalid sheet ID.');
   const fields=encodeURIComponent('properties(title),sheets(properties(sheetId,title,index,gridProperties(rowCount,columnCount)))');
   const details=await googleApiJson(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?fields=${fields}`,connection.accessToken);
   if(request!==sheetRequest.current||sheetAccessUid.current!==authorizedUid||(currentOwner.current&&!ownsSheetAccess(authorizedUid,currentOwner.current)))return;
   const tabs=(details.sheets||[]).map(item=>item.properties).filter(item=>item&&Number.isFinite(Number(item.sheetId))&&item.title).sort((a,b)=>Number(a.index||0)-Number(b.index||0));
   if(!tabs.length)throw new Error('This spreadsheet does not contain an importable tab.');
   setSelectedSheet({id,title:String(details.properties?.title||picked.name||'Google Sheet')});
   setSheetTabs(tabs);setSelectedTabId(String(tabs[0].sheetId));sheetAccessToken.current=connection.accessToken;
   setStatus(connection.isNewUser?'Account created. Choose a tab to import.':'Choose a tab to import.');
  }catch(error){
   if(request!==sheetRequest.current)return;
   if(error?.code==='auth/configuration-not-found'||error?.code==='auth/operation-not-allowed')setStatus('Enable Google sign-in in Firebase before connecting Sheets.');
   else if(error?.code==='auth/popup-blocked')setStatus('Allow pop-ups to connect Google Sheets, then try again.');
   else if(error?.code==='auth/credential-already-in-use'||error?.code==='auth/user-mismatch')setStatus('That Google account belongs to another Rocketry Lab account. Sign in with that account first.');
   else setStatus(error?.message||'Could not connect Google Sheets.');
  }finally{if(request===sheetRequest.current){pendingSheetConnection.current=0;pendingSheetOwnerUid.current='';setSheetBusy(false);}}
 }
 async function importSelectedSheet(){
  const tab=sheetTabs.find(item=>String(item.sheetId)===selectedTabId);
  const token=sheetAccessToken.current;
  const authorizedUid=sheetAccessUid.current;
  const activeUid=String(currentOwner.current||'');
  if(!selectedSheet||!tab||!token||!sheetAccessIsFresh(authorizedUid,activeUid)){closeSheetImport();setStatus('Reconnect Google Sheets with this account.');return;}
  const request=sheetRequest.current;
  setSheetBusy(true);setStatus('Importing sheet…');
  try{
   const range=sheetImportRange(tab.title,tab.gridProperties);
   const encodedRange=encodeURIComponent(range).replace(/[!'()*]/g,char=>`%${char.charCodeAt(0).toString(16).toUpperCase()}`);
   const valuesUrl=`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(selectedSheet.id)}/values/${encodedRange}?majorDimension=ROWS&valueRenderOption=UNFORMATTED_VALUE`;
   const result=await googleApiJson(valuesUrl,token);
   if(request!==sheetRequest.current||!sheetAccessIsFresh(sheetAccessUid.current,currentOwner.current))return;
   const csv=sheetValuesToCsv(result.values);
   const name=`${safeSheetTitle(selectedSheet.title)} - ${safeSheetTitle(tab.title)}.csv`;
   const file=new File([csv],name,{type:'text/csv',lastModified:Date.now()});
   await saveDriveFile(file,{},authorizedUid);
   if(request!==sheetRequest.current||!sheetAccessIsFresh(sheetAccessUid.current,currentOwner.current))return;
   await refresh();if(request===sheetRequest.current&&ownsSheetAccess(sheetAccessUid.current,currentOwner.current))setStatus(`Imported ${tab.title} to Drive.`);
  }catch(error){if(request===sheetRequest.current&&ownsSheetAccess(sheetAccessUid.current,currentOwner.current))setStatus(error?.message||'Could not import this sheet.');}
  finally{if(request===sheetRequest.current)setSheetBusy(false);}
 }
 async function remove(item){if(!window.confirm(`Delete ${item.name} from this device?`))return;const scope=ownerUid;try{await deleteDriveFile(item.id,scope);if(scope===currentOwner.current)await refresh();}catch(error){if(scope===currentOwner.current)setStatus(error.message||'Could not delete this file.');}}
 async function share(item){const scope=ownerUid;try{const file=await driveRecordAsFile(item,scope);if(scope!==currentOwner.current)return;if(!navigator.share||!navigator.canShare?.({files:[file]})){setStatus('File sharing is unavailable here. Download the file instead.');return;}await navigator.share({files:[file],title:item.name});}catch(error){if(scope===currentOwner.current&&error.name!=='AbortError')setStatus(error.message||'Could not open the share sheet.');}}
 async function openRocket(item){if(!isRocketFile(item)||!onOpen)return;const scope=ownerUid;try{const file=await driveRecordAsFile(item,scope);if(scope===currentOwner.current)onOpen(file);}catch(error){if(scope===currentOwner.current)setStatus(error.message||'Could not open this rocket design.');}}
 async function downloadItem(item){const scope=ownerUid;try{const file=await driveRecordAsFile(item,scope);if(scope===currentOwner.current)download(file);}catch(error){if(scope===currentOwner.current)setStatus(error.message||'Could not download this file.');}}
 const driveActions=<div className="drive-header-actions">
  <button type="button" className={`secondary drive-filter${orkOnly?' active':''}`} onClick={()=>setOrkOnly(value=>!value)} aria-pressed={orkOnly} aria-label={orkOnly?'Show all files':'Show only OpenRocket .ork files'} title={orkOnly?'Show all files':'Show only OpenRocket .ork files'}><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 6h16l-6.4 7.1v4.8l-3.2 1v-5.8L4 6Z"/></svg></button>
  <details ref={importMenuRef} className="drive-import-dropdown">
   <summary className="drive-import-trigger" aria-label="Import files">Import files<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="m4 6 4 4 4-4"/></svg></summary>
   <div className="drive-import-menu" aria-label="Import options">
    <button type="button" aria-label="Upload files" onClick={()=>uploadInputRef.current?.click()} disabled={uploading}>{uploading?'Saving files…':'Upload files'}</button>
    <span className="drive-import-divider" aria-hidden="true"/>
    <button type="button" aria-label="Import CSV" onClick={()=>csvInputRef.current?.click()} disabled={csvBusy}>{csvBusy?'Saving CSV…':'Import CSV'}</button>
    <button type="button" aria-label="Google Sheets" onClick={()=>{closeImportMenu();if(sheetOpen)closeSheetImport();else{setSheetOpen(true);setStatus('');}}} disabled={sheetBusy}>Google Sheets</button>
   </div>
  </details>
  <input ref={uploadInputRef} className="drive-hidden-input" type="file" multiple onChange={upload} aria-label="Choose files to upload" tabIndex={-1} hidden/>
  <input ref={csvInputRef} className="drive-hidden-input" type="file" accept=".csv,text/csv" onChange={uploadCsv} aria-label="Choose a CSV file" tabIndex={-1} hidden/>
 </div>;
 return <div className={`drive-page${embedded?' drive-page-embedded workspace-drive':''}`}>
  {!embedded&&<div className="drive-header"><h1>Drive</h1>{driveActions}</div>}
  {embedded&&toolbarTarget&&createPortal(driveActions,toolbarTarget)}
  {sheetOpen&&<section className="drive-sheet-panel" aria-label="Google Sheets import">
   <div className="drive-sheet-heading"><div><h2>Google Sheets</h2><p>Choose a sheet, then import a tab as CSV.</p></div><button type="button" className="drive-sheet-close secondary" onClick={closeSheetImport} aria-label="Close Google Sheets import">×</button></div>
   {!selectedSheet?(sheetNeedsLink?<form className="drive-sheet-link-form" onSubmit={event=>{event.preventDefault();void loadDesktopSheet();}}><input aria-label="Google Sheets link" autoComplete="off" value={sheetLink} onChange={event=>setSheetLink(event.target.value)} placeholder="Paste a Google Sheets link or ID" disabled={sheetBusy}/><button type="submit" disabled={sheetBusy||!sheetLink.trim()}>{sheetBusy?'Loading…':'Load sheet'}</button></form>:<button type="button" className="drive-sheet-connect" onClick={chooseGoogleSheet} disabled={sheetBusy}>{sheetBusy?'Connecting…':'Connect and choose a sheet'}</button>):<>
    <div className="drive-sheet-selection"><strong>{selectedSheet.title}</strong><select aria-label="Sheet tab" value={selectedTabId} onChange={event=>setSelectedTabId(event.target.value)} disabled={sheetBusy}>{sheetTabs.map(tab=><option key={tab.sheetId} value={String(tab.sheetId)}>{tab.title}</option>)}</select><button type="button" onClick={importSelectedSheet} disabled={sheetBusy}>{sheetBusy?'Importing…':'Import tab to Drive'}</button><a className="secondary drive-sheet-open" href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(selectedSheet.id)}/edit`} target="_blank" rel="noopener noreferrer">Open in Sheets</a><button type="button" className="secondary" onClick={chooseGoogleSheet} disabled={sheetBusy}>Choose another</button></div>
   </>}
   <p className="drive-sheet-disclosure">{window.rocketryDesktop?.isDesktop?'Read-only spreadsheet access. Use a sheet shared with your Google account.':'Google can access only the sheet you choose.'} Limit: 500,000 cells, 10 MB, 10,000 rows, or 100 columns.</p>
  </section>}
  <div className="drive-card">{filesLoading?<div className="drive-empty" role="status">Loading…</div>:filteredFiles.length===0?<div className="drive-empty"><strong>{orkOnly?'No OpenRocket files':'No files yet'}</strong><span>{orkOnly?'Add an .ork design or clear the filter.':'Upload rocket designs and model assets.'}</span>{orkOnly&&<button type="button" className="drive-clear-filter secondary" onClick={()=>setOrkOnly(false)}>Show all files</button>}</div>:<div className="drive-list">
   <div className="drive-file-grid" role="list" aria-label="Drive files">
    {filteredFiles.map(item=>{
     const openable=isRocketFile(item)&&Boolean(onOpen);
     const modifiedDate=Number.isFinite(Number(item.modified))?new Date(Number(item.modified)):null;
     const modified=modifiedDate&&!Number.isNaN(modifiedDate.getTime())?modifiedDate.toLocaleDateString():'—';
     return <article className="drive-file-card" role="listitem" key={item.id}>
      <div className="drive-file-card-top"><span className={`drive-icon drive-icon-${extension(item.name)||'file'}`} aria-hidden="true"><DriveFileIcon name={item.name}/></span>
       <details className="drive-file-menu" onClick={event=>{if(event.target.closest('button'))event.currentTarget.open=false;}}>
        <summary aria-label={`Options for ${item.name}`} title="More options"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg></summary>
        <div className="drive-file-menu-content">
         {openable&&<button type="button" onClick={()=>openRocket(item)}>Open</button>}
         <button type="button" onClick={()=>share(item)}>Share</button>
         <button type="button" onClick={()=>downloadItem(item)}>Download</button>
         <span className="drive-import-divider" aria-hidden="true"/>
         <button type="button" className="drive-file-delete" onClick={()=>remove(item)}>Delete</button>
        </div>
       </details>
      </div>
      {openable?<button type="button" className="drive-file-open" onClick={()=>openRocket(item)} title={`Open ${item.name}`}><bdi>{item.name}</bdi></button>:<div className="drive-file-name"><bdi>{item.name}</bdi></div>}
      <div className="drive-file-meta"><span>{extension(item.name).slice(0,8).toUpperCase()||'FILE'}</span><span>{fileSize(item.size)}</span><time dateTime={modifiedDate&&!Number.isNaN(modifiedDate.getTime())?modifiedDate.toISOString():undefined}>{modified}</time></div>
     </article>;
    })}
   </div>
  </div>}</div>
  {!embedded&&<p className="drive-note">{ownerUid?'Stored in this account’s local Drive.':'Stored on this device.'}</p>}{status&&<p role="status" className="drive-notice">{status}</p>}
 </div>;
}
