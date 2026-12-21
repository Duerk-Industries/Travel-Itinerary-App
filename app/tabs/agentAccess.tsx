// The group owner's side of outside assistants (Phase 4): reviewing what an assistant asked to
// share, and deciding whether assistants may apply changes to a trip. Server: /api/agents.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Text, TouchableOpacity, View } from 'react-native';
import IconText from '../components/IconText';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { copyToClipboard } from '../utils/clipboard';
import { assistantOpenUrl, buildAssistantPrompt, buildDayAssistantPrompt, type AssistantOption, type PromptDay, type PromptTrip } from '../utils/connectedAssistantPrompt';
import { AgentApiError, agentApi } from './oauthConsent';

type Headers = Record<string, string>;

export type ShareRequestView = {
  id: string;
  tripId: string;
  mode: 'follow_link' | 'invites';
  recipients: Array<{ email: string; role: 'member' | 'follower' }>;
  status: 'pending' | 'executing' | 'executed' | 'rejected' | 'expired';
  clientName: string | null;
  clientVerified?: boolean;
  redirectHost?: string | null;
  planningRevision: string;
  expiresAt: string;
  receipt: null | { kind: 'follow_link'; revealed: true } | { kind: 'invites'; results: Array<{ email: string; role: string; inviteId: string | null; error: string | null }> };
};

export type DirectApplyOverview = {
  isOwner: boolean;
  allowDirectApply: boolean;
  featureOn: boolean;
  /** Every assistant travelers connected to this trip. Missing from an older server. */
  assistants?: Array<{ clientName: string | null; clientVerified?: boolean; redirectHost?: string | null; person: string }>;
  connections: Array<{ grantId: string; clientName: string | null; clientVerified?: boolean; redirectHost?: string | null; person: string; approved: boolean; approvedAt: string | null }>;
};

const base = (tripId: string) => `/trips/${encodeURIComponent(tripId)}`;

export const fetchShareRequest = (backendUrl: string, headers: Headers, id: string) =>
  agentApi<{ isOwner: boolean; request: ShareRequestView }>(backendUrl, headers, `/share-requests/${encodeURIComponent(id)}`);
export const approveShareRequestCall = (backendUrl: string, headers: Headers, id: string, planningRevision: string) =>
  agentApi<{ request: ShareRequestView; followCode?: string }>(backendUrl, headers, `/share-requests/${encodeURIComponent(id)}/approve`, { method: 'POST', body: { planningRevision } });
export const rejectShareRequestCall = (backendUrl: string, headers: Headers, id: string) =>
  agentApi<{ request: ShareRequestView }>(backendUrl, headers, `/share-requests/${encodeURIComponent(id)}/reject`, { method: 'POST', body: {} });
export const fetchDirectApply = (backendUrl: string, headers: Headers, tripId: string) =>
  agentApi<DirectApplyOverview>(backendUrl, headers, `${base(tripId)}/direct-apply`);
export const setDirectApply = (backendUrl: string, headers: Headers, tripId: string, allow: boolean) =>
  agentApi<DirectApplyOverview>(backendUrl, headers, `${base(tripId)}/direct-apply`, { method: 'PUT', body: { allow } });
export const setConnectionApproval = (backendUrl: string, headers: Headers, tripId: string, grantId: string, approve: boolean) =>
  agentApi<DirectApplyOverview>(backendUrl, headers, `${base(tripId)}/direct-apply/connections/${encodeURIComponent(grantId)}`, { method: approve ? 'POST' : 'DELETE', ...(approve ? { body: {} } : {}) });

type PageProps = { backendUrl: string; headers: Headers; styles: any; onClose: () => void };

const roleLabel = (role: string) => (role === 'member' ? 'a traveler (can edit)' : 'a follower (view only)');

/** The group owner decides on one share request. A traveler who connected the assistant may only withdraw it. */
export const ShareRequestReview: React.FC<PageProps & { requestId: string }> = ({ backendUrl, headers, styles, onClose, requestId }) => {
  const _styleTheme = useStyleTheme();
  const [data, setData] = useState<{ isOwner: boolean; request: ShareRequestView } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [followCode, setFollowCode] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchShareRequest(backendUrl, headers, requestId)
      .then((value) => { if (live) setData(value); })
      .catch((err: Error) => { if (live) setError(err.message); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, requestId]);

  const decide = useCallback(async (approve: boolean) => {
    if (!data) return;
    setBusy(true);
    setError(null);
    try {
      if (approve) {
        const result = await approveShareRequestCall(backendUrl, headers, requestId, data.request.planningRevision);
        setFollowCode(result.followCode ?? null);
        setData({ ...data, request: result.request });
      } else {
        const result = await rejectShareRequestCall(backendUrl, headers, requestId);
        setData({ ...data, request: result.request });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [backendUrl, data, headers, requestId]);

  if (!data) {
    return error ? (
      <View style={styles.card} testID="share-request-error">
        <Text style={styles.sectionTitle}>This request can't be shown</Text>
        <Text style={styles.errorText}>{error}</Text>
        <TouchableOpacity style={styles.button} onPress={onClose} accessibilityRole="button" testID="share-request-close"><Text style={styles.buttonText}>Back to WanderBunnies</Text></TouchableOpacity>
      </View>
    ) : (
      <View style={styles.card} testID="share-request-loading"><ActivityIndicator color={_styleTheme.colors.textMuted} /></View>
    );
  }

  const { request, isOwner } = data;
  const open = request.status === 'pending';
  const who = request.clientName ?? 'An assistant';
  return (
    <View style={styles.card} testID="share-request">
      <Text style={styles.sectionTitle}>{request.mode === 'follow_link' ? `${who} asked for a follow link` : `${who} asked to invite people`}</Text>
      {request.clientVerified ? (
        <Text style={styles.helperText} testID="share-request-verified">{`Verified assistant (${who}).`}</Text>
      ) : (
        <Text style={styles.warningText} testID="share-request-unverified">
          {`Unverified assistant: this name was supplied by the app itself${request.redirectHost ? ` (${request.redirectHost})` : ''}. Only approve if you recognize and trust it.`}
        </Text>
      )}
      <Text style={styles.helperText}>
        {request.mode === 'follow_link'
          ? 'A follow link lets anyone who has it follow this trip. Nothing has been shared yet. If you approve, the link is shown to you here and you decide where to send it.'
          : 'Nothing has been sent yet. If you approve, these people are invited to the trip.'}
      </Text>
      {request.mode === 'invites' ? request.recipients.map((recipient) => (
        <Text key={recipient.email} style={styles.cellText} testID={`share-request-recipient-${recipient.email}`}>{`• ${recipient.email}, as ${roleLabel(recipient.role)}`}</Text>
      )) : null}
      <Text style={styles.helperText} testID="share-request-status">{open ? `Waiting for the group owner · expires ${request.expiresAt.slice(0, 10)}` : `Status: ${request.status}`}</Text>

      {request.receipt?.kind === 'invites' ? request.receipt.results.map((result) => (
        <Text key={result.email} style={result.error ? styles.errorText : styles.cellText}>{`${result.email}: ${result.error ?? 'invited'}`}</Text>
      )) : null}
      {followCode ? (
        <View testID="share-request-follow-code">
          <Text style={styles.helperText}>Follow code (only you can see this):</Text>
          <Text style={styles.cellText} selectable>{followCode}</Text>
        </View>
      ) : null}

      {open && !isOwner ? <Text style={styles.helperText}>Only the group owner can approve this. You can withdraw it.</Text> : null}
      {error ? <Text style={styles.errorText} accessibilityRole="alert">{error}</Text> : null}
      <View style={styles.row}>
        {open && isOwner ? (
          <TouchableOpacity style={[styles.button, busy ? styles.buttonDisabled : null]} disabled={busy} onPress={() => decide(true)} accessibilityRole="button" testID="share-request-approve">
            <Text style={styles.buttonText}>{busy ? 'Working…' : 'Approve'}</Text>
          </TouchableOpacity>
        ) : null}
        {open ? (
          <TouchableOpacity style={[styles.button, styles.dangerButton]} disabled={busy} onPress={() => decide(false)} accessibilityRole="button" testID="share-request-reject">
            <Text style={styles.dangerButtonText}>{isOwner ? 'Reject' : 'Withdraw'}</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity style={styles.button} onPress={onClose} accessibilityRole="button" testID="share-request-close"><Text style={styles.buttonText}>Done</Text></TouchableOpacity>
      </View>
    </View>
  );
};

const AssistantList: React.FC<{ assistants: NonNullable<DirectApplyOverview['assistants']>; styles: any }> = ({ assistants, styles }) => (
  <>
    {assistants.map((assistant, index) => (
      <Text key={index} style={styles.cellText} testID={`trip-assistant-${index}`}>
        {`• ${assistant.clientName ?? 'Unnamed assistant'}${assistant.clientVerified ? '' : ` (unverified${assistant.redirectHost ? `, ${assistant.redirectHost}` : ''})`}, connected by ${assistant.person}`}
      </Text>
    ))}
  </>
);

/** On the trip, for every traveler: which assistants can read it. Nothing is shown when there are none. */
export const TripAssistantsNotice: React.FC<Pick<PageProps, 'backendUrl' | 'headers' | 'styles'> & { tripId: string }> = ({ backendUrl, headers, styles, tripId }) => {
  const [assistants, setAssistants] = useState<NonNullable<DirectApplyOverview['assistants']>>([]);
  useEffect(() => {
    let live = true;
    setAssistants([]);
    fetchDirectApply(backendUrl, headers, tripId)
      .then((value) => { if (live) setAssistants(value.assistants ?? []); })
      .catch(() => undefined); // informational: the trip works without it
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, tripId]);
  if (!assistants.length) return null;
  return (
    <View style={styles.card} testID="trip-assistants-notice">
      <Text style={styles.sectionTitle}>AI assistants that can read this trip</Text>
      <AssistantList assistants={assistants} styles={styles} />
      <Text style={styles.helperText}>They see the plan, bookings and notes, but not confirmation numbers or booking notes. Only the person who connected one can disconnect it.</Text>
    </View>
  );
};

/** The owner's per-trip switch and per-connection approval for assistants applying changes directly. */
export const TripAssistantAccess: React.FC<PageProps & { tripId: string }> = ({ backendUrl, headers, styles, onClose, tripId }) => {
  const _styleTheme = useStyleTheme();
  const [data, setData] = useState<DirectApplyOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetchDirectApply(backendUrl, headers, tripId)
      .then((value) => { if (live) setData(value); })
      .catch((err: Error) => { if (live) setError(err.message); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, tripId]);

  const run = async (work: () => Promise<DirectApplyOverview>) => {
    setBusy(true);
    setError(null);
    try { setData(await work()); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  if (!data) {
    return error ? (
      <View style={styles.card} testID="trip-assistants-error">
        <Text style={styles.sectionTitle}>These settings can't be shown</Text>
        <Text style={styles.errorText}>{error}</Text>
        <TouchableOpacity style={styles.button} onPress={onClose} accessibilityRole="button" testID="trip-assistants-close"><Text style={styles.buttonText}>Back to WanderBunnies</Text></TouchableOpacity>
      </View>
    ) : (
      <View style={styles.card} testID="trip-assistants-loading"><ActivityIndicator color={_styleTheme.colors.textMuted} /></View>
    );
  }

  return (
    <View style={styles.card} testID="trip-assistants">
      <Text style={styles.sectionTitle}>Assistants on this trip</Text>
      <Text style={styles.helperText}>Connected assistants normally save drafts that appear for one-tap review in your trip. Turning this on lets an approved assistant add Proposed or Needs Booking suggestions directly to the trip — while Booked confirmations, real costs, confirmation numbers, and removals still always require a person to review and accept them.</Text>
      {data.assistants?.length ? (
        <>
          <Text style={styles.sectionTitle}>Can read this trip</Text>
          <AssistantList assistants={data.assistants} styles={styles} />
        </>
      ) : null}
      {!data.isOwner ? <Text style={styles.helperText} testID="trip-assistants-not-owner">Only the group owner can change this. Direct apply is currently {data.allowDirectApply ? 'on' : 'off'}.</Text> : null}
      {data.isOwner && !data.featureOn ? <Text style={styles.warningText}>This feature isn't switched on yet.</Text> : null}
      {data.isOwner ? (
        <>
          <TouchableOpacity
            style={styles.row}
            disabled={busy || (!data.featureOn && !data.allowDirectApply)}
            onPress={() => run(() => setDirectApply(backendUrl, headers, tripId, !data.allowDirectApply))}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: data.allowDirectApply, disabled: busy }}
            testID="trip-assistants-switch"
          >
            <IconText>{data.allowDirectApply ? '☑' : '☐'}</IconText>
            <Text style={styles.cellText}>Let connected assistants apply changes directly</Text>
          </TouchableOpacity>
          <Text style={styles.sectionTitle}>Connections</Text>
          {data.connections.length === 0 ? <Text style={styles.helperText} testID="trip-assistants-empty">No connected assistant on this trip has asked for permission to apply changes.</Text> : null}
          {data.connections.map((connection) => (
            <View key={connection.grantId} style={styles.row} testID={`trip-assistants-connection-${connection.grantId}`}>
              <View>
                <Text style={styles.cellText}>{connection.clientName ?? 'Unnamed assistant'}</Text>
                <Text style={styles.helperText}>{`Connected by ${connection.person}${connection.approved ? ' · approved' : ''}`}</Text>
                {connection.clientVerified ? (
                  <Text style={styles.helperText} testID={`trip-assistants-verified-${connection.grantId}`}>Verified assistant</Text>
                ) : (
                  <Text style={styles.warningText} testID={`trip-assistants-unverified-${connection.grantId}`}>
                    {`Unverified: self-claimed name${connection.redirectHost ? ` (${connection.redirectHost})` : ''}`}
                  </Text>
                )}
              </View>
              <TouchableOpacity
                style={[styles.button, connection.approved ? styles.dangerButton : null]}
                disabled={busy || (!connection.approved && !data.featureOn)}
                onPress={() => run(() => setConnectionApproval(backendUrl, headers, tripId, connection.grantId, !connection.approved))}
                accessibilityRole="button"
                testID={`trip-assistants-toggle-${connection.grantId}`}
              >
                <Text style={connection.approved ? styles.dangerButtonText : styles.buttonText}>{connection.approved ? 'Revoke' : 'Approve'}</Text>
              </TouchableOpacity>
            </View>
          ))}
        </>
      ) : null}
      {error ? <Text style={styles.errorText} accessibilityRole="alert">{error}</Text> : null}
      <TouchableOpacity style={styles.button} onPress={onClose} accessibilityRole="button" testID="trip-assistants-close"><Text style={styles.buttonText}>Done</Text></TouchableOpacity>
    </View>
  );
};

// --- Assistant setup: choosing an assistant, connecting it, and asking it about a trip ---

type AssistantsData = { connectorUrl: string; assistants: AssistantOption[]; preferred: string | null };

export const fetchAssistants = async (backendUrl: string, headers: Headers): Promise<AssistantsData | null> => {
  try {
    return await agentApi<AssistantsData>(backendUrl, headers, '/assistants');
  } catch (error) {
    if (error instanceof AgentApiError && [402, 404].includes(error.status)) return null; // feature off or not in the plan
    throw error;
  }
};
export const savePreferredAssistant = (backendUrl: string, headers: Headers, assistantId: string | null) =>
  agentApi<{ preferred: string | null }>(backendUrl, headers, '/assistants/preferred', { method: 'PUT', body: { assistantId } });

/** Loads the assistant list once; null while loading or when the feature is not available to this person. */
const useAssistants = (backendUrl: string, headers: Headers) => {
  const [data, setData] = useState<AssistantsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetchAssistants(backendUrl, headers)
      .then((value) => { if (live) setData(value); })
      .catch((err: Error) => { if (live) setError(err.message); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl]);
  const choose = async (assistantId: string | null) => {
    const previous = data;
    if (previous) setData({ ...previous, preferred: assistantId });
    setError(null);
    try { await savePreferredAssistant(backendUrl, headers, assistantId); } catch (err) {
      if (previous) setData(previous);
      setError((err as Error).message);
    }
  };
  return { data, error, choose };
};

const openLink = (url: string) => { void Linking.openURL(url).catch(() => undefined); };

type SetupProps = { backendUrl: string; headers: Headers; styles: any };

/** Picks the assistant, shows the address to paste into it, and the steps for adding it. */
const AssistantSetupBody: React.FC<{ data: AssistantsData; choose: (id: string | null) => void; styles: any; idPrefix: string }> = ({ data, choose, styles, idPrefix }) => {
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const selected = data.assistants.find((assistant) => assistant.id === data.preferred) ?? null;
  const listingUrl = selected?.listingUrl && /^https:\/\//i.test(selected.listingUrl) ? selected.listingUrl : null;
  const copy = async () => setCopied((await copyToClipboard(data.connectorUrl)) === 'copied' ? 'copied' : 'failed');
  return (
    <View>
      <Text style={styles.helperText}>Pick the assistant you use. WanderBunnies shows you how to connect it and what to ask.</Text>
      <View style={styles.row}>
        {data.assistants.map((assistant) => (
          <TouchableOpacity
            key={assistant.id}
            style={assistant.id === data.preferred ? styles.button : undefined}
            onPress={() => choose(assistant.id === data.preferred ? null : assistant.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: assistant.id === data.preferred }}
            testID={`${idPrefix}-choice-${assistant.id}`}
          >
            <Text style={assistant.id === data.preferred ? styles.buttonText : (styles.linkText ?? styles.buttonText)}>{assistant.name}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {selected ? (
        <View testID={`${idPrefix}-steps`}>
          <Text style={styles.helperText}>{selected.summary}</Text>
          {listingUrl ? (
            <TouchableOpacity style={styles.button} onPress={() => openLink(listingUrl)} accessibilityRole="link" testID={`${idPrefix}-listing`}>
              <Text style={styles.buttonText}>{`Connect in ${selected.name}`}</Text>
            </TouchableOpacity>
          ) : null}
          <Text style={styles.modalLabel}>{listingUrl ? 'Connector address (only if you add it yourself)' : 'Connector address'}</Text>
          <Text style={styles.cellText} selectable testID={`${idPrefix}-address`}>{data.connectorUrl}</Text>
          <TouchableOpacity onPress={copy} accessibilityRole="button" testID={`${idPrefix}-copy-address`}>
            <Text style={styles.linkText ?? styles.buttonText}>{copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Copy failed: select the address above' : 'Copy address'}</Text>
          </TouchableOpacity>
          {selected.steps.map((step, index) => <Text key={`${selected.id}-${index}`} style={styles.helperText}>{`${index + 1}. ${step}`}</Text>)}
          {selected.note ? <Text style={styles.helperText} testID={`${idPrefix}-note`}>{selected.note}</Text> : null}
          <Text style={styles.helperText}>You choose which trips the assistant can see, and you can disconnect it any time under Connected apps and agents.</Text>
        </View>
      ) : null}
    </View>
  );
};

/** Profile setting: which assistant you use, and how to connect it. Hidden when assistants are not available to this person. */
export const AssistantSetupSection: React.FC<SetupProps> = ({ backendUrl, headers, styles }) => {
  const { data, error, choose } = useAssistants(backendUrl, headers);
  if (!data) return error ? <Text style={styles.helperText} testID="assistant-setup-error">{error}</Text> : null;
  return (
    <View style={styles.card} testID="assistant-setup">
      <Text style={styles.sectionTitle}>Your AI assistant</Text>
      <AssistantSetupBody data={data} choose={choose} styles={styles} idPrefix="assistant-setup" />
      {error ? <Text style={styles.helperText} testID="assistant-setup-error">{error}</Text> : null}
    </View>
  );
};

type AskProps = SetupProps & { trip: PromptTrip; readOnly?: boolean; day?: PromptDay | null; compact?: boolean };

/** On a trip or a single day: ask your assistant to plan or suggest ideas. Results arrive as drafts/inline suggestions; nothing changes until you apply. */
export const AskAssistantPanel: React.FC<AskProps> = ({ backendUrl, headers, styles, trip, readOnly, day, compact = false }) => {
  const { data, error, choose } = useAssistants(backendUrl, headers);
  const [changing, setChanging] = useState(false);
  const [expanded, setExpanded] = useState(!compact);
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  if (readOnly || !data) return null;
  const assistant = data.assistants.find((item) => item.id === data.preferred) ?? null;
  const prompt = day ? buildDayAssistantPrompt(trip, day) : buildAssistantPrompt(trip);
  const openUrl = assistant ? assistantOpenUrl(assistant, prompt) : null;
  const copyPrompt = async () => setCopied((await copyToClipboard(prompt)) === 'copied' ? 'copied' : 'failed');
  const subject = day ? (day.isToday ? 'today' : day.dayNumber ? `Day ${day.dayNumber}` : 'this day') : 'this trip';
  const heading = assistant ? `Ask ${assistant.name} about ${subject}` : (day ? `Ask your AI assistant about ${subject}` : 'Ask your AI assistant');

  if (compact && !expanded) {
    return (
      <View testID="ask-assistant-compact">
        <TouchableOpacity style={[styles.button, styles.smallButton]} onPress={() => setExpanded(true)} accessibilityRole="button" testID="ask-assistant-expand">
          <Text style={styles.buttonText}>{heading}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.card} testID="ask-assistant">
      <View style={styles.row}>
        <Text style={styles.sectionTitle}>{heading}</Text>
        {compact ? (
          <TouchableOpacity onPress={() => setExpanded(false)} accessibilityRole="button" testID="ask-assistant-collapse">
            <Text style={styles.linkText ?? styles.buttonText}>Hide</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <Text style={styles.helperText}>Your assistant reads this trip and saves suggestions as a private draft. Nothing changes until you review the draft and choose what to apply.</Text>
      {assistant && !changing ? (
        <View>
          <Text style={styles.helperText} testID="ask-assistant-prompt">{prompt}</Text>
          <View style={styles.row}>
            <TouchableOpacity style={styles.button} onPress={copyPrompt} accessibilityRole="button" testID="ask-assistant-copy">
              <Text style={styles.buttonText}>{copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy prompt'}</Text>
            </TouchableOpacity>
            {openUrl ? (
              <TouchableOpacity style={styles.button} onPress={() => openLink(openUrl)} accessibilityRole="link" testID="ask-assistant-open">
                <Text style={styles.buttonText}>{`Open ${assistant.name}`}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {openUrl && !assistant.promptParam ? <Text style={styles.helperText}>{`${assistant.name} cannot be pre-filled: open it, then paste the prompt.`}</Text> : null}
          <Text style={styles.helperText}>First time? Connect it once, then come back here.</Text>
          <TouchableOpacity onPress={() => setChanging(true)} accessibilityRole="button" testID="ask-assistant-setup-open">
            <Text style={styles.linkText ?? styles.buttonText}>Connection steps or change assistant</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View>
          <AssistantSetupBody data={data} choose={(id) => { setChanging(true); choose(id); }} styles={styles} idPrefix="ask-assistant" />
          {assistant ? (
            <TouchableOpacity onPress={() => setChanging(false)} accessibilityRole="button" testID="ask-assistant-setup-close">
              <Text style={styles.linkText ?? styles.buttonText}>Done</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}
      {error ? <Text style={styles.helperText} testID="ask-assistant-error">{error}</Text> : null}
    </View>
  );
};
