// Activity durations are stored as short text ("2h", "1h 30m", "45m"). These helpers convert
// to and from whole minutes for code that needs numbers (itinerary drafts, scheduling).

const MAX_MINUTES = 24 * 60;

/** Minutes → "2h", "1h 30m" or "45m". Null, negative or non-finite input gives ''. */
export const formatDurationMinutes = (minutes: number | null | undefined): string => {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return '';
  const total = Math.min(MAX_MINUTES, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours && rest) return `${hours}h ${rest}m`;
  if (hours) return `${hours}h`;
  return `${rest}m`;
};

/** "2h", "1.5 hours", "1h 30m", "90 min" or "90" → minutes; anything unreadable → null. */
export const parseDurationMinutes = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.min(MAX_MINUTES, Math.round(value)) : null;
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (!text) return null;
  const hoursMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/);
  const minutesMatch = text.match(/(\d+)\s*(?:minutes?|mins?|m)\b/);
  if (hoursMatch || minutesMatch) {
    const total = Number(hoursMatch?.[1] ?? 0) * 60 + Number(minutesMatch?.[1] ?? 0);
    return Number.isFinite(total) && total >= 0 && total <= MAX_MINUTES ? Math.round(total) : null;
  }
  if (/^\d+$/.test(text)) {
    const total = Number(text);
    return total <= MAX_MINUTES ? total : null;
  }
  return null;
};
