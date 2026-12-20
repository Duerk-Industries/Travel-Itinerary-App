import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
// private draft. The server decides visibility: private drafts of others are never returned, and
// a follower gets 404, which reads as "no drafts".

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

export const ItineraryDraftsPanel: React.FC<Props> = ({ backendUrl, headers, tripId, currentUserId, readOnly, compact = false, historyOnly = false, openLink, onOpenLinkHandled, onTripChanged }) => {
  const theme = useAppTheme();
  const api: DraftApi = useMemo(() => ({ backendUrl, headers }), [backendUrl, headers]);
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [open, setOpen] = useState<{ draftId: string; revision: number | null } | null>(null);
  const [importing, setImporting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    fetchDrafts(api, tripId, historyOnly).then(setDrafts).catch(() => setDrafts([]));
  }, [api, tripId, historyOnly]);

  useEffect(() => { refresh(); }, [refresh]);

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
    setImportError(null);
    if (new TextEncoder().encode(pasted).length > MAX_PASTE_BYTES) {
      setImportError('That is too large to import (the limit is 256 KB).');
      return;
    }
    let payload: unknown;
    try { payload = JSON.parse(pasted); } catch { setImportError('That is not valid JSON.'); return; }
    try {
      const result = await importDraftJson(api, tripId, payload);
      setImporting(false);
      setPasted('');
      refresh();
      setOpen({ draftId: result.draft.id, revision: null });
    } catch (e) {
      setImportError(e instanceof Error ? e.message : 'The import failed.');
    }
  };

  const active = drafts.filter((d) => d.status === 'open' || d.status === 'partially_applied');
  const visibleDrafts = historyOnly ? drafts : active;
  const s = themeStyle('itineraryDraftsPanel', {}, theme);

  if (compact && !active.length && !open) return null;

  return (
    <View testID="itinerary-drafts-panel">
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

      {historyOnly && !drafts.length ? <Text style={s.muted}>No itinerary drafts yet.</Text> : null}

      {!readOnly && !compact && !historyOnly ? (
        importing ? (
          <View style={s.banner} testID="itinerary-draft-import">
            <Text style={s.bannerTitle}>Import an itinerary as a draft</Text>
            <Text style={s.muted}>Paste WanderBunnies itinerary JSON (schema wb-itinerary/v1). It becomes a private draft you can review.</Text>
            <TextInput style={s.input} multiline value={pasted} onChangeText={setPasted} accessibilityLabel="Itinerary JSON" testID="itinerary-draft-import-text" autoCapitalize="none" autoCorrect={false} />
            {importError ? <Text style={s.error} testID="itinerary-draft-import-error">{importError}</Text> : null}
            <View style={s.row}>
              <TouchableOpacity onPress={submitImport} disabled={!pasted.trim()} testID="itinerary-draft-import-submit"><Text style={s.link}>Create draft</Text></TouchableOpacity>
              <TouchableOpacity onPress={() => { setImporting(false); setImportError(null); }}><Text style={s.link}>Cancel</Text></TouchableOpacity>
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


export default ItineraryDraftsPanel;
