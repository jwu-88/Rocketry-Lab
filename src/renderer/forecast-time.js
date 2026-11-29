function partsAt(epochSeconds, timezone) {
  if (!Number.isFinite(Number(epochSeconds))) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(Number(epochSeconds) * 1000));
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return {
      year: Number(values.year), month: Number(values.month), day: Number(values.day),
      hour: Number(values.hour), minute: Number(values.minute),
    };
  } catch {
    return null;
  }
}

export function forecastDateKeyAt(epochSeconds, timezone) {
  const parts = partsAt(epochSeconds, timezone);
  if (!parts) return '';
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function forecastClockAt(epochSeconds, timezone) {
  const parts = partsAt(epochSeconds, timezone);
  if (!parts) return null;
  return { hour: String(parts.hour).padStart(2, '0'), minute: String(parts.minute).padStart(2, '0') };
}

export function localForecastTimeToEpoch(dateKey, hourValue, minuteValue, timezone) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (hourValue === '' || hourValue === null || hourValue === undefined || minuteValue === '' || minuteValue === null || minuteValue === undefined) return NaN;
  const hour = Number(hourValue);
  const minute = Number(minuteValue);
  if (!dateMatch || !Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) return NaN;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const normalized = new Date(target);
  if (normalized.getUTCFullYear() !== year || normalized.getUTCMonth() + 1 !== month || normalized.getUTCDate() !== day) return NaN;

  let candidate = target;
  for (let attempt = 0; attempt < 5; attempt++) {
    const local = partsAt(candidate / 1000, timezone);
    if (!local) return NaN;
    const represented = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
    const adjustment = target - represented;
    if (adjustment === 0) break;
    candidate += adjustment;
  }

  const result = partsAt(candidate / 1000, timezone);
  if (!result || result.year !== year || result.month !== month || result.day !== day || result.hour !== hour || result.minute !== minute) return NaN;
  return candidate / 1000;
}

export function interpolateForecastValue(times, values, epochSeconds, circular = false, maxGapSeconds = 1800) {
  if (!Array.isArray(times) || !Array.isArray(values) || !Number.isFinite(Number(epochSeconds)) || times.length !== values.length || times.length === 0) return NaN;
  const target = Number(epochSeconds);
  const next = times.findIndex(time => Number(time) >= target);
  if (next === 0) return Number(times[0]) === target ? Number(values[0]) : NaN;
  if (next < 0) {
    const last = times.length - 1;
    return Number(times[last]) === target ? Number(values[last]) : NaN;
  }
  const before = next - 1;
  const t0 = Number(times[before]);
  const t1 = Number(times[next]);
  const v0 = Number(values[before]);
  const v1 = Number(values[next]);
  if (![t0, t1, v0, v1].every(Number.isFinite) || t1 <= t0 || t1 - t0 > maxGapSeconds || target < t0 || target > t1) return NaN;
  if (target === t0) return v0;
  if (target === t1) return v1;
  const ratio = (target - t0) / (t1 - t0);
  if (circular) {
    const delta = ((v1 - v0 + 540) % 360) - 180;
    return ((v0 + delta * ratio) % 360 + 360) % 360;
  }
  return v0 + (v1 - v0) * ratio;
}
