import { screenFetch as fetch } from '../cache/screenFetch';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useMemo, useState } from 'react';
import { Platform, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import Modal from './KeyboardAwareModal';
import Constants from 'expo-constants';
import { buildFollowShareLink } from '../utils/shareLinks';
import { copyToClipboard } from '../utils/clipboard';
import BlockFollowerButton from './BlockFollowerButton';
import { fetchBlockingEnabled } from '../tabs/safety';
import { taskFailure, track } from '../utils/analytics/track';

type Trip = {
  id: string;
  name: string;
};

type ShareInvite = {
  id: string;
  tripId: string;
  inviteeEmail: string;
  role: 'member' | 'follower';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  createdAt: string;
  token?: string | null;
  autoApplied?: boolean;
};
type TripFollower = { userId: string; firstName?: string; lastName?: string; email?: string; createdAt?: string | null };

type ShareTripModalProps = {
  visible: boolean;
  backendUrl?: string;
  headers?: Record<string, string>;
  trip: Trip | null;
  styles: Record<string, any>;
  onClose: () => void;
};

const ShareTripModal: React.FC<ShareTripModalProps> = ({
  visible,
  backendUrl,
  headers,
  trip,
  styles,
  onClose,
}) => {
  const _styleTheme = useStyleTheme();
  const [shareLoading, setShareLoading] = useState(false);
  const [shareError, setShareError] = useState('');
  const [shareInviteRows, setShareInviteRows] = useState<ShareInvite[]>([]);
  const [canBlock, setCanBlock] = useState(false);
  const [followers, setFollowers] = useState<TripFollower[]>([]);
  const [followCode, setFollowCode] = useState('');
  const [copyFeedback, setCopyFeedback] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'follower'>('member');
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [inviteFeedback, setInviteFeedback] = useState('');

  const shareLink = useMemo(() => {
    if (!followCode) return '';
    const webOrigin = Platform.OS === 'web' && typeof window !== 'undefined' && window.location ? window.location.origin || '' : '';
    return buildFollowShareLink(followCode, {
      platformOs: Platform.OS,
      webOrigin,
      scheme: Constants.expoConfig?.scheme,
    });
  }, [followCode]);

  const loadShareData = async () => {
    if (!backendUrl || !headers || !trip?.id) return;
    setShareLoading(true);
    setShareError('');
    try {
      const readJson = async (res: Response): Promise<any> => {
        const text = await res.text().catch(() => '');
        try {
          return text ? JSON.parse(text) : {};
        } catch {
          return {};
        }
      };

      const metaRes = await fetch(`${backendUrl}/api/trips/${trip.id}/share/meta`, { headers });
      const metaData = await readJson(metaRes);

      if (metaRes.ok) {
        const code = String(metaData.followCode ?? metaData.inviteCode ?? metaData.code ?? '').trim();
        setFollowCode(code);
        setShareInviteRows(Array.isArray(metaData.invites) ? metaData.invites : []);
        const followersRes = await fetch(`${backendUrl}/api/trips/${trip.id}/share/followers`, { headers });
        const followersData = await readJson(followersRes);
        const rows = followersRes.ok && Array.isArray(followersData.followers) ? followersData.followers : [];
        setFollowers(rows);
        if (rows.length) setCanBlock(await fetchBlockingEnabled(backendUrl, headers));
        if (!code) setShareError('Share code unavailable for this trip.');
        return;
      }

      const followCodeRes = await fetch(`${backendUrl}/api/trips/${trip.id}/follow-code`, { headers });
      const followCodeData = await readJson(followCodeRes);
      if (!followCodeRes.ok) {
        setShareError(metaData.error || followCodeData.error || 'Unable to load share link');
        return;
      }

      const fallbackCode = String(followCodeData.inviteCode ?? followCodeData.followCode ?? followCodeData.code ?? '').trim();
      setFollowCode(fallbackCode);
      setShareInviteRows([]);
      setFollowers([]);
      if (!fallbackCode) setShareError('Share code unavailable for this trip.');
    } catch (err) {
      setShareError((err as Error).message || 'Unable to load share data');
    } finally {
      setShareLoading(false);
    }
  };

  React.useEffect(() => {
    if (!visible) return;
    setCopyFeedback('');
    setInviteFeedback('');
    void loadShareData();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, trip?.id]);

  const copyShareLink = async () => {
    if (!shareLink) return;
    const result = await copyToClipboard(shareLink);
    if (result === 'copied') setCopyFeedback('Link copied.');
    else if (result === 'unavailable') setCopyFeedback('Clipboard unavailable. Copy manually.');
    else setCopyFeedback('Unable to copy link.');
  };

  const parseEmails = (raw: string): string[] => {
    const emails = raw
      .split(/[,\n;]/g)
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    return Array.from(new Set(emails));
  };

  const sendInvites = async () => {
    if (!backendUrl || !headers || !trip?.id) return;
    const taskProps = { task: 'invite', feature: 'collaboration' } as const;
    track('task_started', taskProps, { tripId: trip.id });
    const emails = parseEmails(inviteInput);
    if (!emails.length) {
      setInviteFeedback('Enter at least one email.');
      track('task_failed', { ...taskProps, failure: 'validation' }, { tripId: trip.id });
      return;
    }
    const invalid = emails.find((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
    if (invalid) {
      setInviteFeedback(`Invalid email: ${invalid}`);
      track('task_failed', { ...taskProps, failure: 'validation' }, { tripId: trip.id });
      return;
    }

    setInviteSubmitting(true);
    setInviteFeedback('');
    try {
      const res = await fetch(`${backendUrl}/api/trips/${trip.id}/share/invites`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({
          invites: emails.map((email) => ({ email, role: inviteRole })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setInviteFeedback(data.error || 'Unable to send invites');
        track('task_failed', { ...taskProps, failure: taskFailure(res.status) }, { tripId: trip.id });
        return;
      }
      const created = Array.isArray(data?.invites) ? data.invites.length : emails.length;
      setInviteFeedback(`Processed ${created} invite(s).`);
      setInviteInput('');
      await loadShareData();
    } catch (err) {
      setInviteFeedback((err as Error).message || 'Unable to send invites');
      track('task_failed', { ...taskProps, failure: 'network' }, { tripId: trip.id });
    } finally {
      setInviteSubmitting(false);
    }
  };

  const revokeInvite = async (inviteId: string) => {
    if (!backendUrl || !headers || !trip?.id) return;
    try {
      const res = await fetch(`${backendUrl}/api/trips/${trip.id}/share/invites/${inviteId}`, {
        method: 'DELETE',
        headers,
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setInviteFeedback(data.error || 'Unable to revoke invite');
        return;
      }
      setShareInviteRows((prev) => prev.filter((invite) => invite.id !== inviteId));
    } catch (err) {
      setInviteFeedback((err as Error).message || 'Unable to revoke invite');
    }
  };

  const removeFollower = async (followerUserId: string) => {
    if (!backendUrl || !headers || !trip?.id) return;
    try {
      const res = await fetch(`${backendUrl}/api/trips/${trip.id}/share/followers/${encodeURIComponent(followerUserId)}`, { method: 'DELETE', headers });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setInviteFeedback(data.error || 'Unable to remove follower');
        return;
      }
      setFollowers((prev) => prev.filter((follower) => follower.userId !== followerUserId));
    } catch (err) {
      setInviteFeedback((err as Error).message || 'Unable to remove follower');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalCard, styles.detailModal]}>
          <View style={[styles.row, themeStyle('components_ShareTripModal_1', {  }, _styleTheme)]}>
            <Text style={styles.sectionTitle}>Share Trip</Text>
            <TouchableOpacity onPress={onClose}>
              <Text style={styles.linkText ?? styles.buttonText}>Close</Text>
            </TouchableOpacity>
          </View>

          {shareError ? <Text style={styles.errorText}>{shareError}</Text> : null}
          {shareLoading ? <Text style={styles.helperText}>Loading share settings…</Text> : null}

          <Text style={styles.modalLabel}>Share link (Follower access)</Text>
          <TextInput style={styles.input} value={shareLink} editable={false} placeholder="Generating link…" />
          <View style={styles.row}>
            <TouchableOpacity style={[styles.button, styles.smallButton]} onPress={copyShareLink} disabled={!shareLink}>
              <Text style={styles.buttonText}>Copy Link</Text>
            </TouchableOpacity>
            <Text style={styles.helperText}>Link grants follower (view-only) access.</Text>
          </View>
          {copyFeedback ? <Text style={styles.helperText}>{copyFeedback}</Text> : null}

          <View style={styles.divider} />
          <Text style={styles.modalLabel}>Invite by email</Text>
          <TextInput
            style={[styles.input, themeStyle('components_ShareTripModal_2', {  }, _styleTheme)]}
            multiline
            placeholder="Enter one or more emails (comma or new line separated)"
            autoCapitalize="none"
            autoComplete="email"
            textContentType="emailAddress"
            keyboardType="email-address"
            value={inviteInput}
            accessibilityLabel="Invite emails"
            testID="share-trip-invite-emails"
            onChangeText={setInviteInput}
          />
          <View style={styles.row}>
            <TouchableOpacity
              style={[styles.button, styles.smallButton, inviteRole === 'follower' ? undefined : styles.buttonDisabled]}
              onPress={() => setInviteRole('follower')}
            >
              <Text style={styles.buttonText}>Follower</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, styles.smallButton, inviteRole === 'member' ? undefined : styles.buttonDisabled]}
              onPress={() => setInviteRole('member')}
            >
              <Text style={styles.buttonText}>Member</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, styles.smallButton, inviteSubmitting && styles.buttonDisabled]}
              onPress={sendInvites}
              accessibilityRole="button"
              accessibilityLabel="Send Invite"
              testID="share-trip-send"
              disabled={inviteSubmitting}
            >
              <Text style={styles.buttonText}>{inviteSubmitting ? 'Sending…' : 'Send Invite'}</Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.helperText}>{inviteRole === 'member' ? 'Members are travelers: they can edit the trip.' : 'Followers can only view the trip.'}</Text>
          {inviteFeedback ? <Text style={styles.helperText}>{inviteFeedback}</Text> : null}

          <View style={styles.divider} />
          <Text style={styles.modalLabel}>Recent invites</Text>
          <ScrollView scrollPolicy="dialog" style={themeStyle('components_ShareTripModal_3', {  }, _styleTheme)}>
            {(shareInviteRows ?? []).length ? (
              shareInviteRows.map((invite) => (
                <View key={invite.id} style={[styles.row, themeStyle('components_ShareTripModal_4', {  }, _styleTheme)]}>
                  <Text style={styles.bodyText}>
                    {invite.inviteeEmail} · {invite.role} · {invite.status}
                  </Text>
                  {invite.status === 'pending' ? (
                    <TouchableOpacity style={[styles.button, styles.smallButton, styles.dangerButton]} onPress={() => revokeInvite(invite.id)}>
                      <Text style={styles.dangerButtonText}>Revoke</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              ))
            ) : (
              <Text style={styles.helperText}>No invites yet.</Text>
            )}
          </ScrollView>
          <View style={styles.divider} />
          <Text style={styles.modalLabel}>Current followers</Text>
          <ScrollView scrollPolicy="dialog" style={themeStyle('components_ShareTripModal_5', {  }, _styleTheme)}>
            {followers.length ? followers.map((follower) => {
              const name = `${follower.firstName ?? ''} ${follower.lastName ?? ''}`.trim() || follower.email || 'Follower';
              return (
                <View key={follower.userId} style={[styles.row, themeStyle('components_ShareTripModal_6', {  }, _styleTheme)]}>
                  <Text style={styles.bodyText}>{name}</Text>
                  <TouchableOpacity style={[styles.button, styles.smallButton, styles.dangerButton]} onPress={() => void removeFollower(follower.userId)}>
                    <Text style={styles.dangerButtonText}>Remove</Text>
                  </TouchableOpacity>
                  {canBlock && backendUrl && headers ? (
                    <BlockFollowerButton testID={`trip-follower-block-${follower.userId}`} backendUrl={backendUrl} headers={headers} person={follower.userId} name={name}
                      styles={styles} buttonStyle={[styles.button, styles.smallButton, styles.dangerButton]} textStyle={styles.dangerButtonText}
                      onBlocked={() => setFollowers((prev) => prev.filter((row) => row.userId !== follower.userId))} />
                  ) : null}
                </View>
              );
            }) : <Text style={styles.helperText}>No current followers.</Text>}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

export default ShareTripModal;
