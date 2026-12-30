export function formatStatus(state, now = Date.now()) {
  return JSON.stringify(state, (key, value) => {
    if (key !== 'nextAt' || value === null) return value;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 'Not scheduled';
    if (Number.isNaN(new Date(value).getTime())) return 'Invalid timestamp';
    if (value <= now) return 'Due now';
    const totalMinutes = Math.ceil((value - now) / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    const parts = [];
    if (hours) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
    if (minutes) parts.push(`${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`);
    return parts.join(' ');
  }, 2);
}
