import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import { shadowStyle } from '../utils/shadowStyle';
/**
 * ChatButton — floating action button (lower-right) that opens the ChatPanel.
 * Shows an unread badge when there are unread messages.
 */
import React from 'react';
import { Platform, TouchableOpacity, Text, View, StyleSheet } from 'react-native';
import { useFloatingInset } from '../contexts/FloatingInsetContext';
import Icon from './Icon';

interface Props {
  onPress: () => void;
  unreadCount: number;
  /** Set on a phone's blog page, where a floating button would cover what is being read. */
  dockedTop?: number | null;
}

// A narrow browser window with a mouse uses the phone layout, where a page that scrolls inside itself puts its
// scrollbar 16px in from the window edge, under this button. Sit clear of it there. Touch screens have no scrollbar
// to grab, so phones keep the usual position.
const hasMouseScrollbar = (): boolean =>
  Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches;

const ChatButton: React.FC<Props> = ({ onPress, unreadCount, dockedTop = null }) => {
  const _styleTheme = useStyleTheme();
  const floatingInset = useFloatingInset();
  const accessibilityLabel =
    unreadCount > 0
      ? `Open trip chat, ${unreadCount > 99 ? 'over 99' : unreadCount} unread`
      : 'Open trip chat';
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[styles(_styleTheme).fab, floatingInset ? themeStyle('components_ChatButton_2', { floatingInset: floatingInset }, _styleTheme) : null, floatingInset && hasMouseScrollbar() ? themeStyle('components_ChatButton_4', {}, _styleTheme) : null, dockedTop != null ? themeStyle('chatButtonDocked', { dockedTop }, _styleTheme) : null]}
      testID="chat-fab"
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <Icon name="chat" color={themeStyle('components_ChatButton_3', {  }, _styleTheme)} size={24} />
      {unreadCount > 0 && (
        <View style={styles(_styleTheme).badge} testID="chat-unread-badge" accessibilityElementsHidden importantForAccessibility="no">
          <Text style={styles(_styleTheme).badgeText}>{unreadCount > 99 ? '99+' : unreadCount}</Text>
        </View>
      )}
    </TouchableOpacity>
  );
};

const styles = (_theme: import('../theme/theme').AppTheme) => themeStyle('components_ChatButton_1', { StyleSheet: StyleSheet, shadowStyle: shadowStyle }, _theme);

export default ChatButton;
