import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Text, TouchableOpacity, View } from 'react-native';
import KeyboardAwareModal from './KeyboardAwareModal';
import ItineraryDraftReview from './ItineraryDraftReview';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';
import { getSocket, SERVER_EVENTS } from '../utils/socket';
import {
  addedItemDetails,
  applyDraftOperations,
  bookingFactsSummary,
  describeChanges,
  decideDraftProposal,
  fetchDrafts,
  fetchDraftView,
  filterInlineOperations,
  inlineProposalEvidence,
  inlineProposalStatus,
  newOperationKey,
  OPERATION_LABELS,
  undoDraftApplication,
  type DraftApi,
  type DraftView,
  type InlineProposalFilter,
  type InlineProposalItem,
} from '../tabs/itineraryDrafts';

type Props = {
  backendUrl: string;
  headers: Record<string, string>;
  tripId: string;
  tripCurrency?: string | null;
  currentUserId: string | null;
  readOnly?: boolean;
  filter: InlineProposalFilter;
  /** Replaces the "N assistant proposals" heading. */
  heading?: string;
  onTripChanged: () => void;
};

type LastApplied = {
  draftId: string;
  applicationId: string;
  title: string;
};

export const InlineDraftProposals: React.FC<Props> = ({
  backendUrl,
  headers,
  tripId,
  tripCurrency,
  currentUserId,
  readOnly = false,
  filter,
  heading,
  onTripChanged,
}) => {
  const theme = useAppTheme();
  const s = themeStyle('inlineDraftProposals', {}, theme);
  const api: DraftApi = useMemo(() => ({ backendUrl, headers }), [backendUrl, headers]);

  const [views, setViews] = useState<DraftView[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastApplied, setLastApplied] = useState<LastApplied | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  const [openReview, setOpenReview] = useState<{ draftId: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const drafts = await fetchDrafts(api, tripId);
      const active = drafts
        .filter((d) => d.status === 'open' || d.status === 'partially_applied');
      if (!active.length) {
        setViews([]);
        return;
      }
      const loaded = await Promise.all(
        active.map((d) => fetchDraftView(api, tripId, d.id).catch(() => null))
      );
      setViews(loaded.filter((v): v is DraftView => Boolean(v)));
    } catch {
      setViews([]);
    }
  }, [api, tripId]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const drafts = await fetchDrafts(api, tripId);
        const openDrafts = drafts
          .filter((d) => d.status === 'open' || d.status === 'partially_applied');
        if (!openDrafts.length) {
          if (active) setViews([]);
          return;
        }
        const loaded = await Promise.all(
          openDrafts.map((d) => fetchDraftView(api, tripId, d.id).catch(() => null))
        );
        if (active) setViews(loaded.filter((v): v is DraftView => Boolean(v)));
      } catch {
        if (active) setViews([]);
      }
    })();
    return () => {
      active = false;
    };
  }, [api, tripId]);

  useEffect(() => {
    let socket: ReturnType<typeof getSocket> | null = null;
    try {
      socket = getSocket();
    } catch {
      return undefined;
    }
    const onChanged = (event: { tripId?: string }) => {
      if (event?.tripId === tripId) void refresh();
    };
    socket.on(SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED, onChanged);
    return () => {
      socket?.off(SERVER_EVENTS.ITINERARY_DRAFTS_CHANGED, onChanged);
    };
  }, [refresh, tripId]);

  const items = useMemo(() => {
    return filterInlineOperations(showDismissed ? views.map(view => ({ ...view, dismissedOperationIds: [] })) : views, filter);
  }, [views, filter, showDismissed]);
  // Only what belongs in this view, so the link never offers proposals another page shows.
  const dismissedCount = useMemo(() => filterInlineOperations(views.map(view => ({ ...view, dismissedOperationIds: [] })), filter)
    .filter(item => views.some(view => view.draft.id === item.draft.id && view.dismissedOperationIds?.includes(item.op.id))).length, [views, filter]);

  const handleAccept = async (item: InlineProposalItem) => {
    const key = `${item.draft.id}:${item.op.id}`;
    if (busyKey) return;
    setBusyKey(key);
    setError(null);
    try {
      const result = await applyDraftOperations(
        api,
        tripId,
        item.draft.id,
        item.revision,
        [item.op.id],
        newOperationKey()
      );
      setLastApplied({
        draftId: item.draft.id,
        applicationId: result.application.id,
        title: item.op.title,
      });
      onTripChanged();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not apply this proposal.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUndo = async () => {
    if (!lastApplied || busyKey) return;
    setBusyKey(`undo:${lastApplied.applicationId}`);
    setError(null);
    try {
      await undoDraftApplication(api, tripId, lastApplied.draftId, lastApplied.applicationId);
      setLastApplied(null);
      onTripChanged();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not undo that change.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismiss = async (item: InlineProposalItem) => {
    const key = `${item.draft.id}:${item.op.id}`;
    if (busyKey) return;
    setBusyKey(key);
    setError(null);
    try {
      const isDismissed = views.some(view => view.draft.id === item.draft.id && view.dismissedOperationIds?.includes(item.op.id));
      await decideDraftProposal(api, tripId, item.draft.id, item.revision, item.op.id, isDismissed ? 'restored' : 'dismissed');
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not dismiss this proposal.');
    } finally {
      setBusyKey(null);
    }
  };

  if (!items.length && !dismissedCount && !lastApplied && !openReview && !error) return null;

  return (
    <View style={s.container} testID="inline-draft-proposals">
      {lastApplied ? (
        <View style={s.noticeBar} testID="inline-draft-undo-bar">
          <Text style={s.noticeText} numberOfLines={2}>
            Applied "{lastApplied.title}" to your trip.
          </Text>
          <TouchableOpacity
            onPress={() => void handleUndo()}
            disabled={Boolean(busyKey)}
            accessibilityRole="button"
            testID="inline-draft-undo-button"
          >
            <Text style={s.undoText}>Undo</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {error ? (
        <Text style={s.errorText} testID="inline-draft-error">
          {error}
        </Text>
      ) : null}

      {dismissedCount ? <TouchableOpacity accessibilityRole="button" onPress={() => setShowDismissed(value => !value)} testID="inline-show-dismissed"><Text style={s.secondaryText}>{showDismissed ? 'Hide dismissed proposals' : `Show dismissed proposals (${dismissedCount})`}</Text></TouchableOpacity> : null}

      {items.length ? (
        <View style={s.headerRow}>
          <Text style={s.heading}>
            {heading ? `${heading} (${items.length})` : items.length === 1 ? '1 assistant proposal' : `${items.length} assistant proposals`}
          </Text>
        </View>
      ) : null}

      {items.map((item) => {
        const key = `${item.draft.id}:${item.op.id}`;
        const isBusy = busyKey === key;
        const facts = bookingFactsSummary(item.op, tripCurrency);
        const added = addedItemDetails(item.op);
        const updateChanges = item.op.kind === 'update' || item.op.kind === 'update_trip' ? describeChanges(item.op).slice(0, 4) : [];
        const evidence = inlineProposalEvidence(item);
        const isDismissed = views.some(view => view.draft.id === item.draft.id && view.dismissedOperationIds?.includes(item.op.id));
        const sourceUrl = evidence?.url?.startsWith('https://') ? evidence.url : null;
        const proposalDate = item.payload.days.find(day => day.items.some(entry => entry.ref === item.op.ref))?.date;

        return (
          <View key={key} style={s.card} testID={`inline-proposal-card-${item.op.id}`}>
            <View style={s.badgeRow}>
              <Text style={s.sourceBadge}>{item.sourceLabel}</Text>
              <Text style={s.kindBadge}>{OPERATION_LABELS[item.op.kind]}</Text>
            </View>
            <Text style={s.title}>{item.op.title}</Text>
            <Text style={s.meta}>{inlineProposalStatus(item)}</Text>
            {item.op.day ? <Text style={s.meta}>Day {item.op.day}{proposalDate ? ` · ${proposalDate}` : ''}</Text> : null}
            {evidence ? <Text style={s.meta}>{evidence.kind === 'email' ? `Email ${evidence.evidence ?? 'source'} (as reported by the assistant)` : evidence.kind === 'web' ? 'Web source' : evidence.kind === 'user' ? 'Traveler supplied' : 'Assistant suggestion'}{evidence.subject ? ` · ${evidence.subject}` : ''}</Text> : null}
            {evidence?.reason ? <Text style={s.meta}>Why: {evidence.reason}</Text> : null}
            {evidence?.receivedAt ? <Text style={s.meta}>Source received: {new Date(evidence.receivedAt).toLocaleString()}</Text> : null}
            {sourceUrl ? <TouchableOpacity accessibilityRole="link" onPress={() => void Linking.openURL(sourceUrl)}><Text style={s.secondaryText}>Open source</Text></TouchableOpacity> : null}
            {item.op.tripField && item.payload.tripChanges?.reason ? <Text style={s.meta}>Why: {item.payload.tripChanges.reason}</Text> : null}
            {item.op.note ? <Text style={s.meta}>{item.op.note}</Text> : null}
            {item.op.possibleDuplicateOf ? <Text style={s.meta}>Possible existing booking. Review before adding.</Text> : null}
            {facts ? <Text style={s.facts}>{facts}</Text> : null}
            {item.op.kind === 'add' ? (
              <>
                {added.when ? <Text style={s.meta}>{added.when}</Text> : null}
                {added.location ? <Text style={s.meta}>{added.location}</Text> : null}
                {added.notes ? (
                  <Text style={s.meta} numberOfLines={3}>
                    {added.notes}
                  </Text>
                ) : null}
              </>
            ) : null}
            {updateChanges.map((line) => (
              <Text key={line} style={s.meta}>
                {line}
              </Text>
            ))}

            {!readOnly ? (
              <View style={s.actions}>
                <TouchableOpacity
                  style={[s.acceptButton, isBusy && s.disabled]}
                  disabled={Boolean(busyKey)}
                  onPress={() => void handleAccept(item)}
                  accessibilityRole="button"
                  testID={`inline-proposal-accept-${item.op.id}`}
                >
                  <Text style={s.acceptText}>
                    {isBusy ? 'Saving...' : item.op.tripField ? 'Change trip' : item.op.kind === 'update' ? 'Apply update' : item.op.changes.some(change => change.field === 'status' && change.to === 'Booked') ? 'Accept booking' : 'Add to trip'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={s.secondaryButton}
                  disabled={Boolean(busyKey)}
                  onPress={() => setOpenReview({ draftId: item.draft.id })}
                  accessibilityRole="button"
                  testID={`inline-proposal-review-${item.op.id}`}
                >
                  <Text style={s.secondaryText}>Review</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  disabled={Boolean(busyKey)}
                  onPress={() => void handleDismiss(item)}
                  accessibilityRole="button"
                  testID={`inline-proposal-dismiss-${item.op.id}`}
                >
                  <Text style={s.dismissText}>{isDismissed ? 'Restore' : 'Dismiss'}</Text>
                </TouchableOpacity>
              </View>
            ) : null}
          </View>
        );
      })}

      <KeyboardAwareModal
        visible={Boolean(openReview)}
        animationType="slide"
        onRequestClose={() => setOpenReview(null)}
      >
        {openReview ? (
          <ItineraryDraftReview
            api={api}
            tripId={tripId}
            draftId={openReview.draftId}
            initialRevision={null}
            currentUserId={currentUserId}
            onClose={() => {
              setOpenReview(null);
              void refresh();
            }}
            onTripChanged={() => {
              onTripChanged();
              void refresh();
            }}
            onOpenDraft={(draftId) => {
              setOpenReview({ draftId });
              void refresh();
            }}
          />
        ) : null}
      </KeyboardAwareModal>
    </View>
  );
};

export default InlineDraftProposals;
