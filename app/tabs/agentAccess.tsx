// The group owner's side of outside assistants (Phase 4): reviewing what an assistant asked to
// share, and deciding whether assistants may apply changes to a trip. Server: /api/agents.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View } from 'react-native';
import IconText from '../components/IconText';
import { agentApi } from './oauthConsent';

type Headers = Record<string, string>;

export type ShareRequestView = {
  id: string;
  tripId: string;
  mode: 'follow_link' | 'invites';
  recipients: Array<{ email: string; role: 'member' | 'follower' }>;
  status: 'pending' | 'executing' | 'executed' | 'rejected' | 'expired';
  clientName: string | null;
  planningRevision: string;
  expiresAt: string;
  receipt: null | { kind: 'follow_link'; revealed: true } | { kind: 'invites'; results: Array<{ email: string; role: string; inviteId: string | null; error: string | null }> };
};

export type DirectApplyOverview = {
  isOwner: boolean;
  allowDirectApply: boolean;
  featureOn: boolean;
  connections: Array<{ grantId: string; clientName: string | null; person: string; approved: boolean; approvedAt: string | null }>;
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
      <View style={styles.card} testID="share-request-loading"><ActivityIndicator /></View>
    );
  }

  const { request, isOwner } = data;
  const open = request.status === 'pending';
  const who = request.clientName ?? 'An assistant';
  return (
    <View style={styles.card} testID="share-request">
      <Text style={styles.sectionTitle}>{request.mode === 'follow_link' ? `${who} asked for a follow link` : `${who} asked to invite people`}</Text>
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

/** The owner's per-trip switch and per-connection approval for assistants applying changes directly. */
export const TripAssistantAccess: React.FC<PageProps & { tripId: string }> = ({ backendUrl, headers, styles, onClose, tripId }) => {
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
      <View style={styles.card} testID="trip-assistants-loading"><ActivityIndicator /></View>
    );
  }

  return (
    <View style={styles.card} testID="trip-assistants">
      <Text style={styles.sectionTitle}>Assistants on this trip</Text>
      <Text style={styles.helperText}>Connected assistants normally only write drafts that travelers review. You can let an assistant apply its own drafts directly. It can then add and change planned items (they arrive as Proposed or Needs Booking), but it can never remove items, change bookings or touch costs.</Text>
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
