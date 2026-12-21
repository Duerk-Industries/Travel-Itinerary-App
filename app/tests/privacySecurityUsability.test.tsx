import React from 'react';
import { Alert, Linking, Platform } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import {
  isSafeHttpUrl,
  isSafeRelativeAppPath,
  openSafeExternalUrl,
  resolveSafeBackendPathUrl,
} from '../utils/safeExternalUrl';
import {
  clearFollowStorage,
  followCodesKey,
  followPayloadsKey,
  saveFollowCodes,
  saveFollowPayloads,
} from '../tabs/follow';
import AuthForm from '../components/AuthForm';
import { AccountPrivacySettings } from '../components/PrivacySettings';
import AccountProfileManagement from '../tabs/AccountProfileManagement';
import { getAppTheme } from '../theme/theme';
const theme = getAppTheme('light', 'light');

jest.mock('../components/GoogleSignInButton', () => () => null);
jest.mock('../components/AppleSignInButton', () => () => null);
jest.mock('../components/PlaidLinkButton', () => () => null);
jest.mock('../components/OfflineDownloadSettings', () => () => null);

describe('safeExternalUrl', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
    jest.restoreAllMocks();
  });

  it('allows only http and https URLs and blocks dangerous schemes', () => {
    expect(isSafeHttpUrl('https://wanderbunnies.com/trips/1')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:4000/test')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('JAVASCRIPT:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeHttpUrl('//evil.example/path')).toBe(false);
    expect(isSafeHttpUrl('')).toBe(false);
    expect(isSafeHttpUrl(null)).toBe(false);
  });

  it('validates relative backend paths against protocol-relative bypasses', () => {
    expect(isSafeRelativeAppPath('/u/alice/lisbon')).toBe(true);
    expect(isSafeRelativeAppPath('//evil.example/phish')).toBe(false);
    expect(isSafeRelativeAppPath('/\\evil.example/phish')).toBe(false);
    expect(isSafeRelativeAppPath('https://evil.example')).toBe(false);

    expect(resolveSafeBackendPathUrl('https://api.example.com/', '/u/alice/lisbon')).toBe(
      'https://api.example.com/u/alice/lisbon'
    );
    expect(resolveSafeBackendPathUrl('https://api.example.com', '//evil.example/x')).toBeNull();
  });

  it('opens web URLs with noopener,noreferrer and ignores unsafe URLs', async () => {
    Platform.OS = 'web';
    const openMock = jest.fn(() => null);
    const originalWindow = (globalThis as any).window;
    (globalThis as any).window = { ...(originalWindow ?? {}), open: openMock };
    const linkingSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);

    try {
      expect(await openSafeExternalUrl('javascript:alert(1)')).toBe(false);
      expect(openMock).not.toHaveBeenCalled();
      expect(linkingSpy).not.toHaveBeenCalled();

      expect(await openSafeExternalUrl('https://example.com/receipt.png')).toBe(true);
      expect(openMock).toHaveBeenCalledWith('https://example.com/receipt.png', '_blank', 'noopener,noreferrer');
    } finally {
      (globalThis as any).window = originalWindow;
    }
  });
});

describe('follow storage cleanup on logout', () => {
  const originalWindow = (globalThis as any).window;
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
    (globalThis as any).window = {
      localStorage: {
        getItem: (key: string) => (Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null),
        setItem: (key: string, value: string) => {
          store[key] = String(value);
        },
        removeItem: (key: string) => {
          delete store[key];
        },
        clear: () => {
          store = {};
        },
      },
    };
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
  });

  it('removes persisted follow codes and payloads when cleared or emptied', () => {
    saveFollowCodes({ trip1: 'CODE-123' });
    saveFollowPayloads({ trip1: { tripId: 'trip1', tripName: 'Lisbon' } as any });
    expect((globalThis as any).window.localStorage.getItem(followCodesKey)).toContain('CODE-123');
    expect((globalThis as any).window.localStorage.getItem(followPayloadsKey)).toContain('Lisbon');

    clearFollowStorage();
    expect((globalThis as any).window.localStorage.getItem(followCodesKey)).toBeNull();
    expect((globalThis as any).window.localStorage.getItem(followPayloadsKey)).toBeNull();

    saveFollowCodes({ trip2: 'CODE-456' });
    saveFollowCodes({});
    expect((globalThis as any).window.localStorage.getItem(followCodesKey)).toBeNull();
  });
});

describe('AuthForm usability and accessibility', () => {
  const baseProps: React.ComponentProps<typeof AuthForm> = {
    authMode: 'register',
    setAuthMode: jest.fn(),
    authForm: { firstName: '', lastName: '', email: '', password: '', passwordConfirm: '' },
    setAuthForm: jest.fn(),
    authErrorMessage: 'Invalid email address',
    showResendConfirmation: false,
    setShowResendConfirmation: jest.fn(),
    resendConfirmationLoading: false,
    resendConfirmationEmail: jest.fn(),
    loginWithPassword: jest.fn(),
    register: jest.fn(),
    loginWithGoogle: jest.fn(),
    styles: {} as any,
    backendUrl: 'https://api.example.com',
  };

  it('uses an Email placeholder in register mode and exposes alert/link semantics', () => {
    const view = render(<AuthForm {...baseProps} />);
    expect(view.getByPlaceholderText('Email')).toBeTruthy();
    expect(view.queryByPlaceholderText('Email or Username')).toBeNull();

    const banner = view.getByTestId('auth-form-error-banner');
    expect(banner.props.accessibilityRole).toBe('alert');
    expect(banner.props.accessibilityLiveRegion).toBe('polite');

    const privacyChoices = view.getByTestId('auth-privacy-choices-link');
    expect(privacyChoices.props.accessibilityRole).toBe('link');
  });
});

describe('AccountPrivacySettings export UX', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows inline status feedback and disables button while exporting', async () => {
    const originalFetch = global.fetch;
    let resolveFetch!: (res: any) => void;
    global.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    ) as any;

    const createObjectURL = jest.fn(() => 'blob:test');
    const revokeObjectURL = jest.fn();
    (URL as any).createObjectURL = createObjectURL;
    (URL as any).revokeObjectURL = revokeObjectURL;

    const privacy: any = {
      status: {
        productAnalytics: false,
        optionalDiagnostics: false,
        productCollectionEnabled: true,
        diagnosticsCollectionEnabled: true,
        privacySignalActive: false,
        productConsentCurrent: true,
        diagnosticsConsentCurrent: true,
      },
      showPrompt: false,
      loading: false,
      saving: false,
      error: null,
      save: jest.fn(),
    };

    try {
      const view = render(
        <AccountPrivacySettings
          privacy={privacy}
          backendUrl="http://api.test"
          token="token-1"
          theme={theme}
        />
      );
      const exportBtn = view.getByTestId('privacy-export-data');
      fireEvent.press(exportBtn);

      await waitFor(() => {
        expect(view.getByText('Exporting…')).toBeTruthy();
      });

      resolveFetch({ ok: true, json: async () => ({ user: { id: 'u1' } }) });

      await waitFor(() => {
        expect(view.getByTestId('privacy-export-result')).toBeTruthy();
      });
      expect(view.getByTestId('privacy-export-result').props.accessibilityRole).toBe('alert');
    } finally {
      global.fetch = originalFetch;
    }
  });
});

describe('AccountProfileManagement 202 deletion handling', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('notifies the user and logs out when account deletion returns 202 cleanup_pending', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn(async (url: any, init?: any) => {
      if (String(url).endsWith('/api/account') && init?.method === 'DELETE') {
        return {
          ok: true,
          status: 202,
          json: async () => ({ status: 'cleanup_pending', erasureJobId: 'job-1' }),
        } as any;
      }
      return { ok: true, status: 404, json: async () => ({}) } as any;
    }) as any;

    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const logout = jest.fn();

    try {
      const view = render(
        <AccountProfileManagement
          theme={theme}
          backendUrl="http://api.test"
          userToken="token-1"
          activePage="account"
          accountProfile={{
            firstName: 'Ada',
            lastName: 'Lovelace',
            email: 'ada@example.com',
            homeAddress: '',
            preferredAirport: '',
            appearancePreference: 'auto',
            temperatureUnit: 'fahrenheit',
          }}
          setAccountProfile={jest.fn()}
          setUserToken={jest.fn()}
          setUserName={jest.fn()}
          setUserEmail={jest.fn()}
          mapApp="google"
          onChangeMapApp={jest.fn()}
          appearancePreference="auto"
          onChangeAppearancePreference={jest.fn()}
          saveSession={jest.fn()}
          headers={{ Authorization: 'Bearer token-1' }}
          jsonHeaders={{ Authorization: 'Bearer token-1', 'Content-Type': 'application/json' }}
          airportOptions={[]}
          onSearchAirports={jest.fn()}
          logout={logout}
          styles={{} as any}
        />
      );

      fireEvent.press(view.getByText('Delete Account'));
      fireEvent.press(view.getByText('Delete'));

      await waitFor(() => {
        expect(logout).toHaveBeenCalledTimes(1);
      });
      expect(alertSpy).toHaveBeenCalledWith(
        'Account deletion started',
        expect.stringContaining('background data cleanup')
      );
    } finally {
      global.fetch = originalFetch;
    }
  });
});
