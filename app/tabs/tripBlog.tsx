// @ts-nocheck
import BlogMainPicture from '../components/BlogMainPicture';
import BlogPhotoUpdateNotice from '../components/BlogPhotoUpdateNotice';
import { screenFetch as fetch } from '../cache/screenFetch';
import IconText from '../components/IconText';
import { useLayoutBreakpoints } from '../hooks/useLayoutBreakpoints';
import { themeFontFamilies, resolveComponentTheme as resolveStyleTheme, themeStyle } from '../theme/theme';




import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, ImageBackground, Linking, Platform, RefreshControl, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { SharedScrollView as ScrollView } from '../components/SharedScrollView';
import Modal from '../components/KeyboardAwareModal';
import BlogPublicationStatusLine from '../components/BlogPublicationStatusLine';
import type { BlogPublicationAction, BlogPublicationStatus } from '../../server/src/blog/visibilityTypes';
import DialogShell from '../components/DialogShell';
import { copyToClipboard } from '../utils/clipboard';
import BlogPublicPreview from '../components/BlogPublicPreview';
import { useBlogMediaUrlRefresh } from '../hooks/useBlogMediaUrlRefresh';
import { LinearGradient } from 'expo-linear-gradient';
import { useFonts, Fraunces_500Medium, Fraunces_600SemiBold, Fraunces_600SemiBold_Italic } from '@expo-google-fonts/fraunces';
import * as ImagePicker from 'expo-image-picker';
import VoiceNoteRecorder from '../components/VoiceNoteRecorder';
import { alertMessage } from '../utils/crossPlatformAlert';
import { formatDateLong } from '../utils/formatDateLong';
import { localTodayDateOnly } from '../utils/dateOnly';
import TripDayMap from '../components/TripDayMap';
import ActivitySharingControls from '../components/ActivitySharingControls';
import { type TripMapPoint } from '../utils/googleMaps';
import TripMap from '../components/TripMap';
import { createCheckoutSession, fetchBillingPlans, openBillingUrl, type PlanInfo } from '../utils/billing';
import { createIdempotencyKey } from '../utils/idempotencyKey';
import { useAutosave } from '../utils/useAutosave';
import { useBlogEngagement } from '../utils/useBlogEngagement';
import { useBlogComments } from '../utils/useBlogComments';
import { useConnectionState } from '../hooks/useConnectionState';
import { OfflineEntryRefused, enqueueOfflineBlogEntry, flushOfflineBlogEntries, listOfflineBlogEntries } from '../utils/blogOfflineQueue';
import { BlogMediaPreview, resolveMediaAspectRatio } from '../components/BlogMediaPreview';
import BlogConflictBanner, { type BlogConflictLatest } from '../components/BlogConflictBanner';
import BlogReactionBar from '../components/BlogReactionBar';
import BlogContributorStrip from '../components/BlogContributorStrip';
import BlogCommentThread from '../components/BlogCommentThread';
import BlogRichTextEditor from '../components/BlogRichTextEditor';
import BlogMediaMetadataEditor from '../components/BlogMediaMetadataEditor';
import AutoGrowTextInput from '../components/AutoGrowTextInput';
import ConfirmDialog from '../components/ConfirmDialog';
import DayMediaGallery from '../components/DayMediaGallery';
import DayMediaLightbox from '../components/DayMediaLightbox';
import BlogAudiencePicker from '../components/BlogAudiencePicker';
import BlogItemAudienceEditor from '../components/BlogItemAudienceEditor';
import SaveToTripButton from '../components/SaveToTripButton';
import { PRIVATE_BLOG_AUDIENCE, audienceOf, describeAudience, fetchAudienceLists, sameBlogAudience, saveItemAudience } from './audienceLists';
import TripRecapCards from '../components/TripRecapCards';
import BlogDiscoveryPanel from '../components/BlogDiscoveryPanel';
import BlogRatePlaceDialog, { reviewNoteOf, type RateablePlace } from '../components/BlogRatePlaceDialog';
import { canRateItem, normalizeStarRating } from '../utils/votes';
import type { BlogDay } from '../../server/src/blog/types';
import BlogDayPlaceRatings from '../components/BlogDayPlaceRatings';
import BlogAiDraftCard, { hasAiDraftToShow } from '../components/BlogAiDraftCard';
import { blogAiDraftActions, BlogAiDraftDialogs, BlogAiDraftNotice } from '../components/BlogAiDraftControls';
import { isReadyDraft, useAiDrafts } from '../utils/useAiDrafts';
import BlogKeepsakeButton from '../components/BlogKeepsakeButton';
import ActionDropdown, { type DropdownAction } from '../components/ActionDropdown';
import {
  SUPPORTED_MIME_TYPES,
  SUPPORTED_PHOTO_MIME_TYPES,
  SUPPORTED_VIDEO_MIME_TYPES,
  isVideoMimeType,
  guessMimeTypeFromName,
  uploadBlogFiles,
  createBlogMosaic,
  finishBlogUpload,
} from '../utils/blogUpload';
import { convertImageToJpeg, isHeicMimeType, toJpegName } from '../utils/heicToJpeg';
import { actualAudioType, readLocalBlob } from '../utils/localBlob';
import { defaultTemperatureUnitForRegion, formatWeatherFactValue, type TemperatureUnit } from '../utils/temperatureUnit';
import { photoCaptureDay, readImageCaptureMetadata, readNativeExifCapture } from '../utils/exifCapture';
import { pickBlogBrowserMedia } from '../utils/blogBrowserPicker';
import { BlogJournalDetailsEditor, BlogJournalFacts, emptyJournalDetails, type JournalChoice } from '../components/BlogJournalDetails';
import type { JournalDetails } from '../../server/src/blog/types';
import { discardPendingBlogPhotos, isEmptyJournalDraft, loadJournalDraft, loadPendingBlogPhotos, persistPendingBlogPhotos, removeJournalDraft, reopenPendingBlogPhotos, saveJournalDraft } from '../utils/blogJournalDraft';
import AssistantPhotoReview from '../components/AssistantPhotoReview';
import PhotoFirstComposer from '../components/PhotoFirstComposer';
import BlogMosaicDetails from '../components/BlogMosaicDetails';
import BlogMosaicMover from '../components/BlogMosaicMover';
import BlogPhotoSelection, { type PhotoMoveMosaic } from '../components/BlogPhotoSelection';
import type { PhotoBatch } from '../../server/src/blog/photoBatch';
import DropdownOptionButton from '../components/DropdownOptionButton';
import { isTripActiveToday, localDateString } from '../utils/offlineTripCache';
import { trimBlogNoteEnd } from '../utils/trimBlogNoteEnd';
import ReportContentButton from '../components/ReportContentButton';
import { blockPerson, reportContent } from './safety';
import { formatClockTime, formatTimeOfDay } from '../utils/timeFormat';
import { scrollClearanceStyle, usePageScrollClearance } from '../contexts/PageScrollClearanceContext';

// Re-exported for backward compatibility — app/tests/tripBlogMedia.test.ts and any other existing
// consumer imports these names from this file; the actual implementations now live in
// app/components/BlogMediaPreview.tsx and app/utils/blogUpload.ts (the latter shared with the
// share-intent "send to" upload flow — app/utils/incomingShare.ts — so neither tab file nor
// share-intent code duplicates upload logic).
export { BlogMediaPreview, resolveMediaAspectRatio, isVideoMimeType, guessMimeTypeFromName, SUPPORTED_MIME_TYPES };

// BlogRichTextEditor emits HTML (e.g. `<p></p>`) even when the user hasn't
// typed anything, so `.trim()` alone no longer detects an empty entry the
// way it did for the plain TextInput this replaced. Strip tags/entities and
// check what's left.
const isRichTextEmpty = (html) => !String(html || '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
const isUnavailableVoiceNote = (item) =>
  (item?.mediaKind === 'audio' || item?.kindKey === 'media.audio') && (item.state !== 'ready' || !item.primaryUrl);

const isUnfinishedMedia = (item) => item?.state === 'uploading' || item?.state === 'quarantined';

const TripBlogTab = ({ backendUrl, headers, activeTripId, trips = [] as any[], tripEndDate = null as string | null, styles, theme: _providedTheme, readOnly = false, currentUserId = null as string | null, isTripOwnerOrAdmin = false, flights = [] as any[], lodgings = [] as any[], tours = [] as any[], carRentals = [] as any[], focusPhoto = null as { tripId: string; dayDate: string | null; assetId: string | null } | null, onPhotoFocusHandled = () => {}, publicationRequest = null as { tripId: string; preview: boolean } | null, onPublicationRequestHandled = () => {}, autoOpenAddPhotos = false, onAutoOpenHandled = () => {}, autoOpenActivityCapture = null as { date: string; tags: string[] } | null, onAutoOpenActivityCaptureHandled = () => {}, temperatureUnit = defaultTemperatureUnitForRegion() as TemperatureUnit, onChangeTemperatureUnit = null as ((unit: TemperatureUnit) => void) | null, onPlaceRatingSaved = null as (() => void) | null }) => {
  const [currentDay, setCurrentDay] = useState(localTodayDateOnly);
  const finalTripDay = String(tripEndDate ?? trips.find((trip) => trip.id === activeTripId)?.endDate ?? '').slice(0, 10);
  const canReliveTrip = /^\d{4}-\d{2}-\d{2}$/.test(finalTripDay) && currentDay > finalTripDay;
  // The server removes blog days that fall outside the trip's dates, except days that still have
  // posts. Those stay, marked, so changing the dates never deletes anything a traveler wrote.
  const firstTripDay = String(trips.find((trip) => trip.id === activeTripId)?.startDate ?? '').slice(0, 10);
  const isOutsideTripDates = (localDate) =>
    (/^\d{4}-\d{2}-\d{2}$/.test(firstTripDay) && localDate < firstTripDay) || (/^\d{4}-\d{2}-\d{2}$/.test(finalTripDay) && localDate > finalTripDay);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const updateDay = () => {
      setCurrentDay(localTodayDateOnly());
      const now = new Date();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(updateDay, midnight.getTime() - now.getTime() + 100);
    };
    updateDay();
    return () => clearTimeout(timer);
  }, []);
  const _styleTheme = useStyleTheme();
  const scrollClearance = usePageScrollClearance();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const { isPhoneLayout } = useLayoutBreakpoints();
  const { width: viewportWidth } = useWindowDimensions();
  const compactMasthead = viewportWidth < 600;
  // Phase 1 typography (redesign proposal §5) — Fraunces for the masthead title and day
  // headlines, everything else stays on the system font. Loaded here rather than at the app
  // root so this stays scoped to the trip blog; while it loads, headings just render in the
  // system font (no flash of unstyled layout, only of the display face).
  const [fraunceLoaded] = useFonts({ Fraunces_500Medium, Fraunces_600SemiBold, Fraunces_600SemiBold_Italic });
  const displayFont = fraunceLoaded ? themeFontFamilies.display : undefined;
  const displayFontItalic = fraunceLoaded ? themeFontFamilies.displayItalic : undefined;
  const [blog, setBlog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [photoSuggestionsOpen, setPhotoSuggestionsOpen] = useState(false);
  const [postingAllAiDrafts, setPostingAllAiDrafts] = useState(false);
  const [recoveringUpload, setRecoveringUpload] = useState<string | null>(null);
  const [photoUpdate, setPhotoUpdate] = useState<{ tripId: string; assetIds: string[]; scope: string } | null>(null);
  const [voiceUploadFailures, setVoiceUploadFailures] = useState({});
  const [uploadProgress, setUploadProgress] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [limit, setLimit] = useState(7);
  const [cursor, setCursor] = useState(null);
  const [showQuotaModal, setShowQuotaModal] = useState(false);
  const [storagePlans, setStoragePlans] = useState<PlanInfo[]>([]);
  const [addingDay, setAddingDay] = useState(null);
  const [draftId, setDraftId] = useState('');
  const draftOwner = useRef('');
  const [newJournal, setNewJournal] = useState(emptyJournalDetails);
  const [showNewJournal, setShowNewJournal] = useState(false);
  const [editJournal, setEditJournal] = useState<{id:string; details:JournalDetails} | null>(null);
  const [journalBusy, setJournalBusy] = useState(false);
  const [pendingPhotos, setPendingPhotos] = useState(false);
  const [resumePhotos, setResumePhotos] = useState(null);
  const [composerFiles, setComposerFiles] = useState(null); // photo-first composer (A2): picked files awaiting day assignment
  // Quick capture: snap-a-photo-and-dictate-a-caption, available outside edit mode (see
  // quickCapturePhoto below). Holds the freshly uploaded asset while its caption modal is open.
  const [quickCaptureAsset, setQuickCaptureAsset] = useState(null);
  const [quickCapturing, setQuickCapturing] = useState(false);
  const [showPhotoSources, setShowPhotoSources] = useState(false);
  const [pickingBrowserMedia, setPickingBrowserMedia] = useState(false);
  const browserMediaPicker = useRef<AbortController | null>(null);
  const [composerDefaultDay, setComposerDefaultDay] = useState(null); // set when opened from a specific day's button
  const [composerDefaultTags, setComposerDefaultTags] = useState([]);
  // Everything adds to the open trip, except the masthead button and the evening reminder, which use the trip in the dropdown.
  const [composerMosaic, setComposerMosaic] = useState(null); // set when adding photos to one mosaic
  const [composerTripId, setComposerTripId] = useState(null);
  // Destination trip for the "+ Add photos to this trip" flow — defaults to whichever trip is
  // active today, falling back to the app's currently-selected trip, but never overrides an
  // explicit choice the traveler already made from the dropdown this session.
  const [uploadTripId, setUploadTripId] = useState(activeTripId);
  const [showUploadTripDropdown, setShowUploadTripDropdown] = useState(false);
  const uploadTripManuallyPicked = useRef(false);
  useEffect(() => {
    if (uploadTripManuallyPicked.current) return;
    const todaysTrip = trips.find((trip) => isTripActiveToday(trip));
    setUploadTripId(todaysTrip?.id ?? activeTripId);
  }, [trips, activeTripId]);
  const uploadTripsSorted = useMemo(
    () => [...trips].sort((a, b) => String(a.startDate ?? '').localeCompare(String(b.startDate ?? ''))),
    [trips]
  );
  const uploadTrip = uploadTripsSorted.find((trip) => trip.id === uploadTripId) ?? trips.find((trip) => trip.id === uploadTripId);
  const [newBody, setNewBody] = useState('');
  const [newTags, setNewTags] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [publication, setPublication] = useState<BlogPublicationStatus | null>(null);
  const [showPublicPreview, setShowPublicPreview] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [editingDay, setEditingDay] = useState<string | null>(null);
  const [showBlogDetails, setShowBlogDetails] = useState(false);
  const [dayPickerOpen, setDayPickerOpen] = useState(false);
  const [addToDay, setAddToDay] = useState<string | null>(null);
  const [voiceDay, setVoiceDay] = useState<string | null>(null);
  const [focusedStoryItem, setFocusedStoryItem] = useState<string | null>(null);
  const [newNoteAudienceOpen, setNewNoteAudienceOpen] = useState(false);
  const [audienceItem, setAudienceItem] = useState<string | null>(null);
  const [orderNotice, setOrderNotice] = useState('');
  const [ratingTarget, setRatingTarget] = useState<{ date: string; activityId?: string } | null>(null);
  const [savedPlaceRatings, setSavedPlaceRatings] = useState<{ scope: string; stars: Record<string, number> } | null>(null);
  // Days whose new story was typed but not added yet; the text itself is kept by blogJournalDraft.
  const [unfinishedDays, setUnfinishedDays] = useState(new Set<string>());
  const markUnfinished = (dayDate: string, unfinished: boolean) => setUnfinishedDays((current) => {
    if (current.has(dayDate) === unfinished) return current;
    const next = new Set(current);
    if (unfinished) next.add(dayDate); else next.delete(dayDate);
    return next;
  });
  const [openDayComments, setOpenDayComments] = useState(new Set<string>());
  const dayEditButtons = useRef(new Map());
  const readingOffset = useRef(0);
  const editorReturnOffset = useRef(0);
  // load() hands the cache a callback for cached and background copies of the blog, and the cache keeps calling it long
  // after that load finished. Those late calls must judge against the blog as it is now (days paged in, edit mode),
  // not as it was when the callback was made, or a stale first page replaces everything paged in since.
  const blogRef = useRef(blog); blogRef.current = blog;
  const isEditingBlog = Boolean(editMode || editingDay || showBlogDetails);
  const isEditingBlogRef = useRef(isEditingBlog); isEditingBlogRef.current = isEditingBlog;
  const [settingCoverForDay, setSettingCoverForDay] = useState(null);
  const [lightboxDay, setLightboxDay] = useState(null);
  const [lightboxAsset, setLightboxAsset] = useState(null);
  const [notificationReading, setNotificationReading] = useState(false);
  const photoFocusRequest = useRef(null);
  const dayPositions = useRef({});
  const focusedDay = useRef<string | null>(null);
  const [capabilities, setCapabilities] = useState({});
  // null: audience lists are switched off, or not for this reader. The three plain choices still work.
  const [audienceLists, setAudienceLists] = useState(null);
  const [newAudience, setNewAudience] = useState(PRIVATE_BLOG_AUDIENCE);
  const [recap, setRecap] = useState(null);
  const [recapBusy, setRecapBusy] = useState(false);
  const [recapNotice, setRecapNotice] = useState(null);
  const scrollRef = useRef(null);
  const recapY = useRef(0);
  const [metadataBusyAssetId, setMetadataBusyAssetId] = useState(null);
  const [coverProposals, setCoverProposals] = useState({});
  const [reorderBusy, setReorderBusy] = useState(false);
  const [offlineQueueCount, setOfflineQueueCount] = useState(0);
  const [blogPanel, setBlogPanel] = useState<'sharing' | 'discovery' | null>(null);
  const [publicationBusy, setPublicationBusy] = useState(false);
  const draggedItemId = useRef(null);
  // Phase 1 authoring (A3/A4/A5): headline/summary editing, blog masthead editing, and the
  // autosave + conflict-banner replacement for the old Save-button/Alert flow. `drafts` above
  // (item body HTML) stays as-is; these are the parallel per-field draft stores it didn't need
  // until autosave and day/masthead editing existed.
  const autosave = useAutosave();
  // Keyed by localDate. Only populated once a traveler starts editing that day's headline or
  // summary — { headline, summary, baseVersion }. `baseVersion` starts at the day's current
  // updateVersion and is kept in sync with the server's response after every successful save, so
  // the next save in the same session never has to wait on a fresh GET /blog to know what version
  // to send (architecture §4.05).
  const [dayMetaDrafts, setDayMetaDrafts] = useState({});
  const [dayMetaConflicts, setDayMetaConflicts] = useState({});
  // Blog masthead (title/subtitle/introduction) has no optimistic-concurrency contract — see the
  // comment on updateBlogMeta in postgresRepository.ts — so it needs no conflict state, only a
  // draft, initialized lazily the same way.
  const [mastheadDraft, setMastheadDraft] = useState(null);
  // Item-body conflicts, keyed by item.id — the autosave-era replacement for the single
  // `Alert.alert` the old save() threw on any 409, regardless of which item.
  const [itemConflicts, setItemConflicts] = useState({});
  const dayEditor = Boolean(capabilities.trip_blog_day_editor);
  const defaultBlogAudience = dayEditor ? { audience: 'public', audienceListIds: [] } : PRIVATE_BLOG_AUDIENCE;
  const ownStories = (day) => (day?.items ?? []).filter(item => item.kindKey === 'core.text' && item.sourceType !== 'place_rating' && item.authorUserId === currentUserId);
  const canEdit = !readOnly && (dayEditor ? Boolean(editingDay) : editMode);
  const canEditMasthead = !readOnly && (dayEditor ? showBlogDetails : editMode);
  const openDayEditor = (dayDate: string) => {
    if (readOnly || !dayDate || editingDay === dayDate) return;
    if (!editingDay) editorReturnOffset.current = readingOffset.current;
    setEditingDay(dayDate);
  };
  const closeDayEditor = () => {
    if (creating || !editingDay) return;
    const dayDate = editingDay;
    void autosave.flushAll();
    if (addingDay === dayDate) markUnfinished(dayDate, !isRichTextEmpty(newBody));
    setEditingDay(null);
    setVoiceDay(null);
    setFocusedStoryItem(null);
    setAudienceItem(null);
    setStoryStarter(null);
    setAddingDay(null);
    requestAnimationFrame(() => {
      scrollRef.current?.scrollTo({ y: editorReturnOffset.current, animated: false });
      dayEditButtons.current.get(dayDate)?.focus?.({ preventScroll: true });
    });
  };
  const engagement = useBlogEngagement(backendUrl, headers, activeTripId);
  const handleEngagementError = (message) => alertMessage('Trip blog', message || 'Unable to save your reaction');
  // Phase 4 (B2/B11) — day-level comment threads, loaded lazily per day the first time it's
  // rendered (see the effect below), separate from the blog document's own GET/engagement fetch
  // (architecture §5.1: "one request per day, not one per target").
  const comments = useBlogComments(backendUrl, headers, activeTripId);
  const connection = useConnectionState();
  const ai = useAiDrafts({ backendUrl, headers, tripId: activeTripId, enabled: Boolean(!readOnly && capabilities.trip_blog_ai_drafts), offline: connection.status === 'offline', onPosted: () => load(),
    publicView: () => !editMode && blog?.visibilityState === 'public' });
  const handleCommentError = (message) => alertMessage('Trip blog', message || 'Something went wrong');
  const loadedCommentDays = useRef(new Set());
  // Blocking and reporting (docs/social-feed-and-stories-plan.md, step 1). After a block, reload
  // the page and every comment thread already open, so the blocked person's posts disappear.
  const blockCommentAuthor = async (userId, displayName) => {
    await blockPerson(backendUrl, headers, userId);
    await Promise.all(Array.from(loadedCommentDays.current).map((dayDate) => comments.loadDay(dayDate)));
    await load(null, true);
    alertMessage('Blocked', `You blocked ${displayName}. You can unblock them in Account, under Privacy.`);
  };
  const reportBlogTarget = (targetKind, targetId, reason) => reportContent(backendUrl, headers, { targetKind, targetId, tripId: activeTripId, reason });

  const textColor = theme?.colors?.text ?? styles.sectionTitle?.color ?? themeStyle('tabs_tripBlog_189', {  }, (theme ?? _styleTheme));
  const mutedColor = theme?.colors?.textMuted ?? themeStyle('tabs_tripBlog_190', {  }, (theme ?? _styleTheme));
  const surfaceColor = theme?.colors?.surface ?? themeStyle('tabs_tripBlog_191', {  }, (theme ?? _styleTheme));
  const inputColor = theme?.colors?.input ?? surfaceColor;
  const borderColor = theme?.colors?.border ?? themeStyle('tabs_tripBlog_192', {  }, (theme ?? _styleTheme));
  const publicPageUrl = useMemo(() => {
    const path = publication ? (publication.isPublic ? publication.publicPath : null) : blog?.publicPath;
    const publicPath = typeof path === 'string' ? path.trim() : '';
    if (!publicPath) return null;
    const origin = Platform.OS === 'web' && typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://wander-bunnies.com';
    return `${origin.replace(/\/$/, '')}/${publicPath.replace(/^\//, '')}`;
  }, [blog?.publicPath, publication]);
  // A read-only view inside the app is still an authenticated traveler/follower view. It should
  // include the complete shared blog (including linked planned activities and non-public items).
  // Only a genuinely public blog gets the public-only projection. Keeping this distinction here
  // also means the private/pending-consent preview cannot accidentally hide content merely because
  // the user is not currently editing.
  const publicPreview = !editMode && !notificationReading && blog?.visibilityState === 'public';
  // Followers may comment on content they can access. Reactions belong to the reading view,
  // including the authenticated public preview; the server enforces each target's audience.
  const canEngage = !publicPreview;
  const canReact = !editMode;
  // Days that haven't happened yet stay hidden, except the next one, so the traveler can get it
  // ready. A future day that already has posts always shows.
  const nextFutureDay = useMemo(() => (blog?.days || []).map((day) => day.localDate)
    .filter((date) => date > currentDay).sort()[0] ?? null, [blog?.days, currentDay]);
  const visibleDays = useMemo(() => (blog?.days || []).filter((day) =>
    day.localDate <= currentDay || day.localDate === nextFutureDay || day.localDate === addingDay || day.localDate === editingDay || (day.items || []).length > 0 || hasAiDraftToShow(ai, day.localDate),
  ).map((day) => {
    if (editMode) return day;
    const readableMedia = (item) => !isUnfinishedMedia(item) && !isUnavailableVoiceNote(item);
    const readableItems = (day.items || []).filter((item) => {
      if (publicPreview && item.audience && item.audience !== 'public') return false;
      return readableMedia(item);
    }).map((item) => item.kindKey === 'core.gallery'
      ? { ...item, assets: (item.assets || []).filter(readableMedia) }
      : item).filter((item) => item.kindKey !== 'core.gallery' || item.assets.length > 0);
    return { ...day, items: readableItems, activities: publicPreview ? [] : day.activities };
  }).filter((day) => editMode || (!readOnly && dayEditor) || (day.items || []).length > 0 || hasAiDraftToShow(ai, day.localDate)),
  [blog?.days, publicPreview, editMode, currentDay, nextFutureDay, addingDay, editingDay, dayEditor, readOnly, ai.available, ai.drafts, ai.runDays]);

  useEffect(() => { setVoiceUploadFailures({}); }, [activeTripId]);
  const mediaForDay = (day) => (day.items || []).flatMap((item) => {
    if (item.kindKey === 'core.gallery') return (item.assets || []).map((asset) => ({ ...asset, audience: asset.audience ?? item.audience, isGalleryMember: true, mosaicId: item.id }));
    return item.kindKey && item.kindKey.startsWith('media.') ? [item] : [];
  });

  const spotlightForDay = (day) => {
    const ranked = mediaForDay(day).map((item) => ({
      userId: item.uploaderUserId || item.authorUserId,
      total: engagement.getSummary('asset', item.assetId)?.total ?? item.engagement?.reactionTotal ?? 0,
    })).filter((entry) => entry.userId && entry.total > 0).sort((a, b) => b.total - a.total);
    return ranked[0]?.userId ?? null;
  };

  // Fetches each visible day's comment thread once, the first time that day is rendered — never
  // in the public in-app preview, which mirrors the BlogContributorStrip/day-engagement gating
  // just above (no authenticated session's own identity to attach a comment to there).
  useEffect(() => { loadedCommentDays.current.clear(); }, [activeTripId]);
  useEffect(() => {
    if (publicPreview) return;
    for (const day of visibleDays) {
      if (loadedCommentDays.current.has(day.localDate)) continue;
      loadedCommentDays.current.add(day.localDate);
      comments.loadDay(day.localDate).catch(() => { loadedCommentDays.current.delete(day.localDate); });
    }
  }, [visibleDays, publicPreview]);

  // Phase 0 of the visual redesign (docs/trip-blog-social-prd.md §6.2) — the elastic fact strip.
  // Weather/distance/places/media-span were already computed server-side (blogDayFactsService.ts)
  // and simply never reached the UI. Lazy per-day fetch, same shape as the comment-loading effect
  // just above: once per day, skipped entirely for the public in-app preview (no identity to
  // resolve membership against there), and a failure (flag off, rate-limited, etc.) just leaves
  // that day's strip empty rather than surfacing an error — facts are enrichment, never blocking.
  const [dayFacts, setDayFacts] = useState({});
  // Server-projected stops for the device map. Exact for travelers; coarse, opt-in and lodging-free for followers.
  const [dayMapPoints, setDayMapPoints] = useState<Record<string, { precision: 'exact' | 'approximate'; points: Array<{ lat: number; lng: number }> }>>({});
  // The °F/°C switch only shows when there's weather to convert.
  const hasWeatherFacts = useMemo(() => Object.values(dayFacts || {}).some((facts: any) => Array.isArray(facts) && facts.some((fact) => fact.key === 'weather')), [dayFacts]);
  const factScope = JSON.stringify([activeTripId, headers?.Authorization, readOnly]);
  const factScopeRef = useRef(factScope); factScopeRef.current = factScope;
  const mapScope = JSON.stringify([factScope, publicPreview]);
  const mapScopeRef = useRef(mapScope); mapScopeRef.current = mapScope;
  const loadedFactDays = useRef(new Set());
  useEffect(() => { loadedFactDays.current.clear(); setDayFacts({}); }, [factScope]);
  useEffect(() => { setDayMapPoints({}); }, [mapScope]);
  useEffect(() => {
    if (publicPreview) return;
    for (const day of visibleDays) {
      if (loadedFactDays.current.has(day.localDate)) continue;
      loadedFactDays.current.add(day.localDate);
      const requestScope = mapScope;
      fetch(`${backendUrl}/api/trips/${activeTripId}/blog/days/${day.localDate}/facts`, { headers })
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (!data?.facts || factScopeRef.current !== factScope) return;
          setDayFacts((current) => ({ ...current, [day.localDate]: data.facts }));
          if (mapScopeRef.current !== requestScope) return;
          setDayMapPoints((current) => {
            const { [day.localDate]: _previous, ...rest } = current;
            return data.mapPoints?.points?.length ? { ...rest, [day.localDate]: data.mapPoints } : rest;
          });
        })
        .catch(() => { loadedFactDays.current.delete(day.localDate); });
    }
  }, [visibleDays, publicPreview, backendUrl, activeTripId, headers, mapScope]);

  // Phase 5 (A1) — Day Starter. For any day the editing traveler has left empty, ask the server
  // for its one deterministic draft suggestion. Same lazy per-day shape as the facts effect above:
  // 204 (dismissed, or the day already has text) is stored as `null` so we don't ask again, and
  // any failure just leaves the day without a card. Keyed by localDate:
  //   undefined = not asked yet · null = nothing to offer · { draft, sources } = a suggestion.
  // The Day Starter is a draft of the day built from the itinerary. It used to load for every empty
  // day in edit mode, one card per day, which crowded the blog; now it is fetched only when the
  // traveler asks for it from the note editor, and fills that editor instead of posting directly.
  const [dayStarterBusy, setDayStarterBusy] = useState(null);
  const [dayStarterNotice, setDayStarterNotice] = useState(null);
  const [storyStarter, setStoryStarter] = useState<{ dayDate: string; body: string } | null>(null);
  // The note editor reads its content only when it opens, so filling it (a draft, a writing prompt)
  // reopens it with the new text.
  const [composerRevision, setComposerRevision] = useState(0);
  const fillComposer = (html) => { setNewBody(html); setComposerRevision((revision) => revision + 1); };
  const draftFromItinerary = async (dayDate) => {
    setDayStarterBusy(dayDate);
    setDayStarterNotice(null);
    setStoryStarter(null);
    const scope = blogReadScopeRef.current;
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/days/${dayDate}/starter?${dayEditor ? 'story=1' : 'completed=1'}`, { headers });
      const data = response.ok && response.status !== 204 ? await response.json().catch(() => null) : null;
      if (scope !== blogReadScopeRef.current) return;
      if (dayEditor && data?.draft) { setStoryStarter({ dayDate, body: String(data.draft) }); return; }
      if (!data?.draft) {
        setDayStarterNotice({ dayDate, message: dayEditor ? 'There are no planned activities to draft from.' : 'Nothing on this day is marked Completed yet, so there is nothing to draft from.' });
        return;
      }
      const paragraphs = String(data.draft).split(/\n+/).map((line) => line.trim()).filter(Boolean)
        .map((line) => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`);
      setNewAudience(PRIVATE_BLOG_AUDIENCE);
      fillComposer(paragraphs.join(''));
    } catch {
      setDayStarterNotice({ dayDate, message: 'Could not build a draft. Please try again.' });
    } finally {
      setDayStarterBusy(null);
    }
  };

  // The server refuses a fact from a cancelled item.
  const offered = (row) => row.status !== 'Cancelled';
  const choices = useMemo<JournalChoice[]>(() => [
    ...tours.filter(offered).map(row => ({ sourceId:String(row.id), kind:'activity' as const, label:String(row.name || 'Activity').slice(0,120), description:row.date ? row.name + ' · ' + row.date : row.name })),
    ...flights.filter(offered).map(row => ({ sourceId:String(row.id), kind:'transport' as const, label:String(row.transferType || 'Transfer'), description:'Transfer · ' + String(row.departureDate ?? '') })),
    ...lodgings.filter(offered).map(row => ({ sourceId:String(row.id), kind:'stay' as const, label:'Overnight stay', description:String(row.name || 'Stay') + ' · ' + String(row.check_in_date ?? '').slice(0,10) })),
  ], [tours, flights, lodgings]);

  const openNoteComposer = async (dayDate, recapNote = false) => {
    const scope = blogReadScopeRef.current;
    if (addingDay && (!dayEditor || addingDay === dayDate)) {
      if (recapNote) { setNewJournal(current => ({...current,recap:true})); setShowNewJournal(true); }
      scrollRef.current?.scrollTo({ y: dayPositions.current[addingDay] ?? 0, animated:true });
      return;
    }
    const saved = currentUserId && activeTripId ? await loadJournalDraft(currentUserId, activeTripId, dayEditor ? dayDate : undefined) : null;
    const draft = saved && !isEmptyJournalDraft(saved) ? saved : null;
    if (scope !== blogReadScopeRef.current) return;
    let draftDay = draft?.dayDate ?? dayDate;
    if (!blog?.days?.some(day => day.localDate === draftDay)) {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog?date=${encodeURIComponent(draftDay)}`, { headers }).catch(() => null);
      const result = response?.ok ? await response.json().catch(() => null) : null;
      if (scope !== blogReadScopeRef.current) return;
      const selectedDay = result?.days?.find(day => day.localDate === draftDay);
      if (selectedDay) {
        setBlog(current => current && !current.days.some(day => day.localDate === selectedDay.localDate)
          ? { ...current, days:[...current.days, selectedDay].sort((a,b) => a.localDate.localeCompare(b.localDate)) }
          : current);
      } else if (draft && !result) {
        alertMessage('Trip blog','This draft’s day could not be opened. Try again when the trip is available.');
        return;
      } else {
        // The day left the trip. Keep what was written and put it on the day that was asked for.
        draftDay = blog?.days?.some(day => day.localDate === dayDate) ? dayDate : blog?.days?.[blog.days.length - 1]?.localDate;
        if (!draftDay) return;
        if (draft) alertMessage('Trip blog',`Your draft was for ${formatDateLong(draft.dayDate)}, which is no longer in this trip. It is now on ${formatDateLong(draftDay)}.`);
      }
    }
    draftOwner.current = currentUserId + ':' + activeTripId;
    if (!dayEditor && dayPositions.current[draftDay] == null) focusedDay.current = draftDay;
    setDraftId(draft?.idempotencyKey ?? createIdempotencyKey('journal'));
    setNewTags(draft?.tags ?? '');
    setNewAudience(draft?.audience ?? defaultBlogAudience);
    setNewNoteAudienceOpen(false);
    const journal = draft?.journalDetails ?? emptyJournalDetails();
    setNewJournal(recapNote ? {...journal,recap:true} : journal);
    setShowNewJournal(Boolean(recapNote || journal.facts.length || journal.recap));
    if (dayEditor) openDayEditor(draftDay);
    setAddingDay(draftDay);
    fillComposer(draft?.body ?? '');
    if (!dayEditor && dayPositions.current[draftDay] != null) scrollRef.current?.scrollTo({ y:dayPositions.current[draftDay], animated:true });
  };

  useEffect(() => {
    if (!addingDay || !draftId || !currentUserId || !activeTripId || !canEdit || creating || draftOwner.current !== currentUserId + ':' + activeTripId) return;
    const captured = { dayDate:addingDay, body:newBody, tags:newTags, audience:newAudience, journalDetails:newJournal, idempotencyKey:draftId };
    if (isEmptyJournalDraft(captured)) void removeJournalDraft(currentUserId, activeTripId, dayEditor ? addingDay : undefined).catch(() => undefined);
    else void saveJournalDraft(currentUserId, activeTripId, captured, dayEditor ? addingDay : undefined).catch(() => undefined);
  }, [addingDay,draftId,currentUserId,activeTripId,canEdit,creating,newBody,newTags,newAudience,newJournal]);

  const beginEditingDay = (day, focusStory = false) => {
    openDayEditor(day.localDate);
    const own = ownStories(day);
    if (own.length) {
      if (focusStory) setFocusedStoryItem(own[0].id);
      // Text typed before the traveler had a story here is still theirs to finish.
      if (currentUserId && activeTripId) void loadJournalDraft(currentUserId, activeTripId, day.localDate)
        .then(draft => { if (draft && !isEmptyJournalDraft(draft)) return openNoteComposer(day.localDate); }).catch(() => undefined);
    } else void openNoteComposer(day.localDate);
  };

  const saveExistingJournal = async (item) => {
    if (!editJournal || editJournal.id !== item.id) return;
    setJournalBusy(true);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items/${item.id}`, {
        method:'PATCH',headers:{...headers,'Content-Type':'application/json'},
        body:JSON.stringify({version:item.version,journalDetails:editJournal.details}),
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 409) await load();
      if (!response.ok) throw new Error(result.error || 'Could not save planning facts');
      setEditJournal(null);
      await load();
    } catch (error) { alertMessage('Trip blog',error.message); }
    finally { setJournalBusy(false); }
  };

  // Deleting a post or a photo asks first: one tap used to remove it with no way back.
  const [pendingRemoval, setPendingRemoval] = useState(null);
  const [removalError, setRemovalError] = useState(null);

  // Phase 1 masthead stat row (redesign proposal — "a real masthead... a small stat row").
  // Day/photo/contributor counts come straight from what's already loaded; distance is
  // best-effort, summed from whichever days' fact strips have resolved so far (parsed back out
  // of the formatted "approx. N km" string rather than adding a second endpoint for one number)
  // — so it fills in progressively and is simply absent, not zero, until at least one day's
  // facts have loaded.
  const tripStats = useMemo(() => {
    const media = visibleDays.flatMap(mediaForDay);
    const photoCount = media.filter((item) => item.mediaKind === 'photo' || item.kindKey === 'media.photo').length;
    const videoCount = media.filter((item) => item.mediaKind === 'video' || item.kindKey === 'media.video').length;
    const contributorIds = new Set();
    visibleDays.forEach((day) => (day.contributors || []).forEach((c) => c.userId && contributorIds.add(c.userId)));
    let distanceKm = 0;
    let hasDistance = false;
    Object.values(dayFacts).forEach((facts: any) => {
      const distanceFact = (facts || []).find((f) => f.key === 'distance');
      const match = distanceFact ? String(distanceFact.value).match(/([\d.]+)\s*km/) : null;
      if (match) { distanceKm += parseFloat(match[1]); hasDistance = true; }
    });
    return {
      dayCount: visibleDays.length,
      photoCount,
      videoCount,
      contributorCount: contributorIds.size,
      distanceKm: hasDistance ? Math.round(distanceKm) : null,
    };
  }, [visibleDays, dayFacts]);

  // Phase 2 route map (redesign proposal §4 "day map... prominent, not utility-panel placement";
  // notes §"Give the trip route... prominent placement") — the whole-trip counterpart to the
  // per-day map already shipped in overview.tsx's day-detail view. Same TripDayMap component,
  // same GET /api/maps/trip-day endpoint, same point-building pattern, just built from every
  // flight/lodging/activity/car-rental in the trip instead of one day's — no new backend work.
  const tripMapPoints = useMemo(() => {
    const points: TripMapPoint[] = [];
    (flights || []).forEach((f: any) => {
      if (f.departure_location) points.push({ kind: 'flight', address: f.departure_location });
      if (f.arrival_location) points.push({ kind: 'flight', address: f.arrival_location });
    });
    (lodgings || []).forEach((l: any) => {
      if (l.address) points.push({ kind: 'lodging', address: l.address });
    });
    (tours || []).forEach((t: any) => {
      if (t.startLocation) points.push({ kind: 'activity', address: t.startLocation });
    });
    (carRentals || []).forEach((r: any) => {
      if (r.pickupLocation) points.push({ kind: 'car_rental', address: r.pickupLocation });
      if (r.dropoffLocation && r.dropoffLocation !== r.pickupLocation) {
        points.push({ kind: 'car_rental', address: r.dropoffLocation });
      }
    });
    return points;
  }, [flights, lodgings, tours, carRentals]);

  const blogReadScope = `${backendUrl}:${activeTripId}:${JSON.stringify(headers)}`;
  const blogReadScopeRef = useRef(blogReadScope); blogReadScopeRef.current = blogReadScope;
  // Only acknowledgements of our own writes may advance a queued edit's version.
  const savedEditVersions = useMemo(() => new Map<string, number>(), [blogReadScope]);
  const load = async (nextCursor = null, silent = false) => {
    if (!activeTripId) return;
    const isCurrent = () => blogReadScopeRef.current === blogReadScope;
    if (!silent) setLoading(true);
    try {
      // On a refresh (no cursor — e.g. after any mutation), re-request every day the user has
      // already paged in, so a small edit doesn't collapse the list back to the first page and
      // lose their scroll context. Cursor-paged "Load more" keeps using the page size.
      const loadedCount = blogRef.current?.days?.length ?? 0;
      const effectiveLimit = nextCursor ? limit : Math.max(limit, loadedCount);
      const params = new URLSearchParams({ limit: String(effectiveLimit) });
      if (nextCursor) params.set('cursor', nextCursor);
      const reactionEpochAtRequest = engagement.getMutationEpoch();
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog?${params.toString()}`, { headers, isCurrent, onUnavailable: () => { if (isCurrent()) setBlog(null); },
        onCached: data => {
          if (!isCurrent() || nextCursor || isEditingBlogRef.current || !Array.isArray(data?.days)) return;
          // Never trade days already on screen for a shorter cached page ("Load more days" then a save).
          if (data.days.length < (blogRef.current?.days?.length ?? 0)) return;
          setBlog(data); engagement.seedFromBlog(data, reactionEpochAtRequest);
          const last = data.days[data.days.length - 1];
          setCursor(data.days.length >= effectiveLimit && last ? last.localDate : null);
        },
      });
      if ([401, 402, 403, 404].includes(response.status) && isCurrent()) setBlog(null);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to load the trip blog');
      const data = await response.json();
      if (!isCurrent()) return;
      const days = Array.isArray(data.days) ? data.days : [];
      setBlog((current) => {
        if (!nextCursor || !current) return data;
        return { ...data, days: [...new Map([...current.days, ...days].map(day => [day.localDate, day])).values()].sort((a, b) => a.localDate.localeCompare(b.localDate)) };
      });
      // Seeds the normalized engagement store from this response's embedded `engagement` fields
      // (architecture §5.4) — never a second fetch. A no-op object when the reactions flag is
      // off, since the field is simply absent from `data` in that case.
      engagement.seedFromBlog(data, reactionEpochAtRequest);
      const lastDay = days[days.length - 1];
      setCursor(days.length >= effectiveLimit && lastDay ? lastDay.localDate : null);
    } catch (error) {
      if (!silent && isCurrent() && error.name !== 'AbortError') alertMessage('Trip blog', error.message || 'Unable to load the trip blog');
    } finally {
      if (!silent && isCurrent()) setLoading(false);
    }
  };

  useEffect(() => {
    if (!focusPhoto || focusPhoto.tripId !== activeTripId || loading || !blog) return;
    const key = `${blogReadScope}:${focusPhoto.assetId ?? focusPhoto.dayDate}`;
    if (photoFocusRequest.current === key) return;
    photoFocusRequest.current = key;
    let live = true;
    const focus = async () => {
      try {
        if (focusPhoto.dayDate && !blog.days.some(day => day.localDate === focusPhoto.dayDate)) {
          const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog?date=${encodeURIComponent(focusPhoto.dayDate)}`, { headers });
          if (!response.ok) throw new Error('These photos are no longer available.');
          const data = await response.json();
          if (!live || blogReadScopeRef.current !== blogReadScope) return;
          setBlog(current => ({ ...current, days: [...new Map([...current.days, ...(data.days || [])].map(day => [day.localDate, day])).values()].sort((a, b) => a.localDate.localeCompare(b.localDate)) }));
        }
        if (!live || blogReadScopeRef.current !== blogReadScope) return;
        setNotificationReading(true);
        if (focusPhoto.assetId) {
          setLightboxAsset(focusPhoto.assetId);
          setLightboxDay(focusPhoto.dayDate);
        } else {
          // A day opened from the Home feed. Days above it can still be growing, so keep to it briefly.
          focusedDay.current = focusPhoto.dayDate;
          setTimeout(() => { focusedDay.current = null; }, 2000);
        }
        scrollRef.current?.scrollTo({ y: Math.max(0, (dayPositions.current[focusPhoto.dayDate] || 0) - 16), animated: true });
        onPhotoFocusHandled();
      } catch (error) {
        if (live && blogReadScopeRef.current === blogReadScope) { alertMessage(focusPhoto.assetId ? 'New trip photos' : 'Trip blog', error.message); onPhotoFocusHandled(); }
      }
    };
    void focus();
    return () => { live = false; if (photoFocusRequest.current === key) photoFocusRequest.current = null; };
  }, [focusPhoto, loading, blogReadScope]);

  useBlogMediaUrlRefresh(blog, () => load(null, true));

  const loadCapabilities = async () => {
    if (!activeTripId) return;
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/capabilities`, { headers });
      if (response.ok) {
        const data = await response.json();
        setCapabilities({ ...(data.features || {}), limits: data.limits || {} });
      }
    } catch {
      setCapabilities({});
    }
  };

  // Lists are private to their owner, so the page only ever loads the reader's own.
  const canChooseAudience = Boolean(capabilities.blog_audience_lists && !readOnly && (!publicPreview || ai.available));
  useEffect(() => {
    if (!canChooseAudience) { setAudienceLists(null); return undefined; }
    let live = true;
    fetchAudienceLists(backendUrl, headers).catch(() => []).then((rows) => { if (live) setAudienceLists(rows); });
    return () => { live = false; };
  }, [canChooseAudience, backendUrl, currentUserId]);
  const changeItemAudience = async (item, next) => {
    await saveItemAudience(backendUrl, headers, activeTripId, item.blogItemId ?? item.id, next);
    await load();
  };

  const RECAP_MAX_POLLS = 20;
  const loadRecap = async (attempt = 0) => {
    if (!canReliveTrip || (recapBusy && attempt === 0)) return;
    setRecapBusy(true);
    if (attempt === 0) setRecapNotice('Building your recap — this can take up to a minute…');
    let retryScheduled = false;
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/recap`, { headers });
      const data = await response.json().catch(() => ({}));
      if (response.status === 202) {
        if (attempt < RECAP_MAX_POLLS) {
          retryScheduled = true;
          setTimeout(() => { void loadRecap(attempt + 1); }, Math.min(3000, Math.max(1000, Number(data.retryAfterSeconds || 1) * 1000)));
        } else {
          setRecapNotice('Still building — give it a moment and tap “Relive this trip” again.');
        }
        return;
      }
      if (!response.ok || !data.recap) throw new Error(data.error || 'Unable to build the trip recap');
      setRecap(data.recap);
      try {
        const mapsResponse = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/maps`, { headers, cache: 'no-store' });
        if (mapsResponse.ok && mapScopeRef.current === mapScope) { const maps = await mapsResponse.json(); if (mapScopeRef.current !== mapScope) return; setDayMapPoints(Object.fromEntries((maps.days || []).map(day => [day.dayDate, day.mapPoints]))); }
      } catch { /* The recap remains useful without a map. */ }
      setRecapNotice(null);
      // Bring the freshly-built card into view — otherwise it just appears somewhere off-screen.
      setTimeout(() => { try { scrollRef.current?.scrollTo({ y: Math.max(0, recapY.current - 24), animated: true }); } catch {} }, 120);
    } catch (error) {
      setRecapNotice(null);
      alertMessage('Trip recap', error.message || 'Unable to build the trip recap');
    } finally {
      if (!retryScheduled) setRecapBusy(false);
    }
  };

  const saveMediaMetadata = async (item, patch) => {
    setMetadataBusyAssetId(item.assetId);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/media/${item.assetId}/metadata`, {
        method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to save photo details');
      await load();
    } finally { setMetadataBusyAssetId(null); }
  };

  const suggestMediaMetadata = async (item) => {
    setMetadataBusyAssetId(item.assetId);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/media/${item.assetId}/suggest-caption`, { method: 'POST', headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to suggest a caption');
      return data;
    } finally { setMetadataBusyAssetId(null); }
  };

  // Dictated caption (A9 voice-caption feature): the recorded clip is sent straight through for
  // transcription + AI cleanup and is never persisted as its own blog media asset — it only ever
  // populates this photo's caption draft, same as suggestMediaMetadata above.
  const transcribeMediaCaption = async (item, recording) => {
    setMetadataBusyAssetId(item.assetId);
    try {
      const formData = new FormData();
      if (Platform.OS === 'web') {
        // RN's { uri, name, type } FormData file convention (the else branch below) is native-only
        // -- on web, FormData.append just serializes that plain object into a string field instead
        // of attaching real file bytes, so the server's multer middleware never sees a file at all
        // ("An audio recording is required"). Found via manual testing on web, not previously
        // exercised there. fetch() the blob: URI to get a real Blob, then append(name, blob,
        // filename) -- that's what actually attaches bytes to the multipart body in a browser.
        const audioBlob = recording.blob ?? await readLocalBlob(recording.uri);
        formData.append('audio', audioBlob, recording.name || 'caption-recording.m4a');
      } else {
        formData.append('audio', {
          uri: recording.uri,
          name: recording.name || 'caption-recording.m4a',
          type: recording.mimeType || 'audio/m4a',
        } as any);
      }
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/media/${item.assetId}/transcribe-caption`, {
        method: 'POST',
        headers,
        body: formData,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to transcribe the recording');
      return data;
    } finally { setMetadataBusyAssetId(null); }
  };

  const loadCoverProposal = async (dayDate) => {
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/days/${dayDate}/cover-proposal`, { headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to choose the most-loved photo');
      setCoverProposals((current) => ({ ...current, [dayDate]: data.proposal || null }));
    } catch (error) { alertMessage('Photo of the day', error.message || 'Unable to choose a photo'); }
  };

  const persistItemOrder = async (ids) => {
    setReorderBusy(true);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items/reorder`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ itemIds: ids }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to reorder entries');
      await load();
      setOrderNotice('Day order updated');
    } catch (error) { alertMessage('Trip blog', error.message || 'Unable to reorder entries'); }
    finally { setReorderBusy(false); }
  };

  // The day shows its text, mosaics, other media and voice notes as separate groups, so the day editor
  // moves an entry past the next one in its own group; swapping with anything else would change nothing on screen.
  const orderGroup = (item) => item.kindKey === 'core.text' ? 'text' : item.kindKey === 'core.gallery' ? 'mosaic'
    : item.mediaKind === 'audio' || item.kindKey === 'media.audio' ? 'voice' : 'media';
  const moveTarget = (day, item, offset): number => {
    const items = day.items || [];
    const from = items.findIndex((entry) => entry.id === item.id);
    if (from < 0) return -1;
    if (!dayEditor) return from + offset;
    for (let index = from + offset; index >= 0 && index < items.length; index += offset) {
      if (orderGroup(items[index]) === orderGroup(items[from])) return index;
    }
    return -1;
  };

  const moveItem = async (day, item, offset) => {
    if (reorderBusy) return;
    const ids = (day.items || []).map((entry) => entry.id);
    const from = ids.indexOf(item.id);
    const to = moveTarget(day, item, offset);
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await persistItemOrder(ids);
  };

  const dropItem = async (day, targetItem) => {
    const sourceId = draggedItemId.current;
    draggedItemId.current = null;
    if (!sourceId || sourceId === targetItem.id || reorderBusy) return;
    const ids = (day.items || []).map((entry) => entry.id);
    const sourceIndex = ids.indexOf(sourceId);
    const targetIndex = ids.indexOf(targetItem.id);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const [moved] = ids.splice(sourceIndex, 1);
    ids.splice(targetIndex, 0, moved);
    await persistItemOrder(ids);
  };

  // R5: a traveler who joined after the blog went public gets the "now public" notice on their first visit (once per trip).
  const noticedTripRef = useRef<string | null>(null);
  const loadPublicationStatus = async () => {
    if (!activeTripId || readOnly) return;
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/publication/status`, { headers, cache: 'no-store', isCurrent: () => blogReadScopeRef.current === blogReadScope });
      if (blogReadScopeRef.current !== blogReadScope) return;
      if (response.status === 404) {
        setPublication(null);
        return;
      }
      if (!response.ok) return;
      const status = await response.json();
      if (blogReadScopeRef.current !== blogReadScope) return;
      setPublication(status);
      if (!readOnly && status?.isPublic && noticedTripRef.current !== activeTripId) {
        noticedTripRef.current = activeTripId;
        void fetch(`${backendUrl}/api/trips/${activeTripId}/blog/publication/notice`, { method: 'POST', headers })
          .then(async response => {
            if (!response.ok || !(await response.json()).sent) throw new Error('Notice not recorded');
          }).catch(() => {
            if (noticedTripRef.current === activeTripId) noticedTripRef.current = null;
          });
      }
    } catch {
      // Publication controls are supplementary; keep the blog usable if status is unavailable.
    }
  };

  const refreshBlogAndPublication = async () => {
    await Promise.all([load(), loadPublicationStatus()]);
  };

  const publicationAction = async (action: BlogPublicationAction) => {
    if (readOnly || !publication?.actions?.includes(action) || publicationBusy) return;
    if (action === 'preview') { setShowPublicPreview(true); return; }
    if (action === 'view') { if (publicPageUrl) await Linking.openURL(publicPageUrl).catch(() => alertMessage('Trip blog', 'Unable to open the public blog.')); return; }
    if (action === 'copy_link') {
      if (publicPageUrl) {
        const copied = await copyToClipboard(publicPageUrl);
        alertMessage('Public blog link', copied === 'copied' ? 'Link copied.' : publicPageUrl);
      }
      return;
    }
    setPublicationBusy(true);
    try {
      const publish = action === 'make_public_now';
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/publication/${publish ? 'request' : 'privacy'}`, {
        method: publish ? 'POST' : 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(publish ? {} : action === 'make_private' ? { optOut: true } : { optOut: false, optIn: true }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to update public viewing.');
      if (blogReadScopeRef.current === blogReadScope) await refreshBlogAndPublication();
    } catch (error) {
      if (blogReadScopeRef.current === blogReadScope) { alertMessage('Trip blog', error.message); void loadPublicationStatus(); }
    } finally {
      if (blogReadScopeRef.current === blogReadScope) setPublicationBusy(false);
    }
  };

  // Pull-to-refresh: the blog keeps its bounce even when the days fit the screen, so a pull always reloads.
  const [pullRefreshing, setPullRefreshing] = useState(false);
  const onPullRefresh = () => {
    setPullRefreshing(true);
    void refreshBlogAndPublication().finally(() => setPullRefreshing(false));
  };

  // Followers' approximate maps: off until a traveler has seen exactly what would be shown.
  const [mapPreview, setMapPreview] = useState<Array<{ dayDate: string; points: Array<{ lat: number; lng: number }> }> | null>(null);
  const [mapShareBusy, setMapShareBusy] = useState(false);
  const [mapShareNotice, setMapShareNotice] = useState('');
  useEffect(() => { setMapPreview(null); setMapShareNotice(''); }, [activeTripId]);
  const loadMapPreview = async () => {
    if (!activeTripId || mapShareBusy) return;
    setMapShareBusy(true);
    setMapShareNotice('');
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/map-sharing-preview`, { headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to build the preview');
      setMapPreview(Array.isArray(data.days) ? data.days : []);
    } catch (error) {
      setMapShareNotice(error.message || 'Unable to build the preview');
    } finally {
      setMapShareBusy(false);
    }
  };
  const setSharedMap = async (enabled) => {
    if (!activeTripId || readOnly || mapShareBusy) return;
    // Consent is informed: turning sharing on requires a preview that actually shows something.
    if (enabled && !mapPreview?.length) return;
    setMapShareBusy(true);
    setMapShareNotice('');
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sharedMapEnabled: enabled }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to update map sharing');
      setMapShareNotice(enabled ? 'Followers can now see approximate day maps.' : 'Followers no longer see day maps.');
      if (!enabled) setMapPreview(null);
      await refreshBlogAndPublication();
    } catch (error) {
      setMapShareNotice(error.message || 'Unable to update map sharing');
    } finally {
      setMapShareBusy(false);
    }
  };

  // Whether newly uploaded photos keep where they were taken. Not retroactive (server enforces at upload time).
  const [photoLocationBusy, setPhotoLocationBusy] = useState(false);
  const [photoLocationNotice, setPhotoLocationNotice] = useState('');
  const setPhotoLocation = async (enabled) => {
    if (!activeTripId || readOnly || photoLocationBusy) return;
    setPhotoLocationBusy(true);
    setPhotoLocationNotice('');
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog`, {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ photoLocationEnabled: enabled }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to update photo locations');
      setPhotoLocationNotice(enabled ? 'Photos you add from now on will keep where they were taken.' : 'Photos you add from now on will not keep their location.');
      await refreshBlogAndPublication();
    } catch (error) {
      setPhotoLocationNotice(error.message || 'Unable to update photo locations');
    } finally {
      setPhotoLocationBusy(false);
    }
  };

  // Offered when a day couldn't be drafted: the same note composer, filled from its Completed items.
  const writeFromItinerary = async (dayDate) => {
    if (dayEditor) openDayEditor(dayDate);
    else setEditMode(true);
    await openNoteComposer(dayDate);
    await draftFromItinerary(dayDate);
  };
  // Only for someone who asked us to keep locations, so its absence is news to them.
  const noPhotoLocations = (files) => {
    const photos = files.filter((file) => !isVideoMimeType(file.mimeType));
    return Boolean(ai.available && ai.consent?.allowed && ai.consent.keepLocations && photos.length && photos.every((file) => file.capturedLat == null));
  };
  const NO_LOCATION_NOTICE = 'These photos have no location. AI Draft will use your itinerary instead.';

  const toggleEditMode = () => {
    setEditMode((current) => {
      if (current) {
        setAddingDay(null);
        setNewBody('');
        setDrafts({});
        setDayMetaDrafts({});
        setDayMetaConflicts({});
        setMastheadDraft(null);
        setItemConflicts({});
        // FR-A5.1's "on tab change" flush — leaving edit mode is the in-tab equivalent of
        // switching away, so anything still debouncing gets one last chance to land rather than
        // being silently cancelled by the draft-state clears above.
        void autosave.flushAll();
      }
      return !current;
    });
  };

  // Opens the OS file picker (web) or the phone's photo library (native), both configured for
  // multi-select of photos AND videos in one action. Returns a normalized array of { blob,
  // mimeType, size, name } regardless of platform so the upload loop below doesn't need to know
  // which one ran.
  const pickMediaFiles = async (takeBrowserPhoto = false) => {
    if (Platform.OS === 'web') {
      browserMediaPicker.current?.abort();
      const request = new AbortController();
      browserMediaPicker.current = request;
      setPickingBrowserMedia(true);
      try {
        return await pickBlogBrowserMedia(request.signal, takeBrowserPhoto);
      } catch {
        alertMessage('Add photos', 'The browser could not read the selected files. Try selecting them again.');
        return [];
      } finally {
        if (browserMediaPicker.current === request) {
          browserMediaPicker.current = null;
          setPickingBrowserMedia(false);
        }
      }
    }

    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      alertMessage('Photo library access needed', 'Allow photo library access in Settings to add photos or videos to this trip blog.');
      return [];
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      // `MediaTypeOptions` is deprecated in favor of this array form as of expo-image-picker ~17.
      mediaTypes: ['images', 'videos'],
      allowsMultipleSelection: true,
      quality: 1,
      exif: true, // capture time/location for the photo-first composer (A2)
      // iPhone camera-roll photos are HEIC, which the blog can't store or show in browsers. The
      // picker's default ("current") hands over that original file; "compatible" has iOS
      // transcode it to JPEG (and HEVC video to H.264) as it's picked. iOS 14+; ignored elsewhere.
      preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
    });
    if (result.canceled || !result.assets?.length) return [];
    return Promise.all(result.assets.map(async (asset) => {
      let mimeType = asset.mimeType || guessMimeTypeFromName(asset.fileName);
      let uri = asset.uri;
      let name = asset.fileName ?? null;
      // Fallback for anything still HEIC/HEIF (e.g. Android, or iOS older than 14): convert here.
      // EXIF was already read from the picker result, so capture time/location survive.
      if (isHeicMimeType(mimeType, name)) {
        const jpegUri = await convertImageToJpeg(uri).catch(() => null);
        if (jpegUri) {
          uri = jpegUri;
          mimeType = 'image/jpeg';
          name = toJpegName(name);
        }
      }
      const response = await fetch(uri);
      const blob = await response.blob();
      const pickerCapture = readNativeExifCapture(asset.exif);
      const fileCapture = pickerCapture.capturedAt ? {} : await readImageCaptureMetadata(blob, mimeType ?? undefined);
      const capture = { ...fileCapture, ...pickerCapture };
      const converted = uri !== asset.uri;
      return { blob, mimeType, size: converted ? blob.size : (asset.fileSize ?? blob.size), name: name ?? (isVideoMimeType(mimeType) ? 'video' : 'photo'), previewUri: uri ?? null, ...capture };
    }));
  };

  // Photo-first composer (A2): pick once, sort by day, commit as a batch. The per-day
  // "+ Photo/Video" button (handleUpload) stays for adding to one specific day.
  const openPhotoComposer = async (defaultDayDate = null, defaultTags = [], targetTripId = activeTripId, mosaic = null, { takeBrowserPhoto = false } = {}) => {
    // Guard: a bare onPress={openPhotoComposer} would hand us the press event here.
    const forDay = typeof defaultDayDate === 'string' ? defaultDayDate : null;
    if (readOnly) return;
    if (pendingPhotos && targetTripId === activeTripId) { alertMessage('Add photos','Resume or discard the saved upload first.'); return; }
    const picked = await pickMediaFiles(takeBrowserPhoto).catch(() => {
      alertMessage('Add photos', 'The selected photos could not be read. Try selecting them again.');
      return [];
    });
    if (!picked.length) return;
    const supported = picked.filter((file) => file.size > 0 && SUPPORTED_MIME_TYPES.includes(file.mimeType));
    if (!supported.length) {
      alertMessage('Add photos', 'Choose JPEG or PNG photos, or MP4, MOV or WebM videos. If your browser cannot open an HEIC photo, export it as JPEG first.');
      return;
    }
    const skipped = picked.length - supported.length;
    if (skipped) alertMessage('Add photos', `${skipped} selected ${skipped === 1 ? 'file could' : 'files could'} not be added. Review the remaining files below.`);
    setComposerTripId(targetTripId);
    setComposerMosaic(mosaic);
    setComposerDefaultDay(forDay);
    setComposerDefaultTags(Array.isArray(defaultTags) ? defaultTags.map((tag) => String(tag).trim()).filter(Boolean) : []);
    try {
      const identified = supported.map(file => ({ ...file, uploadKey: createIdempotencyKey('blog-photo') }));
      setComposerFiles(identified.map(file => ({
        ...file,
        previewUri: Platform.OS === 'web' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(file.blob)
          : file.previewUri,
      })));
    } catch {
      alertMessage('Add photos', 'The browser could not prepare these photos. Try selecting them again.');
    }
  };
  const closePhotoComposer = () => { setResumePhotos(null); setComposerMosaic(null); setComposerFiles(null); setComposerTripId(null); setComposerDefaultDay(null); setComposerDefaultTags([]); };

  useEffect(() => {
    let current = true;
    setPendingPhotos(false);
    setShowPhotoSources(false);
    closePhotoComposer();
    if (currentUserId && activeTripId) void loadPendingBlogPhotos(currentUserId,activeTripId).then(draft => {
      if (current) setPendingPhotos(Boolean(draft));
    });
    return () => { current = false; browserMediaPicker.current?.abort(); };
  }, [currentUserId,activeTripId]);

  const recoverPhotos = async () => {
    const scope = blogReadScopeRef.current;
    try {
      const draft = await reopenPendingBlogPhotos(currentUserId,activeTripId);
      if (!draft || scope !== blogReadScopeRef.current) return;
      setComposerDefaultTags(draft.tags);
      setResumePhotos({ days:draft.photos.map(photo => photo.dayDate), audience:draft.audience, mosaics:draft.mosaics });
      setComposerMosaic(draft.mosaics?.existing ?? null);
      setComposerFiles(draft.files);
    } catch (error) { alertMessage('Add photos',error.message); }
  };

  const discardPhotos = async () => {
    try {
      await discardPendingBlogPhotos(currentUserId,activeTripId);
      setPendingPhotos(false);
    } catch (error) { alertMessage('Add photos',error.message); }
  };

  // Add actions enter authoring before the photo effect waits for editable days.
  useEffect(() => {
    if (readOnly || !blog?.days?.length || (!autoOpenAddPhotos && !autoOpenActivityCapture?.date)) return;
    if (!dayEditor) setEditMode(true);
  }, [readOnly, dayEditor, blog?.days?.length, autoOpenAddPhotos, autoOpenActivityCapture?.date]);

  // Deep-link target for the evening trip reminder notification (see tripReminderNotifications.ts
  // / App.tsx's notification response listener) — opens the same picker the "+ Add photos" button
  // does, defaulted to today, once this tab has finished loading enough to edit.
  useEffect(() => {
    if (!autoOpenAddPhotos || readOnly || visibleDays.length === 0 || composerFiles) return;
    if (dayEditor) {
      onAutoOpenHandled();
      const first = blog?.days?.[0]?.localDate;
      if (first && first <= currentDay && (!finalTripDay || currentDay <= finalTripDay)) setAddToDay(currentDay);
      else setDayPickerOpen(true);
      return;
    }
    if (!canEdit || !capabilities.trip_blog_photo_composer) return;
    onAutoOpenHandled();
    openPhotoComposer(localDateString(), [], uploadTripId || activeTripId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenAddPhotos, canEdit, dayEditor, capabilities.trip_blog_photo_composer, visibleDays.length, composerFiles]);

  // The activity recap prompt routes here after the traveler chooses photos/videos. It uses the
  // same photo-first composer as every other blog upload, with the activity name stamped as a
  // searchable association tag.
  useEffect(() => {
    if (!autoOpenActivityCapture?.date) return;
    if (readOnly || (!dayEditor && !canEdit) || !capabilities.trip_blog_photo_composer || visibleDays.length === 0 || composerFiles) return;
    onAutoOpenActivityCaptureHandled();
    openPhotoComposer(autoOpenActivityCapture.date, autoOpenActivityCapture.tags ?? []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenActivityCapture, canEdit, dayEditor, capabilities.trip_blog_photo_composer, visibleDays.length, composerFiles]);

  const handleComposerCommitted = async ({ succeeded, failed, quotaBlocked, tripId, photoAssetIds }) => {
    // The upload finished, so its saved copy goes, even if the traveler has since opened another trip.
    // This runs in the render that started the upload, so it can't rely on `pendingPhotos`.
    if (Platform.OS !== 'web' && currentUserId && activeTripId && (tripId ?? activeTripId) === activeTripId) {
      await discardPendingBlogPhotos(currentUserId,activeTripId).catch(() => undefined);
    }
    if (blogReadScopeRef.current !== blogReadScope) return;
    if ((tripId ?? activeTripId) === activeTripId) setPendingPhotos(false);
    if (photoAssetIds?.length) setPhotoUpdate({ tripId: tripId || activeTripId, assetIds: photoAssetIds, scope: blogReadScope });
    closePhotoComposer();
    if (quotaBlocked) {
      const plans = await fetchBillingPlans(backendUrl, headers.Authorization?.replace('Bearer ', ''));
      setStoragePlans(plans.filter((p) => p.planKey.startsWith('storage_')));
      setShowQuotaModal(true);
    }
    await load();
    if (!quotaBlocked && (succeeded || failed)) {
      const parts = [];
      if (succeeded) parts.push(`${succeeded} added`);
      if (failed) parts.push(`${failed} failed`);
      alertMessage('Add photos', parts.join(', '));
    }
  };

  const handleUpload = async (dayDate) => {
    if (readOnly || (!dayEditor && !canEdit)) return;
    const picked = await pickMediaFiles();
    if (!picked.length) return; // user cancelled the picker

    const supported = picked.filter((file) => SUPPORTED_MIME_TYPES.includes(file.mimeType));
    const unsupportedCount = picked.length - supported.length;
    if (!supported.length) {
      alertMessage('Upload', 'Only JPEG/PNG photos or MP4/MOV/WebM videos are supported.');
      return;
    }

    setUploading(true);
    try {
      const result = await uploadBlogFiles(
        { backendUrl, headers, tripId: activeTripId },
        dayDate,
        supported,
        { audience: defaultBlogAudience, onProgress: (current, total) => setUploadProgress({ current, total }) }
      );
      if (result.succeeded > 0 && noPhotoLocations(supported)) ai.setNotice(NO_LOCATION_NOTICE);
      const photoIds = result.assets?.filter(asset => asset.mediaKind === 'photo' && asset.state === 'ready').map(asset => asset.id) ?? [];
      if (photoIds.length && blogReadScopeRef.current === blogReadScope) setPhotoUpdate({ tripId: activeTripId, assetIds: photoIds, scope: blogReadScope });
      if (result.quotaBlocked) {
        const plans = await fetchBillingPlans(backendUrl, headers.Authorization?.replace('Bearer ', ''));
        setStoragePlans(plans.filter(p => p.planKey.startsWith('storage_')));
        setShowQuotaModal(true);
      }
      await load();
      if (!result.quotaBlocked && (result.failed > 0 || unsupportedCount > 0 || result.entitlementSkipped > 0)) {
        const parts = [];
        if (result.succeeded > 0) parts.push(`${result.succeeded} uploaded`);
        if (result.failed > 0) parts.push(`${result.failed} failed`);
        if (result.entitlementSkipped > 0) parts.push(`${result.entitlementSkipped} skipped (video requires Premium)`);
        if (unsupportedCount > 0) parts.push(`${unsupportedCount} skipped (unsupported format)`);
        const detail = result.errors?.[0] ? `\n\n${result.errors[0]}` : '';
        alertMessage('Upload', parts.join(', ') + detail);
      }
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  // Quick capture: launches the device's own camera app (no custom camera UI to build or
  // maintain), uploads the single photo straight away, then opens a lightweight caption modal
  // reusing BlogMediaMetadataEditor's existing "dictate a caption" flow. Available outside edit
  // mode -- the whole point is to skip the edit-mode/day-picker/composer detour for the common
  // "snap one photo right now" case. The per-day composer stays as-is for picking several photos
  // or backfilling an earlier day.
  const quickCapturePhoto = async (forDay: string | null = null) => {
    if (readOnly || quickCapturing) return;
    setQuickCapturing(true);
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        alertMessage('Camera access needed', 'Allow camera access in Settings to take a photo for this trip blog.');
        return;
      }
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 1,
        exif: true,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      let mimeType = asset.mimeType || guessMimeTypeFromName(asset.fileName) || 'image/jpeg';
      let uri = asset.uri;
      let name = asset.fileName ?? null;
      if (isHeicMimeType(mimeType, name)) {
        const jpegUri = await convertImageToJpeg(uri).catch(() => null);
        if (jpegUri) { uri = jpegUri; mimeType = 'image/jpeg'; name = toJpegName(name); }
      }
      const response = await fetch(uri);
      const blob = await response.blob();
      const pickerCapture = readNativeExifCapture(asset.exif);
      const fileCapture = pickerCapture.capturedAt ? {} : await readImageCaptureMetadata(blob, mimeType);
      const capture = { ...fileCapture, ...pickerCapture };
      const converted = uri !== asset.uri;
      const pickedFile = {
        blob, mimeType, size: converted ? blob.size : (asset.fileSize ?? blob.size),
        name: name ?? 'photo', previewUri: uri ?? null, ...capture,
      };
      // A newly taken photo has today's local date if the camera omitted EXIF.
      const dayDate = forDay ?? photoCaptureDay(capture.capturedAt) ?? localDateString();
      if (capabilities.trip_blog_photo_composer && isOutsideTripDates(dayDate)) {
        closePhotoComposer();
        setComposerTripId(activeTripId);
        setComposerFiles([{
          ...pickedFile,
          capturedAt: capture.capturedAt ?? dayDate,
          uploadKey: createIdempotencyKey('blog-photo'),
        }]);
        return;
      }

      setUploading(true);
      const uploadResult = await uploadBlogFiles({ backendUrl, headers, tripId: activeTripId }, dayDate, [forDay ? { ...pickedFile, useSelectedDay: true } : pickedFile], { audience: defaultBlogAudience });
      setUploading(false);
      const capturedPhotoIds = uploadResult.assets?.filter(asset => asset.mediaKind === 'photo' && asset.state === 'ready').map(asset => asset.id) ?? [];
      if (capturedPhotoIds.length && blogReadScopeRef.current === blogReadScope) setPhotoUpdate({ tripId: activeTripId, assetIds: capturedPhotoIds, scope: blogReadScope });
      if (uploadResult.quotaBlocked) {
        const plans = await fetchBillingPlans(backendUrl, headers.Authorization?.replace('Bearer ', ''));
        setStoragePlans(plans.filter((p) => p.planKey.startsWith('storage_')));
        setShowQuotaModal(true);
        return;
      }
      if (!uploadResult.succeeded || !uploadResult.assets[0]) {
        alertMessage('Add photo', uploadResult.errors?.[0] || 'Unable to add this photo.');
        return;
      }
      await load();
      const uploadedAsset = uploadResult.assets[0];
      setQuickCaptureAsset({
        assetId: uploadedAsset.id,
        blogItemId: uploadedAsset.blogItemId,
        ...defaultBlogAudience,
        caption: uploadedAsset.caption ?? '',
        altText: uploadedAsset.altText ?? '',
        isDecorative: Boolean(uploadedAsset.isDecorative),
        tags: uploadedAsset.tags ?? [],
      });
    } catch (error) {
      alertMessage('Add photo', error.message || 'Unable to take or add this photo.');
    } finally {
      setQuickCapturing(false);
    }
  };

  // Records in-app and uploads the clip through the same
  // path as any voice note, then reuses the transcribe-caption pipeline already built for photo
  // captions (transcribeMediaCaption / saveMediaMetadata above) to turn the recording into the
  // new item's caption -- no new server route, no new AI cost path, same Premium/Pro tier gate
  // and quota as dictating a photo caption. Trade-off, stated plainly: that pipeline cleans the
  // transcript into one short "natural sentence" (it was built for captions), so a long recording
  // won't come back as a verbatim paragraph -- a real limitation, not a bug, if this is later used
  // for longer dictated notes.
  const handleRecordedVoiceNote = async (dayDate, recording) => {
    if (readOnly || (!dayEditor && !canEdit) || uploading) return;
    setUploading(true);
    setVoiceUploadFailures((current) => ({ ...current, [dayDate]: null }));
    try {
      let blob;
      try {
        blob = await readLocalBlob(recording.uri);
      } catch (error) {
        throw new Error(`Couldn't read the recording on this device (${error.message || 'unknown error'}). Please try again.`);
      }
      // Label the audio with the format the browser really recorded (iPhone Safari: audio/mp4,
      // Chrome: audio/webm), not the "audio/m4a" the recorder assumes, so it plays back elsewhere.
      const { mimeType, extension } = actualAudioType(blob.type, recording.mimeType);
      recording = { ...recording, mimeType, name: `voice-note.${extension}`, blob };
      const uploaded = await uploadBlogFiles(
        { backendUrl, headers, tripId: activeTripId },
        dayDate,
        [{ blob, mimeType, size: blob.size, name: recording.name }],
        { audience: defaultBlogAudience }
      );
      if (!uploaded.succeeded || !uploaded.assets[0]) {
        throw new Error(uploaded.quotaBlocked ? 'Your blog storage is full.' : uploaded.errors?.[0] || 'Unable to add the voice note.');
      }
      await load();
      if (capabilities.trip_blog_audio_transcription) {
        try {
          const result = await transcribeMediaCaption({ assetId: uploaded.assets[0].id }, recording);
          if (result.caption) {
            await saveMediaMetadata({ assetId: uploaded.assets[0].id }, { caption: result.caption, altText: '', isDecorative: false });
            // The upload refresh above happens before transcription. Refresh again after the
            // caption write so the newly-created voice note immediately renders its transcript
            // alongside the playback control instead of remaining on the pre-transcription row.
            await load();
          }
        } catch (error) {
          // The recording itself is already saved at this point -- a failed transcription (no
          // speech detected, quota reached) shouldn't read as if the whole action failed.
          alertMessage('Voice note', `Saved, but couldn't transcribe it: ${error.message || 'unknown error'}`);
        }
      }
    } catch (error) {
      setVoiceUploadFailures((current) => ({ ...current, [dayDate]: error.message || 'Unable to add the voice note.' }));
    } finally {
      setUploading(false);
    }
  };

  const purchaseStorage = async (planKey) => {
    // Checkout may hand off to an external browser/app. Dismiss the quota sheet
    // before starting that asynchronous work so it never appears stuck.
    setShowQuotaModal(false);
    try {
      const token = headers.Authorization?.replace('Bearer ', '');
      const result = await createCheckoutSession(backendUrl, token, planKey, createIdempotencyKey('st'));
      if (result && 'url' in result) {
        await openBillingUrl(result.url);
      } else {
        throw new Error('Unable to start checkout');
      }
    } catch (error) {
      alertMessage('Purchase', error.message || 'Failed to start purchase');
    }
  };

  useEffect(() => {
    // Best-effort flush before clearing — a debounced save's closure already captured the
    // *previous* activeTripId at schedule time, so this still lands against the trip the user was
    // actually editing, not wherever they've just navigated to.
    void autosave.flushAll();
    setDrafts({});
    setDayMetaDrafts({});
    setDayMetaConflicts({});
    setMastheadDraft(null);
    setItemConflicts({});
    setCursor(null);
    setEditMode(false);
    setEditingDay(null);
    setShowBlogDetails(false);
    setDayPickerOpen(false);
    setAddToDay(null);
    setVoiceDay(null);
    setFocusedStoryItem(null);
    setAudienceItem(null);
    setOrderNotice('');
    setRatingTarget(null);
    setSavedPlaceRatings(null);
    setUnfinishedDays(new Set());
    setOpenDayComments(new Set());
    setLightboxDay(null);
    setLightboxAsset(null);
    setNotificationReading(false);
    setPhotoSuggestionsOpen(false);
    setPostingAllAiDrafts(false);
    dayPositions.current = {};
    focusedDay.current = null;
    setAddingDay(null);
    setCapabilities({});
    setPublication(null);
    setPublicationBusy(false);
    setBlogPanel(null);
    setShowPublicPreview(false);
    setRecap(null);
    setRecapNotice(null);
    setCoverProposals({});
    setBlog(null); // switching trips: show the spinner, not the previous trip's blog, until the new one loads
    // No trip selected: show only the "Select a trip" prompt -- never request /trips/undefined/blog.
    if (!activeTripId) return;
    void refreshBlogAndPublication();
    void loadCapabilities();
  }, [activeTripId]);

  useEffect(() => {
    if (!publicationRequest || publicationRequest.tripId !== activeTripId || readOnly) return;
    if (publicationRequest.preview) setShowPublicPreview(true);
    else void refreshBlogAndPublication();
    onPublicationRequestHandled();
  }, [publicationRequest, activeTripId, readOnly]);

  const pageRequest = useRef(false);
  const automaticPage = useRef<string | null>(null);
  const loadMore = (automatic = false) => {
    const pageKey = `${blogReadScope}:${cursor}`;
    if (cursor && !loading && !pageRequest.current && (!automatic || (!isEditingBlog && automaticPage.current !== pageKey))) {
      pageRequest.current = true;
      automaticPage.current = pageKey;
      void load(cursor).finally(() => { pageRequest.current = false; });
    }
  };

  // FR-A5.1–A5.3: the item body's autosave. Every value the request needs (`html`, `version`) is
  // passed in explicitly rather than read from component state inside the function body — the
  // closure `useAutosave` holds onto fires up to 1.5s after it was created, by which point several
  // renders (and several state updates) may have happened, so reading `drafts[item.id]` or
  // `itemConflicts[item.id]` *inside* this function would silently send a stale value. The one
  // piece of state this legitimately reads-then-writes is `itemConflicts`, and only to record a
  // *new* conflict — never to decide what to send.
  const saveItemBody = async (item, html, version) => {
    const key = `item-${item.id}`;
    const body = trimBlogNoteEnd(html);
    const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items/${item.id}`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ body, version: Math.max(version, savedEditVersions.get(key) ?? 0) }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && Number.isInteger(data.version)) savedEditVersions.set(key, data.version);
    const isCurrent = blogReadScopeRef.current === blogReadScope;
    if (response.status === 409) {
      if (isCurrent) setItemConflicts((current) => ({ ...current, [item.id]: data.latest ?? null }));
      throw new Error(data.error || 'Someone else edited this while you were writing');
    }
    if (!response.ok) throw new Error(data.error || 'Unable to save');
    if (!isCurrent) return;
    setItemConflicts((current) => ({ ...current, [item.id]: null }));
    setBlog(current => current && ({ ...current, days: current.days.map(day =>
      day.items.some(entry => entry.id === item.id)
        ? { ...day, items: day.items.map(entry => entry.id === item.id ? { ...entry, body, ...data } : entry) }
        : day) }));
  };

  // Called on every keystroke from the rich text editor. Reads `itemConflicts[item.id]`
  // synchronously here — not inside a later-firing closure — which is the one place in this flow
  // where reading current state is actually safe, because `scheduleItemSave` itself always runs
  // synchronously inside the event that triggered it.
  const scheduleItemSave = (item, html) => {
    setDrafts((current) => ({ ...current, [item.id]: html }));
    const version = itemConflicts[item.id]?.version ?? item.version;
    autosave.schedule(`item-${item.id}`, () => saveItemBody(item, html, version));
  };

  const keepMineItem = async (item) => {
    // Retry once against the exact version the conflict told us was latest — never an unbounded
    // force-write. If someone changed it again in the meantime, this produces a fresh conflict
    // rather than silently overwriting (architecture §5.5). Calls saveItemBody directly rather
    // than autosave.flush(): once a scheduled save has already fired and failed, the scheduler has
    // nothing left queued to flush.
    const latest = itemConflicts[item.id];
    if (!latest) return;
    try {
      await saveItemBody(item, drafts[item.id] ?? '', latest.version);
    } catch (error) { alertMessage('Trip blog', error.message || 'Unable to save'); }
  };

  const useTheirsItem = (item) => {
    const latest = itemConflicts[item.id];
    if (!latest) return;
    setDrafts((current) => ({ ...current, [item.id]: latest.body ?? '' }));
    setItemConflicts((current) => ({ ...current, [item.id]: null }));
    autosave.cancel(`item-${item.id}`);
  };

  // "Show both" keeps the server's item untouched and creates one new adjacent core.text item
  // from the local draft — it does not try to merge the two HTML bodies automatically.
  const showBothItem = async (item) => {
    const localBody = drafts[item.id] ?? '';
    // The copy is shown to no more people than the original. Only its author is told when lists limit a post.
    const copyAudience = item.authorUserId === currentUserId || item.audience === 'public' ? audienceOf(item) : PRIVATE_BLOG_AUDIENCE;
    setItemConflicts((current) => ({ ...current, [item.id]: null }));
    autosave.cancel(`item-${item.id}`);
    setDrafts((current) => {
      const next = { ...current };
      delete next[item.id];
      return next;
    });
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kindKey: 'core.text', dayDate: item.localDate, body: trimBlogNoteEnd(localBody), ...copyAudience }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to save your draft as a new note');
      await load();
    } catch (error) { alertMessage('Trip blog', error.message || 'Unable to save your draft as a new note'); }
  };

  // A3/FR-A3.3: day headline/summary autosave, same explicit-parameter shape as the item-body
  // flow above but against PATCH /:tripId/blog/days/:dayDate and blog_days.update_version.
  const saveDayMeta = async (day, headline, summary, version) => {
    const key = `day-meta-${day.localDate}`;
    const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/days/${day.localDate}`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ headline, ...(dayEditor ? {} : { summary }), updateVersion: Math.max(version, savedEditVersions.get(key) ?? 0) }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && Number.isInteger(data.updateVersion)) savedEditVersions.set(key, data.updateVersion);
    const isCurrent = blogReadScopeRef.current === blogReadScope;
    if (response.status === 409) {
      if (isCurrent) setDayMetaConflicts((current) => ({ ...current, [day.localDate]: data.latest ?? null }));
      throw new Error(data.error || 'Someone else edited this day while you were writing');
    }
    if (!response.ok) throw new Error(data.error || 'Unable to save');
    if (!isCurrent) return;
    setDayMetaConflicts((current) => ({ ...current, [day.localDate]: null }));
    setDayMetaDrafts((current) => current[day.localDate] ? { ...current, [day.localDate]: { ...current[day.localDate], baseVersion: data.updateVersion } } : current);
    // The day PATCH returns metadata with an empty items array. Apply only the saved fields.
    setBlog(current => current && ({ ...current, days: current.days.map(entry => entry.id === day.id
      ? { ...entry, headline: data.headline ?? headline, summary: data.summary === undefined ? entry.summary : data.summary, updateVersion: data.updateVersion }
      : entry) }));
    // An unmigrated day may gain a story entry as a side effect of the first metadata write.
    if (dayEditor && day.summary && data.summary === null) await load(null, true);
  };

  const scheduleDayMetaSave = (day, patch) => {
    // Computed *before* setDayMetaDrafts, from state as it stands right now — not inside the
    // setState updater callback, whose own invocation React defers to the batched-update flush
    // rather than running inline. Reading `dayMetaDrafts[day.localDate]` here is safe because
    // nothing in this synchronous handler has changed it yet.
    const currentDraft = dayMetaDrafts[day.localDate];
    const nextDraft = {
      headline: currentDraft?.headline ?? (day.headline ?? ''),
      summary: currentDraft?.summary ?? (day.summary ?? ''),
      baseVersion: currentDraft?.baseVersion ?? (day.updateVersion ?? 1),
      ...patch,
    };
    setDayMetaDrafts((current) => ({ ...current, [day.localDate]: nextDraft }));
    const version = dayMetaConflicts[day.localDate]?.updateVersion ?? nextDraft.baseVersion;
    autosave.schedule(`day-meta-${day.localDate}`, () => saveDayMeta(day, nextDraft.headline, nextDraft.summary, version));
  };

  const keepMineDayMeta = async (day) => {
    const latest = dayMetaConflicts[day.localDate];
    const draft = dayMetaDrafts[day.localDate];
    if (!latest || !draft) return;
    try {
      await saveDayMeta(day, draft.headline, draft.summary, latest.updateVersion);
    } catch (error) { alertMessage('Trip blog', error.message || 'Unable to save'); }
  };

  const useTheirsDayMeta = (day) => {
    const latest = dayMetaConflicts[day.localDate];
    if (!latest) return;
    setDayMetaDrafts((current) => ({
      ...current,
      [day.localDate]: { headline: latest.headline ?? '', summary: latest.summary ?? '', baseVersion: latest.updateVersion ?? 1 },
    }));
    setDayMetaConflicts((current) => ({ ...current, [day.localDate]: null }));
    autosave.cancel(`day-meta-${day.localDate}`);
  };

  // A4: blog masthead autosave. No conflict path — see the comment on updateBlogMeta server-side.
  const saveMasthead = async (patch) => {
    const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog`, {
      method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to save');
    if (blogReadScopeRef.current !== blogReadScope) return;
    setBlog(current => current && { ...current, ...patch });
  };

  const scheduleMastheadSave = (patch) => {
    // Same reasoning as scheduleDayMetaSave above: compute before the setState call, not inside
    // its updater.
    const nextDraft = {
      title: mastheadDraft?.title ?? (blog?.title ?? ''),
      subtitle: mastheadDraft?.subtitle ?? (blog?.subtitle ?? ''),
      introduction: mastheadDraft?.introduction ?? (blog?.introduction ?? ''),
      ...patch,
    };
    setMastheadDraft(nextDraft);
    autosave.schedule('masthead', () => saveMasthead(nextDraft));
  };

  const createTextItem = async (dayDate) => {
    if (!canEdit) return;
    const body = trimBlogNoteEnd(newBody);
    const tags = newTags.split(',').map(tag => tag.trim()).filter(Boolean);
    const journalDetails = newJournal.recap || newJournal.facts.length ? newJournal : undefined;
    const key = draftId || createIdempotencyKey('journal');
    const clearDraft = async () => {
      if (currentUserId) await removeJournalDraft(currentUserId, activeTripId, dayEditor ? dayDate : undefined);
      setDraftId('');
      setNewJournal(emptyJournalDetails());
      markUnfinished(dayDate, false);
    };
    if (isRichTextEmpty(body)) return;
    setCreating(true);
    try {
      if (connection.status === 'offline' && capabilities.trip_blog_offline_queue && currentUserId) {
        const queued = await enqueueOfflineBlogEntry(
          { accountId: currentUserId, tripId: activeTripId, dayDate, body, audience:newAudience, tags, journalDetails },
          Number(capabilities?.limits?.offlineQueueMaxEntries ?? 25),
          Number(capabilities?.limits?.offlineQueueRetentionDays ?? 7), key
        );
        await clearDraft();
        setOfflineQueueCount(queued.length);
        setNewBody('');
        setNewTags('');
        setNewAudience(PRIVATE_BLOG_AUDIENCE);
        setAddingDay(null);
        return;
      }
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key':key },
        body: JSON.stringify({ kindKey: 'core.text', dayDate, body, tags, journalDetails, ...newAudience }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to add blog item');
      // An earlier try can have been saved although its answer was lost. The same key then returns that
      // post as it was, so send what was changed since.
      const saved = await response.json().catch(() => null);
      if (saved?.id && saved.version && saved.body !== body) {
        const update = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items/${saved.id}`, {
          method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: saved.version, body, tags, journalDetails: journalDetails ?? null, ...newAudience }),
        });
        if (!update.ok) throw new Error((await update.json().catch(() => ({}))).error || 'Unable to save your latest changes');
      }
      await clearDraft();
      setNewBody('');
      setNewTags('');
      setNewAudience(PRIVATE_BLOG_AUDIENCE);
      setAddingDay(null);
      await load();
    } catch (error) { alertMessage('Trip blog', error.message || 'Unable to add blog item'); }
    finally { setCreating(false); }
  };

  useEffect(() => {
    if (!capabilities.trip_blog_offline_queue || !currentUserId || !activeTripId) {
      setOfflineQueueCount(0);
      return;
    }
    const retentionDays = Number(capabilities?.limits?.offlineQueueRetentionDays ?? 7);
    void listOfflineBlogEntries(currentUserId, activeTripId, retentionDays).then((rows) => setOfflineQueueCount(rows.length));
    if (connection.status !== 'online') return;
    let droppedFacts = false;
    void flushOfflineBlogEntries(currentUserId, activeTripId, async (entry) => {
      const send = (audience, journalDetails = entry.journalDetails) => fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': entry.id },
        body: JSON.stringify({ kindKey: 'core.text', dayDate: entry.dayDate, body: entry.body, tags:entry.tags, journalDetails, ...(audience ?? {}) }),
      });
      let response = await send(entry.audience);
      // The chosen list went away while this was waiting. As with any deleted list, fall back to
      // travelers only, never to more people.
      if (!response.ok && entry.audience?.audienceListIds?.length
        && ['LIST_NOT_FOUND', 'FEATURE_DISABLED'].includes((await response.json().catch(() => ({}))).code)) {
        entry = { ...entry, audience: { audience: 'travelers', audienceListIds: [] } };
        response = await send(entry.audience);
      }
      // An itinerary item was deleted or cancelled while this waited. The story matters more than its facts.
      if ([400, 404].includes(response.status) && entry.journalDetails?.facts?.length) {
        response = await send(entry.audience, entry.journalDetails.recap ? { recap: true, facts: [] } : null);
        if (response.ok) droppedFacts = true;
      }
      if ([400, 404, 409, 413].includes(response.status)) throw new OfflineEntryRefused('Offline entry refused');
      if (!response.ok) throw new Error('Offline entry flush failed');
    }, retentionDays).then(({ remaining, sent }) => {
      setOfflineQueueCount(remaining.length);
      if (droppedFacts) alertMessage('Trip blog', 'A saved note was posted without its planning facts, because an itinerary item it used was removed or cancelled.');
      if (sent > 0) void load();
    }).catch(() => undefined);
  }, [activeTripId, currentUserId, connection.status, capabilities.trip_blog_offline_queue]);

  const deleteItem = async (item) => {
    if (!canEdit) return;
    setDeleting(true);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items/${item.id}`, {
        method: 'DELETE', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ version: item.version }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to remove blog item');
      await load();
      return true;
    } catch (error) { setRemovalError(error.message || 'Unable to remove blog item'); return false; }
    finally { setDeleting(false); }
  };

  // Any active traveler may set a day's default photo/video — not gated behind the edit-mode
  // toggle (`canEdit`), unlike text/media authoring, since picking a favorite shot is a lighter,
  // non-destructive action a follower still must not get (readOnly still blocks it).
  const setDayCover = async (dayDate, item) => {
    if (readOnly || settingCoverForDay) return;
    setSettingCoverForDay(dayDate);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/days/${dayDate}/cover`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId: item.assetId }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to set the day cover');
      await load();
    } catch (error) { alertMessage('Trip blog', error.message || 'Unable to set the day cover'); }
    finally { setSettingCoverForDay(null); }
  };

  // A photo that belongs to a core.gallery blog item can't be removed via DELETE /blog/items/:id
  // (that deletes the whole gallery) — it has its own per-asset endpoint instead, which is also
  // what keeps the rest of the gallery intact. Standalone media items go through deleteItem.
  const removeGalleryAsset = async (assetId) => {
    if (!canEdit || deleting) return;
    setDeleting(true);
    try {
      const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/media/${assetId}`, { method: 'DELETE', headers });
      if (!response.ok && response.status !== 404) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to remove photo');
      await load();
      return true;
    } catch (error) { setRemovalError(error.message || 'Unable to remove photo'); return false; }
    finally { setDeleting(false); }
  };
  const saveMosaicCaption = async (mosaic, caption) => {
    const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/items/${mosaic.id}/caption`, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ version: mosaic.version, caption }),
    });
    const data = await response.json().catch(() => ({}));
    await load(null, true);
    if (response.status === 409) throw new Error(`Someone else changed this caption to “${data.latest?.caption ?? ''}”. Save again to use yours.`);
    if (!response.ok) throw new Error(data.error || 'Unable to save the caption');
  };
  const movePhotoToMosaic = async (item, dayDate, mosaicId) => {
    if (item.mediaKind === 'photo' || item.kindKey === 'media.photo') {
      await applyPhotoBatch({
        action: 'move', sourceDate: dayDate, date: dayDate,
        photos: [{ id: item.assetId ?? item.id, itemId: item.mosaicId ?? item.blogItemId ?? item.id }],
        destination: mosaicId ? 'mosaic' : 'new_mosaic',
        ...(mosaicId ? { mosaicId } : {}),
      });
      return;
    }
    const target = mosaicId ?? await createBlogMosaic({ backendUrl, headers, tripId: activeTripId }, dayDate,
      { audience: audienceOf(item), key: createIdempotencyKey('mosaic') });
    const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/media/${item.assetId}/gallery`, {
      method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ galleryItemId: target }),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to move this photo');
    await load(null, true);
  };
  const ownPhotoMosaics = (items): PhotoMoveMosaic[] => (items ?? [])
    .filter((item) => item.kindKey === 'core.gallery' && item.authorUserId === currentUserId)
    .map((item) => ({ id: item.id, caption: item.caption, sharing: audienceOf(item) }));
  const loadPhotoMosaics = async (date: string) => {
    const day = blog?.days?.find((entry) => entry.localDate === date);
    if (day) return ownPhotoMosaics(day.items);
    const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog?date=${encodeURIComponent(date)}`, { headers });
    if (!response.ok) throw new Error('Unable to load mosaics for this day.');
    const data = await response.json();
    return ownPhotoMosaics(data.days?.find((entry) => entry.localDate === date)?.items);
  };
  const applyPhotoBatch = async (batch: PhotoBatch) => {
    const response = await fetch(`${backendUrl}/api/trips/${activeTripId}/blog/media/organize`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(batch),
    });
    if (!response.ok) {
      if (response.status === 409) void load(null, true);
      throw new Error((await response.json().catch(() => ({}))).error || 'Unable to organize these photos.');
    }
    if (blogReadScopeRef.current !== blogReadScope) return;
    const changedDays = new Set([batch.sourceDate, ...(batch.action === 'move' ? [batch.date] : [])]);
    for (const date of changedDays) loadedFactDays.current.delete(date);
    setDayFacts((current) => Object.fromEntries(Object.entries(current).filter(([date]) => !changedDays.has(date))));
    setDayMapPoints((current) => Object.fromEntries(Object.entries(current).filter(([date]) => !changedDays.has(date))));
    await load(null, true);
  };
  const recoverMediaUpload = async (assetId: string) => {
    if (!canEdit || recoveringUpload || uploading) return;
    setRecoveringUpload(assetId);
    try {
      const response = await finishBlogUpload({ backendUrl, headers, tripId: activeTripId }, assetId, { recover: true });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Unable to finish this upload. Please try again.');
      await load(null, true);
    } catch (error) {
      if (blogReadScopeRef.current === blogReadScope) alertMessage('Trip blog', error.message || 'Unable to finish this upload. Please try again.');
    } finally {
      setRecoveringUpload(null);
    }
  };
  const removeMediaItem = (item) => (item.isGalleryMember ? removeGalleryAsset(item.assetId) : deleteItem(item));
  const requestRemoval = (item) => { setRemovalError(null); setPendingRemoval(item); };
  const confirmRemoval = async () => {
    if (!pendingRemoval || deleting) return;
    if (await removeMediaItem(pendingRemoval)) setPendingRemoval(null);
  };
  const removalKind = (item) => {
    if (!item) return 'post';
    if (item.kindKey === 'core.gallery') return 'mosaic';
    if (item.mediaKind === 'audio' || item.kindKey === 'media.audio') return 'voice note';
    if (item.mediaKind === 'video' || item.kindKey === 'media.video') return 'video';
    if (item.mediaKind === 'photo' || item.kindKey === 'media.photo' || item.isGalleryMember) return 'photo';
    return 'post';
  };

  if (!activeTripId) return <View style={themeStyle('tabs_tripBlog_1', {  }, (theme ?? _styleTheme))}><Text style={styles.sectionTitle}>Select a trip to write its blog.</Text></View>;
  // Only take over the whole tab with a spinner on the very first load (no data yet). Every
  // later refetch — accepting a Day Starter draft, "Load more days", saving a field, any
  // mutation that calls load() — keeps the existing content mounted so the ScrollView doesn't
  // unmount and snap back to the top. A slim "Updating…" bar (below) signals the refresh.
  if (loading && !blog) return <View style={themeStyle('tabs_tripBlog_2', {  }, (theme ?? _styleTheme))}><ActivityIndicator color={(theme ?? _styleTheme).colors.textMuted} /></View>;
  // FR-A5.2: a visible Saving…/Saved/Not saved state for any autosaved field, shared by the
  // masthead, every day's headline/summary, and every item body.
  const saveStateLabel = (key) => {
    const state = autosave.states[key];
    if (!state || state.status === 'idle') return null;
    if (state.status === 'pending') return 'Editing…';
    if (state.status === 'saving') return 'Saving…';
    if (state.status === 'saved') return `Saved ${formatTimeOfDay(new Date(state.savedAt))}`;
    return 'Not saved';
  };
  const canReviewPhotoSuggestions = !readOnly && capabilities.agent_blog_photos;
  const starsForActivity = (activityId: string) => normalizeStarRating(
    (savedPlaceRatings?.scope === blogReadScope ? savedPlaceRatings.stars[activityId] : null)
      ?? tours.find(tour => String(tour.id) === activityId)?.userStars,
  );
  const ownPlaceReviews = (day: BlogDay | undefined) => (day?.items ?? []).filter(item =>
    item.sourceType === 'place_rating' && item.authorUserId === currentUserId && item.plannedActivityRef,
  );
  const placesToRate = (day: BlogDay | undefined, activityId?: string): RateablePlace[] => {
    const reviewed = new Set(ownPlaceReviews(day).map(item => item.plannedActivityRef));
    return (day?.activities ?? []).filter(activity => canRateItem(activity.status)).flatMap(activity => {
      const userStars = starsForActivity(activity.id);
      const include = activityId ? activity.id === activityId : userStars === null && !reviewed.has(activity.id);
      return include ? [{ id: activity.id, name: activity.name, userStars }] : [];
    });
  };
  const ratingDay = ratingTarget ? blog?.days?.find(day => day.localDate === ratingTarget.date) : undefined;
  const ratingPlaces = ratingTarget ? placesToRate(ratingDay, ratingTarget.activityId) : [];
  const blogActions: DropdownAction[] = [];
  if (!readOnly) {
    const publicationLabels = {
      view: 'View Public',
      copy_link: 'Copy Link',
      make_private: 'Make Private',
      make_public_now: 'Make Public',
      allow_public: 'Allow public viewing',
    };
    for (const action of publication?.actions ?? []) {
      if (action === 'preview') continue;
      blogActions.push({
        id: `blog-publication-${action}`, label: publicationLabels[action], disabled: publicationBusy,
        onSelect: () => void publicationAction(action),
      });
    }
    if (dayEditor) blogActions.push({ id: 'blog-details-edit', label: showBlogDetails ? 'Done editing blog details' : 'Edit blog details', onSelect: () => {
      if (showBlogDetails) void autosave.flush('masthead').catch(() => {});
      setShowBlogDetails(!showBlogDetails);
    } });
    else blogActions.push({ id: 'blog-edit-toggle', label: editMode ? 'Done editing' : 'Edit blog', onSelect: toggleEditMode });
    if (!dayEditor && blog?.days?.length) blogActions.push({
      id: 'blog-new-post', label: 'New post',
      onSelect: () => {
        const first = blog.days[0].localDate;
        const last = finalTripDay || blog.days[blog.days.length - 1].localDate;
        const day = currentDay < first ? first : currentDay > last ? last : currentDay;
        if (dayEditor) openDayEditor(day);
        else setEditMode(true);
        void openNoteComposer(day);
      },
    });
    if (!dayEditor) blogActions.push(...blogAiDraftActions(ai, () => setPostingAllAiDrafts(true)));
    if (canReviewPhotoSuggestions) blogActions.push({
      id: 'blog-photo-suggestions', label: photoSuggestionsOpen ? 'Hide photo suggestions' : 'Review photo suggestions',
      onSelect: () => setPhotoSuggestionsOpen((open) => !open),
    });
    if (pendingPhotos) blogActions.push(
      { id: 'blog-photo-upload-resume', label: 'Resume photo upload', onSelect: () => void recoverPhotos() },
      { id: 'blog-photo-upload-discard', label: 'Discard saved upload', onSelect: () => void discardPhotos() },
    );
  }
  if (capabilities.trip_blog_search || (capabilities.trip_blog_places && !readOnly)) blogActions.push({
    id: 'blog-open-discovery', label: 'Search and places', onSelect: () => setBlogPanel('discovery'),
  });
  if (!readOnly) blogActions.push({
    id: 'blog-open-sharing-settings', label: 'Sharing settings', onSelect: () => setBlogPanel('sharing'),
  });
  if (canEdit && ((Platform.OS === 'ios' && capabilities.trip_blog_mobile_share_ios) || (Platform.OS === 'android' && capabilities.trip_blog_mobile_share_android))) {
    blogActions.push({
      id: 'blog-quick-capture', label: 'Quick capture',
      onSelect: () => {
        const today = new Date().toISOString().slice(0, 10);
        const day = visibleDays.find((candidate) => candidate.localDate === today)?.localDate ?? visibleDays[0]?.localDate;
        if (day) void openNoteComposer(day);
      },
    });
  }
  const renderBlogActions = (keepsake?: DropdownAction) => {
    const actions = keepsake ? [...blogActions, keepsake] : blogActions;
    return actions.length ? (
      <ActionDropdown key={activeTripId} testID="blog-actions-menu" label="More" accessibilityLabel="Blog actions" actions={actions} styles={styles}
        triggerStyle={themeStyle('blogHeaderButton', {}, theme)} triggerTextStyle={themeStyle('blogHeaderButtonText', {}, theme)} />
    ) : null;
  };
  const photoPickerBusy = quickCapturing || pickingBrowserMedia || uploading;
  const mastheadPhotoActions: DropdownAction[] = [];
  if (capabilities.trip_blog_photo_composer) {
    mastheadPhotoActions.push({
      id: 'blog-photo-choose-existing', label: 'Choose existing photos', onSelect: () => void openPhotoComposer(),
    });
  }
  if (Platform.OS !== 'web' || capabilities.trip_blog_photo_composer) {
    mastheadPhotoActions.push({
      id: 'blog-photo-take-new', label: 'Take a photo',
      onSelect: Platform.OS === 'web'
        ? () => void openPhotoComposer(null, [], activeTripId, null, { takeBrowserPhoto: true })
        : () => void quickCapturePhoto(),
    });
  }
  const canAddMastheadPhoto = !readOnly && !editMode && mastheadPhotoActions.length > 0;
  // Phase 0 of the visual redesign — the trip blog gets its own page shell (renderBoundedPage in
  // App.tsx) instead of the shared renderSharedPageScroll wrapper every other tab uses, so this is
  // the only ScrollView in the tree (the old nesting put a second ScrollView here inside that
  // shared one). It also stops wrapping the entire page in the generic `styles.card` used by every
  // other tab — the masthead below gets its own quiet surface, and each day becomes its own
  // "chapter" further down, rather than one long bordered form.
  const readingPublicPreview = publicPreview;
  const activeEditorDay = !readOnly && dayEditor ? blog?.days?.find(day => day.localDate === editingDay) : null;
  const renderDay = (day, editing = false) => {
          const editMode = editing;
          const canEdit = !readOnly && editing;
          const publicPreview = !editing && readingPublicPreview;
          const canReact = !editing;
          const canEngage = !editing && (dayEditor || !publicPreview);
          const showDayEngagement = !editing && day.engagement && Boolean(day.headline || day.summary || day.items?.length);
          const editDay = dayEditor && !readOnly && !editing ? () => beginEditingDay(day) : null;
          const canAdd = dayEditor && !readOnly;
          const authorName = item => item.sourceType !== 'legacy_summary'
            ? day.contributors?.find(person => person.userId === item.authorUserId)?.displayName : null;
          const editOptions = (item, extras = []) => {
            if (!dayEditor || !canEdit) return null;
            const key = String(item.assetId ?? item.id);
            const mine = (item.authorUserId ?? item.uploaderUserId) === currentUserId && !item.isGalleryMember;
            const selected = audienceOf(item);
            const label = selected.audience === 'travelers' && !selected.audienceListIds?.length
              ? 'Travelers only' : describeAudience(selected, audienceLists ?? []);
            const toggleAudience = () => setAudienceItem(audienceItem === key ? null : key);
            const actions = [...extras, ...(mine ? [{ id: `blog-limit-${key}`, label: 'Limit who sees this', onSelect: toggleAudience }] : [])];
            return <>
              {actions.length ? <ActionDropdown testID={`blog-item-menu-${key}`} label="…" accessibilityLabel="Item options"
                actions={actions} triggerStyle={themeStyle('blogDayTarget', {}, theme)} styles={styles} /> : null}
              {selected.audience !== 'public' && !item.isGalleryMember ? (
                mine ? <TouchableOpacity accessibilityRole="button" style={themeStyle('blogDayTarget', {}, theme)} onPress={toggleAudience}>
                  <IconText style={styles.helperText}>🔒 {label}</IconText>
                </TouchableOpacity> : <IconText style={styles.helperText}>🔒 {label}</IconText>
              ) : null}
              {mine && audienceItem === key ? <BlogItemAudienceEditor key={key} openOnMount item={item} lists={audienceLists}
                onSave={async next => { await changeItemAudience(item, next); setAudienceItem(null); }} theme={theme} /> : null}
            </>;
          };
          const moveActions = (item) => [
            { id: `blog-move-up-${item.id}`, label: 'Move up', disabled: reorderBusy || moveTarget(day, item, -1) < 0, onSelect: () => void moveItem(day, item, -1) },
            { id: `blog-move-down-${item.id}`, label: 'Move down', disabled: reorderBusy || moveTarget(day, item, 1) < 0, onSelect: () => void moveItem(day, item, 1) },
          ];
          const removeAction = (item) => ({ id: `blog-remove-${item.id}`, label: 'Delete', disabled: deleting, onSelect: () => requestRemoval(item) });
          const photoActions = (item) => [
            ...(item.mediaKind === 'photo' ? [{ id: `blog-photo-set-cover-${item.assetId ?? item.id}`, label: 'Set as cover',
              disabled: settingCoverForDay === day.localDate || item.id === day.coverItemId, onSelect: () => void setDayCover(day.localDate, item) }] : []),
            ...(item.isGalleryMember ? [] : moveActions(item)),
          ];
          // Your own text opens ready to type in. Somebody else's keeps the same permission, behind "Edit".
          const isReview = (item) => dayEditor && item.sourceType === 'place_rating';
          const canWrite = (item) => canEdit && !isReview(item) && (!dayEditor || item.authorUserId === currentUserId || focusedStoryItem === item.id);
          const emptyDay = (day.items || []).length === 0;
          const heading = (content) => editDay ? (
            <TouchableOpacity testID={`blog-day-heading-${day.localDate}`} accessibilityRole="button"
              accessibilityLabel={`Edit day, ${day.headline || formatDateLong(day.localDate)}`}
              style={themeStyle('blogDayTarget', {}, theme)} onPress={editDay}>{content}</TouchableOpacity>
          ) : content;
          const dayMetaDraft = dayMetaDrafts[day.localDate];
          const dayMetaConflict = dayMetaConflicts[day.localDate];
          const dayHeadline = dayMetaDraft?.headline ?? (day.headline ?? '');
          const daySummary = dayMetaDraft?.summary ?? (day.summary ?? '');
          // Phase 1 hero-photo day card (redesign proposal §2) — only in reading mode: editing
          // stays the plain workspace layout below (overlaying text inputs on a photo is bad for
          // both legibility and hit-testing), so a traveler writing today's entry always sees
          // clear fields, and everyone else sees the day as a photo with a caption.
          const dayPhotos = mediaForDay(day);
          const selectedCover = dayPhotos.find(item => item.id === day.coverItemId);
          const dayCoverItem = dayEditor
            ? [selectedCover, ...dayPhotos].find(item => item?.mediaKind === 'photo' && (item.primaryUrl || item.thumbnailUrl))
            : selectedCover;
          const dayCoverUrl = dayCoverItem?.primaryUrl || dayCoverItem?.thumbnailUrl || null;
          const dayWeatherFact = (dayFacts[day.localDate] || []).find((f) => f.key === 'weather');
          const showHeroHeader = !dayEditor && !canEdit && dayCoverUrl;
          return (
          <View
            key={day.id}
            testID={`blog-day-${day.localDate}`}
            onLayout={event => {
              if (dayEditor && editing && compactMasthead) return;
              dayPositions.current[day.localDate] = event.nativeEvent.layout.y;
              if ((lightboxAsset && lightboxDay === day.localDate) || focusedDay.current === day.localDate) {
                if (editing && focusedDay.current === day.localDate) focusedDay.current = null;
                scrollRef.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 16), animated: true });
              }
            }}
            style={themeStyle('tabs_tripBlog_50', { canEdit: canEdit, theme: theme, surfaceColor: surfaceColor, borderColor: borderColor }, (theme ?? _styleTheme))}
          >
            {dayEditor && editing && orderNotice ? <Text accessibilityLiveRegion="polite" style={styles.helperText}>{orderNotice}</Text> : null}
            {dayEditor && editing && !compactMasthead ? <TouchableOpacity accessibilityRole="button"
              testID={`blog-day-editor-done-${day.localDate}`} style={themeStyle('blogDayTarget', {}, theme)} onPress={closeDayEditor}>
              <Text style={styles.linkText}>Done</Text>
            </TouchableOpacity> : null}
            {dayEditor && !canEdit && !emptyDay ? dayCoverUrl ? (
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={dayCoverItem.altText || dayCoverItem.caption || 'Open cover photo'}
                testID={`blog-day-hero-${day.localDate}`} onPress={() => { setLightboxAsset(dayCoverItem.assetId ?? dayCoverItem.id); setLightboxDay(day.localDate); }}>
                <Image source={{ uri: dayCoverUrl }} style={themeStyle('blogDayCover', {}, theme)} resizeMode="cover" />
              </TouchableOpacity>
            ) : <View testID={`blog-day-fallback-${day.localDate}`} style={themeStyle('blogDayFallback', {}, theme)}>
              <Text style={themeStyle('blogDayFallbackText', {}, theme)}>{`Day ${(blog?.days ?? []).findIndex(entry => entry.localDate === day.localDate) + 1}${day.headline ? `  ·  ${formatDateLong(day.localDate)}` : ''}`}</Text>
            </View> : null}
            {showHeroHeader ? (
              <ImageBackground
                testID={`blog-day-hero-${day.localDate}`}
                source={{ uri: dayCoverUrl }}
                style={themeStyle('tabs_tripBlog_51', {  }, (theme ?? _styleTheme))}
                imageStyle={themeStyle('tabs_tripBlog_52', {  }, (theme ?? _styleTheme))}
              >
                <LinearGradient
                  colors={[themeStyle('tabs_tripBlog_194', {  }, (theme ?? _styleTheme)), themeStyle('tabs_tripBlog_195', {  }, (theme ?? _styleTheme)), themeStyle('tabs_tripBlog_196', {  }, (theme ?? _styleTheme))]}
                  style={themeStyle('tabs_tripBlog_53', {  }, (theme ?? _styleTheme))}
                >
                  <Text style={themeStyle('tabs_tripBlog_54', {  }, (theme ?? _styleTheme))}>
                    {formatDateLong(day.localDate)}{dayWeatherFact ? `  ·  ${formatWeatherFactValue(dayWeatherFact, temperatureUnit)}` : ''}
                  </Text>
                  {heading(<Text style={themeStyle('tabs_tripBlog_55', { displayFont: displayFont }, (theme ?? _styleTheme))}>
                    {day.headline || formatDateLong(day.localDate)}
                  </Text>)}
                  {day.summary ? (
                    <Text style={themeStyle('tabs_tripBlog_56', { displayFontItalic: displayFontItalic }, (theme ?? _styleTheme))}>{day.summary}</Text>
                  ) : null}
                </LinearGradient>
              </ImageBackground>
            ) : null}
            {/* On phones the edit buttons don't fit beside the headline: stack them under it and
                let them wrap, instead of pushing off-screen and squeezing the headline column. */}
            <View
              testID={`blog-day-header-${day.localDate}`}
              style={themeStyle('tabs_tripBlog_57', { compactMasthead: compactMasthead, canEdit: canEdit, showHeroHeader: showHeroHeader }, (theme ?? _styleTheme))}
            >
              {canEdit ? (
                <View style={themeStyle('tabs_tripBlog_58', { compactMasthead: compactMasthead }, (theme ?? _styleTheme))}>
                  <TextInput
                    testID={`blog-day-headline-input-${day.localDate}`}
                    value={dayHeadline}
                    onChangeText={(text) => scheduleDayMetaSave(day, { headline: text.slice(0, 120) })}
                    placeholder="Add a headline for this day…"
                    placeholderTextColor={mutedColor}
                    style={[styles.sectionTitle, themeStyle('tabs_tripBlog_59', { textColor: textColor }, (theme ?? _styleTheme))]}
                  />
                  <Text style={themeStyle('tabs_tripBlog_60', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{formatDateLong(day.localDate)}</Text>
                  {isOutsideTripDates(day.localDate) ? (
                    <Text testID={`blog-day-outside-trip-${day.localDate}`} style={themeStyle('tabs_tripBlog_60', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
                      Outside the trip dates. This day is removed from the blog once its posts are deleted.
                    </Text>
                  ) : null}
                  {!dayEditor ? <TextInput
                    testID={`blog-day-summary-input-${day.localDate}`}
                    value={daySummary}
                    onChangeText={(text) => scheduleDayMetaSave(day, { summary: text.slice(0, 500) })}
                    placeholder="Add a one-line summary of this day…"
                    placeholderTextColor={mutedColor}
                    style={themeStyle('tabs_tripBlog_61', { mutedColor: mutedColor }, (theme ?? _styleTheme))}
                  /> : null}
                  <Text accessibilityLiveRegion="polite" style={themeStyle('tabs_tripBlog_62', { mutedColor }, theme)}>
                    {saveStateLabel(`day-meta-${day.localDate}`) ?? '\u00a0'}
                  </Text>
                  {dayMetaConflict ? (
                    <BlogConflictBanner
                      testID={`blog-day-meta-conflict-${day.localDate}`}
                      latest={dayMetaConflict}
                      onKeepMine={() => keepMineDayMeta(day)}
                      onUseTheirs={() => useTheirsDayMeta(day)}
                      textColor={textColor}
                      mutedColor={mutedColor}
                      styles={styles}
                      theme={theme}
                    />
                  ) : null}
                </View>
              ) : (
                <View style={themeStyle('tabs_tripBlog_63', {  }, (theme ?? _styleTheme))}>
                  {!showHeroHeader ? heading(<Text style={styles.sectionTitle}>{day.headline || formatDateLong(day.localDate)}</Text>) : null}
                  {day.headline && (!dayEditor || dayCoverUrl || emptyDay) ? <Text style={themeStyle('tabs_tripBlog_64', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{formatDateLong(day.localDate)}</Text> : null}
                  {day.summary ? <Text style={themeStyle('tabs_tripBlog_65', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{day.summary}</Text> : null}
                </View>
              )}
              {editDay && !emptyDay ? <TouchableOpacity testID={`blog-edit-day-${day.localDate}`} accessibilityRole="button"
                accessibilityLabel={`Edit ${formatDateLong(day.localDate)}`}
                ref={node => { if (node) dayEditButtons.current.set(day.localDate, node); else dayEditButtons.current.delete(day.localDate); }}
                onPress={editDay} style={themeStyle('blogDayTarget', {}, theme)}><Text style={styles.linkText}>Edit</Text></TouchableOpacity> : null}
              <View testID={`blog-day-actions-${day.localDate}`} style={themeStyle('tabs_tripBlog_66', {  }, (theme ?? _styleTheme))}>
                {canAdd ? <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Add to ${formatDateLong(day.localDate)}`}
                  testID={`blog-add-day-${day.localDate}`} style={themeStyle('blogDayTarget', {}, theme)}
                  ref={emptyDay && !editing ? (node => { if (node) dayEditButtons.current.set(day.localDate, node); }) : undefined}
                  onPress={() => setAddToDay(day.localDate)}><Text style={styles.linkText}>{emptyDay && !editing ? 'Add a photo or story' : '+ Add'}</Text></TouchableOpacity> : null}
                {canEdit && !dayEditor && (
                  <TouchableOpacity
                    style={[styles.button, themeStyle('tabs_tripBlog_67', {  }, (theme ?? _styleTheme))]}
                    onPress={() => { void openNoteComposer(day.localDate); }}
                  >
                    <IconText style={[styles.buttonText, themeStyle('tabs_tripBlog_68', {  }, (theme ?? _styleTheme))]}>+ Add note</IconText>
                  </TouchableOpacity>
                )}
                {/* Recording only needs voice notes on; handleRecordedVoiceNote skips the transcript when
                    transcription is off, so the audio is still saved. */}
                {canEdit && capabilities.trip_blog_audio && (!dayEditor || voiceDay === day.localDate) ? (
                  <VoiceNoteRecorder
                    testID={`blog-record-voice-${day.localDate}`}
                    disabled={uploading}
                    processingLabel={capabilities.trip_blog_audio_transcription ? 'Transcribing…' : 'Saving…'}
                    onRecorded={(recording) => handleRecordedVoiceNote(day.localDate, recording)}
                    onError={(message) => setVoiceUploadFailures((current) => ({ ...current, [day.localDate]: message }))}
                    style={[styles.button, themeStyle('tabs_tripBlog_71', { theme: theme }, (theme ?? _styleTheme))]}
                    activeStyle={themeStyle('tabs_tripBlog_72', { theme: theme }, (theme ?? _styleTheme))}
                    textStyle={[styles.buttonText, themeStyle('tabs_tripBlog_73', {  }, (theme ?? _styleTheme))]}
                  />
                ) : null}
                {canEdit && !dayEditor && (
                  <TouchableOpacity
                    style={[styles.button, themeStyle('tabs_tripBlog_74', {  }, (theme ?? _styleTheme))]}
                    onPress={() => (capabilities.trip_blog_photo_composer ? openPhotoComposer(day.localDate) : handleUpload(day.localDate))}
                    disabled={uploading}
                  >
                    <Text style={[styles.buttonText, themeStyle('tabs_tripBlog_75', {  }, (theme ?? _styleTheme))]}>{uploading ? (uploadProgress ? `${uploadProgress.current}/${uploadProgress.total}…` : '…') : '+ Photo/Video'}</Text>
                  </TouchableOpacity>
                )}
                {!dayEditor && canEdit && ai.available && day.localDate <= currentDay && !ai.runDays.has(day.localDate) && !isReadyDraft(ai.drafts.get(day.localDate)) && !['posted', 'failed', 'writing'].includes(ai.drafts.get(day.localDate)?.state) ? (
                  <TouchableOpacity testID={`blog-ai-draft-day-${day.localDate}`} accessibilityRole="button" disabled={ai.offline}
                    style={[styles.button, themeStyle('tabs_tripBlog_74', {  }, (theme ?? _styleTheme))]} onPress={() => { void ai.draftDay(day.localDate); }}>
                    <Text style={[styles.buttonText, themeStyle('tabs_tripBlog_75', {  }, (theme ?? _styleTheme))]}>AI draft this day</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
            {canAdd && !editing && unfinishedDays.has(day.localDate) ? (
              <Text testID={`blog-day-unfinished-${day.localDate}`} style={styles.helperText}>You have a story here that isn’t added to the blog yet. Open the day to finish it.</Text>
            ) : null}
            {canEdit && voiceUploadFailures[day.localDate] ? (
              <View testID={`blog-voice-upload-failure-${day.localDate}`} style={themeStyle('tabs_tripBlog_76', { theme: theme }, (theme ?? _styleTheme))}>
                <Text style={themeStyle('tabs_tripBlog_77', { theme: theme }, (theme ?? _styleTheme))}>Voice note failed: {voiceUploadFailures[day.localDate]}</Text>
                <TouchableOpacity accessibilityRole="button" accessibilityLabel="Dismiss voice note failure" onPress={() => setVoiceUploadFailures((current) => ({ ...current, [day.localDate]: null }))}>
                  <Text style={themeStyle('tabs_tripBlog_78', { textColor: textColor }, (theme ?? _styleTheme))}>Dismiss</Text>
                </TouchableOpacity>
              </View>
            ) : null}
            {/* Phase 0 elastic fact strip (docs/trip-blog-social-prd.md §6.2, FR-C1.1) — chips with
                no data are absent, not greyed out, so a photos-only day still reads as intentional.
                Weather moved here from the old header pill; distance/places/media are newly
                surfaced from an endpoint the client never called before this redesign.
                Phase 2: `dayMap`'s value is a signed image URL (the background render job's
                static map artifact), not display text — it gets its own thumbnail rather than
                being stringified into a text chip like every other fact. */}
            {dayFacts[day.localDate]?.some(fact => fact.key !== 'media' && (dayEditor ? ['weather', 'places', 'distance'].includes(fact.key) : canEdit || (fact.key !== 'places' && fact.key !== 'plannedVsActual'))) ? (
              <View style={themeStyle('tabs_tripBlog_79', {  }, (theme ?? _styleTheme))}>
                {dayFacts[day.localDate].filter((fact) => fact.key !== 'dayMap' && fact.key !== 'media' && (dayEditor ? ['weather', 'places', 'distance'].includes(fact.key) : canEdit || (fact.key !== 'places' && fact.key !== 'plannedVsActual'))).map((fact) => (
                  <View
                    key={fact.key}
                    testID={`blog-day-fact-${day.localDate}-${fact.key}`}
                    style={themeStyle('tabs_tripBlog_80', { theme: theme }, (theme ?? _styleTheme))}
                  >
                    <Text style={themeStyle('tabs_tripBlog_81', { theme: theme }, (theme ?? _styleTheme))}>
                      {fact.key === 'weather' ? formatWeatherFactValue(fact, temperatureUnit) : `${fact.label}: ${fact.value}`}
                    </Text>
                  </View>
                ))}
                {(() => {
                  const mapFact = dayFacts[day.localDate].find((fact) => fact.key === 'dayMap');
                  if (!mapFact) return null;
                  return (
                    <Image
                      testID={`blog-day-fact-${day.localDate}-dayMap`}
                      source={{ uri: mapFact.value }}
                      accessibilityLabel="Map of this day's route"
                      style={themeStyle('tabs_tripBlog_82', { theme: theme }, (theme ?? _styleTheme))}
                      resizeMode="cover"
                    />
                  );
                })()}
              </View>
            ) : null}
            {!dayEditor && !readOnly && !publicPreview && activeTripId ? (
              <BlogDayPlaceRatings
                backendUrl={backendUrl}
                headers={headers}
                tripId={activeTripId}
                activities={(tours as any[]).filter((tour) => String(tour?.date ?? '').slice(0, 10) === day.localDate && tour?.name).map((tour) => ({ id: String(tour.id), name: String(tour.name), date: day.localDate, userStars: tour.userStars ?? null }))}
                onRated={onPlaceRatingSaved ?? undefined}
                onNoteAdded={() => { void load(); }}
                theme={theme}
              />
            ) : null}
            {!publicPreview && dayMapPoints[day.localDate] ? (
              <View style={themeStyle('tabs_tripBlog_83', {  }, (theme ?? _styleTheme))}>
                <TripMap
                  nativeEnabled={capabilities.planning_native_map === true}
                  testID={`blog-day-map-${day.localDate}`}
                  points={dayMapPoints[day.localDate].points.map((point, index) => ({
                    id: `blog-map-${day.localDate}-${index}`, kind: 'activity' as const, lat: point.lat, lng: point.lng,
                    coordinateSource: 'manual' as const,
                    title: dayMapPoints[day.localDate].precision === 'approximate' ? `Approximate area ${index + 1}` : `Photo location ${index + 1}`,
                  }))}
                />
                {dayMapPoints[day.localDate].precision === 'approximate' ? (
                  <Text style={themeStyle('tabs_tripBlog_84', { theme: theme }, (theme ?? _styleTheme))}>Locations are approximate (about 1 km) and omit where the travelers stayed.</Text>
                ) : null}
              </View>
            ) : null}
            {/* Shown in the everyday view of a public blog too: the server sends drafts to travelers only, and BlogPublicPreview never has them. */}
            <BlogAiDraftCard ai={ai} date={day.localDate} lists={audienceLists} styles={styles} onWriteFromItinerary={capabilities.trip_blog_day_starter ? writeFromItinerary : undefined} />
            {(day.items || []).filter((item) => item.kindKey !== 'core.gallery' && !(item.kindKey && item.kindKey.startsWith('media.'))).map((item) => (
              <View
                key={item.id}
                style={themeStyle('tabs_tripBlog_85', {  }, (theme ?? _styleTheme))}
                ref={Platform.OS === 'web' && canEdit && capabilities.trip_blog_authoring_assist ? (node) => {
                  // react-native-web's View only forwards a fixed prop allowlist onto the
                  // underlying <div> (modules/forwardedProps) -- draggable/onDragStart/onDragOver/
                  // onDrop aren't in it, so passing them as JSX props (the old approach here) gets
                  // silently stripped before the DOM ever sees them, and drag-and-drop never fires.
                  // `ref` IS forwarded straight to that div, so set the native DOM properties
                  // directly instead of going through RN's synthetic prop system.
                  if (!node) return;
                  node.draggable = true;
                  node.ondragstart = (event) => {
                    draggedItemId.current = item.id;
                    event?.dataTransfer?.setData?.('text/plain', item.id);
                  };
                  node.ondragover = (event) => event?.preventDefault?.();
                  node.ondrop = (event) => { event?.preventDefault?.(); void dropItem(day, item); };
                } : undefined}
              >
                {canEdit && capabilities.trip_blog_authoring_assist ? <Text style={themeStyle('tabs_tripBlog_86', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>⠿ Drag to reorder</Text> : null}
                {canEdit && item.sourceId ? <Text style={themeStyle('tabs_tripBlog_87', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{item.sourceDetached ? 'Copied from trip note/location · independent' : 'Linked to trip note/location · editing here disconnects it'}</Text> : null}
                {dayEditor && authorName(item) ? <Text style={styles.helperText}>{authorName(item)}</Text> : null}
                {canWrite(item) ? (
                  <BlogRichTextEditor
                    key={`${item.id}:${focusedStoryItem === item.id}`}
                    autoFocus={focusedStoryItem === item.id}
                    testID={`blog-item-editor-${item.id}`}
                    value={drafts[item.id] ?? item.body}
                    onChangeHTML={(html) => scheduleItemSave(item, html)}
                    borderColor={borderColor}
                    backgroundColor={inputColor}
                    textColor={textColor}
                  />
                ) : (
                  <BlogRichTextEditor
                    key={`view-${item.id}`}
                    testID={`blog-item-view-${item.id}`}
                    value={item.body || ''}
                    editable={false}
                    onPressText={editDay ?? undefined}
                    backgroundColor={themeStyle('tabs_tripBlog_197', {  }, (theme ?? _styleTheme))}
                    textColor={textColor}
                  />
                )}
                {item.sourceType === 'ai_draft' ? <Text style={themeStyle('blogAiDraftLabel', {}, theme)}>Written with AI help</Text> : null}
                <BlogJournalFacts facts={item.journalFacts} />
                {canWrite(item) && !dayEditor ? (
                  <TouchableOpacity style={styles.button} onPress={() => setEditJournal({id:item.id,details:item.journalDetails ?? emptyJournalDetails()})}>
                    <Text style={styles.buttonText}>Edit planning facts and recap</Text>
                  </TouchableOpacity>
                ) : null}
                {canEdit && editJournal?.id === item.id ? <>
                  <BlogJournalDetailsEditor value={editJournal.details} choices={choices} onChange={details => setEditJournal({id:item.id,details})} />
                  <TouchableOpacity style={styles.button} disabled={journalBusy || ['pending','saving'].includes(autosave.states?.[`item-${item.id}`]?.status)} onPress={() => void saveExistingJournal(item)}>
                    <Text style={styles.buttonText}>Save planning facts</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.button} onPress={() => setEditJournal(null)}><Text style={styles.buttonText}>Cancel fact edits</Text></TouchableOpacity>
                </> : null}
                {(item.tags || []).length ? <Text style={themeStyle('tabs_tripBlog_88', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Note tags: {(item.tags || []).map((tag) => `#${tag}`).join(' ')}</Text> : null}
                {!editMode && !publicPreview && capabilities.save_to_trip && item.placeName ? (
                  <SaveToTripButton testID={`blog-item-save-${item.id}`} backendUrl={backendUrl} headers={headers} placeName={item.placeName} source={{ itemId: item.id }} />
                ) : null}
                {!editMode && !publicPreview && currentUserId && item.authorUserId && item.authorUserId !== currentUserId ? (
                  <ReportContentButton
                    testID={`blog-item-report-${item.id}`}
                    onReport={(reason) => reportBlogTarget('item', item.id, reason)}
                    textColor={textColor}
                    mutedColor={mutedColor}
                    borderColor={borderColor}
                    theme={theme}
                  />
                ) : null}
                {canEdit && !dayEditor && currentUserId && item.authorUserId === currentUserId ? (
                  <BlogItemAudienceEditor testID={`blog-item-audience-${item.id}`} item={item} lists={audienceLists} onSave={(next) => changeItemAudience(item, next)} theme={theme} />
                ) : null}
                {canEdit ? (
                  <>
                    <View style={themeStyle('tabs_tripBlog_90', {  }, (theme ?? _styleTheme))}>
                      {/* FR-A5.1/A5.2: the explicit Save button is gone — edits autosave 1.5s after
                          the last keystroke, and this text is the only save-state affordance. */}
                      {canWrite(item) ? (
                        <Text accessibilityLiveRegion="polite" style={themeStyle('tabs_tripBlog_91', { mutedColor }, theme)}>
                          {saveStateLabel(`item-${item.id}`) ?? '\u00a0'}
                        </Text>
                      ) : null}
                      {editOptions(item, [
                        ...(isReview(item) ? (item.authorUserId === currentUserId && item.plannedActivityRef && placesToRate(day, item.plannedActivityRef).length
                          ? [{ id: `blog-change-rating-${item.id}`, label: 'Change rating', onSelect: () => setRatingTarget({ date: day.localDate, activityId: item.plannedActivityRef }) }] : [])
                          : canWrite(item) ? [{ id: `blog-planning-facts-${item.id}`, label: 'Planning facts and recap', onSelect: () => setEditJournal({ id: item.id, details: item.journalDetails ?? emptyJournalDetails() }) }]
                          : [{ id: `blog-edit-entry-${item.id}`, label: 'Edit', onSelect: () => setFocusedStoryItem(item.id) }]),
                        ...moveActions(item), removeAction(item),
                      ])}
                      {!dayEditor && capabilities.trip_blog_authoring_assist ? (
                        <>
                          <TouchableOpacity accessibilityLabel="Move entry up" disabled={reorderBusy || (day.items || [])[0]?.id === item.id} onPress={() => moveItem(day, item, -1)} style={themeStyle('tabs_tripBlog_92', {  }, (theme ?? _styleTheme))}><IconText style={themeStyle('tabs_tripBlog_93', { textColor: textColor }, (theme ?? _styleTheme))}>↑</IconText></TouchableOpacity>
                          <TouchableOpacity accessibilityLabel="Move entry down" disabled={reorderBusy || (day.items || [])[(day.items || []).length - 1]?.id === item.id} onPress={() => moveItem(day, item, 1)} style={themeStyle('tabs_tripBlog_94', {  }, (theme ?? _styleTheme))}><IconText style={themeStyle('tabs_tripBlog_95', { textColor: textColor }, (theme ?? _styleTheme))}>↓</IconText></TouchableOpacity>
                        </>
                      ) : null}
                      {!dayEditor ? <TouchableOpacity style={[styles.button, themeStyle('tabs_tripBlog_96', { theme: theme }, (theme ?? _styleTheme))]} disabled={deleting} onPress={() => requestRemoval(item)} testID={`blog-item-delete-${item.id}`}><Text style={styles.buttonText}>Delete</Text></TouchableOpacity> : null}
                    </View>
                    {itemConflicts[item.id] ? (
                      <BlogConflictBanner
                        testID={`blog-item-conflict-${item.id}`}
                        latest={itemConflicts[item.id]}
                        onKeepMine={() => keepMineItem(item)}
                        onUseTheirs={() => useTheirsItem(item)}
                        onShowBoth={() => showBothItem(item)}
                        textColor={textColor}
                        mutedColor={mutedColor}
                        styles={styles}
                        theme={theme}
                      />
                    ) : null}
                  </>
                ) : null}
              </View>
            ))}
            {(() => {
              // Each core.gallery item is its own mosaic, with its own caption, audience and reactions.
              // Everything else (standalone media.* items) shares the day's mosaic after them. The viewer
              // steps through all of it in that order. Gallery members are tagged so Remove uses the
              // per-asset delete endpoint (removeGalleryAsset), not the whole-item delete (deleteItem).
              const mosaics = (day.items || []).filter((item) => item.kindKey === 'core.gallery');
              const allMedia = dayEditor ? mediaForDay(day) : mediaForDay({ items: [...mosaics, ...(day.items || []).filter((item) => item.kindKey !== 'core.gallery')] });
              // Voice notes are pulled out of the photo/video set entirely, not just filtered by
              // readiness -- DayMediaGallery's mosaic forces every tile into a fixed-height cropped
              // frame built for images, which mangles an <audio> player (or squishes the native
              // "Play voice note" button) even once it has a real primaryUrl. A voice note reads
              // as its own note (transcript first, playback control below), same idea as a plain
              // text note, never as a mosaic tile.
              const isAudioMediaItem = (item) => item.mediaKind === 'audio' || item.kindKey === 'media.audio';
              const audioItems = allMedia.filter(isAudioMediaItem);
              const visualMedia = allMedia.filter((item) => !isAudioMediaItem(item));
              const readyMedia = visualMedia.filter((item) => item.thumbnailUrl || item.primaryUrl);
              const isRemaining = (item) => !dayEditor || canEdit || (item.assetId ?? item.id) !== (dayCoverItem?.assetId ?? dayCoverItem?.id);
              const looseMedia = readyMedia.filter(item => !item.isGalleryMember && isRemaining(item));
              const selectablePhotos = canEdit && currentUserId
                ? visualMedia.filter((item) => item.state === 'ready' && item.mediaKind === 'photo' && item.uploaderUserId === currentUserId)
                  .map((item) => ({
                    id: item.assetId ?? item.id, itemId: item.mosaicId ?? item.id, caption: item.caption, altText: item.altText,
                    thumbnailUrl: item.thumbnailUrl ?? item.primaryUrl, sharing: audienceOf(item),
                  }))
                : [];
              const galleryProps = {
                dayDate: day.localDate,
                coverItemId: day.coverItemId,
                canSetCover: !readOnly && (!dayEditor || canEdit),
                itemActions: dayEditor && canEdit ? (item) => editOptions(item, [...photoActions(item), removeAction(item)]) : undefined,
                compactControls: dayEditor,
                settingCover: settingCoverForDay === day.localDate,
                onSetCover: (item) => setDayCover(day.localDate, item),
                onOpenLightbox: (item) => { setLightboxAsset(item.assetId ?? item.id); setLightboxDay(day.localDate); },
                canRemove: canEdit,
                removing: deleting,
                onRemove: (item) => requestRemoval(item),
                textColor,
                mutedColor,
                styles,
                theme,
                canEditMetadata: canEdit && capabilities.trip_blog_alt_text,
                canSuggestMetadata: canEdit && capabilities.trip_blog_caption_ai,
                canRecordCaption: canEdit && capabilities.trip_blog_audio_transcription,
                metadataBusy: Boolean(metadataBusyAssetId),
                onSaveMetadata: saveMediaMetadata,
                onSuggestMetadata: suggestMediaMetadata,
                onTranscribeMetadata: transcribeMediaCaption,
                proposedCoverAssetId: coverProposals[day.localDate]?.assetId,
              };
              const processingMedia = visualMedia.filter((item) => !(item.thumbnailUrl || item.primaryUrl));
              return (
                <>
                  {selectablePhotos.length ? (
                    <BlogPhotoSelection date={day.localDate} firstDay={blog.days[0]?.localDate}
                      lastDay={finalTripDay || undefined} photos={selectablePhotos} mosaics={ownPhotoMosaics(mosaics)}
                      canGroup={Boolean(capabilities.trip_blog_galleries)} loadMosaics={loadPhotoMosaics} onApply={applyPhotoBatch}
                      theme={theme} styles={styles} />
                  ) : null}
                  {readyMedia.length ? (
                    <>
                      {canEdit && capabilities.trip_blog_reactions && !dayEditor ? (
                        <TouchableOpacity testID={`blog-cover-proposal-${day.localDate}`} onPress={() => loadCoverProposal(day.localDate)} style={themeStyle('tabs_tripBlog_97', {  }, (theme ?? _styleTheme))}>
                          <IconText style={themeStyle('tabs_tripBlog_98', { theme: theme }, (theme ?? _styleTheme))}>{coverProposals[day.localDate] ? '♥ Most-loved photo selected below' : 'Find the most-loved photo'}</IconText>
                        </TouchableOpacity>
                      ) : null}
                      {mosaics.map((mosaic) => {
                        const photos = readyMedia.filter((item) => item.mosaicId === mosaic.id);
                        if (!photos.length) return null;
                        const mine = Boolean(currentUserId) && mosaic.authorUserId === currentUserId;
                        return (
                          <View key={mosaic.id} testID={`blog-mosaic-${mosaic.id}`} style={themeStyle('blogMosaic', {}, theme)}>
                            <DayMediaGallery {...galleryProps} borderColor={borderColor} backgroundColor={inputColor} items={photos.filter(isRemaining)} mosaicId={mosaic.id} />
                            <BlogMosaicDetails mosaic={mosaic} canEdit={canEdit} onSaveCaption={(caption) => saveMosaicCaption(mosaic, caption)} theme={theme} />
                            {capabilities.trip_blog_reactions && mosaic.engagement && (!dayEditor || !canEdit) ? (
                              <BlogReactionBar targetKind="item" targetId={mosaic.id} testID={`blog-mosaic-reactions-${mosaic.id}`}
                                summary={engagement.getSummary('item', mosaic.id)} canEngage={canReact}
                                onToggle={engagement.toggle} onError={handleEngagementError} theme={theme} size="compact" />
                            ) : null}
                            {editOptions(mosaic, moveActions(mosaic))}
                            {canEdit && mine && !dayEditor ? (
                              <BlogItemAudienceEditor testID={`blog-mosaic-audience-${mosaic.id}`} item={mosaic} lists={audienceLists} onSave={(next) => changeItemAudience(mosaic, next)} theme={theme} />
                            ) : null}
                            {canEdit ? <View style={styles.rowWrap}>
                              {canEdit && mine && capabilities.trip_blog_photo_composer && !pendingPhotos ? (
                                <TouchableOpacity testID={`blog-mosaic-add-${mosaic.id}`} accessibilityRole="button" style={styles.button}
                                  onPress={() => void openPhotoComposer(day.localDate, [], activeTripId, { id: mosaic.id, dayDate: day.localDate, caption: mosaic.caption, photoCount: (mosaic.assets || []).length })}>
                                  <Text style={styles.buttonText}>Add photos to this mosaic</Text>
                                </TouchableOpacity>
                              ) : null}
                              {canEdit ? (
                                <TouchableOpacity testID={`blog-mosaic-delete-${mosaic.id}`} accessibilityRole="button" disabled={deleting} onPress={() => requestRemoval(mosaic)}
                                  style={[styles.button, themeStyle('tabs_tripBlog_96', { theme: theme }, (theme ?? _styleTheme))]}>
                                  <Text style={styles.buttonText}>Delete mosaic</Text>
                                </TouchableOpacity>
                              ) : null}
                            </View> : null}
                            {!editMode && !publicPreview && currentUserId && mosaic.authorUserId && !mine ? (
                              <ReportContentButton testID={`blog-mosaic-report-${mosaic.id}`} label="Report mosaic" onReport={(reason) => reportBlogTarget('item', mosaic.id, reason)}
                                textColor={textColor} mutedColor={mutedColor} borderColor={borderColor} theme={theme} />
                            ) : null}
                          </View>
                        );
                      })}
                      {looseMedia.length ? <DayMediaGallery {...galleryProps} borderColor={borderColor} backgroundColor={inputColor} items={looseMedia} /> : null}
                    </>
                  ) : null}
                  {processingMedia.map((item) => (
                    <View key={item.id} style={themeStyle('tabs_tripBlog_99', { borderColor: borderColor, inputColor: inputColor }, (theme ?? _styleTheme))}>
                      <IconText style={themeStyle('tabs_tripBlog_100', { textColor: textColor }, (theme ?? _styleTheme))}>{item.kindKey === 'media.video' ? '🎬 Video' : '📷 Photo'} — {item.state === 'ready' ? 'processed, no preview available' : (isUnfinishedMedia(item) ? 'upload incomplete' : (item.state || 'processing'))}</IconText>
                      {item.caption ? <Text style={themeStyle('tabs_tripBlog_101', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{item.caption}</Text> : null}
                      {canEdit && isUnfinishedMedia(item) && item.uploaderUserId === currentUserId ? (
                        <TouchableOpacity accessibilityRole="button" style={styles.button} disabled={uploading || deleting || recoveringUpload !== null}
                          onPress={() => void recoverMediaUpload(item.assetId ?? item.id)}>
                          <Text style={styles.buttonText}>{recoveringUpload === (item.assetId ?? item.id) ? 'Finishing upload…' : 'Retry finishing upload'}</Text>
                        </TouchableOpacity>
                      ) : null}
                      {canEdit ? (
                        <TouchableOpacity style={[styles.button, themeStyle('tabs_tripBlog_102', { theme: theme }, (theme ?? _styleTheme))]} disabled={deleting || recoveringUpload !== null} onPress={() => requestRemoval(item)}>
                          <Text style={styles.buttonText}>Remove</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  ))}
                  {audioItems.map((item) => (
                    <View key={item.id} testID={`blog-voice-note-${item.id}`} style={themeStyle('tabs_tripBlog_103', { borderColor: borderColor, inputColor: inputColor }, (theme ?? _styleTheme))}>
                      <IconText style={themeStyle('tabs_tripBlog_104', { textColor: textColor }, (theme ?? _styleTheme))}>🎙 Voice note</IconText>
                      {item.caption ? <Text style={themeStyle('tabs_tripBlog_105', { textColor: textColor }, (theme ?? _styleTheme))}>{item.caption}</Text> : null}
                      {item.primaryUrl ? (
                        <View style={themeStyle('tabs_tripBlog_106', {  }, (theme ?? _styleTheme))}>
                          <BlogMediaPreview item={item} backgroundColor={inputColor} />
                        </View>
                      ) : (
                        <Text style={themeStyle('tabs_tripBlog_107', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
                          {item.state === 'ready' ? 'Audio unavailable — please add this voice note again.' : 'Upload incomplete — please add this voice note again.'}
                        </Text>
                      )}
                      {editOptions(item, moveActions(item))}
                      {canEdit && !dayEditor && currentUserId && (item.authorUserId ?? item.uploaderUserId) === currentUserId ? (
                        <BlogItemAudienceEditor testID={`blog-voice-audience-${item.id}`} item={item} lists={audienceLists} onSave={(next) => changeItemAudience(item, next)} theme={theme} />
                      ) : null}
                      {canEdit ? (
                        <TouchableOpacity style={[styles.button, themeStyle('tabs_tripBlog_108', { theme: theme }, (theme ?? _styleTheme))]} disabled={deleting} onPress={() => requestRemoval(item)}>
                          <Text style={styles.buttonText}>Remove</Text>
                        </TouchableOpacity>
                      ) : null}
                    </View>
                  ))}
                  <DayMediaLightbox
                    // On a phone the same day is drawn twice while its editor is open: once in the sheet, once behind it.
                    visible={lightboxDay === day.localDate && (editing || activeEditorDay?.localDate !== day.localDate)}
                    initialAssetId={lightboxAsset}
                    items={readyMedia}
                    dayDate={day.localDate}
                    onClose={() => { setLightboxDay(null); setLightboxAsset(null); }}
                    styles={styles}
                    textColor={textColor}
                    mutedColor={mutedColor}
                    borderColor={borderColor}
                    backgroundColor={inputColor}
                    canRemove={canEdit}
                    removing={deleting}
                    onRemove={(item) => requestRemoval(item)}
                    canEngage={canEngage}
                    canReact={canReact}
                    getEngagementSummary={(assetId) => engagement.getSummary('asset', assetId)}
                    onToggleReaction={engagement.toggle}
                    onReactionError={handleEngagementError}
                    theme={theme}
                    currentUserId={currentUserId}
                    canModerate={isTripOwnerOrAdmin || !readOnly}
                    getComments={dayEditor && canEdit ? undefined : (assetId) => comments.getCommentsForTarget(day.localDate, 'asset', assetId)}
                    onPostComment={(assetId, body, parentCommentId) => comments.postComment(day.localDate, 'asset', assetId, body, parentCommentId)}
                    onEditComment={(commentId, body) => comments.editComment(day.localDate, commentId, body)}
                    onDeleteComment={(commentId) => comments.deleteComment(day.localDate, commentId)}
                    onReportComment={(commentId, reason) => comments.reportComment(commentId, reason)}
                    onBlockCommentAuthor={blockCommentAuthor}
                    onReportAsset={(assetId, reason) => reportBlogTarget('asset', assetId, reason)}
                    onHideComment={(commentId) => comments.hideComment(day.localDate, commentId)}
                    onUnhideComment={(commentId) => comments.unhideComment(day.localDate, commentId)}
                    onShowEarlierReplies={(commentId) => comments.loadMoreReplies(day.localDate, commentId)}
                    onCommentError={handleCommentError}
                    audienceLists={audienceLists}
                    onChangeAudience={dayEditor || readOnly || publicPreview ? undefined : changeItemAudience}
                    renderEditor={canEdit ? (item) => (
                      <>
                        {editOptions(item, photoActions(item))}
                        {capabilities.trip_blog_alt_text ? (
                          <BlogMediaMetadataEditor item={item} canSuggest={Boolean(capabilities.trip_blog_caption_ai)} canRecord={Boolean(capabilities.trip_blog_audio_transcription)}
                            busy={Boolean(metadataBusyAssetId)} onSave={(patch) => saveMediaMetadata(item, patch)} onSuggest={() => suggestMediaMetadata(item)}
                            onTranscribe={(recording) => transcribeMediaCaption(item, recording)} textColor={textColor} mutedColor={mutedColor} borderColor={borderColor}
                            backgroundColor={inputColor} styles={styles} theme={theme} />
                        ) : null}
                        {capabilities.trip_blog_galleries && currentUserId && item.uploaderUserId === currentUserId ? (
                          <BlogMosaicMover theme={theme} onMove={(id) => movePhotoToMosaic(item, day.localDate, id)}
                            mosaics={mosaics.filter((mosaic) => mosaic.id !== item.mosaicId && mosaic.authorUserId === currentUserId && sameBlogAudience(audienceOf(mosaic), audienceOf(item)))} />
                        ) : null}
                      </>
                    ) : undefined}
                  />
                </>
              );
            })()}
            {/* Phase 0 reorder (docs/trip-blog-social-prd.md §6.2 / redesign notes §2) — contributor
                attribution, the day's own reaction bar, and the comment thread now come after the
                story and its media, not before it, so a reader meets the day before its metadata. */}
            {!publicPreview && (day.contributors || []).length > 0 ? (
              <BlogContributorStrip
                testID={`blog-day-contributors-${day.localDate}`}
                contributors={day.contributors}
                reactionTotal={editMode ? 0 : day.engagement?.reactionTotal}
                spotlightUserId={editMode ? null : spotlightForDay(day)}
                mutedColor={mutedColor}
              />
            ) : null}
            {showDayEngagement && (capabilities.trip_blog_reactions !== false || dayEditor) ? (
              <View style={themeStyle('tabs_tripBlog_66', {}, theme)}>
                {capabilities.trip_blog_reactions !== false ? (
                  <BlogReactionBar testID={`blog-day-reactions-${day.localDate}`} targetKind="day" targetId={day.id}
                    summary={engagement.getSummary('day', day.id)} canEngage={canReact}
                    onToggle={engagement.toggle} onError={handleEngagementError} textColor={textColor} mutedColor={mutedColor} theme={theme} />
                ) : null}
                {dayEditor ? (
                  <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: openDayComments.has(day.localDate) }}
                    testID={`blog-day-comment-count-${day.localDate}`} style={themeStyle('blogDayTarget', {}, theme)} onPress={() => setOpenDayComments(previous => {
                      const next = new Set(previous);
                      if (next.has(day.localDate)) next.delete(day.localDate); else next.add(day.localDate);
                      return next;
                    })}><Text style={styles.linkText}>{day.engagement.commentCount || 0} {day.engagement.commentCount === 1 ? 'comment' : 'comments'}</Text></TouchableOpacity>
                ) : null}
              </View>
            ) : null}
            {showDayEngagement && (dayEditor ? openDayComments.has(day.localDate) : !publicPreview) ? (
              <View style={themeStyle('tabs_tripBlog_109', { borderColor: borderColor }, (theme ?? _styleTheme))}>
                <BlogCommentThread
                  testID={`blog-day-comments-${day.localDate}`}
                  comments={comments.getDayState(day.localDate).comments.filter((c) => c.targetKind === 'day' && c.targetId === day.id)}
                  targetKind="day"
                  targetId={day.id}
                  currentUserId={currentUserId}
                  canModerate={isTripOwnerOrAdmin || !readOnly}
                  canEngage={canEngage}
                  onPostTopLevel={(body) => comments.postComment(day.localDate, 'day', day.id, body)}
                  onReply={(parentCommentId, body) => comments.postComment(day.localDate, 'day', day.id, body, parentCommentId)}
                  onEdit={(commentId, body) => comments.editComment(day.localDate, commentId, body)}
                  onDelete={(commentId) => comments.deleteComment(day.localDate, commentId)}
                  onReport={(commentId, reason) => comments.reportComment(commentId, reason)}
                  onBlock={blockCommentAuthor}
                  onHide={(commentId) => comments.hideComment(day.localDate, commentId)}
                  onUnhide={(commentId) => comments.unhideComment(day.localDate, commentId)}
                  onShowEarlierReplies={(commentId) => comments.loadMoreReplies(day.localDate, commentId)}
                  onError={handleCommentError}
                  textColor={textColor}
                  mutedColor={mutedColor}
                  borderColor={borderColor}
                  backgroundColor={inputColor}
                  styles={styles}
                  theme={theme}
                />
              </View>
            ) : null}
            {canEdit && !dayEditor && (day.activities || []).length > 0 ? (
              <View style={themeStyle('tabs_tripBlog_110', {  }, (theme ?? _styleTheme))}>
                <Text style={themeStyle('tabs_tripBlog_111', { textColor: textColor }, (theme ?? _styleTheme))}>Planned activities</Text>
                {(day.activities || []).map((activity) => (
                  <View key={activity.id} style={themeStyle('tabs_tripBlog_112', { theme: theme }, (theme ?? _styleTheme))}>
                    <Text style={themeStyle('tabs_tripBlog_113', { textColor: textColor }, (theme ?? _styleTheme))}>{activity.name}</Text>
                    <Text style={themeStyle('tabs_tripBlog_114', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{activity.activityType}{activity.startTime ? ` · ${formatClockTime(activity.startTime)}` : ''}{activity.startLocation ? ` · ${activity.startLocation}` : ''}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            {canEdit && addingDay === day.localDate ? (
              <View style={themeStyle('tabs_tripBlog_115', {  }, (theme ?? _styleTheme))}>
                {capabilities.trip_blog_day_starter && (!dayEditor || (isRichTextEmpty(newBody) && !ownStories(day).length)) ? (
                  <View style={themeStyle('tabs_tripBlog_starterRow', {  }, (theme ?? _styleTheme))}>
                    <TouchableOpacity testID={`blog-draft-from-itinerary-${day.localDate}`} accessibilityRole="button" disabled={dayStarterBusy === day.localDate}
                      onPress={() => draftFromItinerary(day.localDate)}>
                      <Text style={styles.linkText}>{dayStarterBusy === day.localDate ? 'Drafting…' : dayEditor ? 'Start with a draft' : 'Draft from itinerary'}</Text>
                    </TouchableOpacity>
                    {storyStarter?.dayDate === day.localDate ? <>
                      <Text style={styles.helperText}>{storyStarter.body}</Text>
                      <TouchableOpacity accessibilityRole="button" style={themeStyle('blogDayTarget', {}, theme)} onPress={() => {
                        if (isRichTextEmpty(newBody)) {
                          fillComposer(storyStarter.body.split('\n').map(line => '<p>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>').join(''));
                        }
                        setStoryStarter(null);
                      }}><Text style={styles.linkText}>Use this draft</Text></TouchableOpacity>
                      <TouchableOpacity accessibilityRole="button" style={themeStyle('blogDayTarget', {}, theme)} onPress={() => setStoryStarter(null)}><Text style={styles.linkText}>Dismiss</Text></TouchableOpacity>
                    </> : null}
                    {dayStarterNotice?.dayDate === day.localDate ? <Text style={themeStyle('tabs_tripBlog_123', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{dayStarterNotice.message}</Text> : null}
                  </View>
                ) : null}
                <BlogRichTextEditor
                  key={`new-${day.localDate}-${composerRevision}`}
                  testID={`blog-new-note-editor-${day.localDate}`}
                  autoFocus={dayEditor}
                  value={newBody}
                  onChangeHTML={setNewBody}
                  borderColor={borderColor}
                  backgroundColor={inputColor}
                  textColor={textColor}
                />
                <TextInput
                  testID={`blog-new-note-tags-${day.localDate}`}
                  value={newTags}
                  onChangeText={setNewTags}
                  placeholder="Tags (optional, comma-separated)"
                  placeholderTextColor={mutedColor}
                  style={themeStyle('tabs_tripBlog_119', { textColor: textColor, borderColor: borderColor }, (theme ?? _styleTheme))}
                />
                {dayEditor ? <ActionDropdown testID={`blog-new-note-menu-${day.localDate}`} label="…" accessibilityLabel="Story options"
                  styles={styles} triggerStyle={themeStyle('blogDayTarget', {}, theme)}
                  actions={[{ id: 'blog-new-note-limit', label: 'Limit who sees this', onSelect: () => setNewNoteAudienceOpen(!newNoteAudienceOpen) }]} /> : null}
                {!dayEditor || newNoteAudienceOpen ? <BlogAudiencePicker testID={`blog-new-note-audience-${day.localDate}`} value={newAudience} onChange={setNewAudience} lists={audienceLists} disabled={creating} theme={theme} /> : null}
                <TouchableOpacity style={styles.button} onPress={() => setShowNewJournal(!showNewJournal)}>
                  <Text style={styles.buttonText}>{showNewJournal ? 'Hide planning facts and recap' : 'Add planning facts or recap'}</Text>
                </TouchableOpacity>
                {showNewJournal ? <BlogJournalDetailsEditor value={newJournal} choices={choices} onChange={setNewJournal} /> : null}
                {!dayEditor && capabilities.trip_blog_photo_composer && !pendingPhotos ? <TouchableOpacity style={styles.button} onPress={() => void openPhotoComposer(day.localDate)}>
                  <Text style={styles.buttonText}>Add photos to this day</Text>
                </TouchableOpacity> : null}
                <View style={themeStyle('tabs_tripBlog_120', {  }, (theme ?? _styleTheme))}>
                  <TouchableOpacity style={styles.button} disabled={creating || isRichTextEmpty(newBody)} onPress={() => createTextItem(day.localDate)}><Text style={styles.buttonText}>{creating ? 'Adding…' : 'Add to blog'}</Text></TouchableOpacity>
                  <TouchableOpacity style={[styles.button, themeStyle('tabs_tripBlog_121', { theme: theme }, (theme ?? _styleTheme))]} disabled={creating} onPress={() => { markUnfinished(day.localDate, !isRichTextEmpty(newBody)); setAddingDay(null); }}><Text style={themeStyle('tabs_tripBlog_122', { textColor: textColor }, (theme ?? _styleTheme))}>Keep draft</Text></TouchableOpacity>
                  <TouchableOpacity style={styles.button} disabled={creating} onPress={() => {
                    setAddingDay(null);
                    setDraftId('');
                    setNewBody('');
                    setNewJournal(emptyJournalDetails());
                    markUnfinished(day.localDate, false);
                    if (currentUserId && activeTripId) void removeJournalDraft(currentUserId, activeTripId, dayEditor ? day.localDate : undefined);
                  }}><Text style={styles.buttonText}>Discard draft</Text></TouchableOpacity>
                </View>
              </View>
            ) : null}
            {!dayEditor && canEdit && (day.items || []).length === 0 && addingDay !== day.localDate ? (
              <Text testID={`blog-day-empty-${day.localDate}`} style={themeStyle('tabs_tripBlog_123', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>No posts yet for this day.</Text>
            ) : null}
          </View>
          );
  };

  // iOS cannot open a dialog behind the phone editor's full-screen sheet, so while it is open these are drawn inside it.
  const editorDialogs = <>
      {addToDay && !readOnly && dayEditor && <DialogShell visible title={`Add to ${formatDateLong(addToDay)}`} styles={styles} onClose={() => setAddToDay(null)} testID="blog-day-add-menu">
        {[
          { label: 'Photo or video', action: () => capabilities.trip_blog_photo_composer ? openPhotoComposer(addToDay) : handleUpload(addToDay) },
          ...(capabilities.trip_blog_photo_composer ? [{ label: 'Take a photo', action: () => Platform.OS === 'web'
            ? openPhotoComposer(addToDay, [], activeTripId, null, { takeBrowserPhoto: true }) : quickCapturePhoto(addToDay) }] : []),
          { label: 'Story', action: () => {
            const day = blog?.days?.find(day => day.localDate === addToDay);
            if (day) beginEditingDay(day, true);
            else void openNoteComposer(addToDay);
          } },
          ...(capabilities.trip_blog_audio ? [{ label: 'Voice note', action: () => { openDayEditor(addToDay); setVoiceDay(addToDay); } }] : []),
          ...(placesToRate(blog?.days?.find(day => day.localDate === addToDay)).length ? [{ label: 'Rate a place', action: () => setRatingTarget({ date: addToDay }) }] : []),
          { label: 'Cancel', action: () => {} },
        ].map(({ label, action }) => <TouchableOpacity key={label} accessibilityRole="button" style={themeStyle('blogDayTarget', {}, theme)}
          onPress={() => { setAddToDay(null); void action(); }}><Text style={styles.linkText}>{label}</Text></TouchableOpacity>)}
      </DialogShell>}
      {ratingTarget && !readOnly && dayEditor && activeTripId ? (
        <BlogRatePlaceDialog key={`${activeTripId}:${ratingTarget.date}:${ratingTarget.activityId ?? ''}`} backendUrl={backendUrl} headers={headers}
          tripId={activeTripId} dayDate={ratingTarget.date} styles={styles} places={ratingPlaces} editing={Boolean(ratingTarget.activityId)}
          notes={Object.fromEntries(ownPlaceReviews(ratingDay).map(item => [item.plannedActivityRef, reviewNoteOf(item.body)]))}
          onClose={() => setRatingTarget(null)} onSaved={(activityId, stars) => {
            if (blogReadScopeRef.current !== blogReadScope) return;
            setSavedPlaceRatings(current => ({
              scope: blogReadScope,
              stars: { ...(current?.scope === blogReadScope ? current.stars : {}), [activityId]: stars },
            }));
            setRatingTarget(null);
            onPlaceRatingSaved?.();
            void load(null, true);
          }} />
      ) : null}
      <PhotoFirstComposer
        simplified={dayEditor}
        visible={!!composerFiles}
        files={composerFiles || []}
        dayDates={(composerTripId ?? activeTripId) === activeTripId ? (blog?.days ?? []).map((day) => day.localDate) : []}
        defaultDayDate={composerDefaultDay}
        defaultTags={composerDefaultTags}
        audienceLists={audienceLists}
        resume={resumePhotos}
        mosaicsEnabled={Boolean(capabilities.trip_blog_galleries)}
        existingMosaic={composerMosaic}
        maxPerMosaic={capabilities.limits?.maxAssetsPerGallery ?? 30}
        offline={connection.status === 'offline'}
        notice={noPhotoLocations(composerFiles || []) ? NO_LOCATION_NOTICE : null}
        onPersist={Platform.OS !== 'web' && currentUserId && activeTripId && (composerTripId ?? activeTripId) === activeTripId ? async (selections,audience,mosaics) => {
          await persistPendingBlogPhotos(currentUserId,activeTripId,selections,audience,composerDefaultTags,mosaics);
          setPendingPhotos(true);
        } : undefined}
        context={{ backendUrl, headers, tripId: composerTripId ?? activeTripId }}
        onClose={closePhotoComposer}
        onCommitted={handleComposerCommitted}
        styles={styles}
        theme={theme}
        textColor={textColor}
        mutedColor={mutedColor}
        borderColor={borderColor}
        backgroundColor={surfaceColor}
      />
      <Modal visible={!!quickCaptureAsset} transparent animationType="slide" onRequestClose={() => setQuickCaptureAsset(null)}>
        <View style={themeStyle('tabs_tripBlog_175', {  }, (theme ?? _styleTheme))}>
          <View style={themeStyle('tabs_tripBlog_176', { surfaceColor: surfaceColor }, (theme ?? _styleTheme))}>
            <ScrollView scrollPolicy="dialog">
              <Text style={themeStyle('tabs_tripBlog_177', { textColor: textColor }, (theme ?? _styleTheme))}>Photo added</Text>
              <Text style={themeStyle('tabs_tripBlog_178', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Add a caption now, or tap Done to add one later.</Text>
              {quickCaptureAsset ? (
                <BlogMediaMetadataEditor
                  item={quickCaptureAsset}
                  canSuggest={Boolean(capabilities.trip_blog_caption_ai)}
                  canRecord={Boolean(capabilities.trip_blog_audio_transcription)}
                  busy={metadataBusyAssetId === quickCaptureAsset.assetId}
                  onSave={(patch) => saveMediaMetadata(quickCaptureAsset, patch)}
                  onSuggest={() => suggestMediaMetadata(quickCaptureAsset)}
                  onTranscribe={(recording) => transcribeMediaCaption(quickCaptureAsset, recording)}
                  textColor={textColor}
                  mutedColor={mutedColor}
                  borderColor={borderColor}
                  backgroundColor={inputColor}
                  styles={styles}
                  theme={theme}
                />
              ) : null}
              {quickCaptureAsset?.blogItemId ? (
                <BlogItemAudienceEditor testID="blog-quick-capture-audience" item={quickCaptureAsset} lists={audienceLists} theme={theme}
                  onSave={async (next) => {
                    await changeItemAudience(quickCaptureAsset, next);
                    setQuickCaptureAsset((current) => current && { ...current, ...next });
                  }} />
              ) : null}
              <TouchableOpacity
                testID="blog-quick-capture-done"
                style={[styles.button, themeStyle('tabs_tripBlog_179', { theme: theme }, (theme ?? _styleTheme))]}
                onPress={() => setQuickCaptureAsset(null)}
              >
                <Text style={themeStyle('tabs_tripBlog_180', { textColor: textColor }, (theme ?? _styleTheme))}>Done</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </View>
      </Modal>
      <Modal visible={showQuotaModal} transparent animationType="slide" onRequestClose={() => setShowQuotaModal(false)}>
        <View style={themeStyle('tabs_tripBlog_181', {  }, (theme ?? _styleTheme))}>
          <View style={themeStyle('tabs_tripBlog_182', { surfaceColor: surfaceColor }, (theme ?? _styleTheme))}>
            <Text style={themeStyle('tabs_tripBlog_183', { textColor: textColor }, (theme ?? _styleTheme))}>Storage quota exceeded</Text>
            <Text style={themeStyle('tabs_tripBlog_184', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>You don't have enough storage to upload this photo. Upgrade your storage to continue.</Text>
            {storagePlans.map(plan => (
              <TouchableOpacity
                key={plan.planKey}
                style={[styles.button, themeStyle('tabs_tripBlog_185', {  }, (theme ?? _styleTheme))]}
                onPress={() => purchaseStorage(plan.planKey)}
              >
                <Text style={styles.buttonText}>Add {plan.planKey.split('_')[1].toUpperCase()} Storage</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={[styles.button, themeStyle('tabs_tripBlog_187', { theme: theme }, (theme ?? _styleTheme))]}
              onPress={() => setShowQuotaModal(false)}
            >
              <Text style={themeStyle('tabs_tripBlog_188', { textColor: textColor }, (theme ?? _styleTheme))}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
      <ConfirmDialog
        visible={Boolean(pendingRemoval)}
        title={`Delete this ${removalKind(pendingRemoval)}?`}
        message={removalKind(pendingRemoval) === 'post' ? 'The post is removed from the trip blog for everyone.' : removalKind(pendingRemoval) === 'mosaic' ? 'The mosaic and every photo in it are removed from the trip blog for everyone.' : `The ${removalKind(pendingRemoval)} is removed from the trip blog for everyone.`}
        confirmLabel="Delete"
        busy={deleting}
        busyLabel="Deleting…"
        errorMessage={removalError}
        onConfirm={() => { void confirmRemoval(); }}
        onCancel={() => { if (!deleting) setPendingRemoval(null); }}
        styles={styles}
        testID="blog-delete-confirm"
      />
  </>;

  return (
    <View style={themeStyle('tabs_tripBlog_3', {  }, (theme ?? _styleTheme))}>
      {loading && blog && !isEditingBlog ? (
        <View style={themeStyle('tabs_tripBlog_4', { theme: theme }, (theme ?? _styleTheme))}>
          <ActivityIndicator size="small" color={(theme ?? _styleTheme).colors.textMuted} />
          <Text style={themeStyle('tabs_tripBlog_5', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Updating…</Text>
        </View>
      ) : null}
      <ScrollView
        ref={scrollRef}
        testID="blog-scroll"
        alwaysBounceVertical
        refreshControl={<RefreshControl refreshing={pullRefreshing} onRefresh={onPullRefresh} tintColor={(theme ?? _styleTheme).colors.textMuted} testID="blog-pull-refresh" />}
        scrollEventThrottle={100}
        onScroll={({ nativeEvent: { layoutMeasurement, contentOffset, contentSize } }) => {
          readingOffset.current = contentOffset.y;
          if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 300) loadMore(true);
        }}
        style={themeStyle('tabs_tripBlog_6', {  }, (theme ?? _styleTheme))}
        contentContainerStyle={[themeStyle('tabs_tripBlog_7', {  }, (theme ?? _styleTheme)), scrollClearanceStyle(scrollClearance)]}
      >
        <View style={themeStyle('tabs_tripBlog_8', {  }, (theme ?? _styleTheme))}>
      <View style={themeStyle('tabs_tripBlog_9', { surfaceColor: surfaceColor }, (theme ?? _styleTheme))}>
        <View testID="blog-masthead-layout" style={themeStyle('tabs_tripBlog_10', { compactMasthead: compactMasthead }, (theme ?? _styleTheme))}>
          {canEditMasthead ? (
            <View style={themeStyle('tabs_tripBlog_11', { compactMasthead: compactMasthead }, (theme ?? _styleTheme))}>
              <TextInput
                testID="blog-masthead-title-input"
                value={mastheadDraft?.title ?? (blog?.title ?? '')}
                onChangeText={(text) => scheduleMastheadSave({ title: text.slice(0, 200) })}
                placeholder="Trip Blog"
                placeholderTextColor={mutedColor}
                style={[styles.sectionTitle, themeStyle('tabs_tripBlog_12', { textColor: textColor, displayFont: displayFont }, (theme ?? _styleTheme))]}
              />
              <TextInput
                testID="blog-masthead-subtitle-input"
                value={mastheadDraft?.subtitle ?? (blog?.subtitle ?? '')}
                onChangeText={(text) => scheduleMastheadSave({ subtitle: text.slice(0, 300) })}
                placeholder="Add a subtitle…"
                placeholderTextColor={mutedColor}
                style={themeStyle('tabs_tripBlog_13', { mutedColor: mutedColor }, (theme ?? _styleTheme))}
              />
              <Text accessibilityLiveRegion="polite" style={themeStyle('tabs_tripBlog_14', { mutedColor }, theme)}>{saveStateLabel('masthead') ?? '\u00a0'}</Text>
            </View>
          ) : (
            <View style={themeStyle('tabs_tripBlog_15', { compactMasthead: compactMasthead }, (theme ?? _styleTheme))}>
              <Text style={[styles.sectionTitle, themeStyle('tabs_tripBlog_16', { displayFont: displayFont }, (theme ?? _styleTheme))]}>{blog?.title || 'Trip Blog'}</Text>
              {blog?.subtitle ? <Text style={themeStyle('tabs_tripBlog_17', { mutedColor: mutedColor, displayFontItalic: displayFontItalic }, (theme ?? _styleTheme))}>{blog.subtitle}</Text> : null}
            </View>
          )}
          <View testID="blog-masthead-actions" style={themeStyle('tabs_tripBlog_18', { compactMasthead: compactMasthead }, (theme ?? _styleTheme))}>
            {canAddMastheadPhoto ? (
              <TouchableOpacity
                testID="blog-camera-capture"
                accessibilityLabel="Add photo"
                accessibilityRole="button"
                accessibilityState={{ expanded: showPhotoSources }}
                disabled={photoPickerBusy}
                onPress={() => setShowPhotoSources(current => !current)}
                style={themeStyle('blogHeaderButton', { dimmed: photoPickerBusy }, theme)}
              >
                <IconText style={themeStyle('blogHeaderButtonText', {}, theme)}>
                  {pickingBrowserMedia ? 'Preparing photos…' : quickCapturing ? 'Opening camera…' : '📷 Add photo'}
                </IconText>
              </TouchableOpacity>
            ) : null}
            {capabilities.trip_blog_keepsake_export ? (
              <BlogKeepsakeButton nativeEnabled={capabilities.planning_native_map === true} backendUrl={backendUrl}
                headers={headers} tripId={activeTripId} renderTrigger={renderBlogActions} />
            ) : renderBlogActions()}
          </View>
        </View>
        {!readOnly && publication?.actions && (
          <BlogPublicationStatusLine status={publication} busy={publicationBusy}
            onPreview={() => void publicationAction('preview')} theme={theme} />
        )}
        {canAddMastheadPhoto && showPhotoSources ? (
          <View style={[styles.row, themeStyle('tabs_tripBlog_47', {}, theme)]}>
            {mastheadPhotoActions.map(action => (
              <TouchableOpacity key={action.id} testID={action.id} accessibilityRole="button"
                style={themeStyle('blogHeaderButton', {}, theme)}
                onPress={() => { setShowPhotoSources(false); action.onSelect(); }}>
                <Text style={themeStyle('blogHeaderButtonText', {}, theme)}>{action.label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        ) : null}
        {ai.available ? <>
          <BlogAiDraftNotice ai={ai} />
          <BlogAiDraftDialogs ai={ai} lists={audienceLists} styles={styles} postingAll={postingAllAiDrafts} closePostAll={() => setPostingAllAiDrafts(false)} />
        </> : null}
        {canReviewPhotoSuggestions ? (
          <AssistantPhotoReview key={activeTripId + ':' + currentUserId} tripId={activeTripId} backendUrl={backendUrl}
            headers={headers} open={photoSuggestionsOpen} onApplied={() => void load()} />
        ) : null}
        {/* Phase 1 masthead stat row (redesign proposal §1) — the "trip at a glance" strip. */}
        <View testID="blog-trip-stats" style={themeStyle('tabs_tripBlog_27', {  }, (theme ?? _styleTheme))}>
          <Text style={themeStyle('tabs_tripBlog_28', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
            <Text style={themeStyle('tabs_tripBlog_29', { textColor: textColor }, (theme ?? _styleTheme))}>{tripStats.dayCount}</Text> {tripStats.dayCount === 1 ? 'day' : 'days'}
          </Text>
          {tripStats.photoCount > 0 ? (
            <Text style={themeStyle('tabs_tripBlog_30', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('tabs_tripBlog_31', { textColor: textColor }, (theme ?? _styleTheme))}>{tripStats.photoCount}</Text> {tripStats.photoCount === 1 ? 'photo' : 'photos'}
            </Text>
          ) : null}
          {tripStats.videoCount > 0 ? (
            <Text style={themeStyle('tabs_tripBlog_32', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('tabs_tripBlog_33', { textColor: textColor }, (theme ?? _styleTheme))}>{tripStats.videoCount}</Text> {tripStats.videoCount === 1 ? 'video' : 'videos'}
            </Text>
          ) : null}
          {tripStats.contributorCount > 0 ? (
            <Text style={themeStyle('tabs_tripBlog_34', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('tabs_tripBlog_35', { textColor: textColor }, (theme ?? _styleTheme))}>{tripStats.contributorCount}</Text> {tripStats.contributorCount === 1 ? 'traveler' : 'travelers'}
            </Text>
          ) : null}
          {tripStats.distanceKm != null ? (
            <Text style={themeStyle('tabs_tripBlog_36', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
              approx. <Text style={themeStyle('tabs_tripBlog_37', { textColor: textColor }, (theme ?? _styleTheme))}>{tripStats.distanceKm}</Text> km
            </Text>
          ) : null}
          {onChangeTemperatureUnit && hasWeatherFacts ? (
            <View testID="blog-temperature-unit" accessibilityRole="radiogroup" accessibilityLabel="Temperature unit" style={themeStyle('tabs_tripBlog_38', { borderColor: borderColor }, (theme ?? _styleTheme))}>
              {(['fahrenheit', 'celsius'] as TemperatureUnit[]).map((unit) => {
                const selected = temperatureUnit === unit;
                return (
                  <TouchableOpacity
                    key={unit}
                    testID={`blog-temperature-unit-${unit}`}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={unit === 'fahrenheit' ? 'Fahrenheit' : 'Celsius'}
                    onPress={() => { if (!selected) onChangeTemperatureUnit(unit); }}
                    style={themeStyle('tabs_tripBlog_39', { selected: selected, theme: theme }, (theme ?? _styleTheme))}
                  >
                    <Text style={themeStyle('tabs_tripBlog_40', { selected: selected, mutedColor: mutedColor }, (theme ?? _styleTheme))}>{unit === 'fahrenheit' ? '°F' : '°C'}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}
        </View>
        {tripMapPoints.length ? (
          <TripDayMap points={tripMapPoints} backendUrl={backendUrl} requestHeaders={headers} testID="trip-blog-route-map" />
        ) : null}
        {dayEditor ? null : <Text style={themeStyle('tabs_tripBlog_41', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
          {editMode
            ? 'Editing mode — changes are saved to the trip blog.'
            : publicPreview
              ? `Public preview — only content intended for public sharing is shown${visibleDays.some((day) => hasAiDraftToShow(ai, day.localDate)) ? ', plus your trip’s AI drafts, which only travelers see' : ''}.`
              : 'Traveler/follower view — all shared trip blog content is shown.'}
        </Text>}
        {capabilities.trip_blog_offline_queue && offlineQueueCount > 0 ? (
          <View testID="blog-offline-queue-status" style={themeStyle('tabs_tripBlog_42', {  }, (theme ?? _styleTheme))}>
            <Text style={themeStyle('tabs_tripBlog_43', {  }, (theme ?? _styleTheme))}>{offlineQueueCount} {offlineQueueCount === 1 ? 'entry is' : 'entries are'} saved on this device</Text>
            <Text style={themeStyle('tabs_tripBlog_44', {  }, (theme ?? _styleTheme))}>{connection.status === 'online' ? 'Syncing now…' : 'They will publish when this device reconnects.'}</Text>
          </View>
        ) : null}
        {canEditMasthead ? (
          <AutoGrowTextInput
            testID="blog-masthead-introduction-input"
            value={mastheadDraft?.introduction ?? (blog?.introduction ?? '')}
            onChangeText={(text) => scheduleMastheadSave({ introduction: text.slice(0, 5000) })}
            placeholder="Add an introduction for readers of this blog…"
            placeholderTextColor={mutedColor}
            minHeight={44}
            maxLines={10}
            lineHeight={20}
            style={themeStyle('tabs_tripBlog_45', { textColor: textColor, borderColor: borderColor, inputColor: inputColor }, (theme ?? _styleTheme))}
          />
        ) : (blog?.introduction ? <Text style={themeStyle('tabs_tripBlog_46', { textColor: textColor }, (theme ?? _styleTheme))}>{blog.introduction}</Text> : null)}
      </View>
        {!dayEditor && canEditMasthead && capabilities.trip_blog_photo_composer && visibleDays.length > 0 ? (
          <View style={[styles.row, themeStyle('tabs_tripBlog_47', {  }, (theme ?? _styleTheme))]}>
            {trips.length > 1 ? (
              <View style={[styles.input, styles.dropdown, themeStyle('tabs_tripBlog_48', {  }, (theme ?? _styleTheme))]}>
                <TouchableOpacity testID="blog-upload-trip-select" onPress={() => setShowUploadTripDropdown((open) => !open)}>
                  <Text style={styles.cellText}>{uploadTrip?.name || uploadTrip?.destination || 'Select trip'}</Text>
                </TouchableOpacity>
                {showUploadTripDropdown ? (
                  <View style={styles.dropdownList}>
                    {uploadTripsSorted.map((trip) => (
                      <DropdownOptionButton
                        key={trip.id}
                        styles={styles}
                        testID={`blog-upload-trip-option-${trip.id}`}
                        onPress={() => {
                          uploadTripManuallyPicked.current = true;
                          setUploadTripId(trip.id);
                          setShowUploadTripDropdown(false);
                        }}
                      >
                        <Text style={styles.cellText}>{trip.name || trip.destination}</Text>
                      </DropdownOptionButton>
                    ))}
                  </View>
                ) : null}
              </View>
            ) : null}
            {!isPhoneLayout ? <TouchableOpacity
              testID="blog-add-photos"
              accessibilityRole="button"
              style={[styles.button, themeStyle('tabs_tripBlog_49', {  }, (theme ?? _styleTheme))]}
              onPress={() => openPhotoComposer(localDateString(), [], uploadTripId || activeTripId)}
              disabled={uploading}
            >
              <IconText style={styles.buttonText}>＋ Add photos to this trip</IconText>
            </TouchableOpacity> : null}
          </View>
        ) : null}
        <BlogMainPicture tripId={activeTripId} backendUrl={backendUrl} headers={headers} styles={styles} canEdit={canEditMasthead}
          cover={blog?.cover} photos={[...(blog?.tripPhotos ?? []), ...visibleDays.flatMap(day => mediaForDay(day))]} onChanged={() => void load()} />
        {(blog?.tripPhotos?.length ?? 0) > 0 ? <>
          <DayMediaGallery items={blog.tripPhotos} onOpenLightbox={() => { setLightboxAsset(null); setLightboxDay('trip'); }} styles={styles} theme={theme} textColor={textColor} mutedColor={mutedColor} borderColor={borderColor} backgroundColor={inputColor} />
          <DayMediaLightbox visible={lightboxDay === 'trip' || Boolean(lightboxAsset && !lightboxDay)} initialAssetId={lightboxAsset} items={blog.tripPhotos} onClose={() => { setLightboxDay(null); setLightboxAsset(null); }} styles={styles} textColor={textColor} mutedColor={mutedColor} borderColor={borderColor} backgroundColor={inputColor} />
        </> : null}
        {!readOnly && photoUpdate?.scope === blogReadScope ? <BlogPhotoUpdateNotice key={photoUpdate.assetIds.join(',')} backendUrl={backendUrl} headers={headers} tripId={photoUpdate.tripId} assetIds={photoUpdate.assetIds} onDismiss={() => setPhotoUpdate(null)} /> : null}
        {visibleDays.map(day => {
          const inline = dayEditor && !compactMasthead && activeEditorDay?.localDate === day.localDate;
          return renderDay(inline ? activeEditorDay : day, dayEditor ? inline : canEdit);
        })}
        {cursor ? (
          <TouchableOpacity
            style={[styles.button, themeStyle('tabs_tripBlog_127', {  }, (theme ?? _styleTheme))]}
            onPress={() => loadMore()}
            disabled={loading}
          >
            <Text style={[styles.buttonText, themeStyle('tabs_tripBlog_128', {  }, (theme ?? _styleTheme))]}>
              {loading ? 'Loading…' : 'Load more days'}
            </Text>
          </TouchableOpacity>
        ) : null}
        {/* Phase 0 reorder — the recap is the "Relive this trip" moment (redesign notes §1), kept
            prominent after the last day rather than buried above the story. */}
        {capabilities.trip_blog_recap && canReliveTrip ? (
          <View style={themeStyle('tabs_tripBlog_129', {  }, (theme ?? _styleTheme))} onLayout={(e) => { recapY.current = e.nativeEvent.layout.y; }}>
            {!readOnly && blog?.days?.length ? (
              <TouchableOpacity accessibilityRole="button" style={styles.button} onPress={() => {
                if (!dayEditor) setEditMode(true);
                void openNoteComposer(blog.days[blog.days.length - 1].localDate,true);
              }}>
                <Text style={styles.buttonText}>Write a recap note</Text>
              </TouchableOpacity>
            ) : null}
            {recap ? (
              <TripRecapCards
                nativeEnabled={capabilities.planning_native_map === true}
                mapDays={Object.entries(publicPreview ? {} : dayMapPoints).map(([dayDate, mapPoints]) => ({ dayDate, mapPoints }))}
                recap={recap}
                topPhotoUrl={visibleDays.flatMap(mediaForDay).find((item) => item.assetId === recap?.topPhoto?.assetId)?.primaryUrl}
                fallbackPhotoUrl={visibleDays.flatMap(mediaForDay).find((item) => item.mediaKind === 'photo' && (item.primaryUrl || item.thumbnailUrl))?.primaryUrl}
                shareUrl={publicPageUrl}
                textColor={textColor}
                mutedColor={mutedColor}
                borderColor={borderColor}
                backgroundColor={surfaceColor}
                showAwards={Boolean(capabilities.trip_blog_trip_awards)}
                theme={theme}
                displayFont={displayFont}
                displayFontItalic={displayFontItalic}
              />
            ) : (
              <View>
                <TouchableOpacity testID="trip-blog-build-recap" accessibilityRole="button" disabled={recapBusy} onPress={() => loadRecap()} style={[styles.button, themeStyle('tabs_tripBlog_130', { theme: theme }, (theme ?? _styleTheme))]}>
                  <Text style={styles.buttonText}>{recapBusy ? 'Building recap…' : 'Relive this trip'}</Text>
                </TouchableOpacity>
                {recapNotice ? <Text style={themeStyle('tabs_tripBlog_131', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{recapNotice}</Text> : null}
              </View>
            )}
          </View>
        ) : null}
        </View>
      </ScrollView>
      <Modal visible={Boolean(activeEditorDay && compactMasthead)} animationType="slide" presentationStyle="fullScreen" onRequestClose={closeDayEditor}>
        {activeEditorDay && compactMasthead ? <View testID="blog-day-editor-sheet" style={themeStyle('blogDayEditorSheet', {}, theme)}>
          <TouchableOpacity accessibilityRole="button" testID={`blog-day-editor-done-${editingDay}`} onPress={closeDayEditor}
            style={themeStyle('blogDayTarget', {}, theme)}><Text style={styles.linkText}>Done</Text></TouchableOpacity>
          <ScrollView scrollPolicy="dialog" style={themeStyle('dialogScroll', {}, theme)}>{renderDay(activeEditorDay, true)}</ScrollView>
          {editorDialogs}
        </View> : null}
      </Modal>
      {dayPickerOpen && dayEditor && <DialogShell visible title="Choose a blog day" styles={styles} onClose={() => setDayPickerOpen(false)}>
        {(blog?.days ?? []).map(day => <TouchableOpacity key={day.id} accessibilityRole="button"
          onPress={() => { setDayPickerOpen(false); setAddToDay(day.localDate); }} style={themeStyle('blogDayTarget', {}, theme)}>
          <Text style={styles.linkText}>{formatDateLong(day.localDate)}</Text>
        </TouchableOpacity>)}
        {cursor ? <TouchableOpacity accessibilityRole="button" style={themeStyle('blogDayTarget', {}, theme)} onPress={() => loadMore()}><Text style={styles.linkText}>Load more days</Text></TouchableOpacity> : null}
        <TouchableOpacity accessibilityRole="button" style={themeStyle('blogDayTarget', {}, theme)} onPress={() => setDayPickerOpen(false)}><Text style={styles.linkText}>Cancel</Text></TouchableOpacity>
      </DialogShell>}
      {activeEditorDay && compactMasthead ? null : editorDialogs}
      {!readOnly && activeTripId && <BlogPublicPreview visible={showPublicPreview} tripId={activeTripId} headers={headers} onClose={() => setShowPublicPreview(false)} styles={styles} />}
      {blogPanel === 'sharing' && !readOnly && <DialogShell visible title="Sharing settings" styles={styles} onClose={() => setBlogPanel(null)} testID="blog-sharing-settings">
        <ActivitySharingControls tripId={activeTripId} backendUrl={backendUrl} headers={headers} />
        <View testID="blog-photo-location-settings" style={themeStyle('tabs_tripBlog_151', { borderColor: borderColor, inputColor: inputColor }, (theme ?? _styleTheme))}>
          <Text style={themeStyle('tabs_tripBlog_152', { textColor: textColor }, (theme ?? _styleTheme))}>Keep photo locations: {blog?.photoLocationEnabled ? 'On' : 'Off'}</Text>
          <Text style={themeStyle('tabs_tripBlog_153', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
            Off by default. When on, photos added from now on keep where they were taken, which lets this trip draw a map of each day. Photos already added are not changed, and turning this off does not remove locations already saved. Only travelers see exact locations; followers see a map only if you also share day maps below.
          </Text>
          <TouchableOpacity
            testID="blog-photo-location-toggle"
            accessibilityRole="switch"
            accessibilityState={{ checked: Boolean(blog?.photoLocationEnabled), disabled: photoLocationBusy }}
            disabled={photoLocationBusy}
            onPress={() => setPhotoLocation(!blog?.photoLocationEnabled)}
            style={[styles.button, themeStyle('tabs_tripBlog_154', { blog: blog, theme: theme }, (theme ?? _styleTheme))]}
          >
            <Text style={blog?.photoLocationEnabled ? themeStyle('tabs_tripBlog_155', { textColor: textColor }, (theme ?? _styleTheme)) : styles.buttonText}>{photoLocationBusy ? 'Updating…' : blog?.photoLocationEnabled ? 'Stop keeping locations' : 'Keep photo locations'}</Text>
          </TouchableOpacity>
          {photoLocationNotice ? <Text style={themeStyle('tabs_tripBlog_156', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{photoLocationNotice}</Text> : null}
        </View>
        <View testID="blog-shared-map-settings" style={themeStyle('tabs_tripBlog_157', { borderColor: borderColor, inputColor: inputColor }, (theme ?? _styleTheme))}>
          <Text style={themeStyle('tabs_tripBlog_158', { textColor: textColor }, (theme ?? _styleTheme))}>Follower day maps: {blog?.sharedMapEnabled ? 'On' : 'Off'}</Text>
          <Text style={themeStyle('tabs_tripBlog_159', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>
            Off by default. When on, followers see a map of each day built from your photo locations, rounded to about 1 km, without places near where you stayed. Any traveler can change this. Travelers always see their own exact locations.
          </Text>
          {blog?.sharedMapEnabled ? (
            <TouchableOpacity testID="blog-shared-map-off" accessibilityRole="button" disabled={mapShareBusy} onPress={() => setSharedMap(false)} style={[styles.button, themeStyle('tabs_tripBlog_160', { theme: theme }, (theme ?? _styleTheme))]}>
              <Text style={themeStyle('tabs_tripBlog_161', { textColor: textColor }, (theme ?? _styleTheme))}>{mapShareBusy ? 'Updating…' : 'Stop sharing maps'}</Text>
            </TouchableOpacity>
          ) : (
            <View style={themeStyle('tabs_tripBlog_162', {  }, (theme ?? _styleTheme))}>
              <TouchableOpacity testID="blog-shared-map-preview" accessibilityRole="button" disabled={mapShareBusy} onPress={loadMapPreview} style={[styles.button, themeStyle('tabs_tripBlog_163', { theme: theme }, (theme ?? _styleTheme))]}>
                <Text style={themeStyle('tabs_tripBlog_164', { textColor: textColor }, (theme ?? _styleTheme))}>{mapShareBusy && !mapPreview ? 'Building preview…' : 'Preview what followers would see'}</Text>
              </TouchableOpacity>
              {mapPreview ? (
                <View testID="blog-shared-map-preview-result" style={themeStyle('tabs_tripBlog_165', {  }, (theme ?? _styleTheme))}>
                  {mapPreview.length === 0 ? (
                    <Text style={themeStyle('tabs_tripBlog_166', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>No day has enough photo locations to show a map, so followers would see none.</Text>
                  ) : (
                    <>
                      <Text style={themeStyle('tabs_tripBlog_167', { textColor: textColor }, (theme ?? _styleTheme))}>Followers would see a map on {mapPreview.length} {mapPreview.length === 1 ? 'day' : 'days'}:</Text>
                      {mapPreview.map((day) => (
                        <View key={day.dayDate} style={themeStyle('tabs_tripBlog_168', {  }, (theme ?? _styleTheme))}>
                          <Text style={themeStyle('tabs_tripBlog_169', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{day.dayDate} · {day.points.length} approximate areas</Text>
                          {Platform.OS === 'web' ? (
                            <TripMap
                              testID={`blog-shared-map-preview-${day.dayDate}`}
                              points={day.points.map((point, index) => ({ id: `preview-${day.dayDate}-${index}`, kind: 'activity' as const, lat: point.lat, lng: point.lng, coordinateSource: 'manual' as const, title: `Approximate area ${index + 1}` }))}
                            />
                          ) : null}
                        </View>
                      ))}
                    </>
                  )}
                  <TouchableOpacity testID="blog-shared-map-on" accessibilityRole="button" disabled={mapShareBusy || mapPreview.length === 0} onPress={() => setSharedMap(true)} style={[styles.button, themeStyle('tabs_tripBlog_170', { mapPreview: mapPreview }, (theme ?? _styleTheme))]}>
                    <Text style={styles.buttonText}>{mapShareBusy ? 'Updating…' : 'Share these maps with followers'}</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          )}
          {mapShareNotice ? <Text style={themeStyle('tabs_tripBlog_171', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>{mapShareNotice}</Text> : null}
        </View>
        <TouchableOpacity accessibilityRole="button" style={styles.button} onPress={() => setBlogPanel(null)}><Text style={styles.buttonText}>Done</Text></TouchableOpacity>
      </DialogShell>}
      {blogPanel === 'discovery' && <DialogShell visible title="Search and places" styles={styles} onClose={() => setBlogPanel(null)} testID="blog-search-and-places">
        <BlogDiscoveryPanel
          backendUrl={backendUrl}
          headers={headers}
          tripId={activeTripId}
          searchEnabled={Boolean(capabilities.trip_blog_search)}
          placesEnabled={Boolean(capabilities.trip_blog_places && !readOnly)}
          textColor={textColor}
          mutedColor={mutedColor}
          borderColor={borderColor}
          backgroundColor={inputColor}
          theme={theme}
          onRated={() => { onPlaceRatingSaved?.(); void load(); }}
        />
        <TouchableOpacity accessibilityRole="button" style={styles.button} onPress={() => setBlogPanel(null)}><Text style={styles.buttonText}>Done</Text></TouchableOpacity>
      </DialogShell>}
    </View>
  );
};

export default TripBlogTab;
