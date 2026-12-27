// @ts-nocheck
import { screenFetch as fetch } from '../cache/screenFetch';
import IconText from './IconText';
import { resolveComponentTheme as resolveStyleTheme, themeStyle } from '../theme/theme';


import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
// @ts-nocheck
// Slice 2 of the photo-first composer (A2), docs/trip-blog-social-prd.md §5.1 / architecture §5.3.
//
// The user multi-selects photos in one action; this groups them by the day each was taken
// (captured_at, plumbed by slice 1) via the stateless POST /blog/media/group, and shows the count
// per day *before* anything uploads. Rules the server can't enforce and this must:
//   FR-A2.2  a photo with no capture date lands in "Needs a day" and is never auto-assigned.
//   FR-A2.3  a photo taken outside the trip's dates is flagged and needs an explicit choice.
//   FR-A2.4  the storage-headroom conversation happens here, before commit — not mid-upload.
//
// On commit it drives the existing uploadBlogFiles() batch once per day bucket.
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Text, TouchableOpacity, View } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import Modal from './KeyboardAwareModal';
import { createBlogMosaic, uploadBlogFiles, type PickedMediaFile } from '../utils/blogUpload';
import { photoCaptureDay } from '../utils/exifCapture';
import { createIdempotencyKey } from '../utils/idempotencyKey';
import type { MosaicChoice } from '../utils/blogJournalDraft';
import AutoGrowTextInput from './AutoGrowTextInput';
import { MOSAIC_CAPTION_MAX } from './BlogMosaicDetails';
import { formatDateLong } from '../utils/formatDateLong';
import BlogAudiencePicker from './BlogAudiencePicker';
import { type AudienceList, type BlogAudienceChoice } from '../tabs/audienceLists';

type Ctx = { backendUrl: string; headers: Record<string, string>; tripId: string };

const PRIVATE_AUDIENCE: BlogAudienceChoice = { audience: 'travelers', audienceListIds: [] };
type Selection = { file: PickedMediaFile; dayDate: string };
type Props = {
  resume?: { days: string[]; audience: BlogAudienceChoice; mosaics?: MosaicChoice } | null;
  onPersist?: (selections: Selection[], audience: BlogAudienceChoice, mosaics: MosaicChoice) => Promise<void>;
  /** Lets each day's photos become their own captioned mosaic. */
  mosaicsEnabled?: boolean;
  simplified?: boolean;
  /** Adds every picked file to this mosaic, on its day and shared with the same people. */
  existingMosaic?: MosaicChoice['existing'];
  maxPerMosaic?: number;
  offline?: boolean;
  /** Something to know about these files that doesn't stop them being added. */
  notice?: string | null;
  visible: boolean;
  files: PickedMediaFile[];
  dayDates: string[];
  context: Ctx;
  // Videos without capture metadata can default to the day the composer was opened from.
  defaultDayDate?: string;
  defaultTags?: string[];
  /** The author's audience lists. Omitted while choosing an audience is switched off. */
  audienceLists?: AudienceList[] | null;
  onClose: () => void;
  onCommitted: (summary: { succeeded: number; failed: number; quotaBlocked: boolean; tripId?: string; photoAssetIds?: string[] }) => void;
  styles: any;
  theme?: any;
  textColor?: string;
  mutedColor?: string;
  borderColor?: string;
  backgroundColor?: string;
  testID?: string;
};

const MB = 1024 * 1024;
const mb = (bytes: number): string => `${(bytes / MB).toFixed(1)} MB`;

const PhotoFirstComposer: React.FC<Props> = ({
  mosaicsEnabled = false, simplified = false, existingMosaic = null, maxPerMosaic = 30, visible, files, dayDates, context, resume, onPersist, offline, notice, defaultDayDate, defaultTags = [], audienceLists = null, onClose, onCommitted,
  styles, theme: _providedTheme, textColor: _textColorOverride, mutedColor: _mutedColorOverride, borderColor: _borderColorOverride,
  backgroundColor: _backgroundColorOverride, testID = 'photo-composer',
}) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const textColor = _textColorOverride ?? themeStyle('components_PhotoFirstComposer_36', {  }, (theme ?? _styleTheme));
  const mutedColor = _mutedColorOverride ?? themeStyle('components_PhotoFirstComposer_37', {  }, (theme ?? _styleTheme));
  const borderColor = _borderColorOverride ?? themeStyle('components_PhotoFirstComposer_38', {  }, (theme ?? _styleTheme));
  const backgroundColor = _backgroundColorOverride ?? themeStyle('components_PhotoFirstComposer_39', {  }, (theme ?? _styleTheme));
  // Stable per-session id for each picked file — the grouping API and every assignment key off it.
  const clientFiles = useMemo(
    () => files.map((file, index) => ({ ...file, clientId: `f${index}` })),
    [files]
  );

  const [phase, setPhase] = useState<'idle' | 'grouping' | 'ready' | 'error' | 'committing'>('idle');
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [choosingDay, setChoosingDay] = useState<string | null>(null);
  const [assignment, setAssignment] = useState<Record<string, string | null>>({});
  const [captureDays, setCaptureDays] = useState<Record<string, string>>({});
  const [outOfRange, setOutOfRange] = useState<Record<string, string>>({}); // clientId -> capturedAt
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [headroom, setHeadroom] = useState<{ availableBytes: number; entitlementActive: boolean } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [audience, setAudience] = useState(PRIVATE_AUDIENCE);
  const [mosaics, setMosaics] = useState<Record<string, string>>({}); // day -> caption of the mosaic to make
  const [attempted, setAttempted] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  // The full trip day list from the grouping response — so a photo can be placed on ANY trip
  // day, not just the ones the blog tab has paged in (the `dayDates` prop). Falls back to the prop.
  const [allDayDates, setAllDayDates] = useState<string[]>([]);
  const pickableDays = allDayDates.length ? allDayDates : dayDates;

  useEffect(() => {
    if (!visible) return;
    setPhase('grouping');
    setMessage(null);
    setRemoved(new Set());
    setAudience(resume?.audience ?? (simplified ? { audience: 'public', audienceListIds: [] } : PRIVATE_AUDIENCE));
    setCaptions(Object.fromEntries(clientFiles.map(file => [file.clientId, file.caption ?? ''])));
    setChoosingDay(null);
    setMosaics(resume?.mosaics?.newByDay ?? {});
    setAttempted(Boolean(resume));
    setHeadroom(null);
    setOutOfRange({});
    setAllDayDates([]);
    setCaptureDays({});
    if (resume || offline) {
      const knownDays = new Set(dayDates);
      const knownCaptureDays: Record<string, string> = {};
      const chosenDay = !existingMosaic && defaultDayDate && knownDays.has(defaultDayDate) ? defaultDayDate : null;
      const next = clientFiles.map((file, index) => {
        if (resume) return [file.clientId, resume.days[index] ?? null];
        const day = photoCaptureDay(file.capturedAt);
        if (day && knownDays.has(day)) {
          knownCaptureDays[file.clientId] = day;
          return [file.clientId, chosenDay ?? (!existingMosaic || existingMosaic.dayDate === day ? day : null)];
        }
        return [file.clientId, existingMosaic?.dayDate ?? chosenDay];
      });
      setCaptureDays(knownCaptureDays);
      setAssignment(Object.fromEntries(next));
      setPhase('ready');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [groupRes, storageRes] = await Promise.all([
          fetch(`${context.backendUrl}/api/trips/${context.tripId}/blog/media/group`, {
            method: 'POST',
            headers: { ...context.headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ candidates: clientFiles.map((f) => ({ clientId: f.clientId, capturedAt: f.capturedAt ?? null })) }),
          }),
          fetch(`${context.backendUrl}/api/account/blog-storage`, { headers: context.headers }),
        ]);
        if (cancelled) return;
        if (!groupRes.ok) {
          const body = await groupRes.json().catch(() => ({}));
          setMessage(body.error || 'Could not sort these photos by day.');
          setPhase('error');
          return;
        }
        const grouped = await groupRes.json();
        if (Array.isArray(grouped.dayDates) && grouped.dayDates.length) setAllDayDates(grouped.dayDates);
        const matchedDays: Record<string, string> = {};
        for (const bucket of grouped.buckets ?? []) {
          for (const clientId of bucket.clientIds) matchedDays[clientId] = bucket.dayDate;
        }
        const oor: Record<string, string> = {};
        for (const item of grouped.outOfRange ?? []) oor[item.clientId] = item.capturedAt;
        const validDays = grouped.dayDates ?? dayDates;
        // Opened from a specific day ("Add a photo or story", "+ Add"): everything starts on that day, whatever the
        // camera says. The traveler can still move any of them before posting; a different day than the camera's is
        // sent as useSelectedDay, so the server keeps it.
        const chosenDay = defaultDayDate && validDays.includes(defaultDayDate) ? defaultDayDate : null;
        setCaptureDays(matchedDays);
        setAssignment(Object.fromEntries(clientFiles.map((file) => {
          const takenDay = matchedDays[file.clientId];
          if (existingMosaic) {
            const fits = !takenDay || takenDay === existingMosaic.dayDate;
            return [file.clientId, fits && !oor[file.clientId] ? existingMosaic.dayDate : null];
          }
          return [file.clientId, chosenDay ?? takenDay ?? null];
        })));
        setOutOfRange(oor);

        if (storageRes.ok) {
          const s = await storageRes.json();
          setHeadroom({ availableBytes: Number(s.availableBytes ?? 0), entitlementActive: Boolean(s.entitlementActive) });
        }
        setPhase('ready');
      } catch {
        if (!cancelled) { setMessage('Could not sort these photos by day.'); setPhase('error'); }
      }
    })();
    return () => { cancelled = true; };
  }, [visible, context.backendUrl, context.tripId, clientFiles, defaultDayDate, existingMosaic?.dayDate, resume]);

  // Free the web blob: URLs created for thumbnails once this batch is done with.
  useEffect(() => {
    if (!visible) return;
    return () => {
      for (const file of clientFiles) {
        if (typeof file.previewUri === 'string' && file.previewUri.startsWith('blob:') && typeof URL !== 'undefined' && URL.revokeObjectURL) {
          URL.revokeObjectURL(file.previewUri);
        }
      }
    };
  }, [visible, clientFiles]);

  const included = clientFiles.filter((f) => !removed.has(f.clientId));
  const neededBytes = included.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
  const unplaced = included.filter((f) => !assignment[f.clientId]);
  const overQuota = !!headroom && (!headroom.entitlementActive || neededBytes > headroom.availableBytes);
  const countOn = (day: string) => included.filter((file) => assignment[file.clientId] === day).length;
  const overfullMosaic = existingMosaic
    ? existingMosaic.photoCount + included.length > maxPerMosaic
    : Object.keys(mosaics).some((day) => countOn(day) > maxPerMosaic);
  const canCommit = phase === 'ready' && included.length > 0 && unplaced.length === 0 && !overQuota && !overfullMosaic;

  const setDay = (clientId: string, dayDate: string) =>
    setAssignment((current) => ({ ...current, [clientId]: dayDate }));
  const removeFile = (clientId: string) =>
    setRemoved((current) => new Set(current).add(clientId));

  const uploadFile = (file) => ({
    ...file, caption: captions[file.clientId]?.trim() || undefined,
    useSelectedDay: file.useSelectedDay || Boolean(captureDays[file.clientId] && captureDays[file.clientId] !== assignment[file.clientId]),
  });

  const commit = async (saveForLater = false) => {
    setPhase('committing');
    setMessage(null);
    if (onPersist && !resume && !attempted) {
      try {
        await onPersist(included.map(file => ({file:uploadFile(file),dayDate:assignment[file.clientId]!})),audience,{newByDay:mosaics,existing:existingMosaic});
      } catch (error) {
        // The retry copy is a safety net: a batch too large to keep on the phone can still upload now.
        if (saveForLater) {
          setMessage(error instanceof Error ? error.message : 'Could not save this batch for retry.');
          setPhase('ready');
          return;
        }
      }
    }
    if (saveForLater) { onClose(); return; }
    setAttempted(true);
    const byDay = new Map<string, PickedMediaFile[]>();
    for (const file of included) {
      const day = assignment[file.clientId];
      if (!day) continue;
      byDay.set(day, [...(byDay.get(day) ?? []), uploadFile(file)]);
    }
    const photoAssetIds: string[] = [];
    let succeeded = 0;
    let failed = 0;
    let quotaBlocked = false;
    let done = 0;
    const errors: string[] = [];
    for (const [dayDate, group] of byDay) {
      let galleryItemId = existingMosaic?.id ?? null;
      if (!galleryItemId && mosaics[dayDate] !== undefined) {
        try {
          // Named after its first file, so trying again (or resuming a saved draft) finds the same mosaic.
          galleryItemId = await createBlogMosaic(context, dayDate, { caption: mosaics[dayDate], audience, key: `mosaic-${group[0].uploadKey ?? createIdempotencyKey('new')}` });
        } catch (error) {
          failed += group.length;
          done += group.length;
          errors.push(error instanceof Error ? error.message : 'Unable to create the mosaic');
          continue;
        }
      }
      const result = await uploadBlogFiles(context, dayDate, group, {
        tags: defaultTags,
        galleryItemId,
        audience,
        onProgress: (current) => setProgress({ current: done + current, total: included.length }),
      });
      photoAssetIds.push(...(result.assets ?? []).filter(asset => asset.mediaKind === 'photo' && asset.state === 'ready').map(asset => asset.id));
      succeeded += result.succeeded;
      failed += result.failed;
      errors.push(...result.errors);
      done += group.length;
      if (result.quotaBlocked) { quotaBlocked = true; break; }
    }
    setProgress(null);
    // Keep the composer open on a partial/total failure so the user can see why and retry the
    // same selection instead of re-picking everything.
    if (failed > 0 || quotaBlocked) {
      setMessage(errors[0] || (quotaBlocked ? 'There is no storage left for this upload.' : `${failed} photo${failed === 1 ? '' : 's'} failed to upload.`));
      setPhase('ready');
      return;
    }
    onCommitted({ succeeded, failed, quotaBlocked, tripId: context.tripId, photoAssetIds });
  };

  const dayChips = (clientId: string) => (
    <ScrollView scrollPolicy="carousel" horizontal showsHorizontalScrollIndicator={false} style={themeStyle('components_PhotoFirstComposer_1', {  }, (theme ?? _styleTheme))}>
      {pickableDays.map((dayDate) => {
        const active = assignment[clientId] === dayDate;
        return (
          <TouchableOpacity
            key={dayDate}
            testID={`${testID}-file-${clientId}-day-${dayDate}`}
            accessibilityRole="button"
            onPress={() => setDay(clientId, dayDate)}
            style={themeStyle('components_PhotoFirstComposer_2', { active: active, theme: theme, borderColor: borderColor }, (theme ?? _styleTheme))}
          >
            <Text style={themeStyle('components_PhotoFirstComposer_3', { active: active, textColor: textColor }, (theme ?? _styleTheme))}>{formatDateLong(dayDate)}</Text>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );

  const fileRow = (file: any) => {
    const oor = outOfRange[file.clientId];
    const isVideo = /^video\//i.test(String(file.mimeType || ''));
    const capturedDay = captureDays[file.clientId];
    const mosaicMismatch = existingMosaic && capturedDay && capturedDay !== existingMosaic.dayDate;
    return (
      <View key={file.clientId} testID={`${testID}-file-${file.clientId}`} style={themeStyle('components_PhotoFirstComposer_4', { borderColor: borderColor }, (theme ?? _styleTheme))}>
        <View style={themeStyle('components_PhotoFirstComposer_5', {  }, (theme ?? _styleTheme))}>
          {file.previewUri && !isVideo
            ? <Image source={{ uri: file.previewUri }} style={themeStyle('components_PhotoFirstComposer_6', {  }, (theme ?? _styleTheme))} resizeMode="cover" />
            : <IconText style={themeStyle('components_PhotoFirstComposer_7', {  }, (theme ?? _styleTheme))}>{isVideo ? '🎞️' : '🖼️'}</IconText>}
        </View>
        <View style={themeStyle('components_PhotoFirstComposer_8', {  }, (theme ?? _styleTheme))}>
        <View style={themeStyle('components_PhotoFirstComposer_9', {  }, (theme ?? _styleTheme))}>
          <Text style={themeStyle('components_PhotoFirstComposer_10', { textColor: textColor }, (theme ?? _styleTheme))} numberOfLines={1}>{file.name || 'photo'}</Text>
          <TouchableOpacity testID={`${testID}-file-${file.clientId}-remove`} accessibilityRole="button" accessibilityLabel="Remove this photo" disabled={attempted} onPress={() => removeFile(file.clientId)} style={themeStyle('components_PhotoFirstComposer_11', {  }, (theme ?? _styleTheme))}>
            <IconText style={themeStyle('components_PhotoFirstComposer_12', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>✕</IconText>
          </TouchableOpacity>
        </View>
        {mosaicMismatch ? (
          <Text style={themeStyle('components_PhotoFirstComposer_13', { theme: theme }, (theme ?? _styleTheme))}>
            Taken {formatDateLong(capturedDay)}. Remove this photo to add it to that day’s blog entry.
          </Text>
        ) : oor ? (
          <Text style={themeStyle('components_PhotoFirstComposer_13', { theme: theme }, (theme ?? _styleTheme))}>
            {existingMosaic
              ? `Taken ${formatDateLong(photoCaptureDay(oor) ?? oor)} outside this trip’s dates. Remove this photo to continue.`
              : assignment[file.clientId]
                ? `Taken ${formatDateLong(photoCaptureDay(oor) ?? oor)}, outside this trip’s dates.`
                : `Taken ${formatDateLong(photoCaptureDay(oor) ?? oor)} outside this trip’s dates. Pick a day or remove it.`}
          </Text>
        ) : file.capturedAt ? (
          <Text style={themeStyle('components_PhotoFirstComposer_14', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Taken {formatDateLong(photoCaptureDay(file.capturedAt) ?? file.capturedAt)}</Text>
        ) : !existingMosaic && !assignment[file.clientId] ? (
          <Text style={themeStyle('components_PhotoFirstComposer_15', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>No capture date. Choose a day.</Text>
        ) : null}
        {simplified ? <>
          <AutoGrowTextInput testID={`${testID}-file-${file.clientId}-caption`} accessibilityLabel="Caption"
            value={captions[file.clientId] ?? ''} editable={!attempted && phase !== 'committing'} maxLength={500}
            onChangeText={caption => setCaptions(previous => ({ ...previous, [file.clientId]: caption }))}
            placeholder="Caption (optional)" placeholderTextColor={theme.colors.textMuted} style={themeStyle('blogJournalInput', {}, theme)} />
          {!attempted && !existingMosaic && assignment[file.clientId] ? <TouchableOpacity accessibilityRole="button"
            style={themeStyle('blogDayTarget', {}, theme)} onPress={() => setChoosingDay(file.clientId)}>
            <Text style={styles.linkText}>Change day</Text>
          </TouchableOpacity> : null}
        </> : null}
        {!attempted && !existingMosaic && (!capturedDay || isVideo || choosingDay === file.clientId || assignment[file.clientId] !== capturedDay) ? dayChips(file.clientId) : null}
        </View>
      </View>
    );
  };

  const mosaicOption = (dayDate: string) => {
    const on = mosaics[dayDate] !== undefined;
    const locked = phase === 'committing' || attempted;
    return (
      <View style={themeStyle('components_BlogAudiencePicker_1', {}, theme)}>
        <View style={themeStyle('components_BlogAudiencePicker_2', {}, theme)}>
          <TouchableOpacity testID={`${testID}-day-${dayDate}-mosaic`} accessibilityRole="checkbox" accessibilityLabel={`Make these photos their own mosaic, ${formatDateLong(dayDate)}`}
            accessibilityState={{ checked: on, disabled: locked }} disabled={locked}
            onPress={() => setMosaics(({ [dayDate]: caption, ...rest }) => caption === undefined ? { ...rest, [dayDate]: '' } : rest)}
            style={themeStyle('components_BlogAudiencePicker_3', { selected: on }, theme)}>
            <Text style={themeStyle('components_BlogAudiencePicker_4', { selected: on }, theme)}>Make a mosaic</Text>
          </TouchableOpacity>
        </View>
        {on ? (
          <AutoGrowTextInput testID={`${testID}-day-${dayDate}-mosaic-caption`} accessibilityLabel="Mosaic caption" value={mosaics[dayDate]} editable={!locked}
            maxLength={MOSAIC_CAPTION_MAX} onChangeText={(caption) => setMosaics((current) => ({ ...current, [dayDate]: caption }))}
            placeholder="Caption for the whole mosaic (optional)" placeholderTextColor={theme.colors.textMuted} style={themeStyle('blogJournalInput', {}, theme)} />
        ) : null}
      </View>
    );
  };

  const placedByDay = (existingMosaic ? [existingMosaic.dayDate] : pickableDays)
    .map((dayDate) => ({ dayDate, items: included.filter((f) => assignment[f.clientId] === dayDate) }))
    .filter((group) => group.items.length > 0);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={themeStyle('components_PhotoFirstComposer_16', {  }, (theme ?? _styleTheme))}>
        <View testID={testID} style={themeStyle('components_PhotoFirstComposer_17', { backgroundColor: backgroundColor }, (theme ?? _styleTheme))}>
          <View style={themeStyle('components_PhotoFirstComposer_18', {  }, (theme ?? _styleTheme))}>
            <Text style={themeStyle('components_PhotoFirstComposer_19', { textColor: textColor }, (theme ?? _styleTheme))}>
              Add {included.length} photo{included.length === 1 ? '' : 's'}
            </Text>
            <TouchableOpacity testID={`${testID}-close`} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose}>
              <IconText style={themeStyle('components_PhotoFirstComposer_20', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>✕</IconText>
            </TouchableOpacity>
          </View>

          {phase === 'grouping' ? (
            <View style={themeStyle('components_PhotoFirstComposer_21', {  }, (theme ?? _styleTheme))}><ActivityIndicator color={theme?.colors?.link ?? themeStyle('components_PhotoFirstComposer_40', {  }, (theme ?? _styleTheme))} /></View>
          ) : phase === 'error' ? (
            <View style={themeStyle('components_PhotoFirstComposer_22', {  }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('components_PhotoFirstComposer_23', { textColor: textColor }, (theme ?? _styleTheme))}>{message}</Text>
              <TouchableOpacity style={[styles.button, themeStyle('components_PhotoFirstComposer_24', {  }, (theme ?? _styleTheme))]} onPress={onClose}><Text style={styles.buttonText}>Close</Text></TouchableOpacity>
            </View>
          ) : (
            <>
              <Text testID={`${testID}-headroom`} style={themeStyle('components_PhotoFirstComposer_25', { overQuota: overQuota, theme: theme, mutedColor: mutedColor }, (theme ?? _styleTheme))}>
                {headroom
                  ? overQuota
                    ? (headroom.entitlementActive
                        ? `This batch needs ${mb(neededBytes)} but only ${mb(headroom.availableBytes)} is free. Remove some, or add storage.`
                        : 'Photo storage is not active on your account.')
                    : `Using ${mb(neededBytes)} of ${mb(headroom.availableBytes)} available`
                  : `This batch is about ${mb(neededBytes)}`}
              </Text>
              {defaultTags.length ? <Text style={themeStyle('components_PhotoFirstComposer_26', { mutedColor: mutedColor }, (theme ?? _styleTheme))}>Tagged: {defaultTags.map((tag) => `#${tag}`).join(' ')}</Text> : null}

              <ScrollView scrollPolicy="dialog" style={themeStyle('components_PhotoFirstComposer_27', {  }, (theme ?? _styleTheme))}>
                {unplaced.length > 0 ? (
                  <Text testID={`${testID}-unplaced-count`} style={themeStyle('components_PhotoFirstComposer_28', { theme: theme }, (theme ?? _styleTheme))}>
                    {unplaced.length} photo{unplaced.length === 1 ? '' : 's'} still need a day
                  </Text>
                ) : null}
                {unplaced.map(fileRow)}

                {placedByDay.map((group) => (
                  <View key={group.dayDate} testID={`${testID}-day-${group.dayDate}`} style={themeStyle('components_PhotoFirstComposer_29', {  }, (theme ?? _styleTheme))}>
                    <Text testID={`${testID}-day-${group.dayDate}-count`} style={themeStyle('components_PhotoFirstComposer_30', { textColor: textColor }, (theme ?? _styleTheme))}>
                      {`${formatDateLong(group.dayDate)} · ${group.items.length} photo${group.items.length === 1 ? '' : 's'}`}
                    </Text>
                    {mosaicsEnabled && !existingMosaic ? mosaicOption(group.dayDate) : null}
                    {group.items.map(fileRow)}
                  </View>
                ))}
              </ScrollView>

              {existingMosaic ? (
                <Text testID={`${testID}-existing-mosaic`} style={themeStyle('components_BlogAudiencePicker_6', {}, theme)}>
                  {`Adding to ${existingMosaic.caption ? `“${existingMosaic.caption}”` : 'your mosaic'}. The same people will see these photos.`}
                </Text>
              ) : <BlogAudiencePicker testID={`${testID}-audience`} value={audience} onChange={setAudience} lists={audienceLists} disabled={phase === 'committing' || attempted} theme={theme} />}
              {overfullMosaic ? (
                <Text testID={`${testID}-mosaic-full`} accessibilityRole="alert" style={themeStyle('components_PhotoFirstComposer_31', { theme: theme }, (theme ?? _styleTheme))}>A mosaic holds up to {maxPerMosaic} photos.</Text>
              ) : null}
              {notice ? <Text testID={`${testID}-notice`} style={themeStyle('components_BlogAudiencePicker_6', {}, theme)}>{notice}</Text> : null}
              {message ? (
                <Text testID={`${testID}-error`} style={themeStyle('components_PhotoFirstComposer_31', { theme: theme }, (theme ?? _styleTheme))}>{message}</Text>
              ) : null}

              <View style={themeStyle('components_PhotoFirstComposer_32', {  }, (theme ?? _styleTheme))}>
                {onPersist && !attempted && included.length > 0 && unplaced.length === 0 ? (
                  <TouchableOpacity accessibilityRole="button" style={styles.button} disabled={phase === 'committing'}
                    onPress={() => void commit(true)}>
                    <Text style={styles.buttonText}>Save photo draft</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  testID={`${testID}-commit`}
                  accessibilityRole="button"
                  style={[styles.button, !canCommit || phase === 'committing' ? themeStyle('components_PhotoFirstComposer_33', {  }, (theme ?? _styleTheme)) : null]}
                  disabled={!canCommit || phase === 'committing'}
                  onPress={() => void commit()}
                >
                  {phase === 'committing'
                    ? <Text style={styles.buttonText}>{progress ? `${progress.current}/${progress.total}…` : 'Adding…'}</Text>
                    : <Text style={styles.buttonText}>{attempted ? 'Retry' : 'Add to blog'}</Text>}
                </TouchableOpacity>
                <TouchableOpacity style={[styles.button, themeStyle('components_PhotoFirstComposer_34', { theme: theme }, (theme ?? _styleTheme))]} onPress={onClose} disabled={phase === 'committing'}>
                  <Text style={themeStyle('components_PhotoFirstComposer_35', { textColor: textColor }, (theme ?? _styleTheme))}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
};

export default PhotoFirstComposer;
