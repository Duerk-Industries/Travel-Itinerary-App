import React from 'react';
import { Text, View } from 'react-native';
import type { DropDrag } from '../hooks/useDropDrag';
import { themeStyle, type AppTheme } from '../theme/theme';
import DropTarget from './DropTarget';
import type { ItineraryDay } from './ItineraryDayBar';

const MOST_DAYS = 15;

/** The days closest to the open one, so that a long trip's buttons still fit on a phone. */
export const nearbyDropDays = (days: ItineraryDay[], currentDate: string): Array<ItineraryDay & { number: number }> => {
  const numbered = days.map((day, index) => ({ ...day, number: index + 1 }));
  const current = Math.max(0, numbered.findIndex((day) => day.date === currentDate));
  const start = Math.max(0, Math.min(current - Math.floor(MOST_DAYS / 2), numbered.length - MOST_DAYS));
  return numbered.slice(start, start + MOST_DAYS).filter((day) => day.date !== currentDate);
};

/**
 * The day buttons, shown over the page while an activity is being dragged: the day bar itself is
 * usually scrolled out of sight by the time someone reaches a day's activities.
 */
export default function DayDropBar({ drag, days, currentDate, atBottom, styles, theme }: {
  drag: DropDrag; days: ItineraryDay[]; currentDate: string; atBottom: boolean; styles: Record<string, any>; theme: AppTheme;
}) {
  return (
    <View testID="day-drop-bar" style={themeStyle('itineraryDayDropBar', { atBottom }, theme)}>
      <Text style={styles.helperText}>Drop on a day to move it there</Text>
      <View style={themeStyle('itineraryDayDropRow', {}, theme)}>
        {nearbyDropDays(days, currentDate).map((day) => (
          <DropTarget key={day.date} drag={drag} dropKey={day.date} testID={`day-drop-${day.number}`}>
            {(over) => (
              <View style={[styles.dayPill, themeStyle('itineraryDayDropPill', {}, theme), over && themeStyle('itineraryDayDropOver', {}, theme)]}>
                <Text style={styles.dayPillNumber}>{day.number}</Text>
                <Text style={styles.dayPillDate}>{day.label}</Text>
              </View>
            )}
          </DropTarget>
        ))}
      </View>
    </View>
  );
}
