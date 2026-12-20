import React from 'react';
import { Linking } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AskAssistantPanel, AssistantSetupSection } from '../tabs/agentAccess';
import { assistantOpenUrl, buildAssistantPrompt, buildDayAssistantPrompt } from '../utils/connectedAssistantPrompt';
import { buildStyles, getAppTheme } from '../theme/theme';

jest.mock('../utils/clipboard', () => ({ copyToClipboard: jest.fn(async () => 'copied') }));
import { copyToClipboard } from '../utils/clipboard';

const styles = buildStyles(getAppTheme('light', 'light'));
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const fetchMock = () => (global as any).fetch as jest.Mock;
const catalog = [
  { id: 'claude', name: 'Claude', summary: 'Add it in Claude.', steps: ['Open Settings.', 'Paste the address.'], openUrl: 'https://claude.ai/new', promptParam: 'q', note: null },
  { id: 'gemini', name: 'Gemini', summary: 'Add it in Gemini.', steps: ['Open Gemini.'], openUrl: 'https://gemini.google.com/app', promptParam: null, note: 'Not on every plan.' },
];
const data = (preferred: string | null = null) => ({ connectorUrl: 'https://wb.example/mcp', assistants: catalog, preferred });
const trip = { id: 'trip-1', name: 'Paris', destination: 'Paris, France', startDate: '2027-04-12', endDate: '2027-04-14' };
const headers = { Authorization: 'Bearer t' };

describe('connected assistant helpers', () => {
  it('builds a prompt that names the trip and asks for a draft, not a change', () => {
    const prompt = buildAssistantPrompt(trip);
    expect(prompt).toContain('"Paris" to Paris, France from 2027-04-12 to 2027-04-14');
    expect(prompt).toContain('trip-1');
    expect(prompt).toMatch(/draft/);
    expect(prompt).toMatch(/Do not change the trip/);
  });
  it('fills the prompt into assistants that support it, and refuses non-https links', () => {
    const url = assistantOpenUrl(catalog[0], 'Hello there');
    expect(url).toBe('https://claude.ai/new?q=Hello+there');
    expect(assistantOpenUrl(catalog[1], 'Hello')).toBe('https://gemini.google.com/app');
    expect(assistantOpenUrl({ ...catalog[0], openUrl: 'javascript:alert(1)' }, 'x')).toBeNull();
    expect(assistantOpenUrl({ ...catalog[0], openUrl: '' }, 'x')).toBeNull();
  });
  it('builds a day-aware prompt for today and for a specific trip day', () => {
    const todayPrompt = buildDayAssistantPrompt(trip, { date: '2027-04-12', dayNumber: 1, isToday: true });
    expect(todayPrompt).toContain('today');
    expect(todayPrompt).toContain('2027-04-12');
    expect(todayPrompt).toContain('trip-1');
    const day2Prompt = buildDayAssistantPrompt(trip, { date: '2027-04-13', dayNumber: 2, isToday: false });
    expect(day2Prompt).toContain('Day 2');
    expect(day2Prompt).toContain('2027-04-13');
  });
});

describe('AssistantSetupSection (profile)', () => {
  beforeEach(() => { (global as any).fetch = jest.fn(); (copyToClipboard as jest.Mock).mockClear(); });

  it('is hidden when assistants are not available to this person', async () => {
    fetchMock().mockResolvedValueOnce(json(404, { error: 'Not found' }));
    const { queryByTestId } = render(<AssistantSetupSection backendUrl="http://x" headers={headers} styles={styles} />);
    await waitFor(() => expect(fetchMock()).toHaveBeenCalled());
    expect(queryByTestId('assistant-setup')).not.toBeOnTheScreen();
  });

  it('saves the choice and shows the connector address and steps', async () => {
    fetchMock().mockResolvedValueOnce(json(200, data())).mockResolvedValueOnce(json(200, { preferred: 'gemini' }));
    const { findByTestId, getByTestId, queryByTestId, getByText } = render(<AssistantSetupSection backendUrl="http://x" headers={headers} styles={styles} />);
    await findByTestId('assistant-setup');
    expect(queryByTestId('assistant-setup-steps')).not.toBeOnTheScreen();
    fireEvent.press(getByTestId('assistant-setup-choice-gemini'));
    expect(await findByTestId('assistant-setup-steps')).toBeTruthy();
    expect(getByTestId('assistant-setup-address').props.children).toBe('https://wb.example/mcp');
    expect(getByText('Not on every plan.')).toBeTruthy();
    expect(fetchMock().mock.calls[1][0]).toBe('http://x/api/agents/assistants/preferred');
    expect(JSON.parse(fetchMock().mock.calls[1][1].body)).toEqual({ assistantId: 'gemini' });
    fireEvent.press(getByTestId('assistant-setup-copy-address'));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith('https://wb.example/mcp'));
  });

  it('offers the vendor listing when there is one, and never a non-https one', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    const listed = (listingUrl: string) => ({ ...data('claude'), assistants: [{ ...catalog[0], listingUrl }, catalog[1]] });
    fetchMock().mockResolvedValueOnce(json(200, listed('https://claude.ai/directory/wanderbunnies')));
    const view = render(<AssistantSetupSection backendUrl="http://x" headers={headers} styles={styles} />);
    fireEvent.press(await view.findByTestId('assistant-setup-listing'));
    expect(open).toHaveBeenCalledWith('https://claude.ai/directory/wanderbunnies');
    view.unmount();
    fetchMock().mockResolvedValueOnce(json(200, listed('javascript:alert(1)')));
    const bad = render(<AssistantSetupSection backendUrl="http://x" headers={headers} styles={styles} />);
    await bad.findByTestId('assistant-setup-steps');
    expect(bad.queryByTestId('assistant-setup-listing')).not.toBeOnTheScreen();
    open.mockRestore();
  });

  it('puts the previous choice back when saving fails', async () => {
    fetchMock().mockResolvedValueOnce(json(200, data('claude'))).mockResolvedValueOnce(json(500, { error: 'Something went wrong.' }));
    const { findByTestId, getByTestId } = render(<AssistantSetupSection backendUrl="http://x" headers={headers} styles={styles} />);
    await findByTestId('assistant-setup-steps');
    fireEvent.press(getByTestId('assistant-setup-choice-gemini'));
    expect(await findByTestId('assistant-setup-error')).toBeTruthy();
    expect(getByTestId('assistant-setup-choice-claude').props.accessibilityState.selected).toBe(true);
  });
});

describe('AskAssistantPanel (trip)', () => {
  beforeEach(() => { (global as any).fetch = jest.fn(); jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined as never); (copyToClipboard as jest.Mock).mockClear(); });
  afterEach(() => jest.restoreAllMocks());
  const panel = (props: any = {}) => render(<AskAssistantPanel backendUrl="http://x" headers={headers} styles={styles} trip={trip} {...props} />);

  it('with a chosen assistant, copies the trip prompt and opens the assistant pre-filled', async () => {
    fetchMock().mockResolvedValueOnce(json(200, data('claude')));
    const { findByTestId, getByTestId } = panel();
    expect((await findByTestId('ask-assistant-prompt')).props.children).toContain('trip-1');
    fireEvent.press(getByTestId('ask-assistant-copy'));
    await waitFor(() => expect(copyToClipboard).toHaveBeenCalledWith(expect.stringContaining('"Paris"')));
    fireEvent.press(getByTestId('ask-assistant-open'));
    expect((Linking.openURL as jest.Mock).mock.calls[0][0]).toMatch(/^https:\/\/claude\.ai\/new\?q=/);
  });

  it('without a choice, offers setup first, and shows the prompt once one is chosen', async () => {
    fetchMock().mockResolvedValueOnce(json(200, data())).mockResolvedValueOnce(json(200, { preferred: 'gemini' }));
    const { findByTestId, getByTestId, queryByTestId } = panel();
    await findByTestId('ask-assistant-choice-gemini');
    expect(queryByTestId('ask-assistant-prompt')).not.toBeOnTheScreen();
    fireEvent.press(getByTestId('ask-assistant-choice-gemini'));
    expect(await findByTestId('ask-assistant-steps')).toBeTruthy();
    fireEvent.press(getByTestId('ask-assistant-setup-close'));
    expect(await findByTestId('ask-assistant-prompt')).toBeTruthy();
    // Gemini cannot be pre-filled, so the panel says to paste.
    expect(getByTestId('ask-assistant-open')).toBeTruthy();
  });

  it('supports compact day mode that expands on tap with a day-specific prompt', async () => {
    fetchMock().mockResolvedValueOnce(json(200, data('claude')));
    const { findByTestId, getByTestId, queryByTestId } = panel({
      compact: true,
      day: { date: '2027-04-12', dayNumber: 1, isToday: true },
    });
    const toggle = await findByTestId('ask-assistant-expand');
    expect(queryByTestId('ask-assistant-prompt')).not.toBeOnTheScreen();
    fireEvent.press(toggle);
    expect((await findByTestId('ask-assistant-prompt')).props.children).toContain('today');
  });

  it('is hidden when read-only or when the feature is off', async () => {
    fetchMock().mockResolvedValue(json(404, { error: 'Not found' }));
    const off = panel();
    await waitFor(() => expect(fetchMock()).toHaveBeenCalled());
    expect(off.queryByTestId('ask-assistant')).not.toBeOnTheScreen();
    fetchMock().mockResolvedValue(json(200, data('claude')));
    const readOnly = panel({ readOnly: true });
    await waitFor(() => expect(fetchMock().mock.calls.length).toBeGreaterThan(1));
    expect(readOnly.queryByTestId('ask-assistant')).not.toBeOnTheScreen();
  });
});
