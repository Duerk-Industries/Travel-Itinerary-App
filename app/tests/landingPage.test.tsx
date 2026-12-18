/**
 * @jest-environment jsdom
 */
/// <reference types="jest" />
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('../components/GoogleSignInButton', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: (props: any) => <Text testID={props.testID} onPress={props.onPress}>Sign in with Google</Text> };
});
jest.mock('../components/AppleSignInButton', () => {
  const { Text } = require('react-native');
  return { __esModule: true, default: (props: any) => <Text testID={props.testID} onPress={props.onPress}>Sign in with Apple</Text> };
});

import LandingPage from '../components/LandingPage';
import { getAppTheme } from '../theme/theme';

const theme = getAppTheme('light' as any, 'light');

const renderPage = (overrides: Partial<React.ComponentProps<typeof LandingPage>> = {}) => {
  const props = {
    theme,
    logoSource: 1,
    backendUrl: 'https://api.test',
    onLogin: jest.fn(),
    onCreateAccount: jest.fn(),
    onLoginWithGoogle: jest.fn(),
    onLoginWithApple: jest.fn(),
    appleOAuthEnabled: true,
    ...overrides,
  };
  return { props, screen: render(<LandingPage {...props} />) };
};

describe('LandingPage', () => {
  afterEach(() => { jest.clearAllMocks(); });

  it('leads with the benefit headline and keeps the app name', () => {
    const { screen } = renderPage();
    expect(screen.getByText('WanderBunnies')).toBeTruthy();
    expect(screen.getByText('Group trips without the chaos.')).toBeTruthy();
    expect(screen.getByText('Plan the itinerary, chat, and split costs in one shared trip.')).toBeTruthy();
    expect(screen.queryByText('Collaborative Itinerary & Expense Management')).toBeNull();
  });

  it('shows one "Plan a trip" button, and the sign-in choices only after it is pressed', () => {
    const { screen, props } = renderPage();
    expect(screen.queryByTestId('landing-google-signin')).toBeNull();
    expect(screen.queryByTestId('landing-create-account')).toBeNull();

    fireEvent.press(screen.getByTestId('landing-plan-trip'));
    expect(screen.getByTestId('landing-google-signin')).toBeTruthy();
    expect(screen.getByTestId('landing-apple-signin')).toBeTruthy();
    fireEvent.press(screen.getByTestId('landing-create-account'));
    expect(props.onCreateAccount).toHaveBeenCalled();
  });

  it('lets returning users log in without opening the choices', () => {
    const { screen, props } = renderPage();
    fireEvent.press(screen.getByTestId('landing-login'));
    expect(props.onLogin).toHaveBeenCalled();
  });

  it('shows real screenshots, user quotes, pricing and the Google data disclosure', () => {
    const { screen } = renderPage();
    expect(screen.getByTestId('landing-screenshots')).toBeTruthy();
    expect(screen.getByLabelText(/Know who owes whom/)).toBeTruthy();
    expect(screen.getByText('— Sunny L.')).toBeTruthy();
    expect(screen.getByText('— Charlotte C.')).toBeTruthy();
    expect(screen.getByText('— Edward N.')).toBeTruthy();
    expect(screen.getByTestId('landing-plan-free')).toBeTruthy();
    expect(screen.getByText('a month, or $35 a year')).toBeTruthy();
    expect(screen.getByText('Google User Data Disclosure')).toBeTruthy();
  });

  it('signs an email up for tips and confirms it', async () => {
    const fetchMock = jest.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, status: 200, json: async () => ({ ok: true }) }));
    (global as any).fetch = fetchMock;
    const { screen } = renderPage();
    fireEvent.changeText(screen.getByTestId('landing-signup-email'), 'sunny@example.com');
    await act(async () => { fireEvent.press(screen.getByTestId('landing-signup-submit')); });
    await waitFor(() => expect(screen.getByTestId('landing-signup-message').props.children).toBe("Thanks! You're on the list."));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/api/marketing/signups');
    expect(JSON.parse(String(init?.body))).toEqual({ email: 'sunny@example.com', website: '', source: 'homepage' });
  });

  it('does not send an invalid email, and shows the server error when one fails', async () => {
    const fetchMock = jest.fn(async () => ({ ok: false, status: 429, json: async () => ({ error: 'Too many tries. Please wait a few minutes.' }) }));
    (global as any).fetch = fetchMock;
    const { screen } = renderPage();
    fireEvent.changeText(screen.getByTestId('landing-signup-email'), 'nope');
    await act(async () => { fireEvent.press(screen.getByTestId('landing-signup-submit')); });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('landing-signup-message').props.children).toBe('Please enter a valid email address.');

    fireEvent.changeText(screen.getByTestId('landing-signup-email'), 'sunny@example.com');
    await act(async () => { fireEvent.press(screen.getByTestId('landing-signup-submit')); });
    await waitFor(() => expect(screen.getByTestId('landing-signup-message').props.children).toBe('Too many tries. Please wait a few minutes.'));
  });
});
