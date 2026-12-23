export const Platform = { OS: 'ios' };
export const Share = {
  sharedAction: 'sharedAction',
  dismissedAction: 'dismissedAction',
  share: jest.fn(async () => ({ action: 'sharedAction' })),
};
export const PanResponder = { create: (handlers: Record<string, unknown>) => ({ panHandlers: handlers }) };
export const ScrollView = 'ScrollView';
export const Text = 'Text';
export const TextInput = 'TextInput';
export const TouchableOpacity = 'TouchableOpacity';
export const TouchableWithoutFeedback = 'TouchableWithoutFeedback';
export const TouchableHighlight = 'TouchableHighlight';
export const Pressable = 'Pressable';
export const View = 'View';
export const Image = 'Image';
export const ImageBackground = 'ImageBackground';
export const FlatList = 'FlatList';
export const SectionList = 'SectionList';
export const Switch = 'Switch';
export const Modal = 'Modal';
export const Keyboard = { dismiss: jest.fn() };
export const KeyboardAvoidingView = 'KeyboardAvoidingView';
export const SafeAreaView = 'SafeAreaView';
export const ActivityIndicator = 'ActivityIndicator';
export const AsyncStorage = {
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
};
export const AppState = {
  currentState: 'active',
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
};
export const Linking = {
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  openURL: jest.fn(async () => undefined),
};
export const AccessibilityInfo = {
  announceForAccessibility: jest.fn(),
};
export const Alert = {
  alert: jest.fn(),
};
export const StyleSheet = {
  create: <T extends Record<string, any>>(styles: T) => styles,
  flatten: (style: any) => style,
};
export const useWindowDimensions = () => ({
  width: 800,
  height: 600,
});
export const useColorScheme = () => 'light';

export default {
  Platform,
  ScrollView,
  Text,
  TextInput,
  TouchableOpacity,
  TouchableWithoutFeedback,
  TouchableHighlight,
  Pressable,
  View,
  Image,
  ImageBackground,
  FlatList,
  SectionList,
  Switch,
  Modal,
  Keyboard,
  KeyboardAvoidingView,
  SafeAreaView,
  ActivityIndicator,
  AsyncStorage,
  AppState,
  Linking,
  AccessibilityInfo,
  Alert,
  StyleSheet,
  useWindowDimensions,
  useColorScheme,
};
