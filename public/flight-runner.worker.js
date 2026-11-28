importScripts('https://cjrtnc.leaningtech.com/5.0/loader.js');

const typeAnnotationCache = new Map();
let runtimePromise = null;
let activeFlightId = null;
let activeFlightResult = null;
let activeFlightResultSent = false;

function deliverFlightResult(result) {
  if (activeFlightResultSent || !activeFlightId) return;
  activeFlightResultSent = true;
  postMessage({ type: 'result', id: activeFlightId, result });
}

function decodeModifiedUtf8(bytes) {
  let text = '';
  for (let i = 0; i < bytes.length;) {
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
  const readU2 = () => { const value = view.getUint16(offset); offset += 2; return value; };
  const readU4 = () => { const value = view.getUint32(offset); offset += 4; return value; };
  const skip = (length) => { offset += length; if (offset > fileBytes.length) throw new Error('Invalid class resource'); };
  if (readU4() !== 0xcafebabe) throw new Error('Invalid class resource');
  skip(4);
  const count = readU2();
  const pool = new Array(count);
  for (let i = 1; i < count; i++) {
    const tag = readU1();
    switch (tag) {
      case 1: { const length = readU2(); pool[i] = decodeModifiedUtf8(fileBytes.subarray(offset, offset + length)); skip(length); break; }
      case 3:
      case 4: skip(4); break;
      case 5:
      case 6: skip(8); i++; break;
      case 7:
      case 8:
      case 16:
      case 19:
      case 20: skip(2); break;
      case 9:
      case 10:
      case 11:
      case 12:
      case 17:
      case 18: skip(4); break;
      case 15: skip(3); break;
      default: throw new Error('Unsupported class resource');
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

async function typeDescriptor(clazz) {
  const name = await clazz.getName();
  if (name[0] === '[') return name.replaceAll('.', '/');
  const primitives = { boolean: 'Z', byte: 'B', char: 'C', short: 'S', int: 'I', long: 'J', float: 'F', double: 'D', void: 'V' };
  return primitives[name] || 'L' + name.replaceAll('.', '/') + ';';
}

async function getTypeAnnotationBytes(lib, member, isMethod) {
  const owner = await member.getDeclaringClass();
  const className = await owner.getName();
  let index = typeAnnotationCache.get(className);
  if (!index) {
    const stream = await owner.getResourceAsStream('/' + className.replaceAll('.', '/') + '.class');
    if (!stream) throw new Error('Class bytes unavailable: ' + className);
    try {
      const raw = await stream.readAllBytes();
      let bytes;
      if (ArrayBuffer.isView(raw)) bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      else if (Array.isArray(raw) || typeof raw?.length === 'number') bytes = Uint8Array.from({ length: raw.length }, (_, i) => Number(raw[i]));
      else throw new Error('Unsupported class byte array');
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

async function readText(path) {
  const blob = await cjFileBlob(path);
  return await blob.text();
}

function ensureRuntime() {
  if (!runtimePromise) {
    runtimePromise = cheerpjInit({
      version: 17,
      natives: {
        async Java_java_lang_reflect_Field_getTypeAnnotationBytes0(lib, field) {
          return await getTypeAnnotationBytes(lib, field, false);
        },
        async Java_java_lang_reflect_Executable_getTypeAnnotationBytes0(lib, executable) {
          return await getTypeAnnotationBytes(lib, executable, true);
        },
        Java_info_openrocket_swing_startup_BrowserFlightSimulation_browserProgress(_lib, message) {
          if (activeFlightId) postMessage({ type: 'progress', id: activeFlightId, phase: String(message) });
        },
        Java_info_openrocket_swing_startup_BrowserFlightSimulation_browserResult(_lib, json) {
          activeFlightResult = JSON.parse(String(json));
          deliverFlightResult(activeFlightResult);
        },
      },
    }).catch(error => {
      runtimePromise = null;
      throw error;
    });
  }
  return runtimePromise;
}

async function runFlight({ id, classpath, conditions, designBytes }) {
  postMessage({ type: 'progress', id, phase: 'Starting the Java runtime…' });
  const designPath = `/str/flight-design-${id}.ork`;
  const weatherPath = `/str/flight-weather-${id}.json`;
  const resultPath = `/files/flight-result-${id}.json`;
  const progressPath = `/files/flight-progress-${id}.txt`;
  await ensureRuntime();

  postMessage({ type: 'progress', id, phase: 'Preparing flight inputs…' });
  cheerpOSAddStringFile(designPath, new Uint8Array(designBytes));
  cheerpOSAddStringFile(weatherPath, JSON.stringify(conditions));

  postMessage({ type: 'progress', id, phase: 'Starting OpenRocket flight…' });
  const exitCode = await cheerpjRunMain(
    'info.openrocket.swing.startup.BrowserFlightSimulation',
    classpath,
    designPath,
    weatherPath,
    resultPath,
    progressPath,
  );
  if (exitCode !== 0) throw new Error(`OpenRocket exited with code ${exitCode}.`);
  if (!activeFlightResult) activeFlightResult = JSON.parse(await readText(resultPath));
  deliverFlightResult(activeFlightResult);
}

self.onmessage = async (event) => {
  const request = event.data || {};
  const { id } = request;
  if (activeFlightId) {
    postMessage({ type: 'error', id, message: 'A flight simulation is already running.' });
    return;
  }
  activeFlightId = id;
  activeFlightResult = null;
  activeFlightResultSent = false;
  try {
    await runFlight(request);
  } catch (error) {
    postMessage({ type: 'error', id, message: error?.message || String(error) });
  } finally {
    activeFlightId = null;
    activeFlightResult = null;
  }
};
