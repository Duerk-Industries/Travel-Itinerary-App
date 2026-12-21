import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import ResetPasswordForm from '../components/ResetPasswordForm';

const respond = (ok: boolean, body: unknown) =>
  ({ ok, status: ok ? 200 : 400, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) }) as any;

describe('ResetPasswordForm', () => {
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => { fetchSpy = jest.spyOn(global, 'fetch' as any); });
  afterEach(() => fetchSpy.mockRestore());

  const open = () => {
    const onDone = jest.fn();
    const view = render(<ResetPasswordForm backendUrl="https://api" token="tok" styles={{}} onDone={onDone} />);
    const fill = (password: string, confirm = password) => {
      fireEvent.changeText(view.getByTestId('password-reset-new'), password);
      fireEvent.changeText(view.getByTestId('password-reset-confirm'), confirm);
      fireEvent.press(view.getByTestId('password-reset-submit'));
    };
    return { ...view, fill, onDone };
  };

  it('checks the password before sending it', () => {
    const { fill, getByText } = open();
    fill('short');
    expect(getByText('Password must be at least 8 characters')).toBeOnTheScreen();
    fill('long-enough', 'different');
    expect(getByText('Passwords do not match')).toBeOnTheScreen();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('saves the new password and leads to the login', async () => {
    fetchSpy.mockResolvedValue(respond(true, { message: 'Changed.' }));
    const { fill, findByTestId, getByTestId, onDone } = open();
    fill('long-enough');
    await findByTestId('password-reset-done');
    expect(JSON.parse(fetchSpy.mock.calls[0][1].body)).toEqual({ token: 'tok', newPassword: 'long-enough', newPasswordConfirm: 'long-enough' });
    fireEvent.press(getByTestId('password-reset-close'));
    expect(onDone).toHaveBeenCalled();
  });

  it('shows why a link no longer works', async () => {
    fetchSpy.mockResolvedValue(respond(false, { error: 'This link has expired.' }));
    const { fill, getByText } = open();
    fill('long-enough');
    await waitFor(() => expect(getByText('This link has expired.')).toBeOnTheScreen());
  });
});
