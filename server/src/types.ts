export type ItineraryStatus = 'Proposed' | 'Needs Booking' | 'Booked' | 'Cancelled' | 'Completed';
export type ActivityType =
  | 'Class'
  | 'Concert/Show'
  | 'Day Trip'
  | 'Event'
  | 'Food & Drink'
  | 'Fun & Games'
  | 'Hike'
  | 'Nightlife'
  | 'Other'
  | 'Open Access'
  | 'Outdoor Activity'
  | 'Reservation'
  | 'Shopping'
  | 'Sights & Landmarks'
  | 'Spa/Wellness'
  | 'Ticketed Attraction'
  | 'Tour';

export type UserRole = 'user' | 'admin';
export type TierKey = 'free' | 'premium' | 'pro' | string;

export interface User {
  id: string;
  email: string;
  username?: string;
  provider: 'google' | 'apple' | 'email' | 'family';
  google_id?: string;
  apple_id?: string;
  picture?: string;
  firstName?: string;
  lastName?: string;
  emailVerified?: boolean;
  emailVerifiedAt?: string | null;
  role: UserRole;
  is_internal_canary?: boolean;
}

export interface Tier {
  id: string;
  key: TierKey;
  displayName: string;
  rank: number;
  isActive: boolean;
  createdAt: string;
}

export interface Feature {
  id: string;
  key: string;
  description: string;
  defaultEnabled: boolean;
  createdAt: string;
}

export interface TierEntitlement {
  id: string;
  tierId: string;
  featureId: string;
  isAllowed: boolean;
  createdAt: string;
}

export interface TierLimit {
  id: string;
  tierId: string;
  limitKey: string;
  limitValue: number;
  createdAt: string;
}

export interface UserTier {
  id: string;
  userId: string;
  tierId: string;
  source: 'system' | 'billing' | 'admin_override' | 'admin' | string;
  reason?: string | null;
  assignedBy?: string | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
  createdAt: string;
}

export interface FeatureFlag {
  id: string;
  key: string;
  enabled: boolean;
  scope: 'global';
  updatedBy?: string | null;
  updatedAt: string;
  createdAt: string;
}

export interface AiProviderConfig {
  featureKey: string;
  provider: string;
  model: string;
  enabled: boolean;
  updatedBy?: string | null;
  updatedAt: string;
}

export interface AdminSetting {
  key: string;
  value: string;
  updatedBy?: string | null;
  updatedAt: string;
}

export type AiAnalyticsMetricTable =
  | 'ai_daily_metrics'
  | 'ai_provider_metrics'
  | 'ai_prompt_metrics'
  | 'ai_parser_metrics'
  | 'ai_field_metrics'
  | 'ai_cost_metrics';

export type AiAnalyticsPeriodType = 'day' | 'week' | 'month' | 'quarter';

export interface AiAnalyticsMetric {
  table: AiAnalyticsMetricTable;
  periodStart: string;
  periodType: AiAnalyticsPeriodType;
  dimensions: Record<string, string>;
  metricKey: string;
  metricValue: number;
  updatedAt: string;
}

export type AiExperimentKind = 'shadow_compare' | 'traffic_split';
export type AiExperimentStatus = 'draft' | 'running' | 'paused' | 'completed';

export interface AiExperimentVariant {
  variantId: string;
  provider?: string;
  model?: string;
  promptVersion?: string;
  parserVersion?: string;
  trafficPercent: number;
}

export interface AiExperiment {
  experimentId: string;
  featureKey: string;
  experimentKind: AiExperimentKind;
  name: string;
  status: AiExperimentStatus;
  variants: AiExperimentVariant[];
  controlVariantId?: string | null;
  minSampleSize: number;
  maxDurationDays: number;
  startedAt?: string | null;
  endsAt?: string | null;
  winningVariantId?: string | null;
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AiExperimentAssignment {
  assignmentKey: string;
  experimentId: string;
  variantId: string;
  originalVariantId?: string | null;
  assignedAt: string;
  reassignedAt?: string | null;
}

export interface AiAbTestMetric {
  experimentId: string;
  variantId: string;
  day: string;
  requestCount: number;
  successRate: number;
  avgQualityScore: number;
  avgCostUsd: number;
  avgLatencyMs: number;
  groundTruthAgreement?: number | null;
  groundTruthSignal?: string | null;
  updatedAt: string;
}

export interface AiProviderCertification {
  providerId: string;
  certifiedAt: string;
  certifiedBy?: string | null;
  contractSuiteVersion: string;
  notes?: string | null;
}

export type AiRecommendationStatus = 'proposed' | 'applied' | 'dismissed' | 'expired';

export interface AiRecommendation {
  recommendationId: string;
  recommendationType: string;
  featureKey: string;
  subjectCurrent: Record<string, unknown>;
  subjectProposed: Record<string, unknown>;
  rationale: string;
  qualityDeltaEstimate: number;
  costDeltaEstimateUsdMonthly: number;
  confidence: 'low' | 'medium' | 'high' | string;
  supportingEvidenceRef?: string | null;
  supportingEvidenceQuery?: Record<string, unknown> | null;
  engineVersion: string;
  status: AiRecommendationStatus;
  createdAt: string;
  respondedBy?: string | null;
  respondedAt?: string | null;
  outcomeMeasuredAt?: string | null;
  outcomeQualityDelta?: number | null;
  outcomeCostDeltaUsdMonthly?: number | null;
}

export interface UsageCounter {
  id: string;
  userId: string;
  metricKey: string;
  windowKey: string;
  count: number;
  updatedAt: string;
}

export interface GenerationIdempotencyRecord {
  key: string;
  userId: string;
  tripId: string;
  usageKey?: string | null;
  windowKey?: string | null;
  status: 'pending' | 'completed' | 'failed';
  resultRef?: string | null;
  responseBody?: Record<string, unknown> | null;
  errorMessage?: string | null;
  createdAt: string;
  expiresAt: string;
}

export type AuditAction =
  | 'LEGACY_MAP_RETIREMENT_REQUESTED'
  | 'LEGACY_MAP_ARTIFACT_RETIRED'
  | 'ADMIN_BOOTSTRAP_GRANTED'
  | 'USER_ROLE_GRANTED'
  | 'USER_ROLE_REVOKED'
  | 'USER_TIER_CHANGED'
  | 'TIER_LIMIT_UPDATED'
  | 'TIER_ENTITLEMENT_UPDATED'
  | 'FEATURE_FLAG_UPDATED'
  | 'FEATURE_COHORT_UPDATED'
  | 'AI_PROVIDER_CONFIG_UPDATED'
  | 'AI_PROVIDER_CERTIFIED'
  | 'AI_PROVIDER_CERTIFICATION_REVOKED'
  | 'AI_EXPERIMENT_CREATED'
  | 'AI_EXPERIMENT_STATUS_CHANGED'
  | 'AI_EXPERIMENT_PROMOTED'
  | 'AI_RECOMMENDATION_APPLIED'
  | 'AI_RECOMMENDATION_DISMISSED'
  | 'ADMIN_SETTING_UPDATED'
  | 'PACKING_DEFAULTS_UPDATED'
  | 'PACKING_PRESET_UPLOADED'
  | 'PACKING_PRESET_REMOVED'
  | 'API_LIMITS_UPDATED'
  | 'API_CACHING_CONFIG_UPDATED'
  | 'COST_ESTIMATOR_CONFIG_UPDATED'
  | 'BILLING_CONFIG_UPDATED'
  | 'BILLING_PRICE_PUBLISHED'
  | 'BILLING_RECONCILIATION_RUN'
  | 'PROVIDER_INVOICE_RECORDED'
  | 'PRIVACY_RIGHTS_REQUEST_CREATED'
  | 'PRIVACY_RIGHTS_REQUEST_UPDATED'
  | 'PRIVACY_ERASURE_REQUESTED'
  | 'ANALYTICS_REPORT_EXPORTED'
  | 'RETENTION_TICK_RUN'
  | 'ITINERARY_CACHE_PREPOPULATE_RUN'
  | 'DEPLOY_CUTOVER'
  | 'DEPLOY_DIRECT_PROD'
  | 'DEPLOY_ROLLBACK'
  | 'DEPLOY_TEARDOWN'
  | 'BLOG_COMMENT_HIDDEN'
  | 'BLOG_COMMENT_UNHIDDEN'
  | 'TRIP_TEMPLATES_IMPORTED'
  | 'TRIP_TEMPLATE_IMPORT_REMOVED'
  | 'ITINERARY_DRAFT_APPLIED'
  | 'ITINERARY_DRAFT_APPLICATION_UNDONE'
  | 'ITINERARY_DRAFT_SHARED'
  | 'ITINERARY_DRAFT_DISCARDED'
  | 'AGENT_GRANT_CREATED'
  | 'AGENT_GRANT_CHANGED'
  | 'AGENT_GRANT_REVOKED'
  | 'AGENT_REFRESH_REUSE_DETECTED'
  | 'AGENT_TRIP_CREATED'
  | 'AGENT_DRAFT_WRITTEN'
  | 'AGENT_DRAFT_APPLIED'
  | 'AGENT_DIRECT_APPLY_CHANGED'
  | 'AGENT_SHARE_REQUESTED'
  | 'AGENT_SHARE_DECIDED'
  | 'MARKETING_SIGNUP_DELETED'
  | 'CONTENT_REPORT_RESOLVED'
  | 'BLOG_ASSET_HIDDEN'
  | 'BLOG_ASSET_UNHIDDEN'
  | 'STORY_HIDDEN'
  | 'STORY_UNHIDDEN'
  | 'BLOG_ITEM_REMOVED_BY_ADMIN'
  | 'USER_POSTING_SUSPENDED'
  | 'USER_POSTING_RESTORED';

/** What a person can report (docs/social-feed-and-stories-plan.md, step 1). */
export type ContentReportTargetKind = 'comment' | 'item' | 'asset' | 'story' | 'user';
export type ContentReportReason = 'spam' | 'harassment' | 'inappropriate' | 'private_info' | 'other';
export type ContentReportState = 'open' | 'actioned' | 'dismissed';

export interface ContentReport {
  id: string;
  targetKind: ContentReportTargetKind;
  targetId: string;
  tripId: string | null;
  /** The person whose content (or account) was reported. */
  targetUserId: string | null;
  reporterUserId: string;
  reason: ContentReportReason;
  detail: string | null;
  state: ContentReportState;
  createdAt: string;
  resolvedAt: string | null;
  resolvedByUserId: string | null;
  resolution: string | null;
}

export interface UserBlock {
  blockerUserId: string;
  blockedUserId: string;
  createdAt: string;
}

/** A blog follow (docs/social-feed-and-stories-plan.md, step 3). Never gives access to a trip. */
export interface BlogFollow {
  followerUserId: string;
  followedUserId: string;
  createdAt: string;
  /** The follower asked to be told about this person's new public posts. */
  postAlerts: boolean;
}

/**
 * A named audience (docs/social-feed-and-stories-plan.md, step 4). Private to its owner, and only
 * ever narrows which Trip Followers see the owner's own blog items.
 */
export interface AudienceList {
  id: string;
  ownerUserId: string;
  name: string;
  memberUserIds: string[];
  createdAt: string;
}

/** A place saved from a trip blog (docs/social-feed-and-stories-plan.md, step 6). Private to its owner. */
export interface SavedPlace {
  id: string;
  userId: string;
  placeId: string | null;
  name: string;
  address: string;
  activityType: ActivityType;
  savedAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorUserId?: string | null;
  targetUserId?: string | null;
  action: AuditAction;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  reason?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  createdAt: string;
}

export interface WebUser {
  id: string;
  email: string;
  username?: string;
  firstName: string;
  lastName: string;
  homeAddress?: string | null;
  preferredAirport?: string | null;
  mapPreference?: 'google' | 'apple' | 'waze' | null;
  calendarPreference?: 'google' | 'apple' | null;
  appearancePreference?: 'light' | 'dark' | 'auto' | null;
  temperatureUnit?: 'fahrenheit' | 'celsius' | null;
  /** How clock times are shown: 24-hour (default) or 12-hour with AM/PM. */
  timeFormat?: '12h' | '24h' | null;
  emailVerified?: boolean;
  firstLoginAt?: string | null;
  lastLoginAt?: string | null;
  dateOfBirth?: string | null;
}

export interface Flight {
  /** Booking fields were intentionally omitted for a follower. */
  privateFieldsHidden?: boolean;
  conversionCurrency?: string | null;
  conversionStatus?: 'converted' | 'unresolved';
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  currency?: string | null;
  departureLat?: number | null;
  departureLng?: number | null;
  arrivalLat?: number | null;
  arrivalLng?: number | null;
  id: string;
  userId: string;
  status: ItineraryStatus;
  transferType?: 'Flight' | 'Public Transit' | 'Private Transfer' | 'Train' | 'Bus' | 'Private' | 'Ferry' | 'Other';
  netVotes?: number;
  userVote?: -1 | 1 | null;
  netRating?: number;
  userRating?: -1 | 1 | null;
  averageRating?: number | null;
  ratingCount?: number;
  userStars?: number | null;
  passengerName: string;
  passengerIds?: string[];
  departureDate: string;
  arrivalDate?: string | null;
  tripId: string;
  departureLocation?: string;
  departureAirportCode?: string;
  departureTime: string;
  arrivalLocation?: string;
  arrivalAirportCode?: string;
  layoverLocation?: string;
  layoverLocationCode?: string;
  layoverDuration?: string;
  arrivalTime: string;
  cost: number;
  carrier: string;
  flightNumber: string;
  bookingReference: string;
  paidBy: string[];
  sharedWith?: string[];
  groupId?: string;
  passengerInGroup?: boolean;
  departureAirportLabel?: string;
  arrivalAirportLabel?: string;
  layoverAirportLabel?: string;
}

export interface Airport {
  iata_code: string;
  name: string;
  city?: string;
  country?: string;
  lat?: number;
  lng?: number;
}

export interface Group {
  id: string;
  ownerId: string;
  name: string;
  createdAt: string;
}

export interface GroupMember {
  id: string;
  groupId: string;
  userId?: string;
  guestName?: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  addedBy: string;
  createdAt: string;
  userEmail?: string;
}

export interface Trip {
  createdBy?: string | null;
  id: string;
  groupId: string;
  name: string;
  description?: string | null;
  notes?: string | null;
  destination?: string | null;
  locationIds?: string[];
  mustSeeAttractions?: string[];
  startDate?: string | null;
  endDate?: string | null;
  startMonth?: number | null;
  startYear?: number | null;
  durationDays?: number | null;
  currency?: string | null;
  coveredBy?: Record<string, string>;
  createdAt: string;
}

export interface PackingListItem {
  id: string;
  category: string;
  label: string;
  position: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface PackingListTraveler {
  id: string;
  userId?: string | null;
  name: string;
  email?: string | null;
}

export interface TripPackingList extends PackingListItem {
  packedBy: string[];
}

export type PackingPreset = {
  id: string;
  key: string;
  label: string;
  description: string;
  gendered: boolean;
  contentHash: string;
  sourceFilename: string;
  isActive: boolean;
  items: PackingListItem[];
};

export type PackingPresetPreference = {
  userId: string;
  presetKeys: string[];
  updatedAt?: string | null;
};

export type PackingListV2SourceKind =
  | 'profile_preset'
  | 'profile_personal'
  | 'trip_preset'
  | 'trip_manual'
  | 'legacy_manual';

export type PackingListV2Contribution = {
  id: string;
  tripId: string;
  sourceKind: PackingListV2SourceKind;
  sourceUserId?: string | null;
  sourcePresetKey?: string | null;
  contributionKey: string;
  removedAt?: string | null;
};

export type PackingListV2DisplayGroup = {
  id: string;
  label: string;
  kind: 'preset' | 'trip_manual' | 'multiple_travelers' | 'personal';
  ownerId?: string | null;
  items: Array<PackingListItem & { normalizedLabel?: string; packedBy?: string[]; personalOwnerIds?: string[] }>;
};

export type PackingListV2Source = {
  key: string;
  label: string;
  kind: 'preset' | 'personal';
  active: boolean;
  ownerMemberId?: string | null;
  presetKey?: string | null;
};

export type PackingListV2Trip = {
  groups: PackingListV2DisplayGroup[];
  travelers: PackingListTraveler[];
  presets: PackingPreset[];
  currentTravelerId?: string | null;
  items?: Array<PackingListItem & { packedBy?: string[] }>;
  tripPresetKeys?: string[];
  sources?: PackingListV2Source[];
  manualItems?: PackingListItem[];
};

export interface LocationRecord {
  id: string;
  sourceType: 'country_region' | 'city';
  category?: string | null;
  name: string;
  address?: string | null;
  visitorCount?: string | null;
  climate?: string | null;
  priceLevel?: string | null;
  bestMonth?: string | null;
  editorialSummary?: string | null;
  popularityTier?: string | null;
  unesco?: string | null;
  rating?: number | null;
  userRatingCount?: number | null;
  websiteUri?: string | null;
  googleMapsUri?: string | null;
  keywords?: string[];
  sourceFile?: string | null;
  sourceRowHash?: string | null;
  updatedAt?: string;
}

export type InterestTag =
  | 'outdoors'
  | 'photography'
  | 'adventure'
  | 'culture'
  | 'food'
  | 'nightlife'
  | 'relax'
  | 'shopping'
  | 'day trips'
  | 'events'
  | 'classes'
  | 'authentic_local'
  | 'iconic_landmarks';

export type AttractionBudgetTier = 'free' | 'paid' | 'premium';

export interface AttractionCatalogEntry {
  id: string;
  destinationKey: string;
  destinationDisplayName: string;
  country?: string | null;
  stateProvince?: string | null;
  name: string;
  rank: number;
  activityType: ActivityType;
  interestTags: InterestTag[];
  sourceUrl?: string | null;
  sourceLabel?: string | null;
  snippet?: string | null;
  sourceCount?: number;
  budgetTier?: AttractionBudgetTier;
  sitelinks?: number | null;
  qid?: string | null;
  lat?: number | null;
  lon?: number | null;
  popularityScore?: number | null;
  primaryTag?: InterestTag | null;
  wikipediaTitle?: string | null;
  wikipediaPageId?: number | null;
  wikipediaSummary?: string | null;
  updatedAt: string;
}

export interface AttractionShortlistBlob {
  id: string;
  destinationKey: string;
  destinationDisplayName: string;
  dateKey: string;
  promptBlock: string;
  compact: string;
  itemCount: number;
  updatedAt: string;
}

export interface ItineraryPlanCacheEntry {
  id: string;
  cacheKey: string;
  stage: 'route' | 'day' | 'binding_plan';
  signature: string;
  dependencyFingerprint: string;
  payload: unknown;
  compression?: 'br' | 'none';
  fragments?: unknown[];
  expiresAt: string;
  updatedAt: string;
}

export interface AttractionDurationMetadata {
  id: string;
  destinationKey: string;
  destinationDisplayName: string;
  name: string;
  activityType: ActivityType;
  estimatedDurationMinutes: number;
  durationSource: 'heuristic' | 'override';
  requiresPreOrderTickets: boolean;
  preOrderNotes?: string | null;
  description?: string | null;
  descriptionSource?: 'wikipedia' | 'catalog_snippet' | null;
  updatedAt: string;
}

export interface Trait {
  id: string;
  userId: string;
  name: string;
  level: number;
  notes?: string | null;
  createdAt: string;
}

/** 'agent': coordinates a model or import supplied in an itinerary draft (unverified). */
export type CoordinateSource = 'catalog' | 'airport' | 'manual' | 'geocoder' | 'agent';
export interface PlanningCoordinates {
  lat?: number | null;
  lng?: number | null;
  geoCity?: string | null;
  coordinateSource?: CoordinateSource | null;
}
export type PlanningMapPoint = PlanningCoordinates & {
  id: string; kind: 'flight' | 'lodging' | 'activity' | 'car_rental';
  title: string; address?: string; label?: string; coordinateAttribution?: string; coordinateProvider?: string;
  /** Links the coordinate provider's terms require near its results, such as "Powered by ...". */
  coordinateCreditLinks?: Array<{ label: string; url: string }>;
};
export type NearbyPlace = {
  catalogId: string; name: string; lat: number; lng: number; distanceMeters: number;
  activityType: ActivityType; description: string; durationMinutes: number;
  sourceUrl: string | null; sourceLabel: string | null;
};
export type CatalogActivityCreate = { tripId: string; date: string; catalogId: string; operationKey: string };
export type CatalogActivityResult = { activity: Activity; replayed: boolean };

export type TripBookingEvidence = {
  provider: string; reference: string; itemType: import('./ingestion/contracts').ParsedItemType;
  startDate: string | null; endDate: string | null;
};
export type ImportTripDraft = { name: string; destinationQuery: string; startDate: string; endDate: string };
export type ImportForwarderTrust = 'verified' | 'uncertain' | 'not_forwarded';
export type ImportReviewSuggestion = {
  itemId: string; itemType: import('./ingestion/contracts').ParsedItemType; label: string;
  tripId: string; tripName: string; reasons: string[]; reviewVersion: string;
  forwarderTrust: ImportForwarderTrust;
  startDate: string | null; endDate: string | null; amount: number | null; currency: string | null;
};

export interface Lodging extends PlanningCoordinates {
  /** Booking fields were intentionally omitted for a follower. */
  privateFieldsHidden?: boolean;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  conversionCurrency?: string | null;
  conversionStatus?: 'converted' | 'unresolved';
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  currency?: string | null;
  id: string;
  user_id: string;
  trip_id: string;
  status: ItineraryStatus;
  netVotes?: number;
  userVote?: -1 | 1 | null;
  netRating?: number;
  userRating?: -1 | 1 | null;
  averageRating?: number | null;
  ratingCount?: number;
  userStars?: number | null;
  name: string;
  check_in_date: string;
  check_out_date: string;
  rooms: number;
  refund_by: string;
  total_cost: number;
  cost_per_night: number;
  address: string;
  notes?: string | null;
  features?: string[];
  paid_by: string[];
  traveler_ids?: string[];
  imageUrl?: string;
  place_id?: string;
  placeId?: string;
}

export interface Activity extends PlanningCoordinates {
  /** Booking fields were intentionally omitted for a follower. */
  privateFieldsHidden?: boolean;
  conversionCurrency?: string | null;
  conversionStatus?: 'converted' | 'unresolved';
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  currency?: string | null;
  /** Nearby lodging for an undated optional activity. */
  nearLodgingId?: string | null;
  catalogId?: string | null;
  dayPosition?: number | null;
  dayOrderPinned?: boolean;
  id: string;
  userId: string;
  tripId: string;
  status: ItineraryStatus;
  activityType: ActivityType;
  netVotes?: number;
  userVote?: -1 | 1 | null;
  netRating?: number;
  userRating?: -1 | 1 | null;
  averageRating?: number | null;
  ratingCount?: number;
  userStars?: number | null;
  /** Empty when this is an optional, unscheduled activity. */
  date: string;
  name: string;
  startLocation: string;
  startTime: string;
  duration: string;
  cost: number;
  /** A model's or generator's estimate, shown as "est."; never an expense and never the actual `cost`. */
  estimatedCost?: number | null;
  /** ISO 4217 currency of `estimatedCost`; null means the trip currency. */
  estimatedCostCurrency?: string | null;
  freeCancelBy?: string | null;
  bookedOn: string;
  reference: string;
  notes?: string | null;
  paidBy: string[];
  travelerIds?: string[];
  createdAt: string;
}

/** Public inspiration contains only explicitly shared activity templates, never booking data. */
export type SharedActivityTemplate = Pick<Activity, 'id' | 'name' | 'activityType' | 'duration'> & {
  lat?: number; lng?: number; catalogId: string; sourceUrl?: string;
};
export type PublicTripInspiration = {
  username: string; tripSlug: string; title: string; sourcePath: string; activities: SharedActivityTemplate[];
};
export type PublicActivityCopy = {
  tripId: string; date: string; operationKey: string;
  publicSource: { username: string; tripSlug: string; activityId: string };
};

// Temporary compatibility alias while call sites transition to Activity naming.
export type Tour = Activity;

export interface CarRental extends PlanningCoordinates {
  /** Booking fields were intentionally omitted for a follower. */
  privateFieldsHidden?: boolean;
  pickupTime?: string | null;
  dropoffTime?: string | null;
  conversionCurrency?: string | null;
  conversionStatus?: 'converted' | 'unresolved';
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  currency?: string | null;
  dropoffLat?: number | null;
  dropoffLng?: number | null;
  id: string;
  userId: string;
  tripId: string;
  status: ItineraryStatus;
  netVotes?: number;
  userVote?: -1 | 1 | null;
  netRating?: number;
  userRating?: -1 | 1 | null;
  averageRating?: number | null;
  ratingCount?: number;
  userStars?: number | null;
  pickupLocation: string;
  pickupDate: string;
  dropoffLocation: string;
  dropoffDate: string;
  reference: string;
  vendor: string;
  prepaid: string;
  cost: number;
  model: string;
  notes: string;
  paidBy: string[];
  travelerIds: string[];
  createdAt: string;
}

export interface Itinerary {
  id: string;
  userId: string;
  tripId: string;
  destination: string;
  days: number;
  budget?: number | null;
  createdAt: string;
  /** Full narrative markdown from the AI generation's render stage — day-by-day prose, "why
   * this fits" lines, and (when itineraryAsyncService persists it) prepended per-destination
   * narrative sections. Null for itineraries created before this field existed, or created
   * manually rather than via AI generation. */
  planMarkdown?: string | null;
  /** Per-day theme line keyed by 1-based day number ("1": "Le Marais and the islands"). */
  dayThemes?: Record<string, string> | null;
}

export type ItineraryDetailKind = 'activity' | 'place' | 'note' | 'checklist';

export interface ItineraryChecklistItem {
  id: string;
  detailId: string;
  position: number;
  label: string;
  checkedBy?: string | null;
  checkedAt?: string | null;
  createdAt: string;
}

export interface ItineraryDetail {
  id: string;
  itineraryId: string;
  day: number;
  time?: string | null;
  activity: string;
  cost?: number | null;
  /** Estimate from an itinerary draft; never an expense. */
  estimatedCost?: number | null;
  estimatedCostCurrency?: string | null;
  kind?: ItineraryDetailKind;
  placeId?: string | null;
  noteBody?: string | null;
  position?: number;
  updatedAt?: string | null;
  checklistItems?: ItineraryChecklistItem[];
}

export type ItineraryDetailReactionValue = 1 | -1;

export interface ItineraryDetailReactionSummary {
  score: number;
  upCount: number;
  downCount: number;
  userValue: ItineraryDetailReactionValue | null;
}

export interface ItineraryDetailWithReactions extends ItineraryDetail {
  reactions: ItineraryDetailReactionSummary;
}

export type ItineraryPromptPace = 'Relaxed' | 'Balanced' | 'Fast';
export type ItineraryPromptComfort = 'Budget' | 'Midrange' | 'Luxury';
export type ItineraryPromptMobility = 'Low' | 'Medium' | 'High';
export type ItineraryPromptCarPreference = 'PublicTransitOnly' | 'DayTripsOnly' | 'FullTripRental';
export type ItineraryPromptInteractionStyle = 'Self-Guided' | 'Mixed' | 'Guided';
export type TransferMode = 'Flight' | 'Public Transit' | 'Private Transfer' | 'Train' | 'Bus' | 'Private' | 'Ferry' | 'Other';

export interface ItineraryPromptProfile {
  pace: ItineraryPromptPace;
  comfort: ItineraryPromptComfort;
  mobility: ItineraryPromptMobility;
  carPreference: ItineraryPromptCarPreference;
  interactionStyle: ItineraryPromptInteractionStyle;
  weights: {
    outdoors: number;
    adventure: number;
    culture: number;
    food: number;
    nightlife: number;
    relax: number;
    photography: number;
    authentic_local: number;
    iconic_landmarks: number;
  };
}

/** De-identified, per-generation telemetry used for rollout and cost analysis. */
export interface ItineraryGenerationMetrics {
  generationId: string;
  tripId?: string | null;
  userId?: string | null;
  provider: string;
  model: string;
  outcome: 'success' | 'failure';
  tokenUsage: { promptTokens: number; completionTokens: number; totalTokens: number };
  stageMetrics: Array<{
    stage: string;
    callerId: string;
    latencyMs: number;
    promptTokens: number;
    completionTokens: number;
    outcome: 'success' | 'failure';
    parseFailure: boolean;
  }>;
  evaluation?: Record<string, unknown> | null;
  /**
   * Result of evaluateItineraryQualityGate (itineraryQualityGateService.ts) run against the
   * admin-pinned baseline (admin_settings key ITINERARY_QUALITY_BASELINE_METRICS), when one is
   * configured. Null when no baseline is pinned yet — the gate is fail-open by design (see
   * runItineraryQualityGateAgainstPinnedBaseline), so a missing baseline never blocks generation,
   * it just means nothing was compared for this run.
   */
  qualityGate?: Record<string, unknown> | null;
  cacheUsage?: Record<string, unknown> | null;
  fallbackUsed?: boolean;
  /** Tokens and estimated cost saved by cache hits or Tier 1 lightweight binding. */
  avoidedInference?: {
    promptTokens: number;
    completionTokens: number;
    estimatedCostMicros: number | null;
  } | null;
  /** Estimated cost in micros (1e-6 USD), derived via providerBudgeting's shared pricing tables. Null when the provider/model has no configured pricing. */
  estimatedCostMicros?: number | null;
  createdAt?: string;
}

/** Offline-safe comparison between a production generation and a "Gold" reference. */
export interface ItineraryComparison {
  id?: string;
  requestPath: string;
  goldCaptureId: string | null;
  productionCaptureId: string | null;
  goldItemCount: number;
  productionItemCount: number;
  itemCountDelta: number;
  goldDays: number;
  productionDays: number;
  attractionCoveragePercent: number | null;
  goldStructuralIssues: string[];
  productionStructuralIssues: string[];
  createdAt?: string;
}

export interface ItineraryGeneratedTransfer {
  status: 'Proposed';
  transferType: TransferMode;
  departureDate: string;
  arrivalDate: string;
  departureLocation: string;
  arrivalLocation: string;
  departureTime: string;
  arrivalTime: string;
  carrier: string;
  flightNumber: string;
  bookingReference: string;
  note?: string;
}

export interface ItineraryGeneratedLodging {
  status: 'Proposed';
  name: string;
  checkInDate: string;
  checkOutDate: string;
  rooms: string;
  totalCost: string;
  costPerNight: string;
  address: string;
}

export interface ItineraryGeneratedActivity {
  status: 'Proposed';
  activityType: ActivityType;
  date: string;
  name: string;
  startLocation: string;
  startTime: string;
  duration: string;
  cost: string;
  freeCancelBy: string;
  bookedOn: string;
  reference: string;
  notes: string;
}

export interface ItineraryGeneratedCarRental {
  status: 'Proposed';
  pickupLocation: string;
  pickupDate: string;
  dropoffLocation: string;
  dropoffDate: string;
  reference: string;
  vendor: string;
  prepaid: string;
  cost: string;
  model: string;
  notes: string;
}

export interface ItineraryGeneratedItems {
  transfers: ItineraryGeneratedTransfer[];
  lodgings: ItineraryGeneratedLodging[];
  activities: ItineraryGeneratedActivity[];
  carRentals: ItineraryGeneratedCarRental[];
}

export interface ItineraryGeneratedDetail {
  day: number;
  time: string | null;
  activity: string;
  cost: number | null;
  kind?: ItineraryDetailKind;
  noteBody?: string | null;
}

export interface PlaceDetailsCache {
  placeId: string;
  name: string;
  details: Record<string, any>;
  fetchedAt: string;
}

export interface PlaceLookupCache {
  queryKey: string;
  placeId: string;
  name: string;
  likelihood: number;
  fetchedAt: string;
}

export interface Expense {
  id: string;
  tripId: string;
  groupId: string;
  userId: string;
  expenseDate: string;
  category: string;
  amount: number;
  currency: string;
  amountInTripCurrency?: number | null;
  exchangeRateToTripCurrency?: number | null;
  exchangeRateDate?: string | null;
  conversionCurrency?: string | null;
  conversionStatus?: 'converted' | 'unresolved';
  payerIds: string[];
  forIds: string[];
  /** Weight per traveler in forIds for an uneven split (2 = double portion); absent or null means an equal split. */
  forShares?: Record<string, number> | null;
  sourceType?: string | null;
  sourceId?: string | null;
  notes?: string | null;
  createdAt: string;
}

/** Currency and saved quote metadata shared by both storage adapters. */
export interface TripMoneyMetadata {
  recordType: 'expense' | 'flight' | 'lodging' | 'activity' | 'car_rental';
  recordId: string;
  expenseDate?: string | null;
  tripId: string;
  currency: string;
  amount: number | null;
  conversionCurrency: string | null;
  amountInTripCurrency: number | null;
  exchangeRateToTripCurrency: number | null;
  exchangeRateDate: string | null;
}

export interface TripPayment {
  id: string;
  tripId: string;
  groupId: string;
  recordedBy: string;
  payerId: string;
  receiverId: string;
  paymentDate: string;
  amountCents: number;
  currency: string;
  notes?: string | null;
  createdAt: string;
}

export interface GroupInvite {
  id: string;
  groupId: string;
  inviterId: string;
  inviteeUserId: string;
  inviteeEmail: string;
  status: 'pending' | 'accepted';
  createdAt: string;
  groupName: string;
  inviterEmail: string;
}

export interface FamilyRelationship {
  id: string;
  requesterId: string;
  relativeId: string;
  relationship: string;
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
}

export type TripActivityType =
  | 'TRIP_CREATED'
  | 'FOLLOW_ADDED'
  | 'FOLLOW_REMOVED'
  | 'ITINERARY_ITEM_ADDED'
  | 'ITINERARY_ITEM_UPDATED'
  | 'ITINERARY_ITEM_DELETED'
  | 'FLIGHT_ADDED'
  | 'LODGING_ADDED'
  | 'TOUR_ADDED'
  | 'NOTE_ADDED'
  | 'ITINERARY_DRAFT_SHARED';

export interface TripActivity {
  id: string;
  tripId: string;
  actorUserId?: string | null;
  type: TripActivityType;
  title: string;
  summary: string;
  metadata: Record<string, any>;
  createdAt: string;
}

export interface TripComment {
  id: string;
  tripId: string;
  actorUserId?: string | null;
  body: string;
  createdAt: string;
  authorName?: string | null;
  authorEmail?: string | null;
}

export interface TripShareInvite {
  id: string;
  tripId: string;
  groupId: string;
  inviterId: string;
  inviteeUserId?: string | null;
  inviteeEmail: string;
  role: 'member' | 'follower';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt?: string | null;
  acceptedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Chat / Messaging
// ---------------------------------------------------------------------------

export interface TripChatMessage {
  id: string;
  appId: string;
  tripId: string;
  senderId: string;
  senderName: string;
  senderInitials: string;
  body: string;
  createdAt: string;
  /** IDs of users who have read this message */
  readBy?: string[];
}

export interface TripMessageRead {
  messageId: string;
  userId: string;
  readAt: string;
}

// ---------------------------------------------------------------------------
// Stripe Billing
// ---------------------------------------------------------------------------

export type BillingSubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'incomplete'
  | 'incomplete_expired'
  | 'unpaid'
  | 'paused'
  | 'canceled';

export type BillingPlanKey = 'premium_monthly' | 'premium_annual' | 'storage_20gb' | 'storage_100gb' | 'storage_200gb' | 'storage_2tb';

export type BillingSubscriptionScope = 'individual' | 'family';

export type WebhookProcessingStatus = 'pending' | 'processed' | 'ignored' | 'failed';

export interface BillingCustomer {
  id: string;
  userId: string;
  stripeCustomerId: string;
  emailSnapshot: string | null;
  livemode: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BillingTrialUsage {
  id: string;
  emailNormalized: string;
  userId: string | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  trialUsedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type BillingNotificationType = 'premium_trial_will_end';

export interface BillingNotification {
  id: string;
  userId: string;
  type: BillingNotificationType;
  notificationKey: string;
  title: string;
  message: string;
  stripeSubscriptionId: string | null;
  stripeEventId: string | null;
  emailSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BillingSubscription {
  id: string;
  stripeSubscriptionId: string;
  userId: string;
  subscriptionScope: BillingSubscriptionScope;
  scopeOwnerId: string;
  stripeCustomerId: string;
  stripePriceId: string;
  planKey: BillingPlanKey;
  status: BillingSubscriptionStatus;
  livemode: boolean;
  cancelAtPeriodEnd: boolean;
  cancelAt: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  trialEnd: string | null;
  endedAt: string | null;
  latestInvoiceId: string | null;
  pastDueSince: string | null;
  accessRevokedAt: string | null;
  accessRevocationReason: string | null;
  disputeId: string | null;
  refundedAt: string | null;
  lastStripeEventCreated: number | null;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StripeWebhookEvent {
  id: string;
  stripeEventId: string;
  eventType: string;
  stripeObjectId: string | null;
  livemode: boolean;
  eventCreated: number | null;
  processingStatus: WebhookProcessingStatus;
  attemptCount: number;
  lastError: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface BillingPlanConfig {
  id: string;
  planKey: BillingPlanKey;
  stripeProductId: string | null;
  activeStripePriceId: string | null;
  unitAmountCents: number;
  currency: string;
  interval: 'month' | 'year';
  trialDays: number;
  pastDueGraceDays: number;
  automaticTaxEnabled: boolean;
  promotionCodesEnabled: boolean;
  isCheckoutEnabled: boolean;
  livemode: boolean | null;
  version: number;
  updatedBy: string | null;
  updatedAt: string;
}

export interface BillingPriceHistory {
  id: string;
  stripePriceId: string;
  planKey: BillingPlanKey;
  stripeProductId: string | null;
  unitAmountCents: number;
  currency: string;
  interval: 'month' | 'year';
  livemode: boolean;
  activeForNewCheckout: boolean;
  createdBy: string | null;
  createdAt: string;
  retiredAt: string | null;
}
/** Server-owned, per-account choices. Null means the purpose has never been answered. */
export interface PrivacyPreferences {
  userId: string;
  productAnalytics: boolean | null;
  optionalDiagnostics: boolean | null;
  productEpoch: number;
  diagnosticsEpoch: number;
  diagnosticPseudonym: string | null;
  revision: number;
  noticeVersion: string | null;
  productNoticeVersion: string | null;
  diagnosticsNoticeVersion: string | null;
  updatedAt: string | null;
}

export interface PrivacyPreferenceUpdate {
  revision: number;
  productAnalytics?: boolean;
  optionalDiagnostics?: boolean;
  platform: 'web' | 'ios' | 'android';
  productNoticeVersion: string;
  diagnosticsNoticeVersion: string;
}

/**
 * One settled outbound provider attempt (docs/implementation-plans/analytics-upgrade.md Phase 3).
 * Written once per attempt ID; a replayed settlement is ignored so spend is never counted twice.
 * `estimatedCostMicros` null means the price was unknown at settlement time — never treat it as $0.
 */
export interface ProviderCostLedgerEntry {
  attemptId: string;
  occurredAt: string;
  windowKey: string;
  provider: string;
  model: string | null;
  caller: string | null;
  featureKey: string | null;
  userId: string | null;
  tripId: string | null;
  attribution: 'user' | 'system';
  unitType: 'tokens' | 'request';
  promptTokens: number;
  completionTokens: number;
  requestUnits: number;
  cacheStatus: 'none' | 'hit' | 'miss';
  outcome: 'success' | 'failed';
  costStatus: 'estimated' | 'unknown' | 'not_billable';
  estimatedCostMicros: number | null;
  priceVersion: string | null;
}

/** Monthly provider invoice figures entered by an admin for reconciliation against the ledger. */
export interface ProviderInvoiceRecord {
  provider: string;
  windowKey: string;
  invoicedMicros: number;
  creditsMicros: number;
  currency: string;
  /** USD per unit of `currency`; 1 for USD. Applied to both amounts when reconciling. */
  fxRateToUsd: number;
  notes: string | null;
  recordedBy: string | null;
  recordedAt: string;
}

/** Durable single-holder lease plus cursor for scheduled jobs running on several replicas. */
export interface JobLease {
  name: string;
  holder: string;
  expiresAt: string;
  cursor: string | null;
}

// ── Privacy rights and retention (analytics Phase 4) ─────────────────────────

export type ErasureScope = 'analytics' | 'account';

export interface ErasureTombstone {
  subjectHash: string;
  scope: ErasureScope;
  erasedAt: string;
}

export type ErasureStepState = {
  status: 'pending' | 'done' | 'failed' | 'not_applicable';
  affected?: number | null;
  note?: string;
  error?: string;
};

export interface PrivacyErasureJob {
  id: string;
  subjectHash: string;
  /** Present until the job completes, so retries can act on the account's rows. */
  userId: string | null;
  scope: ErasureScope;
  status: 'pending' | 'completed' | 'failed';
  steps: Record<string, ErasureStepState>;
  attempts: number;
  lastError: string | null;
  requestedBy: 'user' | 'admin' | 'system';
  requestedAt: string;
  dueAt: string;
  completedAt: string | null;
}

export type PrivacyRightsRequestType =
  | 'access' | 'rectification' | 'erasure' | 'restriction' | 'objection' | 'portability' | 'opt_out' | 'appeal';
export type PrivacyJurisdiction = 'GDPR' | 'UK_GDPR' | 'CCPA' | 'US_STATE' | 'OTHER';

export interface PrivacyRightsRequest {
  id: string;
  requestType: PrivacyRightsRequestType;
  jurisdiction: PrivacyJurisdiction;
  channel: 'email' | 'web' | 'in_app' | 'other';
  status: 'open' | 'verifying' | 'in_progress' | 'completed' | 'rejected';
  receivedAt: string;
  dueAt: string;
  extended: boolean;
  /** HMAC of the account ID when the requester is a known account; never the raw ID or email. */
  subjectHash: string | null;
  notes: string | null;
  createdBy: string | null;
  updatedAt: string;
  closedAt: string | null;
}

export interface PrivacyChoiceEventRecord {
  purpose: string;
  granted: boolean;
  epoch: number;
  revision: number;
  noticeVersion: string;
  platform: string;
  occurredAt: string;
}

export interface UserAgeVerificationRecord {
  dateOfBirth: string | null;
  source: string | null;
  verifiedAt: string | null;
}

/** Export view of user-linked itinerary generation telemetry (no stage payloads). */
export interface UserItineraryMetricSummary {
  generationId: string;
  tripId: string | null;
  provider: string;
  model: string;
  outcome: string;
  createdAt: string;
}

// ── Product analytics store (analytics Phase 2) ─────────────────────────────

/** One accepted, server-enriched product analytics event. Never contains account IDs or raw trip IDs. */
export interface AnalyticsEventRecord {
  id: string;
  eventId: string;
  subjectId: string;
  purposeEpoch: number;
  eventName: string;
  family: string;
  source: 'client' | 'server';
  feature: string | null;
  platform: string;
  appVersion: string;
  sessionId: string | null;
  /** Keyed hash of the trip ID; restricted personal data, never the raw ID. */
  tripRef: string | null;
  tripPhase: string;
  timezoneSource: string;
  dateVersion: string | null;
  properties: Record<string, string | number | boolean>;
  schemaVersion: number;
  /** Set for admins and internal canary accounts; such events are kept out of product reports. */
  excludedReason: string | null;
  occurredAt: string;
  receivedAt: string;
  expiresAt: string;
}

export type NotificationCategory = 'new_follower' | 'person_posted' | 'chat_mention' | 'blog_mention' | 'blog_comment' | 'blog_comment_reply' | 'blog_nudge' | 'blog_reaction_digest' | 'blog_memory_lane' | 'blog_milestone' | 'blog_visibility' | 'blog_photos_added' | 'blog_day_photo_reminder' | 'activity_recap' | 'itinerary_draft_shared' | 'itinerary_draft_applied' | 'itinerary_draft_revised' | 'import_result' | 'cancellation_deadline' | 'ai_finished' | 'trip_digest' | 'feed_digest';

export interface ChatMentionableUser {
  userId: string;
  displayName: string;
  role: 'traveler' | 'follower';
}

export interface Notification {
  id: string;
  userId: string;
  category: NotificationCategory;
  tripId?: string | null;
  actorUserId?: string | null;
  title: string;
  body: string;
  deepLink?: string | null;
  payload: Record<string, any>;
  readAt?: string | null;
  seenAt?: string | null;
  createdAt: string;
  dedupeKey?: string | null;
}

export interface NotificationDevice {
  id: string;
  userId: string;
  platform: 'ios' | 'android' | 'web';
  pushTokenCiphertext: string;
  pushTokenHash: string;
  deviceLabel?: string | null;
  permissionState: 'granted' | 'denied' | 'undetermined' | 'revoked';
  lastSeenAt: string;
  failureCount: number;
  disabledAt?: string | null;
  createdAt: string;
}

export interface NotificationPreferences {
  digestTiming?: { timezone: string; time: string } | null;
  quietTiming?: { timezone: string; quietStart: string; quietEnd: string } | null;
  userId: string;
  category: NotificationCategory;
  inApp: boolean;
  push: boolean;
  email: boolean;
}

export interface NotificationOutboxEntry {
  id: string;
  notificationId: string;
  channel: 'push' | 'email';
  state: 'pending' | 'leased' | 'sent' | 'dead';
  attemptCount: number;
  nextAttemptAt: string;
  leaseOwner?: string | null;
  leaseExpiresAt?: string | null;
  lastErrorCode?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Private member projection. Never used for public/followed trip pages. */
export interface PlanningBundle {
  schemaVersion: 1;
  tripId: string;
  representation: { costTracking: boolean };
  trip: Trip;
  groupMembers: unknown[];
  flights: Flight[];
  lodgings: Lodging[];
  tours: Activity[];
  carRentals: CarRental[];
  expenses: unknown[];
  payments: unknown[];
  coveredBy: Record<string, string>;
  itinerary: { id: string; planMarkdown: string | null; details: ItineraryDetail[] } | null;
}

// Only reviewed public catalog POIs enter this shared queue; never item addresses.
export type GeocodeQuery = { name: string; locality: string; country: string; language: string; providerVersion: string };
export type GeocodeResult = { lat: number; lng: number; geoCity: string | null; quality: 'approximate'; providerCategory?: string; providerType?: string; attribution: string; provider: string };
export type GeocodeJob = { key: string; query: GeocodeQuery; state: 'pending' | 'done' | 'dead'; attempts: number; dueAt: number; lastErrorCode?: 'disabled' | 'lease-lost' | 'budget' | 'rate-limit' | 'timeout' | 'provider' | 'invalid-response'; leaseToken?: string; leaseUntil?: number; result?: GeocodeResult | null; expiresAt?: number };
export type GeocodingState = { jobs: GeocodeJob[]; nextAllowedAt: number; providerLeaseToken?: string; providerLeaseUntil?: number };

export type GmailForwardingConfirmation = { provider: 'gmail'; code: string; requestedBy: string; expiresAt: number };


/** Internal, durable admission for one provider attempt; contains no prompt or account data. */
export type ApiSpendReservation = {
  id: string; provider: string; windowKey: string; amountMicros: number; limitMicros: number | null;
  related?: ApiSpendReservation[];
};

export type LegacyBlogMapArtifact = {tripId:string;dayDate:string;pointsHash:string;path:string};

// ---------------------------------------------------------------------------
// Itinerary drafts (docs/implementation_plans/mcp-a2a-agent-integration-plan.md §4–§5).
// A model, the built-in generator or a person proposes a whole itinerary as a draft; people
// review the differences against the live trip and apply some or all of them.
// ---------------------------------------------------------------------------

export const WB_ITINERARY_SCHEMA = 'wb-itinerary/v1' as const;

/** Live booking records a draft can add or change. A transfer is a flight, train, bus, ferry or other ride. */
export const WB_BOOKING_KINDS = ['lodging', 'transfer', 'car_rental'] as const;
export type WbBookingKind = (typeof WB_BOOKING_KINDS)[number];

/** A typed reference to a live record of this trip. The server checks it; it is never permission. */
export interface WbTarget {
  type: 'activity' | 'itinerary_detail' | WbBookingKind;
  id: string;
}

export interface WbLocation {
  name?: string | null;
  address?: string | null;
  lat?: number | null;
  lng?: number | null;
  /** Optional https Google Maps link for the spot; stored in notes on apply and never fetched server-side. */
  mapsUrl?: string | null;
}

export const PRICE_TIERS = ['Free', '$', '$$', '$$$', '$$$$'] as const;
export type PriceTier = (typeof PRICE_TIERS)[number];

/**
 * Optional free place metadata (e.g., from Google Maps / Search). Every field is optional;
 * only filled-in fields are formatted into notes on diff/apply, and URLs are never fetched server-side.
 */
export interface WbPlaceDetails {
  openingHours?: string | null;
  neighborhood?: string | null;
  transit?: string | null;
  rating?: number | null;
  reviewCount?: number | null;
  priceTier?: PriceTier | null;
  highlights?: string | null;
  bookingTips?: string | null;
  websiteUrl?: string | null;
  phone?: string | null;
  accessibility?: string | null;
  savedList?: string | null;
}

/**
 * Field convention for every item: `undefined` (omitted) means "no change" to a live record,
 * `null` means "clear this value". Omitting a whole item never removes it.
 */
export interface WbSourceEvidence {
  kind: 'email' | 'web' | 'user' | 'ai';
  provider?: string | null;
  messageId?: string | null;
  /** Only in drafts saved before 2026-12-20; no longer accepted. */
  accountId?: string | null;
  itemKey?: string | null;
  subject?: string | null;
  url?: string | null;
  receivedAt?: string | null;
  evidence?: 'confirmation' | 'quote' | 'cancellation' | 'suggestion' | null;
  reason?: string | null;
}

interface WbItemBase {
  /** Model-chosen key, unique within the draft and stable across its revisions. */
  ref: string;
  wbTarget?: WbTarget | null;
  title: string;
  time?: string | null;
  notes?: string | null;
  source?: WbSourceEvidence | null;
}

/** Statuses a draft may propose. Booked is applied only by a person. */
export type WbProposedStatus = 'Proposed' | 'Needs Booking' | 'Booked';

/**
 * Booking facts a draft may carry. A person applies them; an assistant's direct apply never does.
 * `cost` is the real total in the trip's currency (unlike `estimatedCost`), and `reference` is the
 * confirmation number, which is written but never read back to an assistant.
 */
interface WbBookingFacts {
  status?: WbProposedStatus | null;
  cost?: number | null;
  /** ISO 4217 currency code of `cost`; defaults to the trip currency when omitted. Foreign currencies are converted on apply. */
  costCurrency?: string | null;
  reference?: string | null;
}

export interface WbActivityItem extends WbItemBase, WbBookingFacts {
  kind: 'activity';
  activityType?: ActivityType | null;
  durationMinutes?: number | null;
  location?: WbLocation | null;
  placeDetails?: WbPlaceDetails | null;
  estimatedCost?: number | null;
  estimatedCostCurrency?: string | null;
  /** Free-cancellation deadline (YYYY-MM-DD), e.g. from a booking confirmation email. */
  freeCancelBy?: string | null;
  /** Where the activity was booked (e.g. "GetYourGuide", "Viator", "Direct"). */
  bookedOn?: string | null;
  /** Ignored when `status` is given. */
  needsBooking?: boolean | null;
}

export interface WbPlaceItem extends WbItemBase {
  kind: 'place';
  location?: WbLocation | null;
  placeDetails?: WbPlaceDetails | null;
  estimatedCost?: number | null;
  estimatedCostCurrency?: string | null;
}

export interface WbNoteItem extends WbItemBase {
  kind: 'note';
}

export interface WbChecklistItem extends WbItemBase {
  kind: 'checklist';
  entries?: string[] | null;
}

export type WbItem = WbActivityItem | WbPlaceItem | WbNoteItem | WbChecklistItem;

/** A booking spans dates rather than sitting on one day, so it lives in `bookings`, not `days`. */
interface WbBookingBase extends WbBookingFacts {
  ref: string;
  wbTarget?: WbTarget | null;
  /** Shown to people. A lodging stores it as its name; a transfer or car rental only displays it. */
  title: string;
  source?: WbSourceEvidence | null;
}

export interface WbLodgingBooking extends WbBookingBase {
  checkInTime?: string | null;
  checkOutTime?: string | null;
  kind: 'lodging';
  checkInDate: string;
  checkOutDate: string;
  address?: string | null;
  location?: WbLocation | null;
  rooms?: number | null;
  /** Free-cancellation / refund deadline (YYYY-MM-DD). */
  refundBy?: string | null;
  notes?: string | null;
}

export const WB_TRANSFER_TYPES = ['Flight', 'Train', 'Bus', 'Ferry', 'Public Transit', 'Private Transfer', 'Other'] as const;

export interface WbTransferBooking extends WbBookingBase {
  kind: 'transfer';
  transferType?: (typeof WB_TRANSFER_TYPES)[number] | null;
  departureDate: string;
  departureTime?: string | null;
  arrivalDate?: string | null;
  arrivalTime?: string | null;
  /** Airport code or place, e.g. "JAC" or "Lisbon Oriente". */
  from?: string | null;
  to?: string | null;
  carrier?: string | null;
  /** Flight or service number, e.g. "UA 1234". */
  number?: string | null;
}

export interface WbCarRentalBooking extends WbBookingBase {
  pickupTime?: string | null;
  dropoffTime?: string | null;
  kind: 'car_rental';
  pickupDate: string;
  dropoffDate?: string | null;
  pickupLocation?: string | null;
  dropoffLocation?: string | null;
  /** Rental company; the title is used when omitted. */
  vendor?: string | null;
  model?: string | null;
  notes?: string | null;
}

export type WbBooking = WbLodgingBooking | WbTransferBooking | WbCarRentalBooking;
export type WbItemKind = WbItem['kind'] | WbBookingKind;

export interface WbDay {
  /** 1-based. Required for month-only trips; for dated trips it must match `date`. */
  dayNumber?: number | null;
  /** ISO YYYY-MM-DD. Required for dated trips; omitted or null for month-only trips. */
  date?: string | null;
  theme?: string | null;
  items: WbItem[];
}

export interface WbOpenQuestion {
  id: string;
  text: string;
}

/** An explicit request to remove a live item. Only a person can apply one (§12.1 decision 2). */
export interface WbRemoval {
  wbTarget: WbTarget;
  reason?: string | null;
}

/** New real dates or a new list of destinations for the trip itself. Only a person can accept it. */
export interface WbTripChanges {
  /** Both or neither. */
  startDate?: string | null;
  endDate?: string | null;
  /** The full new list. The server sets each name from the location id. */
  destinations?: Array<{ locationId: string; name: string }> | null;
  reason?: string | null;
}

export interface WbItinerary {
  schema: typeof WB_ITINERARY_SCHEMA;
  tripId: string;
  /** The draft revision this one is based on; null only when creating a draft. */
  basedOnRevision: number | null;
  /** Server-issued live-trip version the author read, from get_trip_context. Informational. */
  basePlanningRevision?: string | null;
  summary?: string | null;
  tripGuideMarkdown?: string | null;
  days: WbDay[];
  /** Activities with no day. Only `kind: 'activity'` can be unscheduled. */
  unscheduled?: WbActivityItem[];
  /** Lodging, transfers and car rentals to add, or to change when they carry a wbTarget. */
  bookings?: WbBooking[];
  removals?: WbRemoval[];
  tripChanges?: WbTripChanges | null;
  assumptions?: string[];
  openQuestions?: WbOpenQuestion[];
}

/** Read-only suggestions the built-in generator produced outside the format (§8.3, §12.3). */
export interface DraftSuggestion {
  kind: 'transfer' | 'lodging' | 'car_rental';
  title: string;
  details: Record<string, string | number | boolean | null>;
}

export type DraftVisibility = 'private' | 'group';
export type DraftStatus = 'open' | 'partially_applied' | 'applied' | 'discarded' | 'superseded';
export type DraftSourceKind = 'mcp' | 'a2a' | 'builtin' | 'import' | 'human';

/** A traveler opts in independently; generated reviews remain private drafts. */
export interface TripReviewSchedule {
  id: string;
  tripId: string;
  userId: string;
  enabled: boolean;
  timezone: string;
  time: string;
  nextRunAt: number;
  lastRunAt: number | null;
  lastDraftId: string | null;
  lastError: string | null;
}

export interface DraftSource {
  kind: DraftSourceKind;
  grantId?: string | null;
  clientId?: string | null;
  /** A draft that only proposes new trip dates or destinations; items are never appended to it. */
  purpose?: 'trip_changes' | null;
  /** Display label only; never a verified claim about which model wrote it. */
  agentName?: string | null;
}

export interface DraftAuthor {
  kind: 'agent' | 'human';
  userId?: string | null;
  grantId?: string | null;
  clientId?: string | null;
}

export interface ItineraryDraft {
  id: string;
  tripId: string;
  groupId: string;
  title: string;
  visibility: DraftVisibility;
  status: DraftStatus;
  source: DraftSource;
  forkedFrom?: { draftId: string; revision: number } | null;
  latestRevision: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  sharedAt?: string | null;
  sharedBy?: string | null;
  feedbackSequence: number;
}

/** Normalized planning fields of one item, live or proposed, used for diffs and hashes. */
export interface DraftItemFields {
  kind: WbItemKind;
  title: string;
  /** 1-based day; null = unscheduled. */
  day: number | null;
  time: string | null;
  durationMinutes: number | null;
  activityType: string | null;
  locationText: string | null;
  lat: number | null;
  lng: number | null;
  notes: string | null;
  estimatedCost: number | null;
  estimatedCostCurrency: string | null;
  needsBooking: boolean | null;
  entries: string[] | null;
  position: number | null;
  /** Bookings: ISO dates (check-in/out, departure/arrival, pick-up/drop-off). */
  startDate?: string | null;
  endDate?: string | null;
  endTime?: string | null;
  endLocationText?: string | null;
  /** Carrier (transfer) or rental company (car rental). */
  provider?: string | null;
  /** Flight or service number. */
  serviceNumber?: string | null;
  transferType?: string | null;
  rooms?: number | null;
  vehicle?: string | null;
  /** Live status; in a proposal only set when the draft asks for Booked (activities) or any status (bookings). */
  status?: string | null;
  /** Real cost (in `costCurrency` or the trip currency); null when none is recorded. */
  cost?: number | null;
  /** ISO 4217 currency code of `cost` when it differs from the trip currency; null means trip currency. */
  costCurrency?: string | null;
  /** Confirmation number. */
  reference?: string | null;
  /** Free-cancellation deadline (YYYY-MM-DD): activity `freeCancelBy` or lodging `refundBy`. */
  freeCancelBy?: string | null;
  /** Activity booking channel/vendor (e.g. "Viator", "Direct"). */
  bookedOn?: string | null;
}

/** One live item as the draft engine sees it. */
export interface LiveItem {
  target: WbTarget;
  fields: DraftItemFields;
  /** Completed or Cancelled items never change. Booked items change only when a person applies it. */
  protected: boolean;
  status: ItineraryStatus | null;
  /** Legacy generator line shown as a note (§0.4 of the Phase 0 record). */
  legacyActivityLine?: boolean;
}

/** Everything the diff needs from the live trip at one moment. */
export interface LiveProjection {
  tripId: string;
  mode: 'dated' | 'month';
  startDate: string | null;
  durationDays: number;
  currency: string | null;
  itineraryId: string | null;
  items: LiveItem[];
  dayThemes: Record<string, string>;
  guideMarkdown: string | null;
  planningRevision: string;
  /** The trip's own dates (null while it has only a month) and destinations. Not part of planningRevision. */
  trip?: { startDate: string | null; endDate: string | null; locationIds: string[]; destination: string | null };
}

export interface ItineraryDraftRevision {
  draftId: string;
  revision: number;
  payload: WbItinerary;
  /** ref → server lineage key, so the same logical item is recognized across revisions and forks. */
  lineage: Record<string, string>;
  /** Live state when this revision was written: the "base" of the three-way diff. Server-only. */
  baseSnapshot: LiveProjection;
  basePlanningRevision: string;
  suggestions: DraftSuggestion[];
  summary: string | null;
  author: DraftAuthor;
  /** Hash of the operation key and request that wrote this revision (agent writes): a retry returns it instead of conflicting. */
  operationHash?: string | null;
  createdAt: string;
}

export type DraftOperationKind = 'add' | 'update' | 'remove' | 'set_theme' | 'set_guide' | 'update_trip' | 'conflict';

export type DraftConflictReason =
  | 'PROTECTED'          // the live item is Completed or Cancelled (or, for a removal, Booked)
  | 'CONCURRENT_EDIT'    // someone changed the same field in the live trip since the draft's base
  | 'DELETED_IN_LIVE'    // the item this draft applied earlier is gone from the live trip
  | 'UNKNOWN_TARGET'     // wbTarget does not name a record of this trip
  | 'KIND_MISMATCH';     // the draft item's kind cannot be stored on the record it targets

export interface DraftFieldChange {
  field: keyof DraftItemFields | 'theme' | 'guide' | 'destinations';
  /** The live value. */
  from: unknown;
  /** The draft's value. */
  to: unknown;
  /** For a concurrent-edit conflict: the value both sides started from. */
  base?: unknown;
}

export interface DraftOperation {
  /** Stable for identical content; changes whenever the proposal or the live item changes. */
  id: string;
  kind: DraftOperationKind;
  ref: string | null;
  target: WbTarget | null;
  itemKind: WbItemKind | null;
  title: string;
  day: number | null;
  changes: DraftFieldChange[];
  moved: boolean;
  /** Only a person in the app may apply it (live removals, booking status, real costs, booked items). */
  requiresHuman: boolean;
  /** Why a person must apply it: a removal is never preselected; booking facts are. */
  humanReason?: 'removal' | 'booking' | 'trip' | null;
  /** Set when the change is to the trip itself rather than to an item. */
  tripField?: 'dates' | 'destinations' | null;
  /** A consequence the person accepting it should know. */
  note?: string | null;
  /** Can be chosen for apply. A concurrent-edit conflict is selectable ("use the draft's value"). */
  selectable: boolean;
  conflict?: { reason: DraftConflictReason; fields?: Array<keyof DraftItemFields> } | null;
  possibleDuplicateOf?: WbTarget | null;
}

export interface DraftDiff {
  draftId: string;
  revision: number;
  planningRevision: string;
  operations: DraftOperation[];
  summary: { added: number; updated: number; moved: number; removed: number; conflicts: number; other: number };
}

export interface DraftApplicationStep {
  operationId: string;
  kind: Exclude<DraftOperationKind, 'conflict'>;
  target: WbTarget | { type: 'itinerary' | 'trip'; id: string };
  ref: string | null;
  lineageKey: string | null;
  /** Raw stored fields before the change (null for an add). Server-only evidence. */
  before: Record<string, unknown> | null;
  afterHash: string;
}

export interface ItineraryDraftApplication {
  id: string;
  draftId: string;
  tripId: string;
  revision: number;
  actorUserId: string;
  grantId?: string | null;
  operationKey: string;
  requestHash: string;
  operationIds: string[];
  steps: DraftApplicationStep[];
  createdAt: string;
  undoneAt?: string | null;
  undoneBy?: string | null;
}

export type DraftFeedbackKind = 'reaction' | 'comment' | 'answer';

export interface ItineraryDraftFeedback {
  id: string;
  tripId: string;
  draftId: string;
  revision: number;
  sequence: number;
  itemRef?: string | null;
  questionId?: string | null;
  kind: DraftFeedbackKind;
  /** Null once the author's account is deleted ("Former member"). */
  authorUserId: string | null;
  /** 'up' or 'down' for a reaction; text for a comment or an answer. */
  value: string;
  /** Content hash of the item when the feedback was given; differs once the item changes. */
  itemHash?: string | null;
  createdAt: string;
}

export type DomainEventKind = 'itinerary_draft_shared' | 'itinerary_draft_applied' | 'itinerary_draft_revised' | 'itinerary_draft_application_undone';

export interface DomainEvent {
  id: string;
  kind: DomainEventKind;
  tripId: string;
  actorUserId: string | null;
  payload: Record<string, unknown>;
  dedupeKey: string;
  createdAt: string;
  dispatchedAt?: string | null;
  attempts: number;
  nextAttemptAt: string;
  lastError?: string | null;
}


export type BlogMainPicture = { assetId: string | null; url: string; source: 'blog' | 'itinerary' };
export type BlogPhotoFocus = { tripId: string; dayDate: string | null; assetId: string };
