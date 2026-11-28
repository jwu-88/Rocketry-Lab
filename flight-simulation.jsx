import React, {useEffect, useMemo, useRef, useState} from 'react';
import {forecastClockAt,forecastDateKeyAt,interpolateForecastValue,localForecastTimeToEpoch} from './forecast-time.js';
import {defaultForecastMinute} from './forecast-selection.js';
import {DEFAULT_LAUNCH_SITE,isLocationBookmarked,locationBookmarkId,locationBookmarksStorageKey,readLocationBookmarks,toggleLocationBookmark,writeLocationBookmarks} from './location-bookmarks.js';

const MINUTELY_15_VARS = 'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_speed_80m,wind_direction_80m';
const HOURLY_VARS = 'surface_pressure,wind_speed_120m,wind_direction_120m';
const WEATHER_REFRESH_MS = 30 * 60 * 1000;
const forecastFormatters = new Map();

function mercator(lat, lon, zoom) {
  const size = 256 * 2 ** zoom;
  const safeLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const sin = Math.sin(safeLat * Math.PI / 180);
  return {x:(lon + 180) / 360 * size, y:(.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size};
}
function unmercator(x, y, zoom) {
  const size = 256 * 2 ** zoom;
  const lon = x / size * 360 - 180;
  const n = Math.PI - 2 * Math.PI * y / size;
  const lat = 180 / Math.PI * Math.atan(Math.sinh(n));
  return {latitude:Math.max(-85.0511, Math.min(85.0511, lat)), longitude:((lon + 540) % 360) - 180};
}

function LocationMap({site, onPick}) {
  const box = useRef(null);
  const drag = useRef(null);
  const [dragOffset,setDragOffset] = useState({x:0,y:0});
  const [size,setSize] = useState({width:760,height:460});
  const [center,setCenter] = useState({latitude:site.latitude,longitude:site.longitude});
  const [zoom,setZoom] = useState(9);

  useEffect(()=>{setCenter({latitude:site.latitude,longitude:site.longitude});},[site.latitude,site.longitude]);
  useEffect(()=>{
    if(!box.current)return;
    const observer=new ResizeObserver(entries=>{const rect=entries[0]?.contentRect;if(rect?.width&&rect?.height)setSize({width:rect.width,height:rect.height});});
    observer.observe(box.current);
    return()=>observer.disconnect();
  },[]);

  const tiles=useMemo(()=>{
    const world=mercator(center.latitude,center.longitude,zoom); const left=world.x-size.width/2; const top=world.y-size.height/2;
    const firstX=Math.floor(left/256), lastX=Math.floor((left+size.width)/256);
    const firstY=Math.floor(top/256), lastY=Math.floor((top+size.height)/256); const max=2**zoom; const out=[];
    for(let x=firstX;x<=lastX;x++)for(let y=firstY;y<=lastY;y++){
      if(y<0||y>=max)continue;
      out.push({key:`${zoom}-${x}-${y}`,src:`https://tile.openstreetmap.org/${zoom}/${((x%max)+max)%max}/${y}.png`,left:x*256-left,top:y*256-top});
    }
    return out;
  },[center,zoom,size]);
  const selectedPin=useMemo(()=>{
    const selected=mercator(site.latitude,site.longitude,zoom);
    const mapCenter=mercator(center.latitude,center.longitude,zoom);
    const worldSize=256*2**zoom;
    let dx=selected.x-mapCenter.x;
    if(dx>worldSize/2)dx-=worldSize;
    else if(dx< -worldSize/2)dx+=worldSize;
    const x=size.width/2+dx;
    const y=size.height/2+selected.y-mapCenter.y;
    return {x,y,visible:x>=0&&x<=size.width&&y>=0&&y<=size.height};
  },[site.latitude,site.longitude,center.latitude,center.longitude,zoom,size]);

  function pointerDown(event){
    if(event.button!==0)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragOffset({x:0,y:0});
    drag.current={x:event.clientX,y:event.clientY,dx:0,dy:0,world:mercator(center.latitude,center.longitude,zoom),moved:false};
  }
  function pointerMove(event){
    if(!drag.current)return;
    const item=drag.current, dx=event.clientX-item.x,dy=event.clientY-item.y;
    item.dx=dx;item.dy=dy;
    if(Math.hypot(dx,dy)>4)item.moved=true;
    if(item.moved)setDragOffset({x:dx,y:dy});
  }
  function pointerUp(event){
    const item=drag.current; drag.current=null;
    if(!item)return;
    if(item.moved){setCenter(unmercator(item.world.x-item.dx,item.world.y-item.dy,zoom));setDragOffset({x:0,y:0});return;}
    if(!box.current)return;
    const rect=box.current.getBoundingClientRect(); const world=mercator(center.latitude,center.longitude,zoom);
    const point=unmercator(world.x+event.clientX-rect.left-rect.width/2,world.y+event.clientY-rect.top-rect.height/2,zoom);
    onPick(point);
  }
  function changeZoom(amount){setZoom(value=>Math.max(3,Math.min(15,value+amount)));}

  return <div className="location-map" ref={box} role="group" tabIndex={0} onKeyDown={event=>{if(event.target!==event.currentTarget)return;if(event.key==='Enter'||event.key===' '){event.preventDefault();onPick({latitude:center.latitude,longitude:center.longitude});}else if(event.key==='+'||event.key==='='){event.preventDefault();changeZoom(1);}else if(event.key==='-'){event.preventDefault();changeZoom(-1);}else if(event.key.startsWith('Arrow')){event.preventDefault();const step=0.001;onPick({latitude:Math.max(-85.0511,Math.min(85.0511,site.latitude+(event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0))),longitude:((site.longitude+(event.key==='ArrowRight'?step:event.key==='ArrowLeft'?-step:0)+540)%360)-180});}}} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={()=>{drag.current=null;setDragOffset({x:0,y:0});}} onWheel={event=>{event.preventDefault();changeZoom(event.deltaY<0?1:-1);}} aria-label="Launch location map. Drag to pan, click to select a launch site, use plus and minus to zoom, or press Enter to select the center.">
    {tiles.map(tile=><img key={tile.key} className="map-tile" src={tile.src} alt="" draggable="false" style={{left:tile.left+dragOffset.x,top:tile.top+dragOffset.y}} />)}
    <div className="map-crosshair" aria-hidden="true"><span/></div>
    {selectedPin.visible&&<div className="map-pin" aria-label="Selected launch site" style={{left:selectedPin.x,top:selectedPin.y}}><span/></div>}
    <div className="map-tools"><button type="button" aria-label="Center map on selected launch site" title="Center on selected site" onPointerDown={event=>event.stopPropagation()} onClick={()=>{setCenter({latitude:site.latitude,longitude:site.longitude});setDragOffset({x:0,y:0});}}>⌖</button><button type="button" aria-label={`Zoom in, level ${zoom+1}`} onPointerDown={event=>event.stopPropagation()} onClick={()=>changeZoom(1)}>＋</button><button type="button" aria-label={`Zoom out, level ${zoom-1}`} onPointerDown={event=>event.stopPropagation()} onClick={()=>changeZoom(-1)}>−</button></div>
    <div className="map-instructions">Drag to pan · click to set site · scroll to zoom</div>
    <a className="map-attribution" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" onPointerDown={event=>event.stopPropagation()}>© OpenStreetMap</a>
  </div>;
}

function compass(degrees) {
  if(!Number.isFinite(Number(degrees)))return '—';
  return ['N','NE','E','SE','S','SW','W','NW'][Math.round(((Number(degrees)%360)+360)%360/45)%8];
}
function weatherNumber(values,key,index){
  const value=values?.[key]?.[index];
  return value===null||value===undefined||value===''?NaN:Number(value);
}
function interpolatedHourlyNumber(hourly,key,epochSeconds,circular=false){
  const times=hourly?.time;
  const values=hourly?.[key];
  if(!Array.isArray(times)||!Array.isArray(values)||!Number.isFinite(epochSeconds))return NaN;
  const next=times.findIndex(time=>Number(time)>=epochSeconds);
  if(next===0){
    const time=Number(times[0]);
    return Math.abs(time-epochSeconds)<=1800?weatherNumber(hourly,key,0):NaN;
  }
  if(next<0){
    const last=times.length-1;
    return Math.abs(epochSeconds-Number(times[last]))<=1800?weatherNumber(hourly,key,last):NaN;
  }
  const before=next-1;
  const t0=Number(times[before]),t1=Number(times[next]);
  const v0=weatherNumber(hourly,key,before),v1=weatherNumber(hourly,key,next);
  if(!Number.isFinite(v0)||!Number.isFinite(v1)||t1<=t0||t1-t0>5400)return NaN;
  if(epochSeconds===t0)return v0;
  if(epochSeconds===t1)return v1;
  const ratio=(epochSeconds-t0)/(t1-t0);
  if(circular){const delta=((v1-v0+540)%360)-180;return ((v0+delta*ratio)%360+360)%360;}
  return v0+(v1-v0)*ratio;
}
function formatForecastTime(epochSeconds,timezone,includeDay=false){
  try{
    const key=`time:${timezone||'UTC'}:${includeDay}`;
    let formatter=forecastFormatters.get(key);
    if(!formatter){formatter=new Intl.DateTimeFormat('en-US',{timeZone:timezone||'UTC',...(includeDay?{weekday:'short',month:'short',day:'numeric'}:{}),hour:'numeric',minute:'2-digit',...(includeDay?{}:{timeZoneName:'short'})});forecastFormatters.set(key,formatter);}
    const formatted=formatter.format(new Date(Number(epochSeconds)*1000));
    return includeDay?`${formatted} · ${timezone||'UTC'}`:formatted;
  }catch{
    return new Date(Number(epochSeconds)*1000).toLocaleString();
  }
}
function formatForecastDay(epochSeconds,timezone){
  try{const key=`day:${timezone||'UTC'}`;let formatter=forecastFormatters.get(key);if(!formatter){formatter=new Intl.DateTimeFormat('en-US',{timeZone:timezone||'UTC',weekday:'long',month:'short',day:'numeric'});forecastFormatters.set(key,formatter);}return formatter.format(new Date(Number(epochSeconds)*1000));}
  catch{return new Date(Number(epochSeconds)*1000).toLocaleDateString();}
}
function pressureAtElevation(pressureHpa,temperatureC,modelElevationM,launchElevationM){
  const temperatureK=temperatureC+273.15;
  if(!Number.isFinite(pressureHpa)||!Number.isFinite(temperatureK)||temperatureK<=0||!Number.isFinite(modelElevationM)||!Number.isFinite(launchElevationM))return NaN;
  return pressureHpa*Math.exp(-9.80665*(launchElevationM-modelElevationM)/(287.05*temperatureK));
}
function fmt(value,digits=0){return Number.isFinite(value)?Number(value).toFixed(digits):'—';}
function directionDeg(value){return Number.isFinite(value)?Math.round(value)+'° '+compass(value):'—';}

export default function FlightSimulation({onRun,getWorkspaceRocket,workspaceAvailable,onOpenWorkspace,active=true,userId=null,previewMode=false}) {
  const [site,setSite]=useState(DEFAULT_LAUNCH_SITE); const [search,setSearch]=useState(''); const [matches,setMatches]=useState([]); const [searchStatus,setSearchStatus]=useState('');
  const bookmarkScope=locationBookmarksStorageKey(userId);
  const [bookmarkState,setBookmarkState]=useState(()=>({scope:bookmarkScope,items:previewMode?[]:readLocationBookmarks(userId)}));
  const bookmarks=previewMode?[]:bookmarkState.scope===bookmarkScope?bookmarkState.items:readLocationBookmarks(userId);
  const [bookmarkStatus,setBookmarkStatus]=useState('');
  const [weather,setWeather]=useState(null); const [weatherStatus,setWeatherStatus]=useState('Loading forecast…');
  const [selectedDate,setSelectedDate]=useState(''); const [selectedHour,setSelectedHour]=useState(''); const [selectedMinute,setSelectedMinute]=useState('');
  const searchRequest=useRef(0); const searchAbort=useRef(null);
  const [clockNow,setClockNow]=useState(()=>Date.now()/1000);
  const [rocketSource,setRocketSource]=useState('workspace'); const [rocketFile,setRocketFile]=useState(null); const [workspaceRocket,setWorkspaceRocket]=useState(null); const [workspaceLoading,setWorkspaceLoading]=useState(false); const [rocketStatus,setRocketStatus]=useState('');
  const [runState,setRunState]=useState('idle'); const [runMessage,setRunMessage]=useState('Starting OpenRocket…'); const [result,setResult]=useState(null);
  const selectionRef=useRef({date:'',hour:'',minute:''});
  const timeSelectionEditedRef=useRef(false);
  const previewFlightRequest=useRef(false);
  selectionRef.current={date:selectedDate,hour:selectedHour,minute:selectedMinute};
  function setForecastInputs(date,hour,minute,userEdited=false){
    const next={date:String(date||''),hour:String(hour??''),minute:String(minute??'')};
    if(userEdited)timeSelectionEditedRef.current=true;
    selectionRef.current=next;
    setSelectedDate(next.date);setSelectedHour(next.hour);setSelectedMinute(next.minute);
    setResult(null);setRunState(current=>current==='running'?current:'idle');
  }
  function selectForecastEpoch(epochSeconds,timeZone){
    const date=forecastDateKeyAt(epochSeconds,timeZone);
    const clock=forecastClockAt(epochSeconds,timeZone);
    const current=selectionRef.current;
    if(date&&clock&&(current.date!==date||current.hour!==clock.hour||current.minute!==clock.minute))setForecastInputs(date,clock.hour,clock.minute);
  }
  const timezone=weather?.timezone||'UTC';
  const quarterHourly=weather?.minutely_15;
  const forecastTimes=quarterHourly?.time||[];
  const selectedEpoch=localForecastTimeToEpoch(selectedDate,selectedHour,selectedMinute,timezone);
  const forecastStart=forecastTimes.length?Number(forecastTimes[0]):NaN;
  const forecastEnd=forecastTimes.length?Number(forecastTimes[forecastTimes.length-1]):NaN;
  const selectedTimeInForecast=Number.isFinite(selectedEpoch)&&selectedEpoch>=forecastStart&&selectedEpoch<=forecastEnd;
  const forecastDays=useMemo(()=>{
    const days=[];const seen=new Set();
    for(const time of forecastTimes){
      const key=forecastDateKeyAt(time,timezone);
      if(!key||seen.has(key))continue;
      seen.add(key);days.push({key,label:formatForecastDay(time,timezone)});
    }
    return days;
  },[forecastTimes,timezone]);
  const hourly=weather?.hourly;
  const modelElevationM=weather?.elevation===null||weather?.elevation===undefined?NaN:Number(weather.elevation);
  const launchElevationM=modelElevationM;
  const forecast=weather&&selectedTimeInForecast?{
    temperatureC:interpolateForecastValue(forecastTimes,quarterHourly?.temperature_2m,selectedEpoch),
    humidity:interpolateForecastValue(forecastTimes,quarterHourly?.relative_humidity_2m,selectedEpoch),
    pressureHpa:pressureAtElevation(interpolatedHourlyNumber(hourly,'surface_pressure',selectedEpoch),interpolateForecastValue(forecastTimes,quarterHourly?.temperature_2m,selectedEpoch),modelElevationM,launchElevationM),
    wind10Mph:interpolateForecastValue(forecastTimes,quarterHourly?.wind_speed_10m,selectedEpoch),
    windDirectionDeg:interpolateForecastValue(forecastTimes,quarterHourly?.wind_direction_10m,selectedEpoch,true),
    wind80Mph:interpolateForecastValue(forecastTimes,quarterHourly?.wind_speed_80m,selectedEpoch),
    wind80Direction:interpolateForecastValue(forecastTimes,quarterHourly?.wind_direction_80m,selectedEpoch,true),
    wind120Mph:interpolatedHourlyNumber(hourly,'wind_speed_120m',selectedEpoch),
    wind120Direction:interpolatedHourlyNumber(hourly,'wind_direction_120m',selectedEpoch,true),
  }:null;
  const forecastReady=!!forecast&&selectedEpoch>=clockNow&&Number.isFinite(forecast.temperatureC)&&Number.isFinite(forecast.humidity)&&forecast.humidity>=0&&forecast.humidity<=100&&Number.isFinite(forecast.pressureHpa)&&forecast.pressureHpa>0&&Number.isFinite(forecast.wind10Mph)&&forecast.wind10Mph>=0&&Number.isFinite(forecast.windDirectionDeg)&&Number.isFinite(forecast.wind80Mph)&&forecast.wind80Mph>=0&&Number.isFinite(forecast.wind80Direction)&&Number.isFinite(forecast.wind120Mph)&&forecast.wind120Mph>=0&&Number.isFinite(forecast.wind120Direction)&&Number.isFinite(launchElevationM)&&launchElevationM>=-500&&launchElevationM<=9000;

  useEffect(()=>{
    if(!import.meta.env.DEV||new URLSearchParams(window.location.search).get('previewFlight')!=='1'||previewFlightRequest.current)return;
    previewFlightRequest.current=true;
    let cancelled=false;
    (async()=>{
      try{
        const response=await fetch('/rocket-example.ork',{cache:'no-store'});
        if(!response.ok)throw new Error('The public example rocket could not be loaded.');
        const file=new File([await response.blob()],'rocket-example.ork',{type:'application/octet-stream'});
        if(cancelled)return;
        setRocketSource('file');setRocketFile(file);setRocketStatus(file.name);
      }catch(error){if(!cancelled)setRocketStatus(error?.message||'The public example rocket could not be loaded.');}
    })();
    return()=>{cancelled=true;};
  },[]);

  useEffect(()=>{
    if(!active)return undefined;
    const timer=setInterval(()=>{
      const now=Date.now()/1000;
      setClockNow(now);
      if(!timeSelectionEditedRef.current&&forecastTimes.length){
        const currentMinute=defaultForecastMinute(forecastTimes,now);
        if(currentMinute!==null)selectForecastEpoch(Number(currentMinute),timezone);
      }
    },15_000);
    return()=>clearInterval(timer);
  },[active,forecastTimes,timezone]);
  useEffect(()=>{
    setBookmarkState({scope:bookmarkScope,items:previewMode?[]:readLocationBookmarks(userId)});
    setBookmarkStatus('');
  },[bookmarkScope,userId,previewMode]);
  useEffect(()=>()=>searchAbort.current?.abort(),[]);
  useEffect(()=>{
    if(!active)return undefined;
    let disposed=false;let loaded=false;let lastFetchedAt=0;let controller=null;
    timeSelectionEditedRef.current=false;
    setWeather(null);setWeatherStatus('Loading forecast…');setForecastInputs('','','');
    const url=new URL('https://api.open-meteo.com/v1/forecast');
    url.search=new URLSearchParams({latitude:String(site.latitude),longitude:String(site.longitude),minutely_15:MINUTELY_15_VARS,hourly:HOURLY_VARS,forecast_minutely_15:'288',forecast_hours:'75',timezone:'auto',timeformat:'unixtime',temperature_unit:'celsius',wind_speed_unit:'mph'}).toString();
    async function refreshForecast(){
      if(disposed)return;
      controller?.abort();controller=new AbortController();
      const activeController=controller;
      setWeatherStatus(loaded?'Updating forecast…':'Loading forecast…');
      try{
        const response=await fetch(url,{signal:activeController.signal});
        if(!response.ok)throw new Error('Weather service unavailable.');
        const data=await response.json();
        if(!data.minutely_15?.time?.length||!data.hourly?.time?.length)throw new Error('No forecast data for this site.');
        const nextTime=defaultForecastMinute(data.minutely_15.time,Date.now()/1000);
        if(nextTime===null)throw new Error('No upcoming forecast times are available.');
        if(disposed||activeController.signal.aborted)return;
        setWeather(data);loaded=true;lastFetchedAt=Date.now();
        setWeatherStatus('Updated '+new Intl.DateTimeFormat('en-US',{timeZone:data.timezone||'UTC',hour:'numeric',minute:'2-digit'}).format(new Date())+' local');
        const selection=selectionRef.current;
        const selected=localForecastTimeToEpoch(selection.date,selection.hour,selection.minute,data.timezone||'UTC');
        const first=Number(data.minutely_15.time[0]);
        const last=Number(data.minutely_15.time[data.minutely_15.time.length-1]);
        if(!Number.isFinite(selected)||selected<Date.now()/1000||selected<first||selected>last||(!timeSelectionEditedRef.current&&selected!==Number(nextTime)))selectForecastEpoch(Number(nextTime),data.timezone||'UTC');
      }catch(error){
        if(error.name==='AbortError'||disposed)return;
        setWeatherStatus(loaded?'Update failed · showing saved forecast':error.message||'Could not load weather.');
      }
    }
    refreshForecast();
    const interval=setInterval(refreshForecast,WEATHER_REFRESH_MS);
    const onVisibility=()=>{if(document.visibilityState==='visible'&&Date.now()-lastFetchedAt>=WEATHER_REFRESH_MS)refreshForecast();};
    document.addEventListener('visibilitychange',onVisibility);
    return()=>{disposed=true;clearInterval(interval);document.removeEventListener('visibilitychange',onVisibility);controller?.abort();};
  },[active,site.latitude,site.longitude]);

  async function searchPlaces(event){
    event.preventDefault(); if(search.trim().length<2)return;
    searchAbort.current?.abort();
    const controller=new AbortController(); searchAbort.current=controller;
    const request=++searchRequest.current;
    setSearchStatus('Searching…');setMatches([]);
    try{
      const url=new URL('https://geocoding-api.open-meteo.com/v1/search');
      url.search=new URLSearchParams({name:search.trim(),count:'6',language:'en',format:'json'}).toString();
      const response=await fetch(url,{signal:controller.signal});if(!response.ok)throw new Error('Location search unavailable.');
      const data=await response.json();if(request!==searchRequest.current)return;setMatches(data.results||[]);setSearchStatus(data.results?.length?'Select a location':'No matching places.');
    }catch(error){if(error.name==='AbortError'||request!==searchRequest.current)return;setSearchStatus(error.message||'Could not search places.');}
  }
  function dismissPlaceSearch(){searchAbort.current?.abort();searchRequest.current++;setMatches([]);setSearchStatus('');}
  function choosePlace(place){dismissPlaceSearch();setSite({name:[place.name,place.admin1,place.country].filter(Boolean).join(', '),latitude:place.latitude,longitude:place.longitude});setSearch(place.name);setResult(null);}
  function chooseMapPoint(point){dismissPlaceSearch();setSite({name:'Pinned launch site',...point});setSearch('');setResult(null);}
  const currentSiteBookmarked=isLocationBookmarked(bookmarks,site);
  function toggleCurrentBookmark(){
    const next=toggleLocationBookmark(bookmarks,site);
    const saved=writeLocationBookmarks(userId,next);
    setBookmarkState({scope:bookmarkScope,items:next});
    setBookmarkStatus(saved?(currentSiteBookmarked?'Location removed from bookmarks.':'Location bookmarked.'):'Could not save bookmarks in this browser.');
  }
  function selectBookmarkedSite(bookmark){dismissPlaceSearch();setSite(bookmark);setSearch(bookmark.name);setResult(null);setBookmarkStatus('');}
  function removeBookmark(event,bookmark){
    event.stopPropagation();
    const next=bookmarks.filter(item=>locationBookmarkId(item)!==locationBookmarkId(bookmark));
    const saved=writeLocationBookmarks(userId,next);
    setBookmarkState({scope:bookmarkScope,items:next});
    setBookmarkStatus(saved?'Bookmark removed.':'Could not update bookmarks in this browser.');
  }
  function useDeviceFile(event){const file=event.target.files?.[0];event.target.value='';if(file){setRocketSource('file');setRocketFile(null);setWorkspaceRocket(null);setResult(null);if(!file.name.toLowerCase().endsWith('.ork')){setRocketStatus('Choose an OpenRocket .ork design.');return;}if(file.size>100*1024*1024){setRocketStatus('This .ork design is larger than the 100 MB limit.');return;}setRocketFile(file);setRocketStatus(file.name);}}
  async function useWorkspace(){
    if(!workspaceAvailable){setRocketStatus('Open or import a rocket in Workspace, then return here.');onOpenWorkspace?.();return;}
    if(workspaceLoading)return;
    setRocketSource('workspace');setRocketFile(null);setWorkspaceRocket(null);setWorkspaceLoading(true);setRocketStatus('Preparing Workspace rocket…');setResult(null);
    try{
      const file=await getWorkspaceRocket();
      if(!file||typeof file.arrayBuffer!=='function'||!String(file.name||'').toLowerCase().endsWith('.ork'))throw new Error('Workspace did not return an OpenRocket .ork design.');
      setWorkspaceRocket(file);setRocketStatus(file.name||'Workspace rocket ready');
    }catch(error){setRocketStatus(error?.message||'Could not load the Workspace rocket.');}
    finally{setWorkspaceLoading(false);}
  }
  function conditions(){
    if(!forecastReady)throw new Error('The selected forecast is missing a required launch condition.');
    if(selectedEpoch<Date.now()/1000)throw new Error('That forecast time has passed. Select a future launch time.');
    const mphToMps=value=>value*0.44704;
    const direction=((forecast.windDirectionDeg%360)+360)%360;
    const validTime=formatForecastTime(selectedEpoch,timezone,true);
    return {site:site.name,latitude:site.latitude,longitude:site.longitude,elevationM:launchElevationM,validTime,validTimeEpoch:selectedEpoch,timezone,temperatureC:forecast.temperatureC,pressureHpa:forecast.pressureHpa,humidityPercent:forecast.humidity,wind10Mps:mphToMps(forecast.wind10Mph),wind80Mps:mphToMps(forecast.wind80Mph),wind120Mps:mphToMps(forecast.wind120Mph),windDirectionDeg:direction,wind10DirectionDeg:direction,wind80DirectionDeg:forecast.wind80Direction,wind120DirectionDeg:forecast.wind120Direction};
  }
  async function simulate(){
    if(rocketSource==='workspace'&&!workspaceAvailable){setRocketStatus('Open or import a design in Workspace first.');return;}
    if(rocketSource==='workspace'&&!workspaceRocket){setRocketStatus('Select Use Workspace Rocket to load the current design.');return;}
    if(rocketSource==='file'&&!rocketFile){setRocketStatus('Choose an OpenRocket .ork design.');return;}
    setRunState('running');setRunMessage('Starting OpenRocket…');setResult(null);
    try{const design=rocketSource==='workspace'?workspaceRocket:rocketFile;if(!design)throw new Error('Choose a rocket design first.');const data=await onRun(design,conditions(),setRunMessage);setResult(data);setRunState('done');}
    catch(error){setResult({error:error.message||'OpenRocket could not run this flight.'});setRunState('error');}
  }

  return <section className="simulation-page" hidden={!active}>
    <header className="simulation-heading"><h1>Flight Simulator</h1><div className={'weather-status '+(forecastReady?'ready':'')}>{weatherStatus}</div></header>
    <div className="simulation-grid">
      <div className="flight-map-card">
        <div className="map-card-head"><div className="map-card-title"><div className="map-selected-copy"><strong>{site.name}</strong><span>{site.latitude.toFixed(4)}°, {site.longitude.toFixed(4)}°</span></div><button type="button" className={'location-bookmark-action '+(currentSiteBookmarked?'saved':'')} aria-pressed={currentSiteBookmarked} onClick={toggleCurrentBookmark}>{currentSiteBookmarked?'★ Saved':'☆ Bookmark'}</button></div><form className="place-search" onSubmit={searchPlaces}><input value={search} onChange={event=>{searchAbort.current?.abort();searchRequest.current++;setSearch(event.target.value);setMatches([]);setSearchStatus('');}} placeholder="Search a city or launch site" aria-label="Search for launch site"/><button type="submit" aria-label="Search locations">⌕</button></form></div>
        {bookmarks.length>0&&<nav className="location-bookmarks" aria-label="Bookmarked launch locations"><span className="location-bookmarks-label">SAVED</span>{bookmarks.map(bookmark=><span className="location-bookmark" key={locationBookmarkId(bookmark)}><button type="button" className={locationBookmarkId(site)===locationBookmarkId(bookmark)?'selected':''} onClick={()=>selectBookmarkedSite(bookmark)} title={`Use ${bookmark.name}`}>{bookmark.name}</button><button type="button" className="location-bookmark-remove" aria-label={`Remove ${bookmark.name} bookmark`} onClick={event=>removeBookmark(event,bookmark)}>×</button></span>)}</nav>}
        {bookmarkStatus&&<div className="bookmark-status" role="status">{bookmarkStatus}</div>}
        {matches.length>0&&<div className="place-results">{matches.map(place=><button key={place.id||`${place.latitude}-${place.longitude}`} onClick={()=>choosePlace(place)}><strong>{place.name}</strong><span>{[place.admin1,place.country].filter(Boolean).join(', ')}</span></button>)}</div>}
        {matches.length===0&&searchStatus&&<div className="search-status" role="status">{searchStatus}</div>}
        <LocationMap site={site} onPick={chooseMapPoint}/>
      </div>
      <aside className="flight-controls">
        <div className="flight-control-section rocket-choice"><div className="section-head"><span>ROCKET</span><span className="rocket-state">{rocketSource==='workspace'?workspaceLoading?'LOADING':workspaceRocket?'READY':workspaceAvailable?'SELECT':'REQUIRED':rocketFile?'READY':'REQUIRED'}</span></div><div className="rocket-picker"><button type="button" className={'workspace-rocket '+(rocketSource==='workspace'?'selected':'')} onClick={useWorkspace} disabled={workspaceLoading||runState==='running'}>{workspaceLoading?'Loading Workspace Rocket…':workspaceAvailable?'Use Workspace Rocket':'Open Workspace'}</button><label className="browse-rocket">Browse .ork<input type="file" accept=".ork" onChange={useDeviceFile}/></label></div><span className="rocket-file-name" role="status">{rocketStatus|| (rocketSource==='workspace'&&workspaceAvailable?'Select to load the current rocket.':rocketSource==='workspace'?'Open or import a design in Workspace.':'Choose a .ork file.')}</span></div>
        <div className="flight-control-section weather-section"><div className="section-head"><span>Launch conditions</span><span>{timezone}</span></div>
          <div className="forecast-time-picker">
            <label>Day<select value={selectedDate} onChange={event=>setForecastInputs(event.target.value,selectedHour,selectedMinute)} disabled={!forecastDays.length||runState==='running'}>{forecastDays.map(day=><option key={day.key} value={day.key}>{day.label}</option>)}</select></label>
            <label>Hour<input type="number" min="0" max="23" step="1" inputMode="numeric" value={selectedHour} onChange={event=>setForecastInputs(selectedDate,event.target.value,selectedMinute)} disabled={!forecastDays.length||runState==='running'} aria-label="Forecast hour in local time"/></label>
            <label>Minute<input type="number" min="0" max="59" step="1" inputMode="numeric" value={selectedMinute} onChange={event=>setForecastInputs(selectedDate,selectedHour,event.target.value)} disabled={!forecastDays.length||runState==='running'} aria-label="Forecast minute in local time"/></label>
          </div>
          <span className="forecast-time-note">Local time · interpolated 15-minute <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a> forecast</span>
          {forecast&&<div className="weather-metrics simulation-inputs"><div><span>TEMPERATURE</span><strong>{fmt(forecast.temperatureC,1)} <small>°C</small></strong></div><div><span>WIND · 10 M</span><strong>{fmt(forecast.wind10Mph)} <small>mph</small></strong><em>{directionDeg(forecast.windDirectionDeg)}</em></div><div><span>HUMIDITY</span><strong>{fmt(forecast.humidity)} <small>%</small></strong></div></div>}
          {weather&&!forecastReady&&<div className="forecast-warning" role="status">Choose a valid future time with forecast data.</div>}
        </div>
        <button className="run-flight" disabled={runState==='running'||!forecastReady||(rocketSource==='workspace'?(!workspaceAvailable||!workspaceRocket):!rocketFile)} onClick={simulate}>{runState==='running'?runMessage:'Run Simulation'}</button>
        {result&&<div className={'flight-result '+(result.error?'error':'')} role="status">{result.error?<><strong>Simulation stopped</strong><span>{result.error}</span>{import.meta.env.DEV&&result.stack&&<details className="flight-debug"><summary>Diagnostics</summary><pre>{result.stack}</pre></details>}</>:<><div className="result-heading"><strong>{result.rocket}</strong><span>OpenRocket result</span></div><span className="result-context">{result.conditions?.site} · {result.conditions?.validTime?.replace('T',' · ')}</span><div className="result-metrics"><div><span>APOGEE</span><strong>{(result.apogeeM*3.28084).toFixed(0)} <small>ft</small></strong><em>at {Number(result.apogeeTimeS||0).toFixed(1)} s</em></div><div><span>APOGEE EJECTION</span><strong>{result.ejectionTimeS==null?'None':<>{Number(result.ejectionTimeS).toFixed(1)} <small>s</small></>}</strong><em>{result.ejectionTimeS==null?'No ejection charge':<>{(Number(result.ejectionAltitudeM)*3.28084).toFixed(0)} ft · {Number(result.ejectionAfterApogeeS)>=0?'+':''}{Math.abs(Number(result.ejectionAfterApogeeS||0)).toFixed(1)} s {Number(result.ejectionAfterApogeeS)>=0?'after':'before'}</>}</em></div><div><span>FLIGHT TIME</span><strong>{result.flightTimeS.toFixed(1)} <small>s</small></strong><em>to ground</em></div><div><span>PEAK SPEED</span><strong>{(result.maxVelocityMps*2.23694).toFixed(0)} <small>mph</small></strong><em>maximum</em></div></div><FlightChart time={result.time||[]} altitude={result.altitude||[]} apogeeTime={result.apogeeTimeS} apogeeAltitude={result.apogeeM} ejectionTime={result.ejectionTimeS} ejectionAltitude={result.ejectionAltitudeM}/>{result.warnings&&<span className="result-warning">{result.warnings}</span>}</>}</div>}
      </aside>
    </div>
  </section>;
}

function FlightChart({time,altitude,apogeeTime,apogeeAltitude,ejectionTime,ejectionAltitude}) {
  const count=Math.min(time.length,altitude.length);if(count<2)return null;
  const maxT=Math.max(...time.slice(0,count),1);const maxAlt=Math.max(...altitude.slice(0,count),1);const points=[];
  for(let i=0;i<count;i++)points.push(`${(time[i]/maxT*100).toFixed(2)},${(100-altitude[i]/maxAlt*100).toFixed(2)}`);
  const eventPoint=(eventTime,eventAltitude)=>eventTime==null||eventAltitude==null?null:{x:Math.max(0,Math.min(100,Number(eventTime)/maxT*100)),y:Math.max(0,Math.min(100,100-Number(eventAltitude)/maxAlt*100))};
  const apogee=eventPoint(apogeeTime,apogeeAltitude),ejection=eventPoint(ejectionTime,ejectionAltitude);
  return <div className="flight-chart"><div><span>ALTITUDE · ABOVE LAUNCH</span><span>{(maxAlt*3.28084).toFixed(0)} ft</span></div><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Altitude versus time with apogee and ejection markers"><polyline points={points.join(' ')}/>{apogee&&<><line x1={apogee.x} y1="0" x2={apogee.x} y2="100" className="flight-event-line apogee-line"/><circle cx={apogee.x} cy={apogee.y} r="2.1" className="flight-event-point apogee-point"/></>}{ejection&&<><line x1={ejection.x} y1="0" x2={ejection.x} y2="100" className="flight-event-line ejection-line"/><circle cx={ejection.x} cy={ejection.y} r="2.1" className="flight-event-point ejection-point"/></>}</svg><div className="flight-chart-footer"><span className="flight-event-legend"><i className="apogee-key"/>Apogee{ejection&&<><i className="ejection-key"/>Ejection</>}</span><span>0 s <b>{maxT.toFixed(1)} s</b></span></div></div>;
}
