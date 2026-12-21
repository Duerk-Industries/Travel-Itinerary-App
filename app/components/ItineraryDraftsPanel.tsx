import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import KeyboardAwareModal from './KeyboardAwareModal';
import ItineraryDraftReview from './ItineraryDraftReview';
import DailyTripReview from './DailyTripReview';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';
import { getSocket, SERVER_EVENTS } from '../utils/socket';
import { fetchDrafts, importDraftJson, type DraftApi, type DraftSummary } from '../tabs/itineraryDrafts';
import type { DraftReviewLink } from '../utils/appRoutes';

// Trip overview banner for itinerary drafts (plan tasks 1.28 and 1.35): lists the drafts this
// person can see, opens one for review, and takes a pasted WanderBunnies itinerary JSON as a new
// private draft. The server decides visibility; loading failures have a retry
// state, and switching accounts/trips discards the old component's private data.

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  tripId: string;
  currentUserId: string | null;
  readOnly?: boolean;
  /** Compact mode (used in Day/Today view): hides the JSON paste trigger and only shows active drafts + review modal. */
  compact?: boolean;
  /** Browse every visible draft, including applied and discarded drafts. */
  historyOnly?: boolean;
  openLink?: DraftReviewLink | null;
  onOpenLinkHandled?: () => void;
  /** Called after an apply or undo changed the live itinerary. */
  onTripChanged: () => void;
};

const MAX_PASTE_BYTES = 256 * 1024;

const DraftsPanel: React.FC<Props> = ({ backendUrl, headers, tripId, currentUserId, readOnly, compact = false, historyOnly = false, openLink, onOpenLinkHandled, onTripChanged }) => {
  const theme = useAppTheme();
  const api: DraftApi = useMemo(() => ({ backendUrl, headers }), [backendUrl, headers]);
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [open, setOpen] = useState<{ draftId: string; revision: number | null } | null>(null);
  const [importing, setImporting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const importPending = useRef(false);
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

  const submitImport = async () => {
    if (importPending.current) return;
    setImportError(null);
    if (new TextEncoder().encode(pasted).length > MAX_PASTE_BYTES) {
      setImportError('That is too large to import (the limit is 256 KB).');
      return;
    }
    let payload: unknown;
    try { payload = JSON.parse(pasted); } catch { setImportError('That is not valid JSON.'); return; }
    importPending.current = true;
    setSubmitting(true);
    try {
      const result = await importDraftJson(api, tripId, payload);
      if (!mounted.current) return;
      setImporting(false);
      setPasted('');
      refresh();
      setOpen({ draftId: result.draft.id, revision: null });
    } catch (e) {
      if (mounted.current) setImportError(e instanceof Error ? e.message : 'The import failed.');
    } finally { importPending.current = false; if (mounted.current) setSubmitting(false); }
  };

  const active = drafts.filter((d) => d.status === 'open' || d.status === 'partially_applied');
  const visibleDrafts = historyOnly ? drafts : active;
  const s = themeStyle('itineraryDraftsPanel', {}, theme);

  if (readOnly || (compact && !active.length && !open && !loadError)) return null;

  return (
    <View testID="itinerary-drafts-panel">
      {loading && historyOnly ? <Text style={s.muted}>Loading itinerary drafts…</Text> : null}
      {loadError ? <View accessibilityRole="alert"><Text style={s.error}>Could not load itinerary drafts.</Text><TouchableOpacity onPress={refresh} accessibilityRole="button" testID="itinerary-drafts-retry"><Text style={s.link}>Try again</Text></TouchableOpacity></View> : null}
      {!readOnly && !compact && !historyOnly ? <DailyTripReview api={api} tripId={tripId} onOpenDraft={draftId => setOpen({ draftId, revision: null })} /> : null}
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

      {!readOnly && !compact && !historyOnly ? (
        importing ? (
          <View style={s.banner} testID="itinerary-draft-import">
            <Text style={s.bannerTitle}>Import an itinerary as a draft</Text>
            <Text style={s.muted}>Paste WanderBunnies itinerary JSON (schema wb-itinerary/v1). It becomes a private draft you can review.</Text>
            <TextInput style={s.input} multiline value={pasted} onChangeText={setPasted} accessibilityLabel="Itinerary JSON" testID="itinerary-draft-import-text" autoCapitalize="none" autoCorrect={false} />
            {importError ? <Text style={s.error} testID="itinerary-draft-import-error">{importError}</Text> : null}
            <View style={s.row}>
              <TouchableOpacity onPress={submitImport} disabled={submitting || !pasted.trim()} accessibilityRole="button" testID="itinerary-draft-import-submit"><Text style={s.link}>{submitting ? 'Creating draft…' : 'Create draft'}</Text></TouchableOpacity>
              <TouchableOpacity disabled={submitting} onPress={() => { setImporting(false); setImportError(null); }}><Text style={s.link}>Cancel</Text></TouchableOpacity>
            </View>
          </View>
        ) : (
          <TouchableOpacity onPress={() => setImporting(true)} testID="itinerary-draft-import-open" accessibilityRole="button">
            <Text style={s.link}>Import itinerary JSON as a draft</Text>
          </TouchableOpacity>
        )
      ) : null}

      <KeyboardAwareModal visible={Boolean(open)} animationType="slide" onRequestClose={() => setOpen(null)}>
        {open ? (
          <ItineraryDraftReview
            api={api}
            tripId={tripId}
            draftId={open.draftId}
            initialRevision={open.revision}
            currentUserId={currentUserId}
            onClose={() => { setOpen(null); refresh(); }}
            onTripChanged={onTripChanged}
            onOpenDraft={(draftId) => { setOpen({ draftId, revision: null }); refresh(); }}
          />
        ) : null}
      </KeyboardAwareModal>
    </View>
  );
};

// A trip/account switch must discard the old list, open review and import text
// immediately. Pending responses from the old component cannot populate the new one.
export const ItineraryDraftsPanel: React.FC<Props> = props => {
  const scope = [props.backendUrl, props.tripId, props.currentUserId, props.headers.Authorization ?? props.headers.authorization, props.historyOnly, props.readOnly];
  const identity = useRef({ scope, key: 0 });
  if (scope.some((value, index) => value !== identity.current.scope[index])) identity.current = { scope, key: identity.current.key + 1 };
  return <DraftsPanel key={identity.current.key} {...props} />;
};

export default ItineraryDraftsPanel;
