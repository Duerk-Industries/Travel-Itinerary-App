import React, { useEffect, useState } from 'react';
import { Image, Pressable, TextInput, View } from 'react-native';
import { ThemedText as Text } from './ThemedText';
import { useAppTheme } from '../theme/ThemeContext';
import { themeStyle } from '../theme/theme';

type Suggestion = {
  id: string; date: string | null; caption: string; tags: string[]; assistant: string | null;
  existingCaption: string | null; existingTags: string[]; thumbnailUrl: string | null; available: boolean; dayCover?: boolean;
};
type Props = { backendUrl: string; headers: Record<string,string>; tripId: string; onApplied: () => void };

function SuggestionRow({ item, save }: { item: Suggestion; save: (id:string, edits:{caption:string;tags:string[];dayCover:boolean}|null) => Promise<void> }) {
  const theme = useAppTheme();
  const [caption,setCaption] = useState(item.caption);
  const [tags,setTags] = useState(item.tags.join(', '));
  const [cover,setCover] = useState(Boolean(item.dayCover));
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const review = async (apply: boolean) => {
    setBusy(true);
    setError('');
    try { await save(item.id,apply ? { caption, tags:tags.split(',').map(tag=>tag.trim()).filter(Boolean),dayCover:cover } : null); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to review suggestion.'); }
    finally { setBusy(false); }
  };
  return <View style={themeStyle('blogJournalDetails',{},theme)}>
    <Text accessibilityRole="header">{item.date ?? 'Trip photo'}{item.assistant ? ' · '+item.assistant : ''}</Text>
    {item.thumbnailUrl ? <Image accessibilityLabel="Photo being reviewed" resizeMode="contain" source={{uri:item.thumbnailUrl}}
      style={themeStyle('assistantPhotoPreview',{},theme)} /> : null}
    {item.existingCaption ? <Text>Current caption · {item.existingCaption}</Text> : null}
    {item.existingTags.length ? <Text>Current tags · {item.existingTags.join(', ')}</Text> : null}
    <TextInput accessibilityLabel="Suggested caption" multiline value={caption} onChangeText={setCaption} maxLength={1800}
      editable={item.available && !busy} style={themeStyle('blogJournalInput',{},theme)} />
    <TextInput accessibilityLabel="Suggested tags, separated by commas" value={tags} onChangeText={setTags}
      editable={item.available && !busy} style={themeStyle('blogJournalInput',{},theme)} />
    {item.date && item.available ? <Pressable accessibilityRole="checkbox" accessibilityState={{checked:cover}}
      disabled={busy} onPress={()=>setCover(previous=>!previous)} style={themeStyle('publicBlogDayChip',{},theme)}>
      <Text>{cover ? 'Day cover selected' : 'Use as day cover'}</Text>
    </Pressable> : null}
    {!item.available ? <Text>This photo is no longer available.</Text> : null}
    <View style={themeStyle('publicBlogDayNav',{},theme)}>
      <Pressable accessibilityRole="button" disabled={!item.available || busy} onPress={()=>void review(true)}
        style={themeStyle('publicBlogDayChip',{},theme)}><Text>Apply to photo</Text></Pressable>
      <Pressable accessibilityRole="button" disabled={busy} onPress={()=>void review(false)}
        style={themeStyle('publicBlogDayChip',{},theme)}><Text>Discard suggestion</Text></Pressable>
    </View>
    {error ? <Text accessibilityLiveRegion="polite">{error}</Text> : null}
  </View>;
}

export default function AssistantPhotoReview({backendUrl,headers,tripId,onApplied}:Props) {
  const theme = useAppTheme();
  const [items,setItems] = useState<Suggestion[]|null>(null);
  const [error,setError] = useState('');
  const [open,setOpen] = useState(false);
  const [refresh,setRefresh] = useState(0);
  const url = backendUrl + '/api/trips/' + encodeURIComponent(tripId) + '/blog/photo-suggestions';
  useEffect(()=>{
    if (!open) return;
    let active = true;
    setError('');
    void fetch(url,{headers,cache:'no-store'}).then(async response=>{
      if (!response.ok) throw new Error('Unable to load photo suggestions.');
      const data = await response.json();
      if (active) setItems(data.suggestions);
    }).catch(error=>{if (active) setError(error.message);});
    return ()=>{active=false;};
  },[url,open,refresh,headers.Authorization]);
  const save = async (id:string,edits:{caption:string;tags:string[];dayCover:boolean}|null) => {
    const response = await fetch(url+'/'+encodeURIComponent(id),{method:'POST',headers:{...headers,'Content-Type':'application/json'},
      body:JSON.stringify(edits ? {action:'apply',edits} : {action:'discard'})});
    if (!response.ok) throw new Error((await response.json().catch(()=>null))?.error || 'Unable to review suggestion.');
    setItems(previous=>previous?.filter(item=>item.id!==id) ?? []);
    if (edits) onApplied();
  };
  return <View style={open ? themeStyle('blogJournalDetails',{},theme) : undefined}>
    <Pressable accessibilityRole="button" accessibilityState={{expanded:open}} onPress={()=>setOpen(previous=>!previous)}
      style={themeStyle('blogHeaderButton',{},theme)}>
      <Text style={themeStyle('blogHeaderButtonText',{},theme)}>{open ? 'Hide photo suggestions' : 'Review photo suggestions'}</Text>
    </Pressable>
    {open ? <>
      <Text>Ask your connected AI to organize your photos for a day or the whole trip. You can edit its captions, location details, and tags before applying them.</Text>
      <Pressable accessibilityRole="button" style={themeStyle('publicBlogDayChip',{},theme)} onPress={()=>setRefresh(value=>value+1)}><Text>Refresh suggestions</Text></Pressable>
      {error ? <Text accessibilityLiveRegion="polite">{error}</Text> : !items ? <Text>Loading suggestions…</Text>
        : !items.length ? <Text>No photo suggestions to review.</Text>
        : items.map(item=><SuggestionRow key={item.id} item={item} save={save} />)}
    </> : null}
  </View>;
}

