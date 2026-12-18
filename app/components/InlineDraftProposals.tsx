import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import KeyboardAwareModal from './KeyboardAwareModal';
import ItineraryDraftReview from './ItineraryDraftReview';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';
import { getSocket, SERVER_EVENTS } from '../utils/socket';
import {
  addedItemDetails,
  applyDraftOperations,
  bookingFactsSummary,
  describeChange,
  discardDraft,
  fetchDrafts,
  fetchDraftView,
  filterInlineOperations,
  newOperationKey,
  OPERATION_LABELS,
  removeItemFromPayload,
  saveDraftRevision,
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
  onTripChanged: () => void;
};

type LastApplied = {
  draftId: string;
  applicationId: string;
  title: string;
};

const MAX_INLINE_DRAFTS = 5;

export const InlineDraftProposals: React.FC<Props> = ({
  backendUrl,
  headers,
  tripId,
  tripCurrency,
  currentUserId,
  readOnly = false,
  filter,
  onTripChanged,
}) => {
  const theme = useAppTheme();
  const s = themeStyle('inlineDraftProposals', {}, theme);
  const api: DraftApi = useMemo(() => ({ backendUrl, headers }), [backendUrl, headers]);

  const [views, setViews] = useState<DraftView[]>([]);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastApplied, setLastApplied] = useState<LastApplied | null>(null);
  const [dismissedKeys, setDismissedKeys] = useState<Record<string, boolean>>({});
  const [openReview, setOpenReview] = useState<{ draftId: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const drafts = await fetchDrafts(api, tripId);
      const active = drafts
        .filter((d) => d.status !== 'discarded' && d.status !== 'superseded')
        .slice(0, MAX_INLINE_DRAFTS);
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
          .filter((d) => d.status !== 'discarded' && d.status !== 'superseded')
          .slice(0, MAX_INLINE_DRAFTS);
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
    const matched = filterInlineOperations(views, filter);
    return matched.filter((item) => !dismissedKeys[`${item.draft.id}:${item.op.id}`]);
  }, [views, filter, dismissedKeys]);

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
    const canEditPrivate =
      item.draft.visibility === 'private' &&
      Boolean(currentUserId) &&
      item.draft.createdBy === currentUserId &&
      Boolean(item.op.ref);

    if (!canEditPrivate || !item.op.ref) {
      setDismissedKeys((prev) => ({ ...prev, [key]: true }));
      return;
    }

    setBusyKey(key);
    setError(null);
    try {
      const nextPayload = removeItemFromPayload(item.payload, item.op.ref, item.draft.latestRevision);
      if (nextPayload) {
        await saveDraftRevision(api, tripId, item.draft.id, nextPayload);
      } else {
        await discardDraft(api, tripId, item.draft.id);
      }
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not dismiss this proposal.');
    } finally {
      setBusyKey(null);
    }
  };

  if (!items.length && !lastApplied && !openReview) return null;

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

      {items.length ? (
        <View style={s.headerRow}>
          <Text style={s.heading}>
            {items.length === 1 ? '1 assistant proposal' : `${items.length} assistant proposals`}
          </Text>
        </View>
      ) : null}

      {items.map((item) => {
        const key = `${item.draft.id}:${item.op.id}`;
        const isBusy = busyKey === key;
        const facts = bookingFactsSummary(item.op, tripCurrency);
        const added = addedItemDetails(item.op);
        const updateChanges = item.op.kind === 'update' ? item.op.changes.slice(0, 4) : [];

        return (
          <View key={key} style={s.card} testID={`inline-proposal-card-${item.op.id}`}>
            <View style={s.badgeRow}>
              <Text style={s.sourceBadge}>{item.sourceLabel}</Text>
              <Text style={s.kindBadge}>{OPERATION_LABELS[item.op.kind]}</Text>
            </View>
            <Text style={s.title}>{item.op.title}</Text>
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
            {updateChanges.map((change, idx) => (
              <Text key={`${change.field}-${idx}`} style={s.meta}>
                {describeChange(change)}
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
                    {isBusy ? 'Saving...' : item.op.kind === 'update' ? 'Apply update' : 'Add to trip'}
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
                  <Text style={s.dismissText}>Dismiss</Text>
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
