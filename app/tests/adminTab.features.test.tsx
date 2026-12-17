import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import AdminTab from '../tabs/AdminTab';

jest.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity', TouchableWithoutFeedback: 'TouchableWithoutFeedback',
  TouchableHighlight: 'TouchableHighlight', Pressable: 'Pressable', View: 'View',
  Image: 'Image', ImageBackground: 'ImageBackground', FlatList: 'FlatList',
  SectionList: 'SectionList', Switch: 'Switch', Modal: 'Modal',
  KeyboardAvoidingView: 'KeyboardAvoidingView', SafeAreaView: 'SafeAreaView',
  ActivityIndicator: 'ActivityIndicator',
  StyleSheet: { create: <T extends Record<string, unknown>>(styles: T) => styles, flatten: (style: unknown) => style },
  useWindowDimensions: () => ({ width: 800, height: 600 }),
  useColorScheme: () => 'light',
}));

const backendUrl = 'https://wanderbunnies.test';
const headers = { Authorization: 'Bearer test-token' };
const features = [
  { key: 'zebra', enabled: false, description: 'Last feature' },
  { key: 'alpha', enabled: true, description: 'First feature' },
  { key: 'middle', enabled: false },
];
const response = (body: unknown, ok = true) => ({ ok, json: async () => body } as Response);
const fetchMock = jest.fn();
const screen = () => render(<AdminTab backendUrl={backendUrl} headers={headers} initialSection="features" />);
const writes = () => fetchMock.mock.calls.filter(([, options]) => options?.method === 'PATCH');

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValueOnce(response({ features }));
  global.fetch = fetchMock;
});

test('sorts flags alphabetically and stages changes without saving', async () => {
  const ui = screen();
  await ui.findByTestId('feature-flag-toggle-alpha');
  expect(ui.getAllByTestId(/^feature-flag-toggle-/).map((toggle) => toggle.props.testID)).toEqual([
    'feature-flag-toggle-alpha', 'feature-flag-toggle-middle', 'feature-flag-toggle-zebra',
  ]);
  expect(ui.getAllByTestId('feature-flags-reason')).toHaveLength(1);
  fireEvent(ui.getByTestId('feature-flag-toggle-zebra'), 'valueChange', true);
  expect(ui.getByTestId('feature-flag-toggle-zebra').props.value).toBe(true);
  expect(writes()).toHaveLength(0);
});

test('requires a nonblank reason of at least three characters and keeps the form visible', async () => {
  const ui = screen();
  await ui.findByTestId('feature-flag-toggle-alpha');
  fireEvent(ui.getByTestId('feature-flag-toggle-alpha'), 'valueChange', false);
  for (const reason of ['', '   ', 'ab']) {
    fireEvent.changeText(ui.getByTestId('feature-flags-reason'), reason);
    fireEvent.press(ui.getByTestId('feature-flags-apply'));
    expect(ui.getByText('Enter a reason of at least 3 characters before applying changes.')).toBeTruthy();
  }
  expect(ui.getByTestId('feature-flag-toggle-alpha').props.value).toBe(false);
  expect(writes()).toHaveLength(0);
});

test('reset restores initial values and clears the reason without writing', async () => {
  const ui = screen();
  await ui.findByTestId('feature-flag-toggle-alpha');
  fireEvent(ui.getByTestId('feature-flag-toggle-alpha'), 'valueChange', false);
  fireEvent(ui.getByTestId('feature-flag-toggle-zebra'), 'valueChange', true);
  fireEvent.changeText(ui.getByTestId('feature-flags-reason'), 'Discard this');
  fireEvent.press(ui.getByTestId('feature-flags-reset'));
  expect(ui.getByTestId('feature-flag-toggle-alpha').props.value).toBe(true);
  expect(ui.getByTestId('feature-flag-toggle-zebra').props.value).toBe(false);
  expect(ui.getByTestId('feature-flags-reason').props.value).toBe('');
  expect(writes()).toHaveLength(0);
  expect(ui.getByTestId('feature-flags-apply').props.accessibilityState.disabled).toBe(true);
});

test('applies only changed flags with the shared reason and resets to the last applied values', async () => {
  fetchMock.mockResolvedValue(response({ ok: true }));
  const ui = screen();
  await ui.findByTestId('feature-flag-toggle-alpha');
  fireEvent(ui.getByTestId('feature-flag-toggle-alpha'), 'valueChange', false);
  fireEvent(ui.getByTestId('feature-flag-toggle-zebra'), 'valueChange', true);
  // A flag toggled back to its saved value needs no write.
  fireEvent(ui.getByTestId('feature-flag-toggle-middle'), 'valueChange', true);
  fireEvent(ui.getByTestId('feature-flag-toggle-middle'), 'valueChange', false);
  fireEvent.changeText(ui.getByTestId('feature-flags-reason'), '  Launch changes  ');
  fireEvent.press(ui.getByTestId('feature-flags-apply'));
  await ui.findByText('Feature flag changes applied.');
  expect(writes().map(([url, options]) => [url, JSON.parse(options.body)])).toEqual([
    [`${backendUrl}/api/admin/features/alpha/flag`, { enabled: false, reason: 'Launch changes' }],
    [`${backendUrl}/api/admin/features/zebra/flag`, { enabled: true, reason: 'Launch changes' }],
  ]);
  expect(ui.getByTestId('feature-flags-reason').props.value).toBe('');
  fireEvent(ui.getByTestId('feature-flag-toggle-alpha'), 'valueChange', true);
  fireEvent(ui.getByTestId('feature-flag-toggle-zebra'), 'valueChange', false);
  fireEvent.press(ui.getByTestId('feature-flags-reset'));
  expect(ui.getByTestId('feature-flag-toggle-alpha').props.value).toBe(false);
  expect(ui.getByTestId('feature-flag-toggle-zebra').props.value).toBe(true);
  expect(writes()).toHaveLength(2);
});

test('retains failed changes for retry without resubmitting successful flags', async () => {
  fetchMock.mockResolvedValueOnce(response({ ok: true }));
  fetchMock.mockResolvedValueOnce(response({ error: 'Try again' }, false));
  const ui = screen();
  await ui.findByTestId('feature-flag-toggle-alpha');
  fireEvent(ui.getByTestId('feature-flag-toggle-alpha'), 'valueChange', false);
  fireEvent(ui.getByTestId('feature-flag-toggle-zebra'), 'valueChange', true);
  fireEvent.changeText(ui.getByTestId('feature-flags-reason'), 'Rollout');
  fireEvent.press(ui.getByTestId('feature-flags-apply'));
  await ui.findByText(/Some changes could not be saved/);
  expect(ui.getByTestId('feature-flags-reason').props.value).toBe('Rollout');
  expect(ui.getByTestId('feature-flag-toggle-zebra').props.value).toBe(true);
  fetchMock.mockResolvedValueOnce(response({ ok: true }));
  fireEvent.press(ui.getByTestId('feature-flags-apply'));
  await ui.findByText('Feature flag changes applied.');
  expect(writes().map(([url]) => url)).toEqual([
    `${backendUrl}/api/admin/features/alpha/flag`,
    `${backendUrl}/api/admin/features/zebra/flag`,
    `${backendUrl}/api/admin/features/zebra/flag`,
  ]);
});

test('locks toggles and form actions while applying', async () => {
  let finish!: (result: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
  const ui = screen();
  await ui.findByTestId('feature-flag-toggle-alpha');
  fireEvent(ui.getByTestId('feature-flag-toggle-alpha'), 'valueChange', false);
  fireEvent.changeText(ui.getByTestId('feature-flags-reason'), 'Rollout');
  fireEvent.press(ui.getByTestId('feature-flags-apply'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(ui.getByTestId('feature-flag-toggle-alpha').props.disabled).toBe(true);
  expect(ui.getByTestId('feature-flags-reset').props.accessibilityState.disabled).toBe(true);
  expect(ui.getByTestId('feature-flags-reason').props.editable).toBe(false);
  await act(async () => finish(response({ ok: true })));
  await ui.findByText('Feature flag changes applied.');
});
