import { listGroupMembers } from '../db';

type MemberLike = { id: unknown; userId?: unknown };
export type TripPeople = { paidBy?: string[]; travelerIds?: string[] };

/** A payer or traveler who is not in the trip's group. The message is meant for the person. */
export class TripPeopleError extends Error {}

const asIds = (value: unknown): string[] => (Array.isArray(value) ? value.map((id) => String(id)).filter(Boolean) : []);

/**
 * The rule transfers use: a group-member id stays as it is, and a signed-in member's user id becomes that member's id.
 * Anything else is kept, so the caller can tell it is not a member. Duplicates are dropped.
 */
export const toMemberIds = (ids: readonly unknown[], members: readonly MemberLike[]): string[] => {
  const byMemberId = new Map(members.map((member) => [String(member.id), String(member.id)]));
  const byUserId = new Map(
    members.filter((member) => member.userId).map((member) => [String(member.userId), String(member.id)])
  );
  return Array.from(new Set(asIds(ids).map((id) => byMemberId.get(id) ?? byUserId.get(id) ?? id)));
};

/**
 * Checks the payers and travelers sent for a booking against the trip's group, as flights and expenses do.
 * A list that was not sent is left out. Ids already stored on the booking stay allowed, so a booking whose
 * payer has since left the trip can still be edited without dropping them.
 */
export const checkTripPeople = async (
  groupId: string,
  userId: string,
  input: TripPeople,
  stored: { paidBy?: unknown; travelerIds?: unknown } = {}
): Promise<TripPeople> => {
  if (!input.paidBy && !input.travelerIds) return input;
  const members = await listGroupMembers(groupId, userId);
  const memberIds = members.map((member) => String(member.id));
  const check = (ids: string[] | undefined, kept: unknown, label: string): string[] | undefined => {
    if (!ids) return undefined;
    const normalized = toMemberIds(ids, members);
    const allowed = new Set([...memberIds, ...asIds(kept)]);
    if (normalized.some((id) => !allowed.has(id))) throw new TripPeopleError(`${label} must be trip members`);
    return normalized;
  };
  return {
    paidBy: check(input.paidBy, stored.paidBy, 'Payers'),
    travelerIds: check(input.travelerIds, stored.travelerIds, 'Travelers'),
  };
};
