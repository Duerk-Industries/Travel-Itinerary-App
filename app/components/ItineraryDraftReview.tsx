import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Linking, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import IconText from './IconText';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';
import {
  addedItemDetails,
  applyDraftOperations,
  bookingFactsSummary,
  CONFLICT_LABELS,
  defaultSelection,
  describeChanges,
  discardDraft,
  DraftApiError,
  editItemInPayload,
  fetchDraftApplications,
  fetchDraftFeedback,
  fetchDraftRevisions,
  fetchDraftView,
  forkDraft,
  formatEstimate,
  groupOperationsByDay,
  isRemoval,
  isTripDates,
  toggleSelection,
  newOperationKey,
  OPERATION_LABELS,
  payloadItemsByRef,
  postDraftFeedback,
  restoreDraftRevision,
  saveDraftRevision,
  shareDraft,
  undoDraftApplication,
  type DraftApi,
  type DraftApplication,
  type DraftFeedback,
  type DraftOperation,
  type DraftView,
} from '../tabs/itineraryDrafts';

// Review screen for one itinerary draft (plan tasks 1.27 and 1.34): the differences against the
// live trip, day by day, with a checkbox per change. Nothing is written to the trip until the
// person presses Apply; editing an item saves a new draft revision instead.

type Props = {
  api: DraftApi;
  tripId: string;
  draftId: string;
  currentUserId: string | null;
  initialRevision?: number | null;
  onClose: () => void;
  /** Called after an apply or undo changed the live trip. */
  onTripChanged?: () => void;
  /** Called when a fork is created, to open it. */
  onOpenDraft?: (draftId: string) => void;
};

const groupLabel = (group: { day: number | null; bookings?: boolean }): string =>
  group.bookings ? 'Lodging, transfers and car rentals' : group.day == null ? 'Unscheduled and trip-wide' : `Day ${group.day}`;

const itemsByRef = (view: DraftView | null) => payloadItemsByRef(view?.revision.payload);

export const ItineraryDraftReview: React.FC<Props> = ({ api, tripId, draftId, currentUserId, initialRevision, onClose, onTripChanged, onOpenDraft }) => {
  const theme = useAppTheme();
  const [view, setView] = useState<DraftView | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastApplication, setLastApplication] = useState<DraftApplication | null>(null);
  const [history, setHistory] = useState<Array<{ revision: number; summary: string | null; author: { kind: string }; createdAt: string }> | null>(null);
  const [feedback, setFeedback] = useState<DraftFeedback[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState<{ ref: string; title: string; notes: string } | null>(null);
  const [revision, setRevision] = useState<number | null>(initialRevision ?? null);
  const [confirmingShare, setConfirmingShare] = useState(false);

  const load = useCallback(async (rev?: number | null) => {
    setError(null);
    const next = await fetchDraftView(api, tripId, draftId, rev ?? null);
    setView(next);
    setSelected(new Set(defaultSelection(next.diff.operations)));
    fetchDraftApplications(api, tripId, draftId).then(({ applications }) => setLastApplication(applications.find((a) => !a.undoneAt) ?? null)).catch(() => undefined);
    fetchDraftFeedback(api, tripId, draftId).then((r) => setFeedback(r.feedback)).catch(() => undefined);
    return next;
  }, [api, tripId, draftId]);

  useEffect(() => {
    load(revision).catch((e) => setError(e instanceof Error ? e.message : 'Could not load this draft.'));
  }, [load, revision]);

  const run = async (label: string, work: () => Promise<void>) => {
    setBusy(label); setError(null); setNotice(null);
    try { await work(); }
    catch (e) {
      if (e instanceof DraftApiError && e.code === 'OPERATIONS_STALE') {
        await load(revision).catch(() => undefined);
        setError('The trip changed while you were reviewing. The list is refreshed; check it and apply again.');
      } else setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setBusy(null); }
  };

  const ops = view?.diff.operations ?? [];
  const groups = useMemo(() => groupOperationsByDay(ops), [ops]);
  const refs = useMemo(() => itemsByRef(view), [view]);
  const isLatest = view ? view.revision.revision === view.draft.latestRevision : true;
  const isAuthor = Boolean(view && currentUserId && view.draft.createdBy === currentUserId);
  const closed = view?.draft.status === 'discarded' || view?.draft.status === 'superseded';

  const toggle = (op: DraftOperation) => {
    if (!op.selectable) return;
    setSelected((prev) => toggleSelection(ops, prev, op));
  };

  const apply = (ids: string[]) => run('apply', async () => {
    if (!view || !ids.length) return;
    const result = await applyDraftOperations(api, tripId, draftId, view.revision.revision, ids, newOperationKey());
    setLastApplication(result.application);
    setView({ ...view, draft: result.draft, diff: result.diff });
    setSelected(new Set(defaultSelection(result.diff.operations)));
    setNotice(`${result.application.changes.length} change${result.application.changes.length === 1 ? '' : 's'} applied to the trip.`);
    onTripChanged?.();
  });

  const share = () => run('share', async () => {
    if (!view) return;
    setConfirmingShare(false);
    try {
      const result = await shareDraft(api, tripId, draftId, view.draft.latestRevision);
      setView({ ...view, draft: result.draft });
      setNotice('Shared with the group.');
    } catch (e) {
      if (!(e instanceof DraftApiError && e.code === 'REVISION_CONFLICT')) throw e;
      // The draft changed while it was open: show the new version before anyone can share it.
      setRevision(null);
      await load(null);
      throw e;
    }
  });

  const undo = () => run('undo', async () => {
    if (!lastApplication) return;
    await undoDraftApplication(api, tripId, draftId, lastApplication.id);
    setLastApplication(null);
    await load(revision);
    setNotice('Undone.');
    onTripChanged?.();
  });

  const saveEdit = () => run('edit', async () => {
    if (!view || !editing) return;
    const title = editing.title.trim();
    const payload = editItemInPayload(view.revision.payload, editing.ref, { ...(title ? { title } : {}), notes: editing.notes.trim() || null }, view.draft.latestRevision);
    await saveDraftRevision(api, tripId, draftId, payload);
    setEditing(null);
    setRevision(null);
    await load(null);
    setNotice('Saved as a new revision.');
  });

  const react = (ref: string, value: 1 | -1) => run('react', async () => {
    if (!view) return;
    await postDraftFeedback(api, tripId, draftId, { revision: view.revision.revision, kind: 'reaction', itemRef: ref, value });
    setFeedback((await fetchDraftFeedback(api, tripId, draftId)).feedback);
  });

  const answer = (questionId: string) => run('answer', async () => {
    if (!view || !answers[questionId]?.trim()) return;
    await postDraftFeedback(api, tripId, draftId, { revision: view.revision.revision, kind: 'answer', questionId, value: answers[questionId].trim() });
    setAnswers((prev) => ({ ...prev, [questionId]: '' }));
    setFeedback((await fetchDraftFeedback(api, tripId, draftId)).feedback);
  });

  const postComment = () => run('comment', async () => {
    if (!view || !comment.trim()) return;
    await postDraftFeedback(api, tripId, draftId, { revision: view.revision.revision, kind: 'comment', value: comment.trim() });
    setComment('');
    setFeedback((await fetchDraftFeedback(api, tripId, draftId)).feedback);
  });

  const showHistory = () => run('history', async () => {
    setHistory((await fetchDraftRevisions(api, tripId, draftId)).revisions);
    const apps = (await fetchDraftApplications(api, tripId, draftId)).applications;
    setLastApplication(apps.find((a) => !a.undoneAt) ?? null);
  });

  const s = themeStyle('itineraryDraftReview', {}, theme);
  if (!view) {
    return (
      <View style={s.screen} testID="draft-review">
        <View style={s.header}><Text style={s.title}>Itinerary draft</Text><TouchableOpacity accessibilityRole="button" onPress={onClose} testID="draft-review-close"><Text style={s.link}>Close</Text></TouchableOpacity></View>
        {error ? <Text style={s.error}>{error}</Text> : <ActivityIndicator color={theme.colors.textMuted} />}
      </View>
    );
  }

  const suggestionCount = view.revision.suggestions.length;
  const selectedCount = ops.filter((op) => selected.has(op.id)).length;
  const allSelectable = ops.filter((op) => op.selectable && op.kind !== 'conflict' && !isTripDates(op)).map((op) => op.id);

  return (
    <View style={s.screen} testID="draft-review">
      <View style={s.header}>
        <View style={s.fill}>
          <Text style={s.title} numberOfLines={2}>{view.draft.title}</Text>
          <Text style={s.muted}>
            {view.draft.visibility === 'private' ? 'Private draft · only you can see it' : 'Shared with the group'} · revision {view.revision.revision} of {view.draft.latestRevision}
          </Text>
          {view.draft.forkedFrom ? <Text style={s.muted} testID="draft-review-fork">Forked from another draft (revision {view.draft.forkedFrom.revision})</Text> : null}
        </View>
        <TouchableOpacity onPress={onClose} testID="draft-review-close" accessibilityRole="button"><Text style={s.link}>Close</Text></TouchableOpacity>
      </View>

      <ScrollView scrollPolicy="dialog" contentContainerStyle={s.body}>
        <Text style={s.summary} testID="draft-review-summary">
          {view.diff.summary.added} new · {view.diff.summary.updated} changed · {view.diff.summary.removed} removed · {view.diff.summary.conflicts} conflict{view.diff.summary.conflicts === 1 ? '' : 's'}
        </Text>
        {!isLatest ? <Text style={s.warning}>You are looking at an older revision.</Text> : null}
        {notice ? <Text style={s.notice} testID="draft-review-notice">{notice}</Text> : null}
        {error ? <Text style={s.error} testID="draft-review-error">{error}</Text> : null}
        {lastApplication && !lastApplication.undoneAt ? (
          <TouchableOpacity onPress={undo} disabled={Boolean(busy)} testID="draft-review-undo"><Text style={s.link}>Undo the last apply</Text></TouchableOpacity>
        ) : null}

        {ops.length === 0 ? <Text style={s.muted} testID="draft-review-empty">Everything in this draft is already in the trip.</Text> : null}

        {groups.map((group) => (
          <View key={group.bookings ? 'bookings' : String(group.day)} style={s.section} testID={group.bookings ? 'draft-review-bookings' : undefined}>
            <Text style={s.sectionTitle}>{groupLabel(group)}</Text>
            {group.operations.map((op) => {
              const item = op.ref ? refs.get(op.ref) : undefined;
              const estimate = item ? formatEstimate(item.estimatedCost, item.estimatedCostCurrency as string | null | undefined) : null;
              const addedDetails = addedItemDetails(op);
              const facts = op.humanReason === 'booking' ? bookingFactsSummary(op, item?.costCurrency as string | null | undefined) : null;
              const checked = selected.has(op.id);
              const reactions = feedback.filter((f) => f.kind === 'reaction' && f.itemRef === op.ref);
              return (
                <View key={op.id} style={[s.op, op.conflict ? s.opConflict : null]} testID={`draft-op-${op.id}`}>
                  <TouchableOpacity
                    onPress={() => toggle(op)}
                    disabled={!op.selectable || closed}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked, disabled: !op.selectable }}
                    testID={`draft-op-toggle-${op.id}`}
                    style={s.opRow}
                  >
                    <IconText style={[s.checkbox, !op.selectable ? s.disabled : null]}>{op.selectable ? (checked ? '☑' : '☐') : '⊘'}</IconText>
                    <View style={s.fill}>
                      <Text style={s.opTitle}>
                        <Text style={s.badge}>{OPERATION_LABELS[op.kind]}</Text> {op.title}
                        {estimate ? <Text style={s.estimate} testID={`draft-op-estimate-${op.id}`}>  {estimate}</Text> : null}
                      </Text>
                      {addedDetails.when ? <Text style={s.muted} testID={`draft-op-when-${op.id}`}>{addedDetails.when}</Text> : null}
                      {addedDetails.location ? <Text style={s.muted} testID={`draft-op-location-${op.id}`}>{addedDetails.location}</Text> : null}
                      {addedDetails.notes ? <Text style={s.change} testID={`draft-op-notes-${op.id}`}>{addedDetails.notes}</Text> : null}
                      {item?.source ? <Text style={s.muted}>{item.source.kind === 'email' ? `Email ${item.source.evidence ?? 'source'}` : item.source.kind === 'web' ? 'Web source' : item.source.kind === 'user' ? 'Traveler supplied' : 'Assistant suggestion'}{item.source.subject ? ` · ${item.source.subject}` : ''}</Text> : null}
                      {item?.source?.reason ? <Text style={s.change}>Why: {item.source.reason}</Text> : null}
                      {op.conflict ? (
                        <Text style={s.conflict} testID={`draft-op-conflict-${op.id}`}>
                          {CONFLICT_LABELS[op.conflict.reason]}{op.conflict.reason === 'CONCURRENT_EDIT' ? ' — tick to use the draft value, leave it to keep the trip value' : ''}
                        </Text>
                      ) : null}
                      {op.note ? <Text style={s.conflict}>{op.note}</Text> : null}
                      {isTripDates(op) ? <Text style={s.muted}>New dates are applied on their own. Review the other changes afterwards.</Text> : null}
                      {isRemoval(op) ? <Text style={s.muted}>Removes an item from the trip.</Text> : null}
                      {op.humanReason === 'booking' ? (
                        <Text style={s.muted} testID={`draft-op-booking-${op.id}`}>
                          {facts ? `Records the booking: ${facts}.` : 'Changes a booked item.'} Only you can accept this, not the assistant.
                        </Text>
                      ) : null}
                      {op.possibleDuplicateOf ? <Text style={s.muted}>Looks like something already in the trip.</Text> : null}
                      {op.kind !== 'add' ? describeChanges(op).slice(0, 6).map((line) => (
                        <Text key={line} style={s.change}>{line}</Text>
                      )) : null}
                    </View>
                  </TouchableOpacity>
                  {item?.source?.url?.startsWith('https://') ? <TouchableOpacity accessibilityRole="link" onPress={() => void Linking.openURL(item.source!.url!)}><Text style={s.link}>Open source</Text></TouchableOpacity> : null}
                  {item && !closed ? (
                    <View style={s.opActions}>
                      <TouchableOpacity onPress={() => react(item.ref, 1)} testID={`draft-op-like-${op.id}`}><IconText style={s.link}>👍 {reactions.filter((r) => r.value === 'up').length || ''}</IconText></TouchableOpacity>
                      <TouchableOpacity onPress={() => react(item.ref, -1)} testID={`draft-op-dislike-${op.id}`}><IconText style={s.link}>👎 {reactions.filter((r) => r.value === 'down').length || ''}</IconText></TouchableOpacity>
                      <TouchableOpacity onPress={() => setEditing({ ref: item.ref, title: item.title, notes: String(item.notes ?? '') })} testID={`draft-op-edit-${op.id}`}><Text style={s.link}>Edit</Text></TouchableOpacity>
                    </View>
                  ) : null}
                  {editing && item && editing.ref === item.ref ? (
                    <View style={s.editor}>
                      <TextInput style={s.input} value={editing.title} onChangeText={(title) => setEditing({ ...editing, title })} accessibilityLabel="Name" testID="draft-edit-title" />
                      {item.kind !== 'transfer' ? (
                        <TextInput style={s.inputTall} multiline value={editing.notes} onChangeText={(notes) => setEditing({ ...editing, notes })} accessibilityLabel="Notes" testID="draft-edit-notes" />
                      ) : null}
                      <View style={s.row}>
                        <TouchableOpacity onPress={saveEdit} disabled={Boolean(busy)} testID="draft-edit-save"><Text style={s.link}>Save as new revision</Text></TouchableOpacity>
                        <TouchableOpacity onPress={() => setEditing(null)}><Text style={s.link}>Cancel</Text></TouchableOpacity>
                      </View>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        ))}

        {suggestionCount ? (
          <View style={s.section} testID="draft-review-suggestions">
            <Text style={s.sectionTitle}>Suggestion — not applied</Text>
            <Text style={s.muted}>Add these yourself from the trip page if you want them. They are never applied from a draft.</Text>
            {view.revision.suggestions.map((suggestion, index) => (
              <Text key={`${suggestion.kind}-${index}`} style={s.change}>• {suggestion.title}</Text>
            ))}
          </View>
        ) : null}

        {(view.revision.payload.assumptions ?? []).length ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Assumptions</Text>
            {(view.revision.payload.assumptions ?? []).map((text, index) => <Text key={index} style={s.change}>• {text}</Text>)}
          </View>
        ) : null}

        {(view.revision.payload.openQuestions ?? []).length ? (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Questions</Text>
            {(view.revision.payload.openQuestions ?? []).map((question) => {
              const answered = feedback.filter((f) => f.kind === 'answer' && f.questionId === question.id);
              return (
                <View key={question.id} style={s.op}>
                  <Text style={s.opTitle}>{question.text}</Text>
                  {answered.map((a) => <Text key={a.id} style={s.muted}>Answer: {a.value}</Text>)}
                  {!closed ? (
                    <View style={s.row}>
                      <TextInput style={s.inputFill} value={answers[question.id] ?? ''} onChangeText={(text) => setAnswers((prev) => ({ ...prev, [question.id]: text }))}
                        placeholder="Your answer" accessibilityLabel={`Answer: ${question.text}`} testID={`draft-answer-${question.id}`} />
                      <TouchableOpacity onPress={() => answer(question.id)} testID={`draft-answer-send-${question.id}`}><Text style={s.link}>Send</Text></TouchableOpacity>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}

        <View style={s.section}>
          <Text style={s.sectionTitle}>Comments</Text>
          {feedback.filter((f) => f.kind === 'comment' && !f.value.startsWith('proposal:decision:')).map((f) => <Text key={f.id} style={s.change}>• {f.value}{f.outdated ? ' (earlier revision)' : ''}</Text>)}
          {!closed ? (
            <View style={s.row}>
              <TextInput style={s.inputFill} value={comment} onChangeText={setComment} placeholder="Comment on this draft" accessibilityLabel="Comment" testID="draft-comment" />
              <TouchableOpacity onPress={postComment} testID="draft-comment-send"><Text style={s.link}>Send</Text></TouchableOpacity>
            </View>
          ) : null}
        </View>

        <View style={s.section}>
          <TouchableOpacity onPress={showHistory} testID="draft-review-history"><Text style={s.link}>Revision history</Text></TouchableOpacity>
          {history?.map((entry) => (
            <View key={entry.revision} style={s.row}>
              <Text style={s.changeFill}>Revision {entry.revision} · {entry.author.kind === 'human' ? 'edited in the app' : 'assistant'}{entry.summary ? ` · ${entry.summary}` : ''}</Text>
              <TouchableOpacity onPress={() => setRevision(entry.revision)}><Text style={s.link}>View</Text></TouchableOpacity>
              {entry.revision !== view.draft.latestRevision && !closed ? (
                <TouchableOpacity onPress={() => run('restore', async () => { await restoreDraftRevision(api, tripId, draftId, entry.revision); setRevision(null); await load(null); setNotice(`Revision ${entry.revision} restored as a new revision.`); })}
                  testID={`draft-restore-${entry.revision}`}><Text style={s.link}>Restore</Text></TouchableOpacity>
              ) : null}
            </View>
          ))}
        </View>
      </ScrollView>

      {!closed && confirmingShare ? (
        <View style={s.footer} testID="draft-review-share-confirm">
          <Text style={s.changeFill}>Share this draft with every traveler on the trip? They will see everything in it, including confirmation numbers and notes. This can't be undone.</Text>
          <TouchableOpacity onPress={() => setConfirmingShare(false)} accessibilityRole="button" testID="draft-review-share-cancel"><Text style={s.link}>Cancel</Text></TouchableOpacity>
          <TouchableOpacity onPress={share} accessibilityRole="button" style={s.primaryButton} testID="draft-review-share-approve"><Text style={s.primaryText}>Share</Text></TouchableOpacity>
        </View>
      ) : null}
      {!closed && !confirmingShare ? (
        <View style={s.footer}>
          {view.draft.visibility === 'private' && isAuthor && isLatest ? (
            <TouchableOpacity onPress={() => setConfirmingShare(true)} disabled={Boolean(busy)} testID="draft-review-share">
              <Text style={s.link}>Share with group</Text>
            </TouchableOpacity>
          ) : null}
          {view.draft.visibility === 'group' ? (
            <TouchableOpacity onPress={() => run('fork', async () => { const r = await forkDraft(api, tripId, draftId, view.revision.revision, newOperationKey()); onOpenDraft?.(r.draft.id); })} testID="draft-review-fork-button">
              <Text style={s.link}>Fork</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity onPress={() => run('discard', async () => { const r = await discardDraft(api, tripId, draftId); setView({ ...view, draft: r.draft }); setNotice('Draft discarded.'); })} testID="draft-review-discard">
            <Text style={s.dangerLink}>Discard</Text>
          </TouchableOpacity>
          <View style={s.fill} />
          <TouchableOpacity onPress={() => apply(allSelectable)} disabled={Boolean(busy) || !allSelectable.length || !isLatest} testID="draft-review-apply-all" style={s.secondaryButton}>
            <Text style={s.link}>Apply all</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => apply([...selected])} disabled={Boolean(busy) || !selectedCount || !isLatest} testID="draft-review-apply" style={[s.primaryButton, (!selectedCount || !isLatest) ? s.disabledButton : null]}>
            {busy === 'apply' ? <ActivityIndicator color={s.spinner.color} /> : <Text style={s.primaryText}>Apply selected ({selectedCount})</Text>}
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
};


export default ItineraryDraftReview;
