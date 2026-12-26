import { bookingCurrency, quoteExpense, resolveExpenses, saveExpenseMoney } from './services/tripMoneyService';
import { getCurrentDbProvider as getProvider, getDbAdapter, resetDbAdapter, type DbProvider } from './db.providers';
import type { Pool } from 'pg';
import type {
  Flight,
  Lodging,
  Activity,
  Trait,
  Trip,
  Itinerary,
  ItineraryDetail,
  User,
  WebUser,
  PlaceDetailsCache,
  PlaceLookupCache,
  Expense,
  LocationRecord,
  AttractionCatalogEntry,
  AttractionShortlistBlob,
  ItineraryPlanCacheEntry,
  AttractionDurationMetadata,
  TripActivity,
  TripComment,
  CarRental,
} from './types';

const adapter = () => getDbAdapter();

export { getProvider as getCurrentDbProvider, resetDbAdapter, type DbProvider };

// Work that must finish while the database is still open (e.g. the analytics queue flushing
// events it already accepted). Modules register here instead of db.ts importing them, which
// would create an import cycle.
const beforeCloseHooks: Array<() => Promise<void>> = [];
export const registerBeforeClosePool = (hook: () => Promise<void>): void => {
  beforeCloseHooks.push(hook);
};
export const closePool = async (): Promise<void> => {
  for (const hook of beforeCloseHooks) {
    await hook().catch(() => undefined);
  }
  return adapter().closePool();
};
export const initDb = async (): Promise<void> => adapter().initDb();
export const loadBlogVisibilityContext = async (...args: Parameters<ReturnType<typeof adapter>['loadBlogVisibilityContext']>) => adapter().loadBlogVisibilityContext(...args);
export const writeBlogPrivacyChoice = async (...args: Parameters<ReturnType<typeof adapter>['writeBlogPrivacyChoice']>) => adapter().writeBlogPrivacyChoice(...args);
export const persistBlogVisibility = async (...args: Parameters<ReturnType<typeof adapter>['persistBlogVisibility']>) => adapter().persistBlogVisibility(...args);
export const writeBlogEarlyRelease = async (...args: Parameters<ReturnType<typeof adapter>['writeBlogEarlyRelease']>) => adapter().writeBlogEarlyRelease(...args);
export const listTripsForBlogVisibility = async (createdSince?: Date) => adapter().listTripsForBlogVisibility(createdSince);
export const clearBlogPublicNotice = async (tripId: string, epoch: number) => adapter().clearBlogPublicNotice(tripId, epoch);
export const getPrivacyPreferences = async (...args: Parameters<ReturnType<typeof adapter>['getPrivacyPreferences']>) =>
  adapter().getPrivacyPreferences(...args);
export const updatePrivacyPreferences = async (...args: Parameters<ReturnType<typeof adapter>['updatePrivacyPreferences']>) =>
  adapter().updatePrivacyPreferences(...args);
export const findOrCreateUser = async (...args: Parameters<ReturnType<typeof adapter>['findOrCreateUser']>) =>
  adapter().findOrCreateUser(...args);
export const findOrCreateGoogleUser = async (...args: Parameters<ReturnType<typeof adapter>['findOrCreateGoogleUser']>) =>
    adapter().findOrCreateGoogleUser(...args);
export const findOrCreateAppleUser = async (...args: Parameters<ReturnType<typeof adapter>['findOrCreateAppleUser']>) =>
    adapter().findOrCreateAppleUser(...args);
export const ensureDefaultGroupForUser = async (...args: Parameters<ReturnType<typeof adapter>['ensureDefaultGroupForUser']>) =>
  adapter().ensureDefaultGroupForUser(...args);
export const findUserByEmail = async (email: string): Promise<User | null> => adapter().findUserByEmail(email);
export const findUserByIdentifier = async (identifier: string): Promise<User | null> => adapter().findUserByIdentifier(identifier);
export const isInternalCanaryAccount = async (...args: Parameters<ReturnType<typeof adapter>['isInternalCanaryAccount']>) =>
  adapter().isInternalCanaryAccount(...args);
export const ensureCanaryAccountBootstrap = async (...args: Parameters<ReturnType<typeof adapter>['ensureCanaryAccountBootstrap']>) =>
  adapter().ensureCanaryAccountBootstrap(...args);
export const getUserById = async (...args: Parameters<ReturnType<typeof adapter>['getUserById']>) =>
  adapter().getUserById(...args);
export const createWebUser = async (...args: Parameters<ReturnType<typeof adapter>['createWebUser']>) =>
  adapter().createWebUser(...args);
export const ensureWebPasswordAccountForOAuth = async (
  ...args: Parameters<ReturnType<typeof adapter>['ensureWebPasswordAccountForOAuth']>
) => adapter().ensureWebPasswordAccountForOAuth(...args);
export const verifyWebUserCredentials = async (...args: Parameters<ReturnType<typeof adapter>['verifyWebUserCredentials']>) =>
  adapter().verifyWebUserCredentials(...args);
export const recordWebUserLogin = async (...args: Parameters<ReturnType<typeof adapter>['recordWebUserLogin']>) =>
  adapter().recordWebUserLogin(...args);
export const createEmailVerification = async (...args: Parameters<ReturnType<typeof adapter>['createEmailVerification']>) =>
  adapter().createEmailVerification(...args);
export const createUserEmailVerification = async (
  ...args: Parameters<ReturnType<typeof adapter>['createUserEmailVerification']>
) => adapter().createUserEmailVerification(...args);
export const getPendingEmailVerification = async (...args: Parameters<ReturnType<typeof adapter>['getPendingEmailVerification']>) =>
  adapter().getPendingEmailVerification(...args);
export const consumeEmailVerificationToken = async (...args: Parameters<ReturnType<typeof adapter>['consumeEmailVerificationToken']>) =>
  adapter().consumeEmailVerificationToken(...args);
export const consumeUserEmailVerificationToken = async (
  ...args: Parameters<ReturnType<typeof adapter>['consumeUserEmailVerificationToken']>
) => adapter().consumeUserEmailVerificationToken(...args);
export const markEmailVerificationUsed = async (...args: Parameters<ReturnType<typeof adapter>['markEmailVerificationUsed']>) =>
  adapter().markEmailVerificationUsed(...args);
export const markUserEmailVerificationUsed = async (
  ...args: Parameters<ReturnType<typeof adapter>['markUserEmailVerificationUsed']>
) => adapter().markUserEmailVerificationUsed(...args);
export const markUserEmailVerified = async (...args: Parameters<ReturnType<typeof adapter>['markUserEmailVerified']>) =>
  adapter().markUserEmailVerified(...args);
export const markAccountEmailVerified = async (
  ...args: Parameters<ReturnType<typeof adapter>['markAccountEmailVerified']>
) => adapter().markAccountEmailVerified(...args);
export const listUserEmails = async (...args: Parameters<ReturnType<typeof adapter>['listUserEmails']>) =>
  adapter().listUserEmails(...args);
export const addUserEmail = async (...args: Parameters<ReturnType<typeof adapter>['addUserEmail']>) =>
  adapter().addUserEmail(...args);
export const setPrimaryUserEmail = async (...args: Parameters<ReturnType<typeof adapter>['setPrimaryUserEmail']>) =>
  adapter().setPrimaryUserEmail(...args);
export const removeUserEmail = async (...args: Parameters<ReturnType<typeof adapter>['removeUserEmail']>) =>
  adapter().removeUserEmail(...args);
export const deleteUserRecord = async (...args: Parameters<ReturnType<typeof adapter>['deleteUserRecord']>) =>
  adapter().deleteUserRecord(...args);
export const getWebUserProfile = async (...args: Parameters<ReturnType<typeof adapter>['getWebUserProfile']>) =>
  adapter().getWebUserProfile(...args);
export const updateWebUserProfile = async (...args: Parameters<ReturnType<typeof adapter>['updateWebUserProfile']>) =>
  adapter().updateWebUserProfile(...args);
export const updateWebUserPassword = async (...args: Parameters<ReturnType<typeof adapter>['updateWebUserPassword']>) =>
  adapter().updateWebUserPassword(...args);
export const setInitialWebUserPassword = async (...args: Parameters<ReturnType<typeof adapter>['setInitialWebUserPassword']>) =>
  adapter().setInitialWebUserPassword(...args);
export const createPasswordReset = async (...args: Parameters<ReturnType<typeof adapter>['createPasswordReset']>) =>
  adapter().createPasswordReset(...args);
export const completePasswordReset = async (...args: Parameters<ReturnType<typeof adapter>['completePasswordReset']>) =>
  adapter().completePasswordReset(...args);
export const endUserSessions = async (...args: Parameters<ReturnType<typeof adapter>['endUserSessions']>) =>
  adapter().endUserSessions(...args);
export const getSessionSecurity = async (...args: Parameters<ReturnType<typeof adapter>['getSessionSecurity']>) =>
  adapter().getSessionSecurity(...args);

export const isPasswordSetupRequired = async (...args: Parameters<ReturnType<typeof adapter>['isPasswordSetupRequired']>) =>
  adapter().isPasswordSetupRequired(...args);
export const getUserBlogDefaultPublic = async (...args: Parameters<ReturnType<typeof adapter>['getUserBlogDefaultPublic']>) =>
  adapter().getUserBlogDefaultPublic(...args);
export const setUserBlogDefaultPublic = async (...args: Parameters<ReturnType<typeof adapter>['setUserBlogDefaultPublic']>) =>
  adapter().setUserBlogDefaultPublic(...args);
export const getUserPreferredAssistant = async (...args: Parameters<ReturnType<typeof adapter>['getUserPreferredAssistant']>) =>
  adapter().getUserPreferredAssistant(...args);
export const setUserPreferredAssistant = async (...args: Parameters<ReturnType<typeof adapter>['setUserPreferredAssistant']>) =>
  adapter().setUserPreferredAssistant(...args);
export const hasUserDateOfBirth = async (...args: Parameters<ReturnType<typeof adapter>['hasUserDateOfBirth']>) =>
  adapter().hasUserDateOfBirth(...args);
export const setUserDateOfBirth = async (...args: Parameters<ReturnType<typeof adapter>['setUserDateOfBirth']>) =>
  adapter().setUserDateOfBirth(...args);
export const isUserAgeVerified = async (...args: Parameters<ReturnType<typeof adapter>['isUserAgeVerified']>) =>
  adapter().isUserAgeVerified(...args);
export const recordUserAgeVerification = async (...args: Parameters<ReturnType<typeof adapter>['recordUserAgeVerification']>) =>
  adapter().recordUserAgeVerification(...args);
export const deleteWebUserAndCleanup = async (...args: Parameters<ReturnType<typeof adapter>['deleteWebUserAndCleanup']>) =>
  adapter().deleteWebUserAndCleanup(...args);
export const deleteAllUsers = async (...args: Parameters<ReturnType<typeof adapter>['deleteAllUsers']>) =>
  adapter().deleteAllUsers(...args);
export const insertFlight = async (...args: Parameters<ReturnType<typeof adapter>['insertFlight']>) =>
{
  const item = await adapter().insertFlight(...args);
  return item ? bookingCurrency('flight', item, args[0].currency) : item;
};
export const deleteFlight = async (...args: Parameters<ReturnType<typeof adapter>['deleteFlight']>) =>
  adapter().deleteFlight(...args);
export const updateFlight = async (...args: Parameters<ReturnType<typeof adapter>['updateFlight']>) =>
{
  const item = await adapter().updateFlight(...args);
  return item ? bookingCurrency('flight', item, args[2].currency) : item;
};
export const ensureUserInTrip = async (...args: Parameters<ReturnType<typeof adapter>['ensureUserInTrip']>) =>
  adapter().ensureUserInTrip(...args);
export const ensureUserCanReadTrip = async (...args: Parameters<ReturnType<typeof adapter>['ensureUserCanReadTrip']>) =>
  adapter().ensureUserCanReadTrip(...args);
export const ensureUserFollowsTrip = async (...args: Parameters<ReturnType<typeof adapter>['ensureUserFollowsTrip']>) =>
  adapter().ensureUserFollowsTrip(...args);
export const ensureUserOwnsTrip = async (...args: Parameters<ReturnType<typeof adapter>['ensureUserOwnsTrip']>) =>
  adapter().ensureUserOwnsTrip(...args);
export const getTripGroupId = async (...args: Parameters<ReturnType<typeof adapter>['getTripGroupId']>) =>
  adapter().getTripGroupId(...args);
export const getTripById = async (...args: Parameters<ReturnType<typeof adapter>['getTripById']>) =>
  adapter().getTripById(...args);
export const updateTripDetails = async (...args: Parameters<ReturnType<typeof adapter>['updateTripDetails']>) => {
  const [userId, tripId, updates] = args;
  const previous = await adapter().getTripById(tripId);
  if (updates.currency && updates.currency !== previous?.currency && await adapter().ensureUserInTrip(tripId, userId)) {
    // Capture legacy originals and quotes while the old home currency is still known.
    await Promise.all([listFlights(userId, tripId), listLodgings(userId, tripId), listActivities(userId, tripId), listCarRentals(userId, tripId), listExpenses(userId, tripId)]);
  }
  return adapter().updateTripDetails(...args);
};
export const getTripCovering = async (...args: Parameters<ReturnType<typeof adapter>['getTripCovering']>) =>
  adapter().getTripCovering(...args);
export const updateTripCovering = async (...args: Parameters<ReturnType<typeof adapter>['updateTripCovering']>) =>
  adapter().updateTripCovering(...args);
export const getTripPackingList = async (...args: Parameters<ReturnType<typeof adapter>['getTripPackingList']>) =>
  adapter().getTripPackingList(...args);
export const replaceTripPackingList = async (...args: Parameters<ReturnType<typeof adapter>['replaceTripPackingList']>) =>
  adapter().replaceTripPackingList(...args);
export const setTripPackingItemPacked = async (...args: Parameters<ReturnType<typeof adapter>['setTripPackingItemPacked']>) =>
  adapter().setTripPackingItemPacked(...args);
export const getUserPackingList = async (...args: Parameters<ReturnType<typeof adapter>['getUserPackingList']>) =>
  adapter().getUserPackingList(...args);
export const replaceUserPackingList = async (...args: Parameters<ReturnType<typeof adapter>['replaceUserPackingList']>) =>
  adapter().replaceUserPackingList(...args);
export const syncPackingPresetCatalogV2 = async (...args: Parameters<ReturnType<typeof adapter>['syncPackingPresetCatalogV2']>) =>
  adapter().syncPackingPresetCatalogV2(...args);
export const listPackingPresetsV2 = async (...args: Parameters<ReturnType<typeof adapter>['listPackingPresetsV2']>) =>
  adapter().listPackingPresetsV2(...args);
export const getUserPackingPreferencesV2 = async (...args: Parameters<ReturnType<typeof adapter>['getUserPackingPreferencesV2']>) =>
  adapter().getUserPackingPreferencesV2(...args);
export const getUserPackingListV2 = async (...args: Parameters<ReturnType<typeof adapter>['getUserPackingListV2']>) =>
  adapter().getUserPackingListV2(...args);
export const replaceUserPackingPreferencesV2 = async (...args: Parameters<ReturnType<typeof adapter>['replaceUserPackingPreferencesV2']>) =>
  adapter().replaceUserPackingPreferencesV2(...args);
export const getPackingListV2 = async (...args: Parameters<ReturnType<typeof adapter>['getPackingListV2']>) =>
  adapter().getPackingListV2(...args);
export const addTripPackingPresetV2 = async (...args: Parameters<ReturnType<typeof adapter>['addTripPackingPresetV2']>) =>
  adapter().addTripPackingPresetV2(...args);
export const removeTripPackingPresetV2 = async (...args: Parameters<ReturnType<typeof adapter>['removeTripPackingPresetV2']>) =>
  adapter().removeTripPackingPresetV2(...args);
export const setTripPackingSourceV2 = async (...args: Parameters<ReturnType<typeof adapter>['setTripPackingSourceV2']>) =>
  adapter().setTripPackingSourceV2(...args);
export const removePackingPresetV2 = async (...args: Parameters<ReturnType<typeof adapter>['removePackingPresetV2']>) =>
  adapter().removePackingPresetV2(...args);
export const reactivatePackingPresetV2 = async (...args: Parameters<ReturnType<typeof adapter>['reactivatePackingPresetV2']>) =>
  adapter().reactivatePackingPresetV2(...args);
export const updatePackingPresetV2 = async (...args: Parameters<ReturnType<typeof adapter>['updatePackingPresetV2']>) =>
  adapter().updatePackingPresetV2(...args);
export const replaceTripPackingListV2 = async (...args: Parameters<ReturnType<typeof adapter>['replaceTripPackingListV2']>) =>
  adapter().replaceTripPackingListV2(...args);
export const addTripPackingItemV2 = async (...args: Parameters<ReturnType<typeof adapter>['addTripPackingItemV2']>) =>
  adapter().addTripPackingItemV2(...args);
export const removeTripPackingItemV2 = async (...args: Parameters<ReturnType<typeof adapter>['removeTripPackingItemV2']>) =>
  adapter().removeTripPackingItemV2(...args);
export const reconcileUserPackingListsV2 = async (...args: Parameters<ReturnType<typeof adapter>['reconcileUserPackingListsV2']>) =>
  adapter().reconcileUserPackingListsV2(...args);
export const getUniversalPackingList = async (...args: Parameters<ReturnType<typeof adapter>['getUniversalPackingList']>) =>
  adapter().getUniversalPackingList(...args);
export const replaceUniversalPackingList = async (...args: Parameters<ReturnType<typeof adapter>['replaceUniversalPackingList']>) =>
  adapter().replaceUniversalPackingList(...args);
export const getFlightForUser = async (...args: Parameters<ReturnType<typeof adapter>['getFlightForUser']>) =>
  adapter().getFlightForUser(...args);
export const listFlights = async (...args: Parameters<ReturnType<typeof adapter>['listFlights']>): Promise<Flight[]> =>
  Promise.all((await adapter().listFlights(...args)).map(item => bookingCurrency('flight', item)));
export const listLodgings = async (...args: Parameters<ReturnType<typeof adapter>['listLodgings']>): Promise<Lodging[]> =>
  Promise.all((await adapter().listLodgings(...args)).map(item => bookingCurrency('lodging', item)));
export const insertLodging = async (...args: Parameters<ReturnType<typeof adapter>['insertLodging']>) =>
{
  const item = await adapter().insertLodging(...args);
  return item ? bookingCurrency('lodging', item, args[0].currency) : item;
};
export const deleteLodging = async (...args: Parameters<ReturnType<typeof adapter>['deleteLodging']>) =>
  adapter().deleteLodging(...args);
export const updateLodging = async (...args: Parameters<ReturnType<typeof adapter>['updateLodging']>) =>
{
  const item = await adapter().updateLodging(...args);
  return item ? bookingCurrency('lodging', item, args[2].currency) : item;
};
export const listActivities = async (...args: Parameters<ReturnType<typeof adapter>['listActivities']>): Promise<Activity[]> =>
  Promise.all((await adapter().listActivities(...args)).map(item => bookingCurrency('activity', item)));
export const listCarRentals = async (...args: Parameters<ReturnType<typeof adapter>['listCarRentals']>): Promise<CarRental[]> =>
  Promise.all((await adapter().listCarRentals(...args)).map(item => bookingCurrency('car_rental', item)));
export const insertActivity = async (...args: Parameters<ReturnType<typeof adapter>['insertActivity']>) =>
{
  const item = await adapter().insertActivity(...args);
  return item ? bookingCurrency('activity', item, args[0].currency) : item;
};
export const insertCarRental = async (...args: Parameters<ReturnType<typeof adapter>['insertCarRental']>) =>
{
  const item = await adapter().insertCarRental(...args);
  return item ? bookingCurrency('car_rental', item, args[0].currency) : item;
};
export const setItemCoordinates = async (...args: Parameters<ReturnType<typeof adapter>['setItemCoordinates']>) =>
  adapter().setItemCoordinates(...args);
export const updateActivity = async (...args: Parameters<ReturnType<typeof adapter>['updateActivity']>) =>
{
  const item = await adapter().updateActivity(...args);
  return item ? bookingCurrency('activity', item, args[2].currency) : item;
};
export const updateCarRental = async (...args: Parameters<ReturnType<typeof adapter>['updateCarRental']>) =>
{
  const item = await adapter().updateCarRental(...args);
  return item ? bookingCurrency('car_rental', item, args[2].currency) : item;
};
export const deleteActivity = async (...args: Parameters<ReturnType<typeof adapter>['deleteActivity']>) =>
  adapter().deleteActivity(...args);
export const deleteCarRental = async (...args: Parameters<ReturnType<typeof adapter>['deleteCarRental']>) =>
  adapter().deleteCarRental(...args);
export const getCarRentalById = async (...args: Parameters<ReturnType<typeof adapter>['getCarRentalById']>) =>
  adapter().getCarRentalById(...args);
export const getFlightById = async (...args: Parameters<ReturnType<typeof adapter>['getFlightById']>) =>
  adapter().getFlightById(...args);
export const getLodgingById = async (...args: Parameters<ReturnType<typeof adapter>['getLodgingById']>) =>
  adapter().getLodgingById(...args);
export const getActivityById = async (...args: Parameters<ReturnType<typeof adapter>['getActivityById']>) =>
  adapter().getActivityById(...args);
export const castItemVote = async (...args: Parameters<ReturnType<typeof adapter>['castItemVote']>) =>
  adapter().castItemVote(...args);
export const getItemVoteSummaries = async (...args: Parameters<ReturnType<typeof adapter>['getItemVoteSummaries']>) =>
  adapter().getItemVoteSummaries(...args);
export const castStarRating = async (...args: Parameters<ReturnType<typeof adapter>['castStarRating']>) =>
  adapter().castStarRating(...args);
export const getStarRatingSummaries = async (...args: Parameters<ReturnType<typeof adapter>['getStarRatingSummaries']>) =>
  adapter().getStarRatingSummaries(...args);
export const getActivityImageCache = async (...args: Parameters<ReturnType<typeof adapter>['getActivityImageCache']>) =>
  adapter().getActivityImageCache(...args);
export const saveActivityImageCache = async (...args: Parameters<ReturnType<typeof adapter>['saveActivityImageCache']>) =>
  adapter().saveActivityImageCache(...args);
export const listLegacyThumbRatings =async (...args: Parameters<ReturnType<typeof adapter>['listLegacyThumbRatings']>) =>
  adapter().listLegacyThumbRatings(...args);
export const hasStarRating = async (...args: Parameters<ReturnType<typeof adapter>['hasStarRating']>) =>
  adapter().hasStarRating(...args);
export const deleteLegacyThumbRatings = async (...args: Parameters<ReturnType<typeof adapter>['deleteLegacyThumbRatings']>) =>
  adapter().deleteLegacyThumbRatings(...args);
export const listLegacyItemRatings = async (...args: Parameters<ReturnType<typeof adapter>['listLegacyItemRatings']>) =>
  adapter().listLegacyItemRatings(...args);
export const deleteLegacyItemRating = async (...args: Parameters<ReturnType<typeof adapter>['deleteLegacyItemRating']>) =>
  adapter().deleteLegacyItemRating(...args);
export const getItineraryDetailContext = async (
  ...args: Parameters<ReturnType<typeof adapter>['getItineraryDetailContext']>
) => adapter().getItineraryDetailContext(...args);
export const castItineraryDetailReaction = async (
  ...args: Parameters<ReturnType<typeof adapter>['castItineraryDetailReaction']>
) => adapter().castItineraryDetailReaction(...args);
export const clearItineraryDetailReaction = async (
  ...args: Parameters<ReturnType<typeof adapter>['clearItineraryDetailReaction']>
) => adapter().clearItineraryDetailReaction(...args);
export const getItineraryDetailReactionSummaries = async (
  ...args: Parameters<ReturnType<typeof adapter>['getItineraryDetailReactionSummaries']>
) => adapter().getItineraryDetailReactionSummaries(...args);
export const shareFlight = async (...args: Parameters<ReturnType<typeof adapter>['shareFlight']>) =>
  adapter().shareFlight(...args);
export const listGroupMembers = async (...args: Parameters<ReturnType<typeof adapter>['listGroupMembers']>) =>
  adapter().listGroupMembers(...args);
export const listGroupsForUser = async (...args: Parameters<ReturnType<typeof adapter>['listGroupsForUser']>) =>
  adapter().listGroupsForUser(...args);
export const addGroupMember = async (...args: Parameters<ReturnType<typeof adapter>['addGroupMember']>) =>
  adapter().addGroupMember(...args);
export const removeGroupMember = async (...args: Parameters<ReturnType<typeof adapter>['removeGroupMember']>) =>
  adapter().removeGroupMember(...args);
export const removeGroupInvite = async (...args: Parameters<ReturnType<typeof adapter>['removeGroupInvite']>) =>
  adapter().removeGroupInvite(...args);
export const attachInviteToTrip = async (...args: Parameters<ReturnType<typeof adapter>['attachInviteToTrip']>) =>
  adapter().attachInviteToTrip(...args);
export const deleteGroup = async (...args: Parameters<ReturnType<typeof adapter>['deleteGroup']>) =>
  adapter().deleteGroup(...args);
export const listTrips = async (...args: Parameters<ReturnType<typeof adapter>['listTrips']>): Promise<Array<Trip & { groupName: string }>> =>
  adapter().listTrips(...args);
export const createTrip = async (...args: Parameters<ReturnType<typeof adapter>['createTrip']>) =>
  adapter().createTrip(...args);
export const deleteTrip = async (...args: Parameters<ReturnType<typeof adapter>['deleteTrip']>) =>
  adapter().deleteTrip(...args);
export const updateTripGroup = async (...args: Parameters<ReturnType<typeof adapter>['updateTripGroup']>) =>
  adapter().updateTripGroup(...args);
export const getTripFollowCode = async (...args: Parameters<ReturnType<typeof adapter>['getTripFollowCode']>) =>
  adapter().getTripFollowCode(...args);
export const followTripByCode = async (...args: Parameters<ReturnType<typeof adapter>['followTripByCode']>) =>
  adapter().followTripByCode(...args);
export const listFollowedTrips = async (...args: Parameters<ReturnType<typeof adapter>['listFollowedTrips']>) =>
  adapter().listFollowedTrips(...args);
export const unfollowTrip = async (...args: Parameters<ReturnType<typeof adapter>['unfollowTrip']>) =>
  adapter().unfollowTrip(...args);
export const listTripShareInvites = async (...args: Parameters<ReturnType<typeof adapter>['listTripShareInvites']>) =>
  adapter().listTripShareInvites(...args);
export const listTripFollowers = async (...args: Parameters<ReturnType<typeof adapter>['listTripFollowers']>) =>
  adapter().listTripFollowers(...args);

export const listChatMentionableUsers = async (...args: Parameters<ReturnType<typeof adapter>['listChatMentionableUsers']>) =>
  adapter().listChatMentionableUsers(...args);
export const removeTripFollower = async (...args: Parameters<ReturnType<typeof adapter>['removeTripFollower']>) =>
  adapter().removeTripFollower(...args);
// User safety (docs/social-feed-and-stories-plan.md, step 1)
export const createBlogFollow = async (...args: Parameters<ReturnType<typeof adapter>['createBlogFollow']>) =>
  adapter().createBlogFollow(...args);
export const deleteBlogFollow = async (...args: Parameters<ReturnType<typeof adapter>['deleteBlogFollow']>) =>
  adapter().deleteBlogFollow(...args);
export const isBlogFollowing = async (...args: Parameters<ReturnType<typeof adapter>['isBlogFollowing']>) =>
  adapter().isBlogFollowing(...args);
export const countBlogFollowing = async (...args: Parameters<ReturnType<typeof adapter>['countBlogFollowing']>) =>
  adapter().countBlogFollowing(...args);
export const listBlogFollowing = async (...args: Parameters<ReturnType<typeof adapter>['listBlogFollowing']>) =>
  adapter().listBlogFollowing(...args);
export const getBlogFollow = async (...args: Parameters<ReturnType<typeof adapter>['getBlogFollow']>) =>
  adapter().getBlogFollow(...args);
export const setBlogFollowPostAlerts = async (...args: Parameters<ReturnType<typeof adapter>['setBlogFollowPostAlerts']>) =>
  adapter().setBlogFollowPostAlerts(...args);
export const listPostAlertFollowerIds = async (...args: Parameters<ReturnType<typeof adapter>['listPostAlertFollowerIds']>) =>
  adapter().listPostAlertFollowerIds(...args);
export const listBlogFollowers = async (...args: Parameters<ReturnType<typeof adapter>['listBlogFollowers']>) =>
  adapter().listBlogFollowers(...args);
export const listAudienceLists = async (...args: Parameters<ReturnType<typeof adapter>['listAudienceLists']>) =>
  adapter().listAudienceLists(...args);
export const createAudienceList = async (...args: Parameters<ReturnType<typeof adapter>['createAudienceList']>) =>
  adapter().createAudienceList(...args);
export const renameAudienceList = async (...args: Parameters<ReturnType<typeof adapter>['renameAudienceList']>) =>
  adapter().renameAudienceList(...args);
export const addAudienceListMember = async (...args: Parameters<ReturnType<typeof adapter>['addAudienceListMember']>) =>
  adapter().addAudienceListMember(...args);
export const removeAudienceListMember = async (...args: Parameters<ReturnType<typeof adapter>['removeAudienceListMember']>) =>
  adapter().removeAudienceListMember(...args);
export const removeFromAudienceLists = async (...args: Parameters<ReturnType<typeof adapter>['removeFromAudienceLists']>) =>
  adapter().removeFromAudienceLists(...args);
export const listAudienceMemberships = async (...args: Parameters<ReturnType<typeof adapter>['listAudienceMemberships']>) =>
  adapter().listAudienceMemberships(...args);
export const deleteAudienceList = async (...args: Parameters<ReturnType<typeof adapter>['deleteAudienceList']>) =>
  adapter().deleteAudienceList(...args);
export const createUserBlock = async (...args: Parameters<ReturnType<typeof adapter>['createUserBlock']>) =>
  adapter().createUserBlock(...args);
export const deleteUserBlock = async (...args: Parameters<ReturnType<typeof adapter>['deleteUserBlock']>) =>
  adapter().deleteUserBlock(...args);
export const listUserBlocksBy = async (...args: Parameters<ReturnType<typeof adapter>['listUserBlocksBy']>) =>
  adapter().listUserBlocksBy(...args);
export const listBlockRelations = async (...args: Parameters<ReturnType<typeof adapter>['listBlockRelations']>) =>
  adapter().listBlockRelations(...args);
export const removeTripFollowsForBlock = async (...args: Parameters<ReturnType<typeof adapter>['removeTripFollowsForBlock']>) =>
  adapter().removeTripFollowsForBlock(...args);
export const createContentReport = async (...args: Parameters<ReturnType<typeof adapter>['createContentReport']>) =>
  adapter().createContentReport(...args);
export const listContentReports = async (...args: Parameters<ReturnType<typeof adapter>['listContentReports']>) =>
  adapter().listContentReports(...args);
export const listContentReportsForTarget = async (...args: Parameters<ReturnType<typeof adapter>['listContentReportsForTarget']>) =>
  adapter().listContentReportsForTarget(...args);
export const resolveContentReports = async (...args: Parameters<ReturnType<typeof adapter>['resolveContentReports']>) =>
  adapter().resolveContentReports(...args);
export const importLegacyCommentReports = async (...args: Parameters<ReturnType<typeof adapter>['importLegacyCommentReports']>) =>
  adapter().importLegacyCommentReports(...args);
export const setUserPostingSuspended = async (...args: Parameters<ReturnType<typeof adapter>['setUserPostingSuspended']>) =>
  adapter().setUserPostingSuspended(...args);
export const getUserPostingSuspendedAt = async (...args: Parameters<ReturnType<typeof adapter>['getUserPostingSuspendedAt']>) =>
  adapter().getUserPostingSuspendedAt(...args);
export const createTripShareInvite = async (...args: Parameters<ReturnType<typeof adapter>['createTripShareInvite']>) =>
  adapter().createTripShareInvite(...args);
export const listPendingTripShareInvitesForUser = async (
  ...args: Parameters<ReturnType<typeof adapter>['listPendingTripShareInvitesForUser']>
) => adapter().listPendingTripShareInvitesForUser(...args);
export const acceptTripShareInvite = async (...args: Parameters<ReturnType<typeof adapter>['acceptTripShareInvite']>) =>
  adapter().acceptTripShareInvite(...args);
export const acceptTripShareInviteById = async (...args: Parameters<ReturnType<typeof adapter>['acceptTripShareInviteById']>) =>
  adapter().acceptTripShareInviteById(...args);
export const rejectTripShareInvite = async (...args: Parameters<ReturnType<typeof adapter>['rejectTripShareInvite']>) =>
  adapter().rejectTripShareInvite(...args);
export const revokeTripShareInvite = async (...args: Parameters<ReturnType<typeof adapter>['revokeTripShareInvite']>) =>
  adapter().revokeTripShareInvite(...args);
export const writeActivity = async (...args: Parameters<ReturnType<typeof adapter>['writeActivity']>) =>
  adapter().writeActivity(...args);
export const listTripActivity = async (...args: Parameters<ReturnType<typeof adapter>['listTripActivity']>) =>
  adapter().listTripActivity(...args) as Promise<{ events: TripActivity[]; nextCursor: string | null }>;
export const listTripComments = async (...args: Parameters<ReturnType<typeof adapter>['listTripComments']>) =>
  adapter().listTripComments(...args) as Promise<TripComment[]>;
export const addTripComment = async (...args: Parameters<ReturnType<typeof adapter>['addTripComment']>) =>
  adapter().addTripComment(...args) as Promise<TripComment>;
export const createGroupWithMembers = async (...args: Parameters<ReturnType<typeof adapter>['createGroupWithMembers']>) =>
  adapter().createGroupWithMembers(...args);
export const createTripWithGroupAndMembers = async (
  ...args: Parameters<ReturnType<typeof adapter>['createTripWithGroupAndMembers']>
) => adapter().createTripWithGroupAndMembers(...args);
export const listGroupInvitesForUser = async (...args: Parameters<ReturnType<typeof adapter>['listGroupInvitesForUser']>) =>
  adapter().listGroupInvitesForUser(...args);
export const acceptGroupInvite = async (...args: Parameters<ReturnType<typeof adapter>['acceptGroupInvite']>) =>
  adapter().acceptGroupInvite(...args);
export const rejectGroupInvite = async (...args: Parameters<ReturnType<typeof adapter>['rejectGroupInvite']>) =>
  adapter().rejectGroupInvite(...args);
export const claimInvitesForUser = async (...args: Parameters<ReturnType<typeof adapter>['claimInvitesForUser']>) =>
  adapter().claimInvitesForUser(...args);
export const getAirportByIataCode = async (...args: Parameters<ReturnType<typeof adapter>['getAirportByIataCode']>) =>
  adapter().getAirportByIataCode(...args);
export const searchFlightLocations = async (...args: Parameters<ReturnType<typeof adapter>['searchFlightLocations']>) =>
  adapter().searchFlightLocations(...args);
export const searchLocations = async (...args: Parameters<ReturnType<typeof adapter>['searchLocations']>): Promise<LocationRecord[]> =>
  adapter().searchLocations(...args);
export const getLocationsByIds = async (...args: Parameters<ReturnType<typeof adapter>['getLocationsByIds']>): Promise<LocationRecord[]> =>
  adapter().getLocationsByIds(...args);
export const upsertLocation = async (...args: Parameters<ReturnType<typeof adapter>['upsertLocation']>) =>
  adapter().upsertLocation(...args);
export const listAttractionCatalogEntries = async (
  ...args: Parameters<ReturnType<typeof adapter>['listAttractionCatalogEntries']>
): Promise<AttractionCatalogEntry[]> => adapter().listAttractionCatalogEntries(...args);
export const upsertAttractionCatalogEntry = async (
  ...args: Parameters<ReturnType<typeof adapter>['upsertAttractionCatalogEntry']>
) => adapter().upsertAttractionCatalogEntry(...args);
export const getAttractionShortlistBlob = async (
  ...args: Parameters<ReturnType<typeof adapter>['getAttractionShortlistBlob']>
): Promise<AttractionShortlistBlob | null> => adapter().getAttractionShortlistBlob(...args);
export const upsertAttractionShortlistBlob = async (
  ...args: Parameters<ReturnType<typeof adapter>['upsertAttractionShortlistBlob']>
) => adapter().upsertAttractionShortlistBlob(...args);
export const getItineraryPlanCacheEntry = async (
  ...args: Parameters<ReturnType<typeof adapter>['getItineraryPlanCacheEntry']>
): Promise<ItineraryPlanCacheEntry | null> => adapter().getItineraryPlanCacheEntry(...args);
export const upsertItineraryPlanCacheEntry = async (
  ...args: Parameters<ReturnType<typeof adapter>['upsertItineraryPlanCacheEntry']>
) => adapter().upsertItineraryPlanCacheEntry(...args);
export const upsertItineraryCacheBlock = async (
  ...args: Parameters<ReturnType<typeof adapter>['upsertItineraryCacheBlock']>
) => adapter().upsertItineraryCacheBlock(...args);
export const listItineraryCacheBlocksForLocation = async (
  ...args: Parameters<ReturnType<typeof adapter>['listItineraryCacheBlocksForLocation']>
) => adapter().listItineraryCacheBlocksForLocation(...args);
export const countItineraryCacheBlocksByLocation = async (
  ...args: Parameters<ReturnType<typeof adapter>['countItineraryCacheBlocksByLocation']>
) => adapter().countItineraryCacheBlocksByLocation(...args);
export const upsertItineraryCacheLocationProfile = async (
  ...args: Parameters<ReturnType<typeof adapter>['upsertItineraryCacheLocationProfile']>
) => adapter().upsertItineraryCacheLocationProfile(...args);
export const getItineraryCacheLocationProfile = async (
  ...args: Parameters<ReturnType<typeof adapter>['getItineraryCacheLocationProfile']>
) => adapter().getItineraryCacheLocationProfile(...args);
export const getAttractionDurationMetadata = async (
  ...args: Parameters<ReturnType<typeof adapter>['getAttractionDurationMetadata']>
): Promise<AttractionDurationMetadata | null> => adapter().getAttractionDurationMetadata(...args);
export const listAttractionDurationMetadataByDestination = async (
  ...args: Parameters<ReturnType<typeof adapter>['listAttractionDurationMetadataByDestination']>
): Promise<AttractionDurationMetadata[]> => adapter().listAttractionDurationMetadataByDestination(...args);
export const upsertAttractionDurationMetadata = async (
  ...args: Parameters<ReturnType<typeof adapter>['upsertAttractionDurationMetadata']>
) => adapter().upsertAttractionDurationMetadata(...args);
export const deleteAttractionDurationMetadata = async (
  ...args: Parameters<ReturnType<typeof adapter>['deleteAttractionDurationMetadata']>
): Promise<number> => adapter().deleteAttractionDurationMetadata(...args);
export const listTraits = async (...args: Parameters<ReturnType<typeof adapter>['listTraits']>): Promise<Trait[]> =>
  adapter().listTraits(...args);
export const createTrait = async (...args: Parameters<ReturnType<typeof adapter>['createTrait']>) =>
  adapter().createTrait(...args);
export const updateTrait = async (...args: Parameters<ReturnType<typeof adapter>['updateTrait']>) =>
  adapter().updateTrait(...args);
export const deleteTrait = async (...args: Parameters<ReturnType<typeof adapter>['deleteTrait']>) =>
  adapter().deleteTrait(...args);
export const refreshAirportsDaily = async (): Promise<void> => adapter().refreshAirportsDaily();
export const searchUsersByEmail = async (...args: Parameters<ReturnType<typeof adapter>['searchUsersByEmail']>) =>
  adapter().searchUsersByEmail(...args);
export const listTraitsForGroupTrip = async (...args: Parameters<ReturnType<typeof adapter>['listTraitsForGroupTrip']>) =>
  adapter().listTraitsForGroupTrip(...args);
export const getUserDemographics = async (...args: Parameters<ReturnType<typeof adapter>['getUserDemographics']>) =>
  adapter().getUserDemographics(...args);

export const getTripMoneyMetadata = async (...args: Parameters<ReturnType<typeof adapter>['getTripMoneyMetadata']>) => adapter().getTripMoneyMetadata(...args);
export const saveTripMoneyMetadata = async (...args: Parameters<ReturnType<typeof adapter>['saveTripMoneyMetadata']>) => adapter().saveTripMoneyMetadata(...args);
export const getLastExpenseCurrency = async (...args: Parameters<ReturnType<typeof adapter>['getLastExpenseCurrency']>) => adapter().getLastExpenseCurrency(...args);
export const setLastExpenseCurrency = async (...args: Parameters<ReturnType<typeof adapter>['setLastExpenseCurrency']>) => adapter().setLastExpenseCurrency(...args);
export const listExpenses = async (...args: Parameters<ReturnType<typeof adapter>['listExpenses']>): Promise<Expense[]> =>
  resolveExpenses(await adapter().listExpenses(...args));
export const insertExpense = async (expense: Parameters<ReturnType<typeof adapter>['insertExpense']>[0]) => {
  const quote = await quoteExpense(expense);
  const created = await adapter().insertExpense({ ...expense, ...quote });
  return saveExpenseMoney({ ...created, ...quote }, true);
};
export const reorderActivitiesForDay = async (...args: Parameters<ReturnType<typeof adapter>['reorderActivitiesForDay']>) => adapter().reorderActivitiesForDay(...args);
export const insertExpenseIdempotent = async (expense: Parameters<ReturnType<typeof adapter>['insertExpenseIdempotent']>[0], key: string) => {
  const quote = await quoteExpense(expense);
  const result = await adapter().insertExpenseIdempotent({ ...expense, ...quote }, key);
  if (result.replayed) return { ...result, expense: (await resolveExpenses([result.expense]))[0] };
  return { ...result, expense: await saveExpenseMoney({ ...result.expense, ...quote }, true) };
};
export const updateExpense = async (id: string, userId: string, expense: Parameters<ReturnType<typeof adapter>['updateExpense']>[2]) => {
  const existing = (await adapter().listExpenses(userId, expense.tripId)).find(e => e.id === id);
  const quote = await quoteExpense({ ...expense, currency: expense.currency ?? existing?.currency });
  const updated = await adapter().updateExpense(id, userId, { ...expense, ...quote });
  return updated ? saveExpenseMoney({ ...updated, ...quote }, true) : null;
};
export const upsertExpenseForSource = async (expense: Parameters<ReturnType<typeof adapter>['upsertExpenseForSource']>[0]) => {
  const metadata = await adapter().getTripMoneyMetadata(expense.sourceType as 'flight', [expense.sourceId]);
  const quote = await quoteExpense({ ...expense, currency: expense.currency ?? metadata[0]?.currency });
  const created = await adapter().upsertExpenseForSource({ ...expense, ...quote });
  return created ? saveExpenseMoney({ ...created, ...quote }) : created;
};
export const deleteExpense = async (...args: Parameters<ReturnType<typeof adapter>['deleteExpense']>) =>
  adapter().deleteExpense(...args);
export const deleteExpenseForSource = async (...args: Parameters<ReturnType<typeof adapter>['deleteExpenseForSource']>) =>
  adapter().deleteExpenseForSource(...args);
export const getExpenseTripForUser = async (...args: Parameters<ReturnType<typeof adapter>['getExpenseTripForUser']>) =>
  adapter().getExpenseTripForUser(...args);
export const getActivityPhotoOverrides = async (...args: Parameters<ReturnType<typeof adapter>['getActivityPhotoOverrides']>) =>
  adapter().getActivityPhotoOverrides(...args);
export const setActivityPhotoOverride = async (...args: Parameters<ReturnType<typeof adapter>['setActivityPhotoOverride']>) =>
  adapter().setActivityPhotoOverride(...args);
export const clearActivityPhotoOverride = async (...args: Parameters<ReturnType<typeof adapter>['clearActivityPhotoOverride']>) =>
  adapter().clearActivityPhotoOverride(...args);

export const addMarketingSignup = async (...args: Parameters<ReturnType<typeof adapter>['addMarketingSignup']>) =>
  adapter().addMarketingSignup(...args);
export const listMarketingSignups = async (...args: Parameters<ReturnType<typeof adapter>['listMarketingSignups']>) =>
  adapter().listMarketingSignups(...args);
export const deleteMarketingSignup = async (...args: Parameters<ReturnType<typeof adapter>['deleteMarketingSignup']>) =>
  adapter().deleteMarketingSignup(...args);
export const unsubscribeMarketingSignup = async (...args: Parameters<ReturnType<typeof adapter>['unsubscribeMarketingSignup']>) =>
  adapter().unsubscribeMarketingSignup(...args);
export const getExpenseReceipt = async (...args: Parameters<ReturnType<typeof adapter>['getExpenseReceipt']>) =>
  adapter().getExpenseReceipt(...args);
export const setExpenseReceipt = async (...args: Parameters<ReturnType<typeof adapter>['setExpenseReceipt']>) =>
  adapter().setExpenseReceipt(...args);
export const deleteExpenseReceipt = async (...args: Parameters<ReturnType<typeof adapter>['deleteExpenseReceipt']>) =>
  adapter().deleteExpenseReceipt(...args);
export const listExpenseIdsWithReceipt = async (...args: Parameters<ReturnType<typeof adapter>['listExpenseIdsWithReceipt']>) =>
  adapter().listExpenseIdsWithReceipt(...args);
export const listTripPayments = async (...args: Parameters<ReturnType<typeof adapter>['listTripPayments']>) =>
  adapter().listTripPayments(...args);
export const insertTripPayment = async (...args: Parameters<ReturnType<typeof adapter>['insertTripPayment']>) =>
  adapter().insertTripPayment(...args);
export const deleteTripPayment = async (...args: Parameters<ReturnType<typeof adapter>['deleteTripPayment']>) =>
  adapter().deleteTripPayment(...args);
export const saveUserDemographics = async (...args: Parameters<ReturnType<typeof adapter>['saveUserDemographics']>) =>
  adapter().saveUserDemographics(...args);
export const listItineraries = async (
  ...args: Parameters<ReturnType<typeof adapter>['listItineraries']>
): Promise<Array<Itinerary & { tripName: string }>> => adapter().listItineraries(...args);
export const createItineraryRecord = async (...args: Parameters<ReturnType<typeof adapter>['createItineraryRecord']>) =>
  adapter().createItineraryRecord(...args);
export const deleteItineraryRecord = async (...args: Parameters<ReturnType<typeof adapter>['deleteItineraryRecord']>) =>
  adapter().deleteItineraryRecord(...args);
export const updateItineraryRecord = async (...args: Parameters<ReturnType<typeof adapter>['updateItineraryRecord']>) =>
  adapter().updateItineraryRecord(...args);
export const setItineraryPlanMarkdown = async (...args: Parameters<ReturnType<typeof adapter>['setItineraryPlanMarkdown']>) =>
  adapter().setItineraryPlanMarkdown(...args);
export const listItineraryDetails = async (...args: Parameters<ReturnType<typeof adapter>['listItineraryDetails']>) =>
  adapter().listItineraryDetails(...args);
export const addItineraryDetail = async (...args: Parameters<ReturnType<typeof adapter>['addItineraryDetail']>) =>
  adapter().addItineraryDetail(...args);
export const deleteItineraryDetail = async (...args: Parameters<ReturnType<typeof adapter>['deleteItineraryDetail']>) =>
  adapter().deleteItineraryDetail(...args);
export const updateItineraryDetail = async (...args: Parameters<ReturnType<typeof adapter>['updateItineraryDetail']>) =>
  adapter().updateItineraryDetail(...args);
export const addItineraryChecklistItem = async (
  ...args: Parameters<ReturnType<typeof adapter>['addItineraryChecklistItem']>
) => adapter().addItineraryChecklistItem(...args);
export const updateItineraryChecklistItem = async (
  ...args: Parameters<ReturnType<typeof adapter>['updateItineraryChecklistItem']>
) => adapter().updateItineraryChecklistItem(...args);
export const deleteItineraryChecklistItem = async (
  ...args: Parameters<ReturnType<typeof adapter>['deleteItineraryChecklistItem']>
) => adapter().deleteItineraryChecklistItem(...args);
export const getPlaceDetailsCache = async (
  placeId: string
): Promise<PlaceDetailsCache | null> => adapter().getPlaceDetailsCache(placeId);
export const upsertPlaceDetailsCache = async (
  entry: Parameters<ReturnType<typeof adapter>['upsertPlaceDetailsCache']>[0]
): Promise<void> => adapter().upsertPlaceDetailsCache(entry);
export const getPlaceLookupCache = async (
  queryKey: string
): Promise<PlaceLookupCache | null> => adapter().getPlaceLookupCache(queryKey);
export const upsertPlaceLookupCache = async (
  entry: Parameters<ReturnType<typeof adapter>['upsertPlaceLookupCache']>[0]
): Promise<void> => adapter().upsertPlaceLookupCache(entry);
export const listFamilyRelationships = async (...args: Parameters<ReturnType<typeof adapter>['listFamilyRelationships']>) =>
  adapter().listFamilyRelationships(...args);
export const listFellowTravelers = async (...args: Parameters<ReturnType<typeof adapter>['listFellowTravelers']>) =>
  adapter().listFellowTravelers(...args);
export const createFellowTraveler = async (...args: Parameters<ReturnType<typeof adapter>['createFellowTraveler']>) =>
  adapter().createFellowTraveler(...args);
export const updateFellowTraveler = async (...args: Parameters<ReturnType<typeof adapter>['updateFellowTraveler']>) =>
  adapter().updateFellowTraveler(...args);
export const removeFellowTraveler = async (...args: Parameters<ReturnType<typeof adapter>['removeFellowTraveler']>) =>
  adapter().removeFellowTraveler(...args);
export const searchTripContacts = async (...args: Parameters<ReturnType<typeof adapter>['searchTripContacts']>) =>
  adapter().searchTripContacts(...args);
export const createFamilyRelationship = async (
  ...args: Parameters<ReturnType<typeof adapter>['createFamilyRelationship']>
) => adapter().createFamilyRelationship(...args);
export const acceptFamilyRelationship = async (...args: Parameters<ReturnType<typeof adapter>['acceptFamilyRelationship']>) =>
  adapter().acceptFamilyRelationship(...args);
export const rejectFamilyRelationship = async (...args: Parameters<ReturnType<typeof adapter>['rejectFamilyRelationship']>) =>
  adapter().rejectFamilyRelationship(...args);
export const removeFamilyRelationship = async (...args: Parameters<ReturnType<typeof adapter>['removeFamilyRelationship']>) =>
  adapter().removeFamilyRelationship(...args);
export const updateFamilyProfile = async (...args: Parameters<ReturnType<typeof adapter>['updateFamilyProfile']>) =>
  adapter().updateFamilyProfile(...args);

export const getLodgingLocation = async (placeId: string): Promise<any | null> =>
  adapter().getLodgingLocation(placeId);

export const upsertLodgingLocation = async (location: any): Promise<void> =>
  adapter().upsertLodgingLocation(location);

export const poolClient = (): Pool => adapter().poolClient();
export const getPool = (): Pool => adapter().poolClient();

// ---- Entitlement system facade exports ----
export const getUserRole = async (...args: Parameters<ReturnType<typeof adapter>['getUserRole']>) =>
  adapter().getUserRole(...args);
export const setUserRole = async (...args: Parameters<ReturnType<typeof adapter>['setUserRole']>) =>
  adapter().setUserRole(...args);
export const listTiers = async (...args: Parameters<ReturnType<typeof adapter>['listTiers']>) =>
  adapter().listTiers(...args);
export const getTierByKey = async (...args: Parameters<ReturnType<typeof adapter>['getTierByKey']>) =>
  adapter().getTierByKey(...args);
export const listFeatures = async (...args: Parameters<ReturnType<typeof adapter>['listFeatures']>) =>
  adapter().listFeatures(...args);
export const listTierLimits = async (...args: Parameters<ReturnType<typeof adapter>['listTierLimits']>) =>
  adapter().listTierLimits(...args);
export const upsertTierLimit = async (...args: Parameters<ReturnType<typeof adapter>['upsertTierLimit']>) =>
  adapter().upsertTierLimit(...args);
export const getTierLimitValue = async (...args: Parameters<ReturnType<typeof adapter>['getTierLimitValue']>) =>
  adapter().getTierLimitValue(...args);
export const listTierEntitlements = async (...args: Parameters<ReturnType<typeof adapter>['listTierEntitlements']>) =>
  adapter().listTierEntitlements(...args);
export const upsertTierEntitlement = async (...args: Parameters<ReturnType<typeof adapter>['upsertTierEntitlement']>) =>
  adapter().upsertTierEntitlement(...args);
export const getCurrentUserTier = async (...args: Parameters<ReturnType<typeof adapter>['getCurrentUserTier']>) =>
  adapter().getCurrentUserTier(...args);
export const setUserTier = async (...args: Parameters<ReturnType<typeof adapter>['setUserTier']>) =>
  adapter().setUserTier(...args);
export const ensureCurrentUserTier = async (...args: Parameters<ReturnType<typeof adapter>['ensureCurrentUserTier']>) =>
  adapter().ensureCurrentUserTier(...args);
export const upsertTier = async (...args: Parameters<ReturnType<typeof adapter>['upsertTier']>) =>
  adapter().upsertTier(...args);
export const upsertFeature = async (...args: Parameters<ReturnType<typeof adapter>['upsertFeature']>) =>
  adapter().upsertFeature(...args);
export const getFeatureFlag = async (...args: Parameters<ReturnType<typeof adapter>['getFeatureFlag']>) =>
  adapter().getFeatureFlag(...args);
export const listFeatureFlags = async (...args: Parameters<ReturnType<typeof adapter>['listFeatureFlags']>) =>
  adapter().listFeatureFlags(...args);
export const setFeatureFlag = async (...args: Parameters<ReturnType<typeof adapter>['setFeatureFlag']>) =>
  adapter().setFeatureFlag(...args);
export const getAiProviderConfig = async (...args: Parameters<ReturnType<typeof adapter>['getAiProviderConfig']>) =>
  adapter().getAiProviderConfig(...args);
export const listAiProviderConfigs = async (...args: Parameters<ReturnType<typeof adapter>['listAiProviderConfigs']>) =>
  adapter().listAiProviderConfigs(...args);
export const setAiProviderConfig = async (...args: Parameters<ReturnType<typeof adapter>['setAiProviderConfig']>) =>
  adapter().setAiProviderConfig(...args);
export const getAdminSetting = async (...args: Parameters<ReturnType<typeof adapter>['getAdminSetting']>) =>
  adapter().getAdminSetting(...args);
export const setAdminSetting = async (...args: Parameters<ReturnType<typeof adapter>['setAdminSetting']>) =>
  adapter().setAdminSetting(...args);
export const upsertAiAnalyticsMetric = async (...args: Parameters<ReturnType<typeof adapter>['upsertAiAnalyticsMetric']>) =>
  adapter().upsertAiAnalyticsMetric(...args);
export const listAiAnalyticsMetrics = async (...args: Parameters<ReturnType<typeof adapter>['listAiAnalyticsMetrics']>) =>
  adapter().listAiAnalyticsMetrics(...args);
export const createAiExperiment = async (...args: Parameters<ReturnType<typeof adapter>['createAiExperiment']>) =>
  adapter().createAiExperiment(...args);
export const listAiExperiments = async (...args: Parameters<ReturnType<typeof adapter>['listAiExperiments']>) =>
  adapter().listAiExperiments(...args);
export const getAiExperiment = async (...args: Parameters<ReturnType<typeof adapter>['getAiExperiment']>) =>
  adapter().getAiExperiment(...args);
export const updateAiExperimentStatus = async (...args: Parameters<ReturnType<typeof adapter>['updateAiExperimentStatus']>) =>
  adapter().updateAiExperimentStatus(...args);
export const getOrCreateAiExperimentAssignment = async (...args: Parameters<ReturnType<typeof adapter>['getOrCreateAiExperimentAssignment']>) =>
  adapter().getOrCreateAiExperimentAssignment(...args);
export const reassignAiExperimentVariantToControl = async (...args: Parameters<ReturnType<typeof adapter>['reassignAiExperimentVariantToControl']>) =>
  adapter().reassignAiExperimentVariantToControl(...args);
export const listAiExperimentAssignments = async (...args: Parameters<ReturnType<typeof adapter>['listAiExperimentAssignments']>) =>
  adapter().listAiExperimentAssignments(...args);
export const deleteCompletedAiExperimentAssignmentsOlderThan = async (...args: Parameters<ReturnType<typeof adapter>['deleteCompletedAiExperimentAssignmentsOlderThan']>) =>
  adapter().deleteCompletedAiExperimentAssignmentsOlderThan(...args);
export const upsertAiAbTestMetric = async (...args: Parameters<ReturnType<typeof adapter>['upsertAiAbTestMetric']>) =>
  adapter().upsertAiAbTestMetric(...args);
export const listAiAbTestMetrics = async (...args: Parameters<ReturnType<typeof adapter>['listAiAbTestMetrics']>) =>
  adapter().listAiAbTestMetrics(...args);
export const getAiProviderCertification = async (...args: Parameters<ReturnType<typeof adapter>['getAiProviderCertification']>) =>
  adapter().getAiProviderCertification(...args);
export const listAiProviderCertifications = async (...args: Parameters<ReturnType<typeof adapter>['listAiProviderCertifications']>) =>
  adapter().listAiProviderCertifications(...args);
export const setAiProviderCertification = async (...args: Parameters<ReturnType<typeof adapter>['setAiProviderCertification']>) =>
  adapter().setAiProviderCertification(...args);
export const deleteAiProviderCertification = async (...args: Parameters<ReturnType<typeof adapter>['deleteAiProviderCertification']>) =>
  adapter().deleteAiProviderCertification(...args);
export const upsertAiRecommendation = async (...args: Parameters<ReturnType<typeof adapter>['upsertAiRecommendation']>) =>
  adapter().upsertAiRecommendation(...args);
export const listAiRecommendations = async (...args: Parameters<ReturnType<typeof adapter>['listAiRecommendations']>) =>
  adapter().listAiRecommendations(...args);
export const updateAiRecommendationStatus = async (...args: Parameters<ReturnType<typeof adapter>['updateAiRecommendationStatus']>) =>
  adapter().updateAiRecommendationStatus(...args);
export const updateAiRecommendationOutcome = async (...args: Parameters<ReturnType<typeof adapter>['updateAiRecommendationOutcome']>) =>
  adapter().updateAiRecommendationOutcome(...args);
export const getUsageCounter = async (...args: Parameters<ReturnType<typeof adapter>['getUsageCounter']>) =>
  adapter().getUsageCounter(...args);
export const setUsageCounter = async (...args: Parameters<ReturnType<typeof adapter>['setUsageCounter']>) =>
  adapter().setUsageCounter(...args);
export const incrementUsageCounter = async (...args: Parameters<ReturnType<typeof adapter>['incrementUsageCounter']>) =>
  adapter().incrementUsageCounter(...args);
export const appendUsageEvent = async (...args: Parameters<ReturnType<typeof adapter>['appendUsageEvent']>) =>
  adapter().appendUsageEvent(...args);
export const getApiCostCounter = async (...args: Parameters<ReturnType<typeof adapter>['getApiCostCounter']>) =>
  adapter().getApiCostCounter(...args);
export const incrementApiCostCounter = async (...args: Parameters<ReturnType<typeof adapter>['incrementApiCostCounter']>) =>
  adapter().incrementApiCostCounter(...args);
export const getApiUsageCount = async (...args: Parameters<ReturnType<typeof adapter>['getApiUsageCount']>) =>
  adapter().getApiUsageCount(...args);
export const atomicIncrementApiUsageIfUnderLimit = async (params: {
  provider: string;
  caller: string;
  scope: 'overall' | 'caller';
  windowKey: string;
  limit: number;
  units?: number;
}) => adapter().atomicIncrementApiUsageIfUnderLimit(params);

export const reserveCapacity = async (...args: Parameters<ReturnType<typeof adapter>['reserveCapacity']>) =>
  adapter().reserveCapacity(...args);
export const commitCapacity = async (...args: Parameters<ReturnType<typeof adapter>['commitCapacity']>) =>
  adapter().commitCapacity(...args);
export const releaseCapacity = async (...args: Parameters<ReturnType<typeof adapter>['releaseCapacity']>) =>
  adapter().releaseCapacity(...args);

export const listApiUsageCounters = async (...args: Parameters<ReturnType<typeof adapter>['listApiUsageCounters']>) =>
  adapter().listApiUsageCounters(...args);
export const resetApiUsageCounters = async (...args: Parameters<ReturnType<typeof adapter>['resetApiUsageCounters']>) =>
  adapter().resetApiUsageCounters(...args);
export const listApiCostCounters = async (...args: Parameters<ReturnType<typeof adapter>['listApiCostCounters']>) =>
  adapter().listApiCostCounters(...args);
export const resetApiCostCounters = async (...args: Parameters<ReturnType<typeof adapter>['resetApiCostCounters']>) =>
  adapter().resetApiCostCounters(...args);
export const recordItineraryGenerationMetrics = async (...args: Parameters<ReturnType<typeof adapter>['recordItineraryGenerationMetrics']>) =>
  adapter().recordItineraryGenerationMetrics(...args);
export const getItineraryGenerationMetrics = async (
  ...args: Parameters<ReturnType<typeof adapter>['getItineraryGenerationMetrics']>
): Promise<any> => adapter().getItineraryGenerationMetrics(...args);
export const recordItineraryComparison = async (
  ...args: Parameters<ReturnType<typeof adapter>['recordItineraryComparison']>
) => adapter().recordItineraryComparison(...args);
export const atomicIncrementIfUnderLimit = async (...args: Parameters<ReturnType<typeof adapter>['atomicIncrementIfUnderLimit']>) =>
  adapter().atomicIncrementIfUnderLimit(...args);
export const getGenerationIdempotency = async (
  ...args: Parameters<ReturnType<typeof adapter>['getGenerationIdempotency']>
) => adapter().getGenerationIdempotency(...args);
export const reserveGenerationIdempotency = async (
  ...args: Parameters<ReturnType<typeof adapter>['reserveGenerationIdempotency']>
) => adapter().reserveGenerationIdempotency(...args);
export const completeGenerationIdempotency = async (
  ...args: Parameters<ReturnType<typeof adapter>['completeGenerationIdempotency']>
) => adapter().completeGenerationIdempotency(...args);
export const failGenerationIdempotency = async (
  ...args: Parameters<ReturnType<typeof adapter>['failGenerationIdempotency']>
) => adapter().failGenerationIdempotency(...args);
export const countReservedOrCompletedUsage = async (
  ...args: Parameters<ReturnType<typeof adapter>['countReservedOrCompletedUsage']>
) => adapter().countReservedOrCompletedUsage(...args);
export const writeAuditLog = async (...args: Parameters<ReturnType<typeof adapter>['writeAuditLog']>) =>
  adapter().writeAuditLog(...args);
export const listAuditLog = async (...args: Parameters<ReturnType<typeof adapter>['listAuditLog']>) =>
  adapter().listAuditLog(...args);
export const deleteAuditLog = async (...args: Parameters<ReturnType<typeof adapter>['deleteAuditLog']>) =>
  adapter().deleteAuditLog(...args);
export const setPasswordSetupRequired = async (...args: Parameters<ReturnType<typeof adapter>['setPasswordSetupRequired']>) =>
  adapter().setPasswordSetupRequired(...args);
export const countActiveTripsForUser = async (...args: Parameters<ReturnType<typeof adapter>['countActiveTripsForUser']>) =>
  adapter().countActiveTripsForUser(...args);
export const countGroupMembers = async (...args: Parameters<ReturnType<typeof adapter>['countGroupMembers']>) =>
  adapter().countGroupMembers(...args);
export const adminSearchUsers = async (...args: Parameters<ReturnType<typeof adapter>['adminSearchUsers']>) =>
  adapter().adminSearchUsers(...args);
export const adminGetUser = async (...args: Parameters<ReturnType<typeof adapter>['adminGetUser']>) =>
  adapter().adminGetUser(...args);
export const adminGetUserData = async (...args: Parameters<ReturnType<typeof adapter>['adminGetUserData']>) =>
  adapter().adminGetUserData(...args);

export const listTripMessages = async (...args: Parameters<ReturnType<typeof adapter>['listTripMessages']>) =>
  adapter().listTripMessages(...args);
export const listTripMessagesPage = async (...args: Parameters<ReturnType<typeof adapter>['listTripMessagesPage']>) =>
  adapter().listTripMessagesPage(...args);
export const addTripMessage = async (...args: Parameters<ReturnType<typeof adapter>['addTripMessage']>) =>
  adapter().addTripMessage(...args);
export const markMessagesRead = async (...args: Parameters<ReturnType<typeof adapter>['markMessagesRead']>) =>
  adapter().markMessagesRead(...args);
export const countUnreadMessages = async (...args: Parameters<ReturnType<typeof adapter>['countUnreadMessages']>) =>
  adapter().countUnreadMessages(...args);
export const listUserAuthoredItems = async (...args: Parameters<ReturnType<typeof adapter>['listUserAuthoredItems']>) =>
  adapter().listUserAuthoredItems(...args);

// ---- Stripe Billing facade exports ----
export const getBillingCustomerByUserId = async (...args: Parameters<ReturnType<typeof adapter>['getBillingCustomerByUserId']>) =>
  adapter().getBillingCustomerByUserId(...args);
export const getBillingCustomerByStripeId = async (...args: Parameters<ReturnType<typeof adapter>['getBillingCustomerByStripeId']>) =>
  adapter().getBillingCustomerByStripeId(...args);
export const upsertBillingCustomer = async (...args: Parameters<ReturnType<typeof adapter>['upsertBillingCustomer']>) =>
  adapter().upsertBillingCustomer(...args);
export const getBillingTrialUsageByEmail = async (...args: Parameters<ReturnType<typeof adapter>['getBillingTrialUsageByEmail']>) =>
  adapter().getBillingTrialUsageByEmail(...args);
export const markBillingTrialUsed = async (...args: Parameters<ReturnType<typeof adapter>['markBillingTrialUsed']>) =>
  adapter().markBillingTrialUsed(...args);
export const claimBillingNotification = async (...args: Parameters<ReturnType<typeof adapter>['claimBillingNotification']>) =>
  adapter().claimBillingNotification(...args);
export const markBillingNotificationEmailSent = async (...args: Parameters<ReturnType<typeof adapter>['markBillingNotificationEmailSent']>) =>
  adapter().markBillingNotificationEmailSent(...args);
export const listBillingNotificationsForUser = async (...args: Parameters<ReturnType<typeof adapter>['listBillingNotificationsForUser']>) =>
  adapter().listBillingNotificationsForUser(...args);
export const getBillingSubscriptionByStripeId = async (...args: Parameters<ReturnType<typeof adapter>['getBillingSubscriptionByStripeId']>) =>
  adapter().getBillingSubscriptionByStripeId(...args);
export const listActiveBillingSubscriptionsForUser = async (...args: Parameters<ReturnType<typeof adapter>['listActiveBillingSubscriptionsForUser']>) =>
  adapter().listActiveBillingSubscriptionsForUser(...args);
export const claimBillingCheckout = async (...args: Parameters<ReturnType<typeof adapter>['claimBillingCheckout']>) =>
  adapter().claimBillingCheckout(...args);
export const completeBillingCheckoutClaim = async (...args: Parameters<ReturnType<typeof adapter>['completeBillingCheckoutClaim']>) =>
  adapter().completeBillingCheckoutClaim(...args);
export const releaseBillingCheckoutClaim = async (...args: Parameters<ReturnType<typeof adapter>['releaseBillingCheckoutClaim']>) =>
  adapter().releaseBillingCheckoutClaim(...args);
export const clearBillingCheckoutClaim = async (...args: Parameters<ReturnType<typeof adapter>['clearBillingCheckoutClaim']>) =>
  adapter().clearBillingCheckoutClaim(...args);
export const upsertBillingSubscription = async (...args: Parameters<ReturnType<typeof adapter>['upsertBillingSubscription']>) =>
  adapter().upsertBillingSubscription(...args);
export const revokeBillingSubscriptionAccess = async (...args: Parameters<ReturnType<typeof adapter>['revokeBillingSubscriptionAccess']>) =>
  adapter().revokeBillingSubscriptionAccess(...args);
export const restoreBillingSubscriptionAccess = async (...args: Parameters<ReturnType<typeof adapter>['restoreBillingSubscriptionAccess']>) =>
  adapter().restoreBillingSubscriptionAccess(...args);
export const setPastDueSince = async (...args: Parameters<ReturnType<typeof adapter>['setPastDueSince']>) =>
  adapter().setPastDueSince(...args);
export const clearPastDueSince = async (...args: Parameters<ReturnType<typeof adapter>['clearPastDueSince']>) =>
  adapter().clearPastDueSince(...args);
export const listStaleSubscriptionsForReconciliation = async (...args: Parameters<ReturnType<typeof adapter>['listStaleSubscriptionsForReconciliation']>) =>
  adapter().listStaleSubscriptionsForReconciliation(...args);
export const listPastDueBillingSubscriptions = async (...args: Parameters<ReturnType<typeof adapter>['listPastDueBillingSubscriptions']>) =>
  adapter().listPastDueBillingSubscriptions(...args);
export const claimStripeWebhookEvent = async (...args: Parameters<ReturnType<typeof adapter>['claimStripeWebhookEvent']>) =>
  adapter().claimStripeWebhookEvent(...args);
export const markStripeWebhookEventProcessed = async (...args: Parameters<ReturnType<typeof adapter>['markStripeWebhookEventProcessed']>) =>
  adapter().markStripeWebhookEventProcessed(...args);
export const markStripeWebhookEventFailed = async (...args: Parameters<ReturnType<typeof adapter>['markStripeWebhookEventFailed']>) =>
  adapter().markStripeWebhookEventFailed(...args);
export const getStripeWebhookEvent = async (...args: Parameters<ReturnType<typeof adapter>['getStripeWebhookEvent']>) =>
  adapter().getStripeWebhookEvent(...args);

// ---- Billing plan config ----
export const listBillingPlanConfigs = async (...args: Parameters<ReturnType<typeof adapter>['listBillingPlanConfigs']>) =>
  adapter().listBillingPlanConfigs(...args);
export const getBillingPlanConfig = async (...args: Parameters<ReturnType<typeof adapter>['getBillingPlanConfig']>) =>
  adapter().getBillingPlanConfig(...args);
export const upsertBillingPlanConfig = async (...args: Parameters<ReturnType<typeof adapter>['upsertBillingPlanConfig']>) =>
  adapter().upsertBillingPlanConfig(...args);

// ---- Billing price history ----
export const listBillingPriceHistory = async (...args: Parameters<ReturnType<typeof adapter>['listBillingPriceHistory']>) =>
  adapter().listBillingPriceHistory(...args);
export const insertBillingPriceHistory = async (...args: Parameters<ReturnType<typeof adapter>['insertBillingPriceHistory']>) =>
  adapter().insertBillingPriceHistory(...args);
export const deactivateOldPricesForPlan = async (...args: Parameters<ReturnType<typeof adapter>['deactivateOldPricesForPlan']>) =>
  adapter().deactivateOldPricesForPlan(...args);

// Analytics Phase 3: provider cost ledger, invoice reconciliation, job leases.
export const insertProviderCostLedgerEntry = async (...args: Parameters<ReturnType<typeof adapter>['insertProviderCostLedgerEntry']>) =>
  adapter().insertProviderCostLedgerEntry(...args);
export const listProviderCostLedgerEntries = async (...args: Parameters<ReturnType<typeof adapter>['listProviderCostLedgerEntries']>) =>
  adapter().listProviderCostLedgerEntries(...args);
export const delinkProviderCostLedgerUser = async (...args: Parameters<ReturnType<typeof adapter>['delinkProviderCostLedgerUser']>) =>
  adapter().delinkProviderCostLedgerUser(...args);
export const delinkProviderCostLedgerBefore = async (...args: Parameters<ReturnType<typeof adapter>['delinkProviderCostLedgerBefore']>) =>
  adapter().delinkProviderCostLedgerBefore(...args);
export const upsertProviderInvoiceRecord = async (...args: Parameters<ReturnType<typeof adapter>['upsertProviderInvoiceRecord']>) =>
  adapter().upsertProviderInvoiceRecord(...args);
export const listProviderInvoiceRecords = async (...args: Parameters<ReturnType<typeof adapter>['listProviderInvoiceRecords']>) =>
  adapter().listProviderInvoiceRecords(...args);
export const tryAcquireJobLease = async (...args: Parameters<ReturnType<typeof adapter>['tryAcquireJobLease']>) =>
  adapter().tryAcquireJobLease(...args);
export const releaseJobLease = async (...args: Parameters<ReturnType<typeof adapter>['releaseJobLease']>) =>
  adapter().releaseJobLease(...args);
export const setJobLeaseCursor = async (...args: Parameters<ReturnType<typeof adapter>['setJobLeaseCursor']>) =>
  adapter().setJobLeaseCursor(...args);
export const getJobLease = async (...args: Parameters<ReturnType<typeof adapter>['getJobLease']>) =>
  adapter().getJobLease(...args);

// Analytics Phase 4: privacy rights and retention.
export const listPrivacyChoiceEvents = async (...args: Parameters<ReturnType<typeof adapter>['listPrivacyChoiceEvents']>) =>
  adapter().listPrivacyChoiceEvents(...args);
export const archivePrivacyChoiceEvidence = async (...args: Parameters<ReturnType<typeof adapter>['archivePrivacyChoiceEvidence']>) =>
  adapter().archivePrivacyChoiceEvidence(...args);
export const purgeConsentEvidenceArchivedBefore = async (...args: Parameters<ReturnType<typeof adapter>['purgeConsentEvidenceArchivedBefore']>) =>
  adapter().purgeConsentEvidenceArchivedBefore(...args);
export const rotateDiagnosticPseudonym = async (...args: Parameters<ReturnType<typeof adapter>['rotateDiagnosticPseudonym']>) =>
  adapter().rotateDiagnosticPseudonym(...args);
export const delinkItineraryGenerationMetricsForUser = async (...args: Parameters<ReturnType<typeof adapter>['delinkItineraryGenerationMetricsForUser']>) =>
  adapter().delinkItineraryGenerationMetricsForUser(...args);
export const delinkItineraryGenerationMetricsBefore = async (...args: Parameters<ReturnType<typeof adapter>['delinkItineraryGenerationMetricsBefore']>) =>
  adapter().delinkItineraryGenerationMetricsBefore(...args);
export const listItineraryGenerationMetricsForUser = async (...args: Parameters<ReturnType<typeof adapter>['listItineraryGenerationMetricsForUser']>) =>
  adapter().listItineraryGenerationMetricsForUser(...args);
export const listProviderCostLedgerEntriesForUser = async (...args: Parameters<ReturnType<typeof adapter>['listProviderCostLedgerEntriesForUser']>) =>
  adapter().listProviderCostLedgerEntriesForUser(...args);
export const getUserAgeVerificationRecord = async (...args: Parameters<ReturnType<typeof adapter>['getUserAgeVerificationRecord']>) =>
  adapter().getUserAgeVerificationRecord(...args);
export const upsertErasureTombstone = async (...args: Parameters<ReturnType<typeof adapter>['upsertErasureTombstone']>) =>
  adapter().upsertErasureTombstone(...args);
export const getErasureTombstone = async (...args: Parameters<ReturnType<typeof adapter>['getErasureTombstone']>) =>
  adapter().getErasureTombstone(...args);
export const saveErasureJob = async (...args: Parameters<ReturnType<typeof adapter>['saveErasureJob']>) =>
  adapter().saveErasureJob(...args);
export const getErasureJob = async (...args: Parameters<ReturnType<typeof adapter>['getErasureJob']>) =>
  adapter().getErasureJob(...args);
export const listErasureJobs = async (...args: Parameters<ReturnType<typeof adapter>['listErasureJobs']>) =>
  adapter().listErasureJobs(...args);
export const savePrivacyRightsRequest = async (...args: Parameters<ReturnType<typeof adapter>['savePrivacyRightsRequest']>) =>
  adapter().savePrivacyRightsRequest(...args);
export const getPrivacyRightsRequest = async (...args: Parameters<ReturnType<typeof adapter>['getPrivacyRightsRequest']>) =>
  adapter().getPrivacyRightsRequest(...args);
export const listPrivacyRightsRequests = async (...args: Parameters<ReturnType<typeof adapter>['listPrivacyRightsRequests']>) =>
  adapter().listPrivacyRightsRequests(...args);

// Analytics Phase 2: product analytics store.
export const getOrCreateAnalyticsSubject = async (...args: Parameters<ReturnType<typeof adapter>['getOrCreateAnalyticsSubject']>) =>
  adapter().getOrCreateAnalyticsSubject(...args);
export const listAnalyticsSubjectsForUser = async (...args: Parameters<ReturnType<typeof adapter>['listAnalyticsSubjectsForUser']>) =>
  adapter().listAnalyticsSubjectsForUser(...args);
export const deleteAnalyticsSubjectsForUser = async (...args: Parameters<ReturnType<typeof adapter>['deleteAnalyticsSubjectsForUser']>) =>
  adapter().deleteAnalyticsSubjectsForUser(...args);
export const insertAnalyticsEvents = async (...args: Parameters<ReturnType<typeof adapter>['insertAnalyticsEvents']>) =>
  adapter().insertAnalyticsEvents(...args);
export const listAnalyticsEventsForSubjects = async (...args: Parameters<ReturnType<typeof adapter>['listAnalyticsEventsForSubjects']>) =>
  adapter().listAnalyticsEventsForSubjects(...args);
export const deleteAnalyticsEventsForSubjects = async (...args: Parameters<ReturnType<typeof adapter>['deleteAnalyticsEventsForSubjects']>) =>
  adapter().deleteAnalyticsEventsForSubjects(...args);
export const deleteExpiredAnalyticsEvents = async (...args: Parameters<ReturnType<typeof adapter>['deleteExpiredAnalyticsEvents']>) =>
  adapter().deleteExpiredAnalyticsEvents(...args);
export const completeEndedItineraryItems = async (...args: Parameters<ReturnType<typeof adapter>['completeEndedItineraryItems']>) =>
  adapter().completeEndedItineraryItems(...args);
export const listAnalyticsEventsBetween = async (...args: Parameters<ReturnType<typeof adapter>['listAnalyticsEventsBetween']>) =>
  adapter().listAnalyticsEventsBetween(...args);
export const getAnalyticsSubjectTimezone = async (...args: Parameters<ReturnType<typeof adapter>['getAnalyticsSubjectTimezone']>) =>
  adapter().getAnalyticsSubjectTimezone(...args);
export const setAnalyticsSubjectTimezone = async (...args: Parameters<ReturnType<typeof adapter>['setAnalyticsSubjectTimezone']>) =>
  adapter().setAnalyticsSubjectTimezone(...args);
export const getTripTimezone = async (...args: Parameters<ReturnType<typeof adapter>['getTripTimezone']>) =>
  adapter().getTripTimezone(...args);
export const setTripTimezone = async (...args: Parameters<ReturnType<typeof adapter>['setTripTimezone']>) =>
  adapter().setTripTimezone(...args);

export const createCatalogActivity = async (...args: Parameters<ReturnType<typeof adapter>['createCatalogActivity']>) => adapter().createCatalogActivity(...args);
export const getActivitySharing = async (...args: Parameters<ReturnType<typeof adapter>['getActivitySharing']>) => adapter().getActivitySharing(...args);
export const setActivitySharing = async (...args: Parameters<ReturnType<typeof adapter>['setActivitySharing']>) => adapter().setActivitySharing(...args);
export const listSimilarTrips = async (...args: Parameters<ReturnType<typeof adapter>['listSimilarTrips']>) => adapter().listSimilarTrips(...args);
export const copyPublicActivity = async (...args: Parameters<ReturnType<typeof adapter>['copyPublicActivity']>) => adapter().copyPublicActivity(...args);
export const undoCatalogActivity = async (...args: Parameters<ReturnType<typeof adapter>['undoCatalogActivity']>) => adapter().undoCatalogActivity(...args);
/** Itinerary draft store of the active adapter (agents/store). */
export const itineraryDraftStore = (): import('./agents/store/draftStoreTypes').DraftStore => adapter().itineraryDraftStore;
export const agentAuthStore = (): import('./agents/store/agentAuthStoreTypes').AgentAuthStore => adapter().agentAuthStore;

export const getPlanningRevision = async (...args: Parameters<ReturnType<typeof adapter>['getPlanningRevision']>) => adapter().getPlanningRevision(...args);

export const mutateGeocodingState = (...args: Parameters<ReturnType<typeof adapter>['mutateGeocodingState']>) => adapter().mutateGeocodingState(...args);

export const reserveApiSpendBatch = async (...args: Parameters<ReturnType<typeof adapter>['reserveApiSpendBatch']>) => adapter().reserveApiSpendBatch(...args);
export const settleApiSpendReservation = async (...args: Parameters<ReturnType<typeof adapter>['settleApiSpendReservation']>) => adapter().settleApiSpendReservation(...args);

export const claimApiSpendReservation = async (...args: Parameters<ReturnType<typeof adapter>['claimApiSpendReservation']>) => adapter().claimApiSpendReservation(...args);

export const listLegacyBlogMapArtifacts = async (...args: Parameters<ReturnType<typeof adapter>['listLegacyBlogMapArtifacts']>) => adapter().listLegacyBlogMapArtifacts(...args);
export const deleteLegacyBlogMapArtifact = async (...args: Parameters<ReturnType<typeof adapter>['deleteLegacyBlogMapArtifact']>) => adapter().deleteLegacyBlogMapArtifact(...args);

export type { GetYourGuideTourRecord } from './db.postgres';
export const upsertGetYourGuideTour = async (...args: Parameters<ReturnType<typeof adapter>['upsertGetYourGuideTour']>) =>
  adapter().upsertGetYourGuideTour(...args);
export const listGetYourGuideTours = async () => adapter().listGetYourGuideTours();
export const deleteGetYourGuideTour = async (...args: Parameters<ReturnType<typeof adapter>['deleteGetYourGuideTour']>) =>
  adapter().deleteGetYourGuideTour(...args);
export type { TripTemplateRecord } from './db.postgres';
export const upsertTripTemplate = async (...args: Parameters<ReturnType<typeof adapter>['upsertTripTemplate']>) =>
  adapter().upsertTripTemplate(...args);
export type { TripTemplateImportKind, TripTemplateImportRecord } from './db.postgres';
export const listTripTemplateImports = async (...args: Parameters<ReturnType<typeof adapter>['listTripTemplateImports']>) =>
  adapter().listTripTemplateImports(...args);
export const upsertTripTemplateImport = async (...args: Parameters<ReturnType<typeof adapter>['upsertTripTemplateImport']>) =>
  adapter().upsertTripTemplateImport(...args);
export const deleteTripTemplateImport = async (...args: Parameters<ReturnType<typeof adapter>['deleteTripTemplateImport']>) =>
  adapter().deleteTripTemplateImport(...args);
export const listTripTemplates = async (...args: Parameters<ReturnType<typeof adapter>['listTripTemplates']>) =>
  adapter().listTripTemplates(...args);
export type { EstimatedItem, EstimatedItemType } from './db.postgres';
export const addTripEstimatedItems = async (...args: Parameters<ReturnType<typeof adapter>['addTripEstimatedItems']>) =>
  adapter().addTripEstimatedItems(...args);
export const listTripEstimatedItems = async (...args: Parameters<ReturnType<typeof adapter>['listTripEstimatedItems']>) =>
  adapter().listTripEstimatedItems(...args);
export const removeTripEstimatedItem = async (...args: Parameters<ReturnType<typeof adapter>['removeTripEstimatedItem']>) =>
  adapter().removeTripEstimatedItem(...args);
export const clearTripEstimatedItems = async (...args: Parameters<ReturnType<typeof adapter>['clearTripEstimatedItems']>) =>
  adapter().clearTripEstimatedItems(...args);
export const dismissActivitySuggestion = async (...args: Parameters<ReturnType<typeof adapter>['dismissActivitySuggestion']>) =>
  adapter().dismissActivitySuggestion(...args);
export const listDismissedActivitySuggestions = async (...args: Parameters<ReturnType<typeof adapter>['listDismissedActivitySuggestions']>) =>
  adapter().listDismissedActivitySuggestions(...args);
export const restoreDismissedActivitySuggestions = async (...args: Parameters<ReturnType<typeof adapter>['restoreDismissedActivitySuggestions']>) =>
  adapter().restoreDismissedActivitySuggestions(...args);

export const getTripReviewSchedule = async (...args: Parameters<ReturnType<typeof adapter>['getTripReviewSchedule']>) => adapter().getTripReviewSchedule(...args);

export const saveTripReviewSchedule = async (...args: Parameters<ReturnType<typeof adapter>['saveTripReviewSchedule']>) => adapter().saveTripReviewSchedule(...args);

export const dueTripReviewSchedules = async (...args: Parameters<ReturnType<typeof adapter>['dueTripReviewSchedules']>) => adapter().dueTripReviewSchedules(...args);

export const claimTripReviewSchedule = async (...args: Parameters<ReturnType<typeof adapter>['claimTripReviewSchedule']>) => adapter().claimTripReviewSchedule(...args);

export const finishTripReviewSchedule = async (...args: Parameters<ReturnType<typeof adapter>['finishTripReviewSchedule']>) => adapter().finishTripReviewSchedule(...args);

export const listTripReviewSchedulesForUser = async (...args: Parameters<ReturnType<typeof adapter>['listTripReviewSchedulesForUser']>) => adapter().listTripReviewSchedulesForUser(...args);

export const migrateBlogSummaries = async (dryRun: boolean) => adapter().migrateBlogSummaries(dryRun);
