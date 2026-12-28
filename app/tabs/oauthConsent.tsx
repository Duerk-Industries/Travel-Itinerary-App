// Consent for outside assistants (Claude, ChatGPT, Gemini, ...) and the Connected apps list.
// Server: server/src/routes/agentRoutes.ts (/api/agents). The assistant's sign-in request lands here
// as /oauth/consent?interaction=<id>; approving or declining sends the browser back to the
// authorization server, which returns the person to the assistant.
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Text, TouchableOpacity, View, Platform } from 'react-native';
import IconText from '../components/IconText';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';

type Headers = Record<string, string>;

export type ConsentDetails = {
  interaction: string;
  client: { id: string; name: string | null; verified: boolean; clientUriHost: string | null; redirectHost: string | null; metadataDocumentHost: string | null };
  scopes: Array<{ scope: string; description: string }>;
  trips: Array<{ id: string; name: string; startDate: string | null; endDate: string | null }>;
};

export type ConnectedApp = {
  id: string;
  clientName: string | null;
  clientVerified?: boolean;
  redirectHost?: string | null;
  clientId: string;
  scopes: string[];
  allTrips: boolean;
  trips: Array<{ id: string; name: string | null }>;
  tripIds: string[];
  createdAt: string;
  lastUsedAt: string | null;
  /** Permissions that can be switched without reconnecting. */
  permissions?: Array<{ scope: string; on: boolean; description: string }>;
};

export class AgentApiError extends Error {
  constructor(public status: number, public code: string | null, message: string) {
    super(message);
  }
}

export const agentApi = async <T,>(backendUrl: string, headers: Headers, path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
  const response = await fetch(`${backendUrl}/api/agents${path}`, {
    method: init?.method ?? 'GET',
    headers: { ...headers, ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new AgentApiError(response.status, data?.code ?? null, data?.error ?? 'Something went wrong.');
  return data as T;
};

export const fetchConsentDetails = (backendUrl: string, headers: Headers, interaction: string) =>
  agentApi<ConsentDetails>(backendUrl, headers, `/consent/${encodeURIComponent(interaction)}`);
export const approveConsent = (backendUrl: string, headers: Headers, interaction: string, selection: { tripIds: string[]; allTrips: boolean }) =>
  agentApi<{ redirectTo: string }>(backendUrl, headers, `/consent/${encodeURIComponent(interaction)}/approve`, { method: 'POST', body: selection });
export const denyConsent = (backendUrl: string, headers: Headers, interaction: string) =>
  agentApi<{ redirectTo: string }>(backendUrl, headers, `/consent/${encodeURIComponent(interaction)}/deny`, { method: 'POST', body: {} });
export const fetchConnectedApps = async (backendUrl: string, headers: Headers): Promise<ConnectedApp[]> =>
  (await agentApi<{ grants: ConnectedApp[] }>(backendUrl, headers, '/grants')).grants;
export const revokeConnectedApp = (backendUrl: string, headers: Headers, grantId: string) =>
  agentApi<void>(backendUrl, headers, `/grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' });

export const setConnectedAppPermission = (backendUrl: string, headers: Headers, grantId: string, scope: string, allowed: boolean) =>
  agentApi<{ scopes: string[] }>(backendUrl, headers, `/grants/${encodeURIComponent(grantId)}/permissions`, { method: 'PATCH', body: { scope, allowed } });

/** Only the authorization server may be navigated to: its URL comes back from our own API. */
const goTo = (url: string) => {
  if (typeof window !== 'undefined') window.location.assign(url);
};

type ConsentProps = {
  backendUrl: string;
  headers: Headers;
  interaction: string;
  styles: any;
  /** Called when the person leaves without answering, so the app can return to normal. */
  onCancel: () => void;
  /** Called once the person answered, just before leaving for the authorization server. */
  onDecided?: () => void;
  navigate?: (url: string) => void;
};

export const OAuthConsentTab: React.FC<ConsentProps> = ({ backendUrl, headers, interaction, styles, onCancel, onDecided, navigate = goTo }) => {
  const _styleTheme = useStyleTheme();
  const [details, setDetails] = useState<ConsentDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [allTrips, setAllTrips] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetchConsentDetails(backendUrl, headers, interaction)
      .then((data) => { if (live) setDetails(data); })
      .catch((err: Error) => { if (live) setError(err.message); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendUrl, interaction]);

  const toggle = (id: string) => setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));

  const decide = useCallback(async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const result = approve
        ? await approveConsent(backendUrl, headers, interaction, { tripIds: allTrips ? [] : selected, allTrips })
        : await denyConsent(backendUrl, headers, interaction);
      onDecided?.();
      navigate(result.redirectTo);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }, [allTrips, backendUrl, headers, interaction, navigate, onDecided, selected]);

  if (error && !details) {
    return (
      <View style={styles.card} testID="oauth-consent-error">
        <Text style={styles.sectionTitle}>This request can't be completed</Text>
        <Text style={styles.errorText}>{error}</Text>
        <TouchableOpacity style={styles.button} onPress={onCancel} accessibilityRole="button" testID="oauth-consent-close">
          <Text style={styles.buttonText}>Back to WanderBunnies</Text>
        </TouchableOpacity>
      </View>
    );
  }
  if (!details) {
    return (
      <View style={styles.card} testID="oauth-consent-loading">
        <ActivityIndicator color={_styleTheme.colors.textMuted} />
      </View>
    );
  }

  const name = details.client.name ?? 'An assistant';
  const changesTrips = details.scopes.some(({ scope }) => scope === 'itinerary:apply' || scope === 'trips:create' || scope === 'blog:upload');
  const canApprove = !busy && (allTrips || selected.length > 0);
  return (
    <View style={styles.card} testID="oauth-consent">
      <Text style={styles.sectionTitle}>{`Connect ${name} to WanderBunnies?`}</Text>
      {details.client.verified ? (
        <Text style={styles.helperText} testID="oauth-consent-verified">
          {`Verified: WanderBunnies confirmed this request comes from ${name}. You will go back to ${details.client.redirectHost ?? name}.`}
        </Text>
      ) : <Text style={styles.warningText} testID="oauth-consent-unverified">
        {`Unverified: this name was supplied by the app itself. It will send you back to ${details.client.redirectHost ?? 'its own site'}${details.client.metadataDocumentHost ? ` and identifies itself with ${details.client.metadataDocumentHost}` : ''}. Only continue if you started this from an assistant you trust.`}
      </Text>}

      <Text style={styles.helperText}>It will be able to:</Text>
      {details.scopes.map((scope) => (
        <Text key={scope.scope} style={styles.cellText} testID={`oauth-consent-scope-${scope.scope}`}>{`• ${scope.description}`}</Text>
      ))}
      <Text style={styles.helperText}>{`${changesTrips ? '' : 'It cannot change your trips. '}We exclude saved identity fields, booking notes and confirmation-number fields from what it reads. Traveler-written titles, activity notes and comments may still contain personal information. Only connect an assistant you trust. Other travelers on those trips can see that you connected it. You can disconnect it at any time in Account → Preferences.`}</Text>

      <Text style={styles.sectionTitle}>Which trips can it use?</Text>
      {details.trips.length === 0 ? <Text style={styles.helperText}>You are not a traveler on any trip yet.</Text> : null}
      {details.trips.map((trip) => {
        const on = allTrips || selected.includes(trip.id);
        return (
          <TouchableOpacity
            key={trip.id}
            style={styles.row}
            disabled={allTrips || busy}
            onPress={() => toggle(trip.id)}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on, disabled: allTrips || busy }}
            testID={`oauth-consent-trip-${trip.id}`}
          >
            <IconText>{on ? '☑' : '☐'}</IconText>
            <Text style={styles.cellText}>{`${trip.name}${trip.startDate ? ` · ${trip.startDate}` : ''}`}</Text>
          </TouchableOpacity>
        );
      })}

      <TouchableOpacity
        style={styles.row}
        disabled={busy}
        onPress={() => setAllTrips((value) => !value)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: allTrips, disabled: busy }}
        testID="oauth-consent-all-trips"
      >
        <IconText>{allTrips ? '☑' : '☐'}</IconText>
        <Text style={styles.cellText}>All my trips, including ones I create later</Text>
      </TouchableOpacity>
      {allTrips ? (
        <Text style={styles.warningText} testID="oauth-consent-all-trips-warning">This includes every trip you travel on now and in the future, until you disconnect it.</Text>
      ) : null}

      {error ? <Text style={styles.errorText} accessibilityRole="alert">{error}</Text> : null}
      <View style={styles.row}>
        <TouchableOpacity
          style={[styles.button, !canApprove ? styles.buttonDisabled : null]}
          disabled={!canApprove}
          onPress={() => decide(true)}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canApprove }}
          testID="oauth-consent-approve"
        >
          <Text style={styles.buttonText}>{busy ? 'Working…' : 'Allow'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.button, styles.dangerButton]}
          disabled={busy}
          onPress={() => decide(false)}
          accessibilityRole="button"
          testID="oauth-consent-deny"
        >
          <Text style={styles.dangerButtonText}>Don't allow</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

type ConnectedAppsProps = { backendUrl: string; headers: Headers; styles: any };

const PERMISSION_LABELS: Record<string, string> = { 'blog:upload': 'Add photos to trip blogs', 'blog:photos': 'See your blog photos and suggest captions' };

const describeUse = (iso: string | null): string => (iso ? `last used ${iso.slice(0, 10)}` : 'not used yet');

/** Account → Preferences: existing connections remain manageable while plugin access is disabled. */
export const ConnectedAppsSection: React.FC<ConnectedAppsProps> = ({ backendUrl, headers, styles }) => {
  const _styleTheme = useStyleTheme();
  const [apps, setApps] = useState<ConnectedApp[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setApps(null);
    setError(null);
    fetchConnectedApps(backendUrl, headers)
      .then((data) => { if (live) setApps(data); })
      .catch(() => { if (live) setError('Connected apps could not load. Try again to manage or disconnect them.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [backendUrl, headers, reload]);

  const disconnect = async (app: ConnectedApp) => {
    setBusyId(app.id);
    setError(null);
    try {
      await revokeConnectedApp(backendUrl, headers, app.id);
      setApps((current) => (current ? current.filter((item) => item.id !== app.id) : current));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const switchPermission = async (app: ConnectedApp, scope: string, allowed: boolean) => {
    setBusyId(app.id);
    setError(null);
    try {
      const { scopes } = await setConnectedAppPermission(backendUrl, headers, app.id, scope, allowed);
      setApps((current) => current?.map((item) => (item.id === app.id
        ? { ...item, scopes, permissions: item.permissions?.map((option) => ({ ...option, on: scopes.includes(option.scope) })) } : item)) ?? null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.card} testID="connected-apps">
      <Text style={styles.sectionTitle}>Connected apps and agents</Text>
      <Text style={styles.helperText}>Assistants you let use your trips. Disconnecting stops them immediately.</Text>
      {loading ? <ActivityIndicator color={_styleTheme.colors.textMuted} testID="connected-apps-loading" /> : null}
      {!loading && apps?.length === 0 ? <Text style={styles.helperText} testID="connected-apps-empty">Nothing is connected.</Text> : null}
      {(apps ?? []).map((app) => (
        <View key={app.id} testID={`connected-app-${app.id}`}>
        <View style={styles.row}>
          <View>
            <Text style={styles.cellText}>{app.clientName ?? 'Unnamed app'}</Text>
            <Text style={app.clientVerified ? styles.helperText : styles.warningText} testID={`connected-app-provenance-${app.id}`}>
              {app.clientVerified ? 'Verified' : `Unverified${app.redirectHost ? ` · ${app.redirectHost}` : ''}`}
            </Text>
            <Text style={styles.helperText}>
              {`${app.allTrips ? 'All trips' : `${app.trips.length} trip${app.trips.length === 1 ? '' : 's'}`} · ${describeUse(app.lastUsedAt)}`}
            </Text>
            {app.scopes.includes('itinerary:apply') && Platform.OS === 'web'
              ? app.trips.map((trip) => (
                  <TouchableOpacity
                    key={trip.id}
                    onPress={() => window.location.assign(`/app/trips/${encodeURIComponent(trip.id)}/assistants`)}
                    accessibilityRole="link"
                    testID={`connected-app-direct-apply-${app.id}-${trip.id}`}
                  >
                    <Text style={styles.helperText}>{`Direct-apply settings: ${trip.name ?? 'trip'}`}</Text>
                  </TouchableOpacity>
                ))
              : null}
          </View>
          <TouchableOpacity
            style={[styles.button, styles.dangerButton]}
            disabled={busyId === app.id}
            onPress={() => disconnect(app)}
            accessibilityRole="button"
            testID={`connected-app-revoke-${app.id}`}
          >
            <Text style={styles.dangerButtonText}>{busyId === app.id ? 'Disconnecting…' : 'Disconnect'}</Text>
          </TouchableOpacity>
        </View>
          {app.permissions?.map(({ scope, on, description }) => (
            <TouchableOpacity
              key={scope}
              style={styles.row}
              disabled={busyId === app.id}
              onPress={() => switchPermission(app, scope, !on)}
              accessibilityRole="checkbox"
              accessibilityLabel={`${PERMISSION_LABELS[scope] ?? scope}, ${app.clientName ?? 'Unnamed app'}`}
              accessibilityState={{ checked: on, disabled: busyId === app.id }}
              testID={`connected-app-permission-${app.id}-${scope}`}
            >
              <IconText>{on ? '☑' : '☐'}</IconText>
              <View style={styles.flex}>
                <Text style={styles.cellText}>{PERMISSION_LABELS[scope] ?? scope}</Text>
                <Text style={styles.helperText}>{description}</Text>
              </View>
            </TouchableOpacity>
          ))}
          {app.permissions?.length ? <Text style={styles.helperText}>After switching one on, start a new chat with the assistant.</Text> : null}
        </View>
      ))}
      {error ? <View>
        <Text style={styles.errorText} accessibilityRole="alert">{error}</Text>
        <TouchableOpacity accessibilityRole="button" testID="connected-apps-retry" disabled={loading} onPress={() => setReload(value => value + 1)}><Text style={styles.helperText}>Retry</Text></TouchableOpacity>
      </View> : null}
    </View>
  );
};
