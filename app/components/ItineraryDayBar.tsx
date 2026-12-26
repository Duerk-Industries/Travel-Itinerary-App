import React, { useRef } from 'react';
import { Platform, Text, TouchableOpacity, View } from 'react-native';
import type { DropDrag } from '../hooks/useDropDrag';
import { themeStyle, type AppTheme } from '../theme/theme';
import DropTarget from './DropTarget';
import { SharedScrollView as ScrollView } from './SharedScrollView';

export type ItineraryDay = { date: string; label: string };
type Props = {
  days: ItineraryDay[];
  /** The open day, kept in the middle of the bar. Null on the overview and the whole-trip list. */
  activeDate: string | null;
  wholeTrip: boolean;
  onOverview: () => void;
  onWholeTrip: () => void;
  onSelectDay: (date: string) => void;
  /** Set when an activity can be dropped on a day. */
  drag?: DropDrag | null;
  showScrollbar: boolean;
  styles: Record<string, any>;
  theme: AppTheme;
};

export default function ItineraryDayBar({ days, activeDate, wholeTrip, onOverview, onWholeTrip, onSelectDay, drag, showScrollbar, styles, theme }: Props) {
  const scroll = useRef<ScrollView>(null);
  const width = useRef(0);
  const pills = useRef(new Map<string, { x: number; width: number }>());
  const centered = useRef<string | null>(null);

  const center = () => {
    if (!activeDate || centered.current === activeDate) return;
    const pill = pills.current.get(activeDate);
    if (!pill || !width.current) return;
    // The first time is a jump, so the bar opens in place; after that it glides to the chosen day.
    scroll.current?.scrollTo({ x: Math.max(0, pill.x + pill.width / 2 - width.current / 2), y: 0, animated: centered.current !== null });
    centered.current = activeDate;
  };
  React.useEffect(center, [activeDate]);

  const pill = (day: ItineraryDay, index: number, over = false) => {
    const active = activeDate === day.date;
    return (
      <TouchableOpacity testID={`overview-day-pill-${index + 1}`} accessibilityRole="button" aria-selected={active}
        style={[styles.dayPill, active && styles.dayPillActive, over && themeStyle('itineraryDayDropOver', {}, theme)]} onPress={() => onSelectDay(day.date)}>
        <Text style={[styles.dayPillNumber, active && styles.dayPillActiveText]}>{index + 1}</Text>
        <Text style={[styles.dayPillDate, active && styles.dayPillActiveText]}>{day.label}</Text>
      </TouchableOpacity>
    );
  };

  return (
    <ScrollView ref={scroll} scrollPolicy="table" horizontal showsHorizontalScrollIndicator={showScrollbar}
      style={themeStyle('tabs_overview_14', {}, theme)} contentContainerStyle={themeStyle('tabs_overview_15', {}, theme)}
      testID="overview-day-bar-scroll"
      onLayout={(event) => {
        const next = event.nativeEvent.layout.width;
        if (next !== width.current) { width.current = next; centered.current = null; center(); }
      }}
      // The first jump can come before the row has its full length, and would then stop short.
      onContentSizeChange={() => { centered.current = null; center(); }}>
      <TouchableOpacity testID="overview-day-pill-overview" style={[styles.dayPill, !activeDate && !wholeTrip && styles.dayPillActive]} onPress={onOverview}>
        <Text style={[styles.dayPillText, !activeDate && !wholeTrip && styles.dayPillActiveText]}>Overview</Text>
      </TouchableOpacity>
      <TouchableOpacity testID="overview-day-pill-whole-trip" accessibilityRole="button" style={[styles.dayPill, !activeDate && wholeTrip && styles.dayPillActive]} onPress={onWholeTrip}>
        <Text style={[styles.dayPillText, !activeDate && wholeTrip && styles.dayPillActiveText]}>Whole trip</Text>
      </TouchableOpacity>
      {days.map((day, index) => (
        <View key={day.date} testID={`overview-day-slot-${index + 1}`} onLayout={(event) => {
          const { x, width: pillWidth } = event.nativeEvent.layout;
          pills.current.set(day.date, { x, width: pillWidth });
          if (day.date === activeDate) center();
        }}>
          {/* On phones and tablets the days to drop on are the ones DayDropBar shows during the drag. */}
          {drag && Platform.OS === 'web' && day.date !== activeDate
            ? <DropTarget drag={drag} dropKey={day.date}>{(over) => pill(day, index, over)}</DropTarget>
            : pill(day, index)}
        </View>
      ))}
    </ScrollView>
  );
}
