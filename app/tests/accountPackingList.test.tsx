/**
 * @jest-environment node
 */
/// <reference types="jest" />
/// <reference types="node" />

import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Linking, Platform, View } from 'react-native';
import AccountTab from '../tabs/account';

jest.mock('../tabs/AccountProfileManagement', () => (props: any) => <View testID="account-profile-management" {...props} />);
jest.mock('../tabs/FamilyRelationships', () => (props: any) => <View testID="family-relationships" {...props} />);
jest.mock('../tabs/AccountTraits', () => (props: any) => <View testID="account-traits" {...props} />);
jest.mock('../components/PrivacySettings', () => ({ AccountPrivacySettings: () => <View testID="privacy-settings" /> }));

const styles = {
  button: {},
  buttonText: {},
};

const defaultProps = {
  backendUrl: 'http://localhost',
  userToken: 'test-token',
  activePage: 'account',
  accountProfile: {
    firstName: 'Test',
    lastName: 'User',
    email: 'test@test.com',
    homeAddress: '',
    preferredAirport: '',
    appearancePreference: 'auto' as const,
    temperatureUnit: 'fahrenheit' as const,
  },
  setAccountProfile: jest.fn(),
  familyRelationships: [],
  setFamilyRelationships: jest.fn(),
  fellowTravelers: [],
  setFellowTravelers: jest.fn(),
  showRelationshipDropdown: false,
  setShowRelationshipDropdown: jest.fn(),
  setUserToken: jest.fn(),
  setUserName: jest.fn(),
  setUserEmail: jest.fn(),
  mapApp: 'google' as const,
  onChangeMapApp: jest.fn(),
  appearancePreference: 'auto' as const,
  onChangeAppearancePreference: jest.fn(),
  saveSession: jest.fn(),
  headers: {},
  jsonHeaders: {},
  airportOptions: [],
  onSearchAirports: jest.fn(),
  logout: jest.fn(),
  styles,
  traits: [],
  setTraits: jest.fn(),
  selectedTraitNames: new Set<string>(),
  setSelectedTraitNames: jest.fn(),
  traitAge: '',
  setTraitAge: jest.fn(),
  traitGender: 'prefer-not' as const,
  setTraitGender: jest.fn(),
  newTraitName: '',
  setNewTraitName: jest.fn(),
  fetchTraits: jest.fn(),
  fetchTraitProfile: jest.fn(),
};

describe('Account profile links', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('links to the fellow travelers, packing list, and travel profile pages', () => {
    const onNavigate = jest.fn();
    const { getByTestId } = render(<AccountTab {...defaultProps} onNavigate={onNavigate} />);

    fireEvent.press(getByTestId('account-link-fellow-travelers'));
    fireEvent.press(getByTestId('account-link-packing-list'));
    fireEvent.press(getByTestId('account-link-travel-profile'));

    expect(onNavigate).toHaveBeenNthCalledWith(1, 'account-fellow-travelers');
    expect(onNavigate).toHaveBeenNthCalledWith(2, 'account-packing-list');
    expect(onNavigate).toHaveBeenNthCalledWith(3, 'account-travel-profile');
  });

  test('links to Preferences and returns to Profile', () => {
    const onNavigate = jest.fn();
    const view = render(<AccountTab {...defaultProps} onNavigate={onNavigate} />);
    fireEvent.press(view.getByTestId('account-link-preferences'));
    expect(onNavigate).toHaveBeenCalledWith('account-preferences');
    view.rerender(<AccountTab {...defaultProps} onNavigate={onNavigate} activePage="account-preferences" />);
    expect(view.getByTestId('account-profile-management').props.activePage).toBe('account-preferences');
    fireEvent.press(view.getByTestId('account-subpage-back'));
    expect(onNavigate).toHaveBeenLastCalledWith('account');
  });

  test('opens the public privacy and terms pages from the profile footer', () => {
    const originalOS = Platform.OS;
    Platform.OS = 'ios';
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    try {
      const { getByText } = render(<AccountTab {...defaultProps} onNavigate={jest.fn()} />);
      fireEvent.press(getByText('Privacy Policy'));
      fireEvent.press(getByText('Terms of Service'));
      expect(open).toHaveBeenNthCalledWith(1, 'http://localhost/privacy.html');
      expect(open).toHaveBeenNthCalledWith(2, 'http://localhost/terms.html');
    } finally {
      Platform.OS = originalOS;
    }
  });

  test('links to Privacy without showing its settings inline, and provides a return to Profile', () => {
    const onNavigate = jest.fn();
    const props = { ...defaultProps, privacy: {} as any, onNavigate };
    const view = render(<AccountTab {...props} />);
    expect(view.queryByTestId('privacy-settings')).toBeNull();
    expect(view.queryByTestId('blog-public-default-setting')).toBeNull();
    fireEvent.press(view.getByTestId('account-link-privacy'));
    expect(onNavigate).toHaveBeenCalledWith('account-privacy');
    view.rerender(<AccountTab {...props} activePage="account-privacy" />);
    expect(view.getByTestId('privacy-settings')).toBeTruthy();
    expect(view.getByTestId('blog-public-default-setting')).toBeTruthy();
    expect(view.queryByTestId('account-profile-management')).toBeNull();
    fireEvent.press(view.getByTestId('account-subpage-back'));
    expect(onNavigate).toHaveBeenLastCalledWith('account');
  });

  test('hides both the Travel Profile link and its restored page when AI generation is disabled', () => {
    const view = render(<AccountTab {...defaultProps} aiItineraryGenerationEnabled={false} />);
    expect(view.queryByTestId('account-link-travel-profile')).toBeNull();
    view.rerender(<AccountTab {...defaultProps} activePage="account-travel-profile" aiItineraryGenerationEnabled={false} />);
    expect(view.queryByTestId('account-traits')).toBeNull();
    expect(view.getByTestId('account-profile-management')).toBeTruthy();
    view.rerender(<AccountTab {...defaultProps} activePage="account-travel-profile" aiItineraryGenerationEnabled />);
    expect(view.getByTestId('account-traits')).toBeTruthy();
  });

  test('puts Admin and Sign out on the Profile page when the header does not carry them (phones)', () => {
    const onOpenAdmin = jest.fn();
    const onLogout = jest.fn();
    const view = render(<AccountTab {...defaultProps} onNavigate={jest.fn()} onOpenAdmin={onOpenAdmin} onLogout={onLogout} />);
    fireEvent.press(view.getByTestId('account-admin'));
    fireEvent.press(view.getByTestId('account-logout'));
    expect(onOpenAdmin).toHaveBeenCalledTimes(1);
    expect(onLogout).toHaveBeenCalledTimes(1);
    view.rerender(<AccountTab {...defaultProps} onNavigate={jest.fn()} onLogout={onLogout} />);
    expect(view.queryByTestId('account-admin')).toBeNull();
  });
});
