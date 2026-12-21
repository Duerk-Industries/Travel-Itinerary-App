// The starter prompt for "Ask your assistant" and the link that opens an outside assistant with it.
// (Not the on-device guide assistant: see assistantPrompt.ts.) Pure helpers: the prompt names the trip
// so the assistant can find it among the trips it was given.

export type PromptTrip = {
  id: string;
  name?: string | null;
  destination?: string | null;
  startDate?: string | null;
  endDate?: string | null;
};

export type AssistantOption = {
  id: string;
  name: string;
  summary: string;
  steps: string[];
  openUrl: string;
  promptParam: string | null;
  note: string | null;
  /** The vendor's page for the approved listing. Missing on older servers. */
  listingUrl?: string | null;
};

const clean = (value: unknown, max: number): string => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export const buildAssistantPrompt = (trip: PromptTrip): string => {
  const name = clean(trip.name, 120) || 'my trip';
  const destination = clean(trip.destination, 120);
  const start = clean(trip.startDate, 10);
  const end = clean(trip.endDate, 10);
  const when = start && end ? ` from ${start} to ${end}` : '';
  const where = destination ? ` to ${destination}` : '';
  return [
    `Use my WanderBunnies connector to help plan my trip "${name}"${where}${when}. The trip id is ${trip.id}.`,
    'First read the trip, including what is already booked and what the group has said.',
    'Then save your suggested itinerary as a draft in WanderBunnies. Do not change the trip itself, and tell me when the draft is ready for me to review.',
  ].join('\n\n');
};

export type PromptDay = {
  date?: string | null;
  dayNumber?: number | null;
  isToday?: boolean;
};

/** Contextual prompt for asking an assistant for suggestions for today or a specific day of a trip. */
export const buildDayAssistantPrompt = (trip: PromptTrip, day: PromptDay): string => {
  const name = clean(trip.name, 120) || 'my trip';
  const destination = clean(trip.destination, 120);
  const where = destination ? ` in ${destination}` : '';
  const dateText = clean(day.date, 10);
  const dayLabel = day.isToday
    ? (dateText ? `today (${dateText})` : 'today')
    : dateText
      ? (day.dayNumber ? `Day ${day.dayNumber} (${dateText})` : dateText)
      : (day.dayNumber ? `Day ${day.dayNumber}` : 'this day');
  const dayTarget = dateText ? `{ "date": "${dateText}" }` : day.dayNumber ? `{ "dayNumber": ${day.dayNumber} }` : '"unscheduled"';
  return [
    `Use my WanderBunnies connector to suggest ideas for ${dayLabel} on my trip "${name}"${where}. The trip id is ${trip.id}.`,
    'First call get_trip_context to see what is already scheduled for this day, where we are staying, and where the open time windows are.',
    `Then save 2–4 nearby suggestions with save_places_to_draft targeting ${dayTarget} (including location, Google Maps link if known, and helpful details like hours or booking tips) so they appear as one-tap suggestions in WanderBunnies.`,
  ].join('\n\n');
};

/** The address that opens the assistant, with the prompt filled in when the assistant supports it. Only https links. */
export const assistantOpenUrl = (assistant: AssistantOption, prompt?: string): string | null => {
  if (!/^https:\/\//i.test(assistant.openUrl)) return null;
  if (!prompt || !assistant.promptParam) return assistant.openUrl;
  const url = new URL(assistant.openUrl);
  url.searchParams.set(assistant.promptParam, prompt);
  return url.toString();
};
