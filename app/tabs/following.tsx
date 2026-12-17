import { screenFetch as fetch } from '../cache/screenFetch';
import IconText from '../components/IconText';
import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useEffect, useMemo, useState } from 'react';
import { Text, TextInput, TouchableOpacity, View } from 'react-native';
import { FollowedTrip } from './follow';
import { formatClockTime } from '../utils/timeFormat';

type FollowingTabProps = {
  backendUrl: string;
  headers: Record<string, string>;
  followedTrips: FollowedTrip[];
  styles: any;
  onRequireLogin: () => void;
  selectedTripId: string | null;
  onSelectTrip: (tripId: string | null) => void;
  onUnfollowTrip: (tripId: string) => Promise<void>;
};

type FollowedTripDetail = {
  trip: any | null;
  flights: any[];
  lodgings: any[];
  tours: any[];
  itineraries: any[];
  itineraryDetailsById: Record<string, any[]>;
  comments: Array<{
    id: string;
    actorUserId?: string | null;
    body: string;
    createdAt: string;
    authorName?: string | null;
    authorEmail?: string | null;
  }>;
  activity: Array<{
    id: string;
    kind?: 'group' | 'event';
    type: string;
    title: string;
    summary: string;
    createdAt: string;
    startAt?: string;
    endAt?: string;
    count?: number;
    itemsPreview?: Array<{ id: string; title: string; summary: string; metadata?: Record<string, any>; createdAt: string }>;
    itemsTotal?: number;
    actorUserId?: string | null;
    metadata?: Record<string, any>;
  }>;
};

const EVENT_ICON: Record<string, string> = {
  TRIP_CREATED: '🧭',
  FOLLOW_ADDED: '👀',
  FOLLOW_REMOVED: '👋',
  ITINERARY_ITEM_ADDED: '🗓️',
  ITINERARY_ITEM_UPDATED: '✏️',
  ITINERARY_ITEM_DELETED: '🗑️',
  FLIGHT_ADDED: '✈️',
  LODGING_ADDED: '🏨',
  TOUR_ADDED: '🎟️',
  NOTE_ADDED: '📝',
  ITINERARY_DRAFT_SHARED: '📨',
};

// Intl.RelativeTimeFormat is available in Hermes on RN 0.71+ but older runtimes
// or future regressions could throw at construction. Build lazily and fall back
// to a minimal hand-rolled formatter so this module never fails to load.
type RelativeFormatter = { format: (value: number, unit: Intl.RelativeTimeFormatUnit) => string };
let _relativeTime: RelativeFormatter | null = null;
const buildFallbackRelativeFormatter = (): RelativeFormatter => ({
  format: (value, unit) => {
    const abs = Math.abs(value);
    const suffix = value < 0 ? ' ago' : ' from now';
    return `${abs} ${unit}${abs === 1 ? '' : 's'}${suffix}`;
  },
});
const getRelativeFormatter = (): RelativeFormatter => {
  if (_relativeTime) return _relativeTime;
  try {
    _relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  } catch {
    _relativeTime = buildFallbackRelativeFormatter();
  }
  return _relativeTime;
};

const getEventTimestamp = (event: any): string => {
  if (event?.kind === 'group') return String(event?.endAt ?? event?.startAt ?? '');
  return String(event?.createdAt ?? '');
};

const getDateHeader = (date: Date): string => {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const targetStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diffDays = Math.round((todayStart.getTime() - targetStart.getTime()) / (24 * 60 * 60 * 1000));
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';
  return targetStart.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const getRelativeTime = (value: string): string => {
  const ts = new Date(value).getTime();
  if (!Number.isFinite(ts)) return '';
  const diffMs = ts - Date.now();
  const abs = Math.abs(diffMs);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  const fmt = getRelativeFormatter();
  if (abs < hour) return fmt.format(Math.round(diffMs / minute), 'minute');
  if (abs < day) return fmt.format(Math.round(diffMs / hour), 'hour');
  return fmt.format(Math.round(diffMs / day), 'day');
};

const getPrimaryText = (event: any): string => {
  if (event?.kind === 'group') {
    const count = Number(event?.count ?? event?.itemsTotal ?? 0);
    const label = String(event?.type ?? '').replace(/_/g, ' ').toLowerCase();
    return `${count} ${label}`;
  }
  return event?.title || String(event?.type ?? 'Update').replace(/_/g, ' ');
};

const getSecondaryText = (event: any): string => {
  if (event?.kind === 'group') {
    const preview = Array.isArray(event?.itemsPreview) ? event.itemsPreview : [];
    const summary = preview
      .map((item: any) => String(item?.summary ?? item?.title ?? '').trim())
      .filter(Boolean)
      .slice(0, 2)
      .join('  ·  ');
    if (!summary) return '';
    const remaining = Math.max(0, Number(event?.itemsTotal ?? preview.length) - 2);
    return remaining > 0 ? `${summary}  +${remaining} more` : summary;
  }
  return String(event?.summary ?? '').trim();
};

const FollowingTab: React.FC<FollowingTabProps> = ({
  backendUrl,
  headers,
  followedTrips,
  styles,
  onRequireLogin,
  selectedTripId,
  onSelectTrip,
  onUnfollowTrip,
}) => {
  const _styleTheme = useStyleTheme();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>('');
  const [detail, setDetail] = useState<FollowedTripDetail | null>(null);
  const [unfollowingTripId, setUnfollowingTripId] = useState<string | null>(null);
  const [newComment, setNewComment] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [commentError, setCommentError] = useState('');

  useEffect(() => {
    if (!selectedTripId) {
      setDetail(null);
      setError('');
      return;
    }
    let active = true;
    setDetail(null);
    setNewComment('');
    setCommentError('');
    let denied = false;
    const unavailable = () => { if (active) { denied = true; setDetail(null); setError('This trip is no longer available. Refresh your trips.'); } };
    let saved: Partial<FollowedTripDetail> = { flights: [], lodgings: [], tours: [], itineraries: [], itineraryDetailsById: {}, comments: [], activity: [] };
    const preview = (part: Partial<FollowedTripDetail>) => {
      saved = { ...saved, ...part };
      if (active && !denied && saved.trip) setDetail(current => ({ ...(current ?? saved), ...part } as FollowedTripDetail));
    };
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const [tripRes, flightsRes, lodgingsRes, toursRes, activityRes, commentsRes] = await Promise.all([
          fetch(`${backendUrl}/api/trips/${selectedTripId}`, { headers, isCurrent: () => active && !denied, onUnavailable: unavailable, onCached: raw => preview({ trip: raw as FollowedTripDetail['trip'] }) }),
          fetch(`${backendUrl}/api/transfers?tripId=${encodeURIComponent(selectedTripId)}`, { headers, isCurrent: () => active && !denied, onUnavailable: unavailable, onCached: raw => preview({ flights: Array.isArray(raw) ? raw : [] }) }),
          fetch(`${backendUrl}/api/lodgings?tripId=${encodeURIComponent(selectedTripId)}`, { headers, isCurrent: () => active && !denied, onUnavailable: unavailable, onCached: raw => preview({ lodgings: Array.isArray(raw) ? raw : [] }) }),
          fetch(`${backendUrl}/api/activities?tripId=${encodeURIComponent(selectedTripId)}`, { headers, isCurrent: () => active && !denied, onUnavailable: unavailable, onCached: raw => preview({ tours: Array.isArray(raw) ? raw : [] }) }),
          fetch(`${backendUrl}/api/trips/${selectedTripId}/activity?limit=30&group=true`, { headers, isCurrent: () => active && !denied, onUnavailable: unavailable, onCached: raw => preview({ activity: Array.isArray((raw as any).events) ? (raw as any).events : [] }) }),
          fetch(`${backendUrl}/api/trips/${selectedTripId}/comments`, { headers, isCurrent: () => active && !denied, onUnavailable: unavailable, onCached: raw => preview({ comments: Array.isArray((raw as any).comments) ? (raw as any).comments : [] }) }),
        ]);
        if ([tripRes, flightsRes, lodgingsRes, toursRes, activityRes, commentsRes].some((res) => res.status === 401)) {
          onRequireLogin();
          return;
        }
        if (!tripRes.ok) {
          const data = await tripRes.json().catch(() => ({}));
          throw new Error(data.error || 'Unable to load followed trip');
        }
        const [trip, flights, lodgings, tours, itinerariesRaw, activityRaw, commentsRaw] = await Promise.all([
          tripRes.json().catch(() => null),
          flightsRes.ok ? flightsRes.json().catch(() => []) : [],
          lodgingsRes.ok ? lodgingsRes.json().catch(() => []) : [],
          toursRes.ok ? toursRes.json().catch(() => []) : [],
          fetch(`${backendUrl}/api/itineraries`, { headers })
            .then((res) => (res.ok ? res.json().catch(() => []) : []))
            .catch(() => []),
          activityRes.ok ? activityRes.json().catch(() => ({ events: [] })) : { events: [] },
          commentsRes.ok ? commentsRes.json().catch(() => ({ comments: [] })) : { comments: [] },
        ]);
        const itineraries = Array.isArray(itinerariesRaw)
          ? itinerariesRaw.filter((item: any) => String(item?.tripId ?? '') === selectedTripId)
          : [];
        const itineraryDetailsById: Record<string, any[]> = {};
        await Promise.all(
          itineraries.map(async (itinerary: any) => {
            const id = String(itinerary?.id ?? '').trim();
            if (!id) return;
            const res = await fetch(`${backendUrl}/api/itineraries/${encodeURIComponent(id)}/details`, { headers });
            if (!res.ok) {
              itineraryDetailsById[id] = [];
              return;
            }
            const details = await res.json().catch(() => []);
            itineraryDetailsById[id] = Array.isArray(details) ? details : [];
          })
        );
        if (!active || denied) return;
        setDetail({
          trip,
          flights: Array.isArray(flights) ? flights : [],
          lodgings: Array.isArray(lodgings) ? lodgings : [],
          tours: Array.isArray(tours) ? tours : [],
          itineraries,
          itineraryDetailsById,
          comments: Array.isArray(commentsRaw?.comments) ? commentsRaw.comments : [],
          activity: Array.isArray(activityRaw?.events) ? activityRaw.events : [],
        });
      } catch (err) {
        if (!active || denied) return;
        setDetail(null);
        setError((err as Error).message || 'Unable to load followed trip');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, [selectedTripId, backendUrl, headers, onRequireLogin]);

  const selectedTrip = useMemo(
    () => followedTrips.find((trip) => trip.tripId === selectedTripId) ?? null,
    [followedTrips, selectedTripId]
  );

  const groupedActivityByDate = useMemo(() => {
    const groups: Array<{ label: string; items: any[] }> = [];
    const byLabel = new Map<string, any[]>();
    for (const event of detail?.activity ?? []) {
      const raw = getEventTimestamp(event);
      const date = new Date(raw);
      if (!Number.isFinite(date.getTime())) continue;
      const label = getDateHeader(date);
      if (!byLabel.has(label)) byLabel.set(label, []);
      byLabel.get(label)!.push(event);
    }
    for (const [label, items] of byLabel.entries()) {
      groups.push({ label, items });
    }
    return groups;
  }, [detail?.activity]);

  const postComment = async () => {
    if (!selectedTripId) return;
    const body = newComment.trim();
    if (!body) return;
    setPostingComment(true);
    setCommentError('');
    try {
      const res = await fetch(`${backendUrl}/api/trips/${selectedTripId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ body }),
      });
      if (res.status === 401) {
        onRequireLogin();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setCommentError(data.error || 'Unable to post comment');
        return;
      }
      setDetail((prev) => {
        if (!prev) return prev;
        return { ...prev, comments: [...(prev.comments ?? []), data] };
      });
      setNewComment('');
    } catch (err) {
      setCommentError((err as Error).message || 'Unable to post comment');
    } finally {
      setPostingComment(false);
    }
  };

  return (
    <>
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>Following Trips</Text>
        {!followedTrips.length ? (
          <Text style={styles.helperText}>You are not following any trips yet.</Text>
        ) : (
          followedTrips.map((trip) => (
            <TouchableOpacity
              key={trip.tripId}
              style={[
                styles.followTripItem,
                selectedTripId === trip.tripId ? themeStyle('tabs_following_1', {  }, _styleTheme) : null,
              ]}
              activeOpacity={0.85}
              onPress={() => onSelectTrip(trip.tripId)}
            >
              <Text style={styles.flightTitle}>{trip.tripName}</Text>
              <Text style={styles.helperText}>
                {(trip.destination ? `${trip.destination}  · ` : '') +
                  (trip.inviterName ? `Invited by ${trip.inviterName}` : 'Shared')}
              </Text>
              <View style={[styles.row, themeStyle('tabs_following_2', {  }, _styleTheme)]}>
                <TouchableOpacity
                  style={[styles.button, styles.smallButton, styles.dangerButton]}
                  onPress={async () => {
                    setUnfollowingTripId(trip.tripId);
                    try {
                      await onUnfollowTrip(trip.tripId);
                    } finally {
                      setUnfollowingTripId(null);
                    }
                  }}
                  disabled={unfollowingTripId === trip.tripId}
                >
                  <Text style={styles.dangerButtonText}>
                    {unfollowingTripId === trip.tripId ? 'Unfollowing...' : 'Unfollow'}
                  </Text>
                </TouchableOpacity>
              </View>
            </TouchableOpacity>
          ))
        )}
      </View>

      {selectedTripId ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Trip Information</Text>
          {loading ? <Text style={styles.helperText}>Loading trip details...</Text> : null}
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          {!loading && !error ? (
            <>
              <Text style={styles.flightTitle}>{detail?.trip?.name ?? selectedTrip?.tripName ?? 'Trip'}</Text>
              <Text style={styles.helperText}>Read-only shared view</Text>
              {detail?.trip?.destination ? (
                <Text style={styles.bodyText}>Destination: {detail.trip.destination}</Text>
              ) : null}
              {(detail?.trip?.startDate || detail?.trip?.endDate) ? (
                <Text style={styles.bodyText}>
                  Dates: {detail?.trip?.startDate ?? 'Start'} - {detail?.trip?.endDate ?? 'End'}
                </Text>
              ) : null}
              <View style={styles.divider} />
              <Text style={styles.headerText}>Activity Feed ({detail?.activity?.length ?? 0})</Text>
              {groupedActivityByDate.map((dateGroup) => (
                <View key={dateGroup.label} style={themeStyle('tabs_following_3', {  }, _styleTheme)}>
                  <Text style={[styles.helperText, themeStyle('tabs_following_4', {  }, _styleTheme)]}>{dateGroup.label}</Text>
                  {dateGroup.items.map((event: any) => {
                    const timestamp = getEventTimestamp(event);
                    const secondary = getSecondaryText(event);
                    return (
                      <View
                        key={event?.id ?? `${timestamp}-${event?.type}`}
                        style={themeStyle('tabs_following_5', {  }, _styleTheme)}
                      >
                        <View style={themeStyle('tabs_following_6', {  }, _styleTheme)}>
                          <View style={themeStyle('tabs_following_7', {  }, _styleTheme)}>
                            <IconText style={themeStyle('tabs_following_8', {  }, _styleTheme)}>{EVENT_ICON[event?.type] ?? '•'}</IconText>
                            <View style={themeStyle('tabs_following_9', {  }, _styleTheme)}>
                              <Text style={[styles.bodyText, themeStyle('tabs_following_10', {  }, _styleTheme)]}>{getPrimaryText(event)}</Text>
                              {secondary ? <Text style={styles.helperText}>{secondary}</Text> : null}
                            </View>
                          </View>
                          <Text style={[styles.helperText, themeStyle('tabs_following_11', {  }, _styleTheme)]}>{getRelativeTime(timestamp)}</Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              ))}
              {groupedActivityByDate.length ? null : <Text style={styles.helperText}>No activity yet.</Text>}
              <View style={styles.divider} />
              <Text style={styles.headerText}>Discussion ({detail?.comments?.length ?? 0})</Text>
              {(detail?.comments ?? []).map((comment: any) => (
                <View key={comment?.id} style={themeStyle('tabs_following_12', {  }, _styleTheme)}>
                  <Text style={[styles.bodyText, themeStyle('tabs_following_13', {  }, _styleTheme)]}>{comment?.authorName || comment?.authorEmail || 'Traveler'}</Text>
                  <Text style={styles.bodyText}>{comment?.body ?? ''}</Text>
                  <Text style={styles.helperText}>{comment?.createdAt ? new Date(comment.createdAt).toLocaleString() : ''}</Text>
                </View>
              ))}
              {detail?.comments?.length ? null : <Text style={styles.helperText}>No comments yet. Start the discussion.</Text>}
              <View style={themeStyle('tabs_following_14', {  }, _styleTheme)}>
                <TextInput
                  style={[styles.input, themeStyle('tabs_following_15', {  }, _styleTheme)]}
                  placeholder="Write a comment..."
                  multiline
                  value={newComment}
                  onChangeText={setNewComment}
                />
                {commentError ? <Text style={styles.errorText}>{commentError}</Text> : null}
                <TouchableOpacity style={[styles.button, themeStyle('tabs_following_16', {  }, _styleTheme)]} onPress={postComment} disabled={postingComment || !newComment.trim()}>
                  <Text style={styles.buttonText}>{postingComment ? 'Posting...' : 'Post Comment'}</Text>
                </TouchableOpacity>
              </View>
              <View style={styles.divider} />
              <Text style={styles.headerText}>Flights ({detail?.flights.length ?? 0})</Text>
              {(detail?.flights ?? []).slice(0, 8).map((f: any) => (
                <Text key={f.id ?? `${f.departureDate}-${f.departureTime}`} style={styles.bodyText}>
                  {`${f.departureDate ?? ''} ${formatClockTime(f.departureTime)}  ${f.departureLocation ?? f.departure_airport_code ?? ''} -> ${f.arrivalLocation ?? f.arrival_airport_code ?? ''}`}
                </Text>
              ))}
              {detail?.flights?.length ? null : <Text style={styles.helperText}>No flights shared yet.</Text>}
              <View style={styles.divider} />
              <Text style={styles.headerText}>Lodging ({detail?.lodgings.length ?? 0})</Text>
              {(detail?.lodgings ?? []).slice(0, 8).map((l: any) => (
                <Text key={l.id ?? `${l.name}-${l.checkInDate ?? l.check_in_date}`} style={styles.bodyText}>
                  {`${l.name ?? 'Lodging'}  ${l.checkInDate ?? l.check_in_date ?? ''} - ${l.checkOutDate ?? l.check_out_date ?? ''}`}
                </Text>
              ))}
              {detail?.lodgings?.length ? null : <Text style={styles.helperText}>No lodging shared yet.</Text>}
              <View style={styles.divider} />
              <Text style={styles.headerText}>Activities ({detail?.tours.length ?? 0})</Text>
              {(detail?.tours ?? []).slice(0, 8).map((t: any) => (
                <Text key={t.id ?? `${t.date}-${t.name}`} style={styles.bodyText}>
                  {`${t.date ?? ''}  ${t.name ?? 'Activity'}${t.startTime ? ` at ${formatClockTime(t.startTime)}` : ''}`}
                </Text>
              ))}
              {detail?.tours?.length ? null : <Text style={styles.helperText}>No activities shared yet.</Text>}
              <View style={styles.divider} />
              <Text style={styles.headerText}>Itinerary ({detail?.itineraries.length ?? 0})</Text>
              {(detail?.itineraries ?? []).length ? (
                (detail?.itineraries ?? []).map((itinerary: any) => {
                  const itineraryId = String(itinerary?.id ?? '');
                  const details = (detail?.itineraryDetailsById?.[itineraryId] ?? [])
                    .slice()
                    .sort((a: any, b: any) => {
                      const dayA = Number(a?.day ?? 0);
                      const dayB = Number(b?.day ?? 0);
                      if (dayA !== dayB) return dayA - dayB;
                      return String(a?.time ?? '').localeCompare(String(b?.time ?? ''));
                    });
                  return (
                    <View key={itineraryId || itinerary.destination} style={themeStyle('tabs_following_17', {  }, _styleTheme)}>
                      <Text style={[styles.bodyText, themeStyle('tabs_following_18', {  }, _styleTheme)]}>
                        {`${itinerary?.destination ?? 'Itinerary'} · ${itinerary?.days ?? '?'} day(s)`}
                      </Text>
                      {details.length ? (
                        details.slice(0, 20).map((item: any) => (
                          <Text
                            key={item?.id ?? `${itineraryId}-${item?.day}-${item?.activity}`}
                            style={styles.bodyText}
                          >
                            {`Day ${item?.day ?? '?'}${item?.time ? ` ${formatClockTime(item.time)}` : ''} · ${item?.activity ?? ''}`}
                          </Text>
                        ))
                      ) : (
                        <Text style={styles.helperText}>No day-by-day items shared yet.</Text>
                      )}
                    </View>
                  );
                })
              ) : (
                <Text style={styles.helperText}>No itinerary shared yet.</Text>
              )}
            </>
          ) : null}
        </View>
      ) : null}
    </>
  );
};

export default FollowingTab;

