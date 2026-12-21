/** What happens to one trip item when a person is taken off the trip. */
export type MemberRemovalOutcome =
  | { action: 'keep' }
  | { action: 'delete' }
  | { action: 'update'; people: string[]; payers: string[] };

const toIds = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

/**
 * Takes a person off an item's people (passengers, guests, travelers) and payers.
 *
 * An item the person was never on is left alone. That matters because items from templates, imports
 * and the assistant start with empty lists: an empty list is not a sign that this person was the last one.
 */
export const planMemberRemoval = (
  item: { people: unknown; payers: unknown },
  memberId: string,
  options: { deleteWithoutPeople?: boolean; deleteWithoutPayers?: boolean; fallbackPayerId?: string | null } = {}
): MemberRemovalOutcome => {
  const people = toIds(item.people);
  const payers = toIds(item.payers);
  const wasOnItem = people.includes(memberId);
  const wasPayer = payers.includes(memberId);
  if (!wasOnItem && !wasPayer) return { action: 'keep' };
  const nextPeople = people.filter((id) => id !== memberId);
  let nextPayers = payers.filter((id) => id !== memberId);
  if (options.deleteWithoutPeople && wasOnItem && !nextPeople.length) return { action: 'delete' };
  if (wasPayer && !nextPayers.length) {
    if (options.deleteWithoutPayers) return { action: 'delete' };
    if (options.fallbackPayerId) nextPayers = [options.fallbackPayerId];
  }
  return { action: 'update', people: nextPeople, payers: nextPayers };
};

/**
 * The trip items that name people. Activities and car rentals always stay: with no travelers they are for the
 * whole trip, and with no payer they are simply unpaid.
 */
export const MEMBER_ITEM_RULES = {
  flights: { deleteWithoutPeople: true },
  lodgings: { deleteWithoutPeople: true },
  tours: {},
  car_rentals: {},
} as const satisfies Record<string, { deleteWithoutPeople?: boolean }>;
