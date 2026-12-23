import React from 'react';
import { View } from 'react-native';
import { ThemedText as Text } from './ThemedText';
import TripMap from './TripMap';
import type { BlogDayMapPoints } from '../../server/src/services/blogMapProjection';
export default function BlogMap({ map, testID, nativeEnabled, onSelect }: { map: BlogDayMapPoints; testID?: string; nativeEnabled?: boolean; onSelect?: () => void }) {
  return <View testID={testID}>
    <TripMap onSelect={onSelect} nativeEnabled={nativeEnabled} points={map.points.slice(0, 100).map((p, n) => ({ id: `area-${n}`, kind: 'activity', ...p, coordinateSource: 'manual', title: `${map.precision === 'approximate' ? 'Approximate area' : 'Photo location'} ${n + 1}` }))} />
    {map.precision === 'approximate' && <Text>Approximate areas (about 1 km); locations near lodging are omitted.</Text>}
  </View>;
}
