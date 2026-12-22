/** 225 → "3:45" */
export function formatTime(seconds: number) {
  const value = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

/** "3:42" under an hour, "2 hr 5 min" above, so long lists stay readable. */
export function formatTotalDuration(seconds: number) {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  if (total < 3600) return formatTime(total);
  const hours = Math.floor(total / 3600);
  const minutes = Math.round((total % 3600) / 60);
  if (minutes === 60) return `${hours + 1} hr`;
  return `${hours} hr ${minutes} min`;
}
