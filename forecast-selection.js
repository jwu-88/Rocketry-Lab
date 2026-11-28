export function nextForecastSelection(times, selectedTime) {
  if (!Array.isArray(times) || times.length === 0) return null;
  if (times.some(time => Number(time) === Number(selectedTime))) return null;
  return String(times[0]);
}

export function defaultForecastMinute(times, nowSeconds) {
  if (!Array.isArray(times) || times.length === 0 || !Number.isFinite(Number(nowSeconds))) return null;
  const first = Number(times[0]);
  const last = Number(times[times.length - 1]);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return null;
  const nextMinute = Math.ceil(Number(nowSeconds) / 60) * 60;
  const minuteAtForecastStart = Math.ceil(first / 60) * 60;
  const candidate = Math.max(nextMinute, minuteAtForecastStart);
  if (candidate <= last) return String(candidate);
  const nextAvailable = times.find(time => Number(time) >= Number(nowSeconds));
  return nextAvailable === undefined ? null : String(nextAvailable);
}
