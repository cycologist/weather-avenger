export function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function round(value, digits = 1) {
  if (!finite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function mean(values) {
  const usable = values.filter(finite);
  if (!usable.length) return null;
  return usable.reduce((total, value) => total + value, 0) / usable.length;
}

export function median(values) {
  const usable = values.filter(finite).sort((a, b) => a - b);
  if (!usable.length) return null;
  const middle = Math.floor(usable.length / 2);
  if (usable.length % 2) return usable[middle];
  return (usable[middle - 1] + usable[middle]) / 2;
}

export function min(values) {
  const usable = values.filter(finite);
  return usable.length ? Math.min(...usable) : null;
}

export function max(values) {
  const usable = values.filter(finite);
  return usable.length ? Math.max(...usable) : null;
}

export function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}
