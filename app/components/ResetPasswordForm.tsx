import React, { useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { requestJson } from '../utils/apiClient';
import { newPasswordProblem } from '../utils/passwordPolicy';
import PasswordField from './PasswordField';

type Props = {
  backendUrl: string;
  token: string;
  styles: Record<string, any>;
  /** Called when the password was changed, and when the person goes back to sign in. */
  onDone: () => void;
};

/** Choosing a new password after opening the link from a "Forgot password?" email. */
const ResetPasswordForm: React.FC<Props> = ({ backendUrl, token, styles, onDone }) => {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    const problem = newPasswordProblem(password) ?? (password !== confirm ? 'Passwords do not match' : null);
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      const data = await requestJson<{ message?: string }>(`${backendUrl}/api/web-auth/password-reset/confirm`, {
        method: 'POST',
        body: { token, newPassword: password, newPasswordConfirm: confirm },
      });
      setDone(data?.message ?? 'Your password was changed. You can now log in.');
    } catch (err) {
      setError((err as Error).message || 'Your password could not be changed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.auth} testID="password-reset-form">
      <Text style={styles.sectionTitle}>Choose a new password</Text>
      {done ? (
        <Text style={styles.helperText} accessibilityRole="alert" testID="password-reset-done">{done}</Text>
      ) : (
        <>
          <PasswordField
            label="New password"
            styles={styles}
            testID="password-reset-new"
            placeholder="At least 8 characters"
            autoComplete="new-password"
            textContentType="newPassword"
            value={password}
            onChangeText={setPassword}
            returnKeyType="next"
          />
          <PasswordField
            label="Confirm new password"
            styles={styles}
            testID="password-reset-confirm"
            placeholder="Confirm new password"
            autoComplete="new-password"
            textContentType="newPassword"
            value={confirm}
            onChangeText={setConfirm}
            returnKeyType="go"
            onSubmitEditing={submit}
          />
          {error ? (
            <View style={styles.authErrorBanner} accessibilityRole="alert" testID="password-reset-error">
              <Text style={styles.authErrorBannerText}>{error}</Text>
            </View>
          ) : null}
          <TouchableOpacity
            style={[styles.button, busy && styles.buttonDisabled]}
            onPress={submit}
            disabled={busy}
            accessibilityRole="button"
            testID="password-reset-submit"
          >
            <Text style={styles.buttonText}>{busy ? 'Saving...' : 'Save new password'}</Text>
          </TouchableOpacity>
        </>
      )}
      <TouchableOpacity onPress={onDone} accessibilityRole="button" testID="password-reset-close">
        <Text style={styles.linkText}>Go to login</Text>
      </TouchableOpacity>
    </View>
  );
};

export default ResetPasswordForm;
