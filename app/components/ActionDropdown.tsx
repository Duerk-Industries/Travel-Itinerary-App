import IconText from './IconText';
import { themeStyle } from '../theme/theme';
import React, { useRef, useState } from 'react';
import { Modal, Pressable, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';
import { useAppTheme } from '../theme/ThemeContext';

export type DropdownAction = { id: string; label: string; onSelect: () => void; disabled?: boolean };

export default function ActionDropdown({ actions, styles, testID, label = 'Menu', accessibilityLabel = 'Menu', triggerStyle, triggerTextStyle }: {
  actions: DropdownAction[];
  styles: Record<string, any>;
  testID: string;
  /** Text on the button that opens the menu (a caret is added). */
  label?: string;
  accessibilityLabel?: string;
  triggerStyle?: any;
  triggerTextStyle?: any;
}) {
  const theme = useAppTheme();
  const { width, height } = useWindowDimensions();
  const anchor = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 56, right: 16 });
  const menuWidth = Math.min(260, width - 24);
  const showMenu = () => {
    anchor.current?.measureInWindow((x, y, w, h) => {
      setPosition({ top: Math.max(12, Math.min(y + h + 6, height - 240)), right: Math.max(12, width - x - w) });
    });
    setOpen(true);
  };
  return <>
    <View ref={anchor} collapsable={false}>
      <TouchableOpacity testID={testID} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ expanded: open }} style={triggerStyle ?? [styles.button, styles.smallButton]} onPress={showMenu}>
        <IconText style={triggerTextStyle ?? (triggerStyle ? styles.userNameButtonText : styles.buttonText)}>{label} ▾</IconText>
      </TouchableOpacity>
    </View>
    {open ? <Modal visible transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      <View style={themeStyle('components_ActionDropdown_layout1', {  }, theme)} onAccessibilityEscape={() => setOpen(false)}>
        <Pressable testID={`${testID}-dismiss`} accessibilityRole="button" accessibilityLabel="Close menu" style={themeStyle('components_ActionDropdown_layout2', {  }, theme)} onPress={() => setOpen(false)} />
        <View testID={`${testID}-panel`} accessibilityRole="menu" style={themeStyle('components_ActionDropdown_layout3', { theme, position, menuWidth, height }, theme)}>
          <ScrollView scrollPolicy="dialog">
            {actions.map((action) => <TouchableOpacity key={action.id} testID={action.id} accessibilityRole="menuitem"
              accessibilityState={{ disabled: action.disabled }} disabled={action.disabled} style={themeStyle('components_ActionDropdown_layout4', {  }, theme)}
              onPress={() => { setOpen(false); action.onSelect(); }}>
              <Text style={themeStyle('components_ActionDropdown_layout5', { theme, disabled: action.disabled }, theme)}>{action.label}</Text>
            </TouchableOpacity>)}
          </ScrollView>
        </View>
      </View>
    </Modal> : null}
  </>;
}
