import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import KeyboardAwareModal from './KeyboardAwareModal';
import ItineraryDraftReview from './ItineraryDraftReview';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';
import { getSocket, SERVER_EVENTS } from '../utils/socket';
import { fetchDrafts, type DraftApi, type DraftSummary } from '../tabs/itineraryDrafts';
import type { DraftReviewLink } from '../utils/appRoutes';

// Trip overview banner for itinerary drafts (plan tasks 1.28 and 1.35): lists the drafts this
// person can see and opens one for review. The server decides visibility; loading failures have a retry
// state, and switching accounts/trips discards the old component's private data.

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  tripId: string;
  currentUserId: string | null;
  readOnly?: boolean;
  /** Compatibility hint for Day/Today callers; this panel only shows drafts and review. */
  compact?: boolean;
  /** Browse every visible draft, including applied and discarded drafts. */
  historyOnly?: boolean;
  openLink?: DraftReviewLink | null;
  onOpenLinkHandled?: () => void;
  /** Called after an apply or undo changed the live itinerary. */
  onTripChanged: () => void;
};

const DraftsPanel: React.FC<Props> = ({ backendUrl, headers, tripId, currentUserId, readOnly, historyOnly = false, openLink, onOpenLinkHandled, onTripChanged }) => {
  const theme = useAppTheme();
  const api: DraftApi = useMemo(() => ({ backendUrl, headers }), [backendUrl, headers]);
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [open, setOpen] = useState<{ draftId: string; revision: number | null } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const mounted = useRef(false);
  const requestId = useRef(0);

  const refresh = useCallback(() => {
    if (readOnly) return;
    const id = ++requestId.current;
    setLoading(true);
    setLoadError(false);
    fetchDrafts(api, tripId, historyOnly).then(rows => {
      if (mounted.current && id === requestId.current) setDrafts(rows);
    }).catch((error: unknown) => {
      if (mounted.current && id === requestId.current) {
        setLoadError(true);
        if (error && typeof error === 'object' && 'status' in error && [401, 403, 404].includes(Number(error.status))) {
          setDrafts([]);
          setOpen(null);
        }
      }
    }).finally(() => {
      if (mounted.current && id === requestId.current) setLoading(false);
    });
  }, [api, tripId, historyOnly, readOnly]);

  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => { mounted.current = false; requestId.current += 1; };
  }, [refresh]);

  useEffect(() => {
    let socket: ReturnType<typeof getSocket> | null = null;
    try { socket = getSocket(); } catch { return undefined; }
    const onChanged = (event: { tripId?: string }) => { if (event?.tripId === tripId) refresh(); };
    socket.on(SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED, onChanged);
    return () => { socket?.off(SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED, onChanged); };
  }, [refresh, tripId]);

  useEffect(() => {
    if (!openLink || openLink.tripId !== tripId) return;
    setOpen({ draftId: openLink.draftId, revision: openLink.revision });
    onOpenLinkHandled?.();
  }, [openLink, onOpenLinkHandled, tripId]);

  const active = drafts.filter((d) => d.status === 'open' || d.status === 'partially_applied');
  const visibleDrafts = historyOnly ? drafts : active;
  const s = themeStyle('itineraryDraftsPanel', {}, theme);

  if (readOnly || (!historyOnly && !active.length && !open && !loadError)) return null;

  return (
    <View testID="itinerary-drafts-panel">
      {loading && historyOnly ? <Text style={s.muted}>Loading itinerary drafts…</Text> : null}
      {loadError ? <View accessibilityRole="alert"><Text style={s.error}>Could not load itinerary drafts.</Text><TouchableOpacity onPress={refresh} accessibilityRole="button" testID="itinerary-drafts-retry"><Text style={s.link}>Try again</Text></TouchableOpacity></View> : null}
      {visibleDrafts.length ? (
        <View style={s.banner} testID="itinerary-drafts-banner">
          <Text style={s.bannerTitle}>{historyOnly ? 'Itinerary drafts' : active.length === 1 ? 'An itinerary draft is ready to review' : `${active.length} itinerary drafts are ready to review`}</Text>
          <Text style={s.muted}>{historyOnly ? 'Open a draft to see its history or undo an apply.' : 'Nothing changes in the trip until you choose what to apply.'}</Text>
          {visibleDrafts.map((draft) => (
            <TouchableOpacity key={draft.id} onPress={() => setOpen({ draftId: draft.id, revision: null })} accessibilityRole="button" testID={`itinerary-draft-open-${draft.id}`} style={s.draftRow}>
              <Text style={s.draftTitle} numberOfLines={1}>{draft.title}</Text>
              <Text style={s.muted}>{draft.visibility === 'private' ? 'Private' : 'Shared'} · {draft.status.replace('_', ' ')}</Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      {historyOnly && !loading && !loadError && !drafts.length ? <Text style={s.muted}>No itinerary drafts yet.</Text> : null}

      <KeyboardAwareModal visible={Boolean(open)} animationType="slide" onRequestClose={() => setOpen(null)}>
        {open ? (
          <ItineraryDraftReview
            api={api}
            tripId={tripId}
            draftId={open.draftId}
            initialRevision={open.revision}
            currentUserId={currentUserId}
            onClose={() => { setOpen(null); refresh(); }}
            onTripChanged={() => { refresh(); onTripChanged(); }}
            onOpenDraft={(draftId) => { setOpen({ draftId, revision: null }); refresh(); }}
          />
        ) : null}
      </KeyboardAwareModal>
    </View>
  );
};

// A trip/account switch must discard the old list, open review
// immediately. Pending responses from the old component cannot populate the new one.
export const ItineraryDraftsPanel: React.FC<Props> = props => {
  const scope = [props.backendUrl, props.tripId, props.currentUserId, props.headers.Authorization ?? props.headers.authorization, props.historyOnly, props.readOnly];
  const identity = useRef({ scope, key: 0 });
  if (scope.some((value, index) => value !== identity.current.scope[index])) identity.current = { scope, key: identity.current.key + 1 };
  return <DraftsPanel key={identity.current.key} {...props} />;
};

export default ItineraryDraftsPanel;
