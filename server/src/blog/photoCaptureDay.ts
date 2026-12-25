export const photoCaptureDay = (capturedAt?: string | null): string | null => {
  const day = capturedAt?.match(/^(\d{4}-\d{2}-\d{2})(?:T|$)/)?.[1];
  if (!day || !capturedAt || !Number.isFinite(Date.parse(capturedAt))) return null;
  const midnight = new Date(day);
  return midnight.toISOString().slice(0, 10) === day ? day : null;
};
