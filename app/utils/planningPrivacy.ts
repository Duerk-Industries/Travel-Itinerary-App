// A redacted booking is different from a booking with zero cost or missing
// details. Keep this separate from readOnly, which also covers offline members.
export const visiblePlanningDetails = <T extends { label: string }>(hidden: boolean | undefined, rows: T[]): T[] =>
  hidden ? rows.filter(row => !/cost|reference|booking|booked on|prepaid|notes|refund|rooms|traveler|paid by|passenger|cancel|features|attendees|description/i.test(row.label)) : rows;
