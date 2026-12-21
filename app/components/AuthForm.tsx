import { themeStyle } from '../theme/theme';
import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React from 'react';
import { Linking, Platform, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { AuthFormFields, AuthMode } from '../hooks/useAuthForm';
import GoogleSignInButton from './GoogleSignInButton';
import AppleSignInButton from './AppleSignInButton';
import FormField from './FormField';
import PasswordField from './PasswordField';

export type AuthFormProps = {
  /** Which form to render — Login (minimal fields) vs Create (full fields). */
  authMode: AuthMode;
  setAuthMode: (mode: AuthMode) => void;
  /** Current form state — first name, last name, email, password, confirm. */
  authForm: AuthFormFields;
  setAuthForm: React.Dispatch<React.SetStateAction<AuthFormFields>>;
  /** If true, renders the "Resend confirmation" affordance under the password field. */
  showResendConfirmation: boolean;
  setShowResendConfirmation: (value: boolean) => void;
  resendConfirmationLoading: boolean;
  resendConfirmationEmail: () => void | Promise<void>;
  /** Emails a password reset link to the typed email or username; the link is hidden without it. */
  requestPasswordReset?: () => void | Promise<void>;
  passwordResetLoading?: boolean;
  /** Banner message shown above the submit buttons; null/empty hides the banner. */
  authErrorMessage: string | null;
  /** Submit handlers wired by App.tsx — `onSubmit` dispatches based on mode. */
  loginWithPassword: () => void | Promise<void>;
  register: () => void | Promise<void>;
  loginWithGoogle: () => void | Promise<void>;
  loginWithApple?: () => void | Promise<void>;
  /** Hides the Apple button when the backend hasn't enabled the appleOAuthEnabled flag. */
  appleOAuthEnabled?: boolean;
  /** API base URL for resolving static legal docs. */
  backendUrl?: string;
  /** Full `styles` object from the parent App.tsx — the form consumes a fixed set. */
  styles: Record<string, any>;
};

/**
 * Login/Create-account form extracted verbatim from App.tsx as part of the
 * Priority 4 decomposition pass. Presentational only — App.tsx retains all
 * auth mutation logic, session persistence, and navigation. The form owns
 * zero state; every field is controlled by the parent hook (`useAuthForm`)
 * so resetting the form from an outer success flow (e.g. clearing inputs
 * after a successful register) stays a one-line call there.
 */
const AuthForm: React.FC<AuthFormProps> = ({
  authMode,
  setAuthMode,
  authForm,
  setAuthForm,
  showResendConfirmation,
  setShowResendConfirmation,
  resendConfirmationLoading,
  resendConfirmationEmail,
  requestPasswordReset,
  passwordResetLoading,
  authErrorMessage,
  loginWithPassword,
  register,
  loginWithGoogle,
  loginWithApple,
  appleOAuthEnabled,
  backendUrl,
  styles,
}) => {
  const _styleTheme = useStyleTheme();
  const openLegal = (path: string) => {
    const baseUrl = Platform.OS === 'web' ? window.location.origin : (backendUrl || '').replace(/\/api$/, '');
    void Linking.openURL(`${baseUrl}/${path}`);
  };

  return (
    <View style={styles.auth} testID="auth-form">
      <View style={styles.toggleRow}>
      <TouchableOpacity
        style={[styles.toggleButton, authMode === 'login' && styles.toggleActive]}
        onPress={() => setAuthMode('login')}
        accessibilityRole="button"
        accessibilityLabel="Switch to sign-in form"
        accessibilityState={{ selected: authMode === 'login' }}
        testID="auth-form-mode-login"
      >
        <Text style={styles.toggleText}>Sign in</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.toggleButton, authMode === 'register' && styles.toggleActive]}
        onPress={() => setAuthMode('register')}
        accessibilityRole="button"
        accessibilityLabel="Switch to Create account form"
        accessibilityState={{ selected: authMode === 'register' }}
        testID="auth-form-mode-register"
      >
        <Text style={styles.toggleText}>Create</Text>
      </TouchableOpacity>
    </View>

    {authMode === 'register' ? (
      <>
        <FormField label="First name" styles={styles}>
          <TextInput
            style={styles.input}
            placeholder="First name"
            autoComplete="given-name"
            textContentType="givenName"
            value={authForm.firstName}
            onChangeText={(text: string) => setAuthForm((p) => ({ ...p, firstName: text }))}
          />
        </FormField>
        <FormField label="Last name" styles={styles}>
          <TextInput
            style={styles.input}
            placeholder="Last name"
            autoComplete="family-name"
            textContentType="familyName"
            value={authForm.lastName}
            onChangeText={(text: string) => setAuthForm((p) => ({ ...p, lastName: text }))}
          />
        </FormField>
      </>
    ) : null}

    <FormField label={authMode === 'register' ? 'Email' : 'Email or username'} styles={styles}>
      <TextInput
        style={styles.input}
        placeholder={authMode === 'register' ? 'Email' : 'Email or Username'}
        autoCapitalize="none"
        autoComplete={authMode === 'register' ? 'email' : 'username'}
        textContentType={authMode === 'register' ? 'emailAddress' : 'username'}
        inputMode={authMode === 'register' ? 'email' : 'text'}
        nativeID="email"
        value={authForm.email}
        onChangeText={(text: string) => setAuthForm((p) => ({ ...p, email: text }))}
      />
    </FormField>
    <PasswordField
      label="Password"
      styles={styles}
      testID="auth-password"
      placeholder="Password"
      autoComplete={authMode === 'register' ? 'new-password' : 'current-password'}
      textContentType={authMode === 'register' ? 'newPassword' : 'password'}
      nativeID="password"
      value={authForm.password}
      onChangeText={(text: string) => setAuthForm((p) => ({ ...p, password: text }))}
      // Enter in the last field submits, like the button. Registering has a confirm field after this one.
      returnKeyType={authMode === 'login' ? 'go' : 'next'}
      onSubmitEditing={authMode === 'login' ? loginWithPassword : undefined}
    />
    {authMode === 'register' ? <Text style={styles.helperText}>At least 8 characters.</Text> : null}
    {authMode === 'register' ? (
      <PasswordField
        label="Confirm password"
        styles={styles}
        testID="auth-password-confirm"
        placeholder="Confirm password"
        autoComplete="new-password"
        textContentType="newPassword"
        nativeID="password-confirm"
        value={authForm.passwordConfirm}
        onChangeText={(text: string) => setAuthForm((p) => ({ ...p, passwordConfirm: text }))}
        returnKeyType="go"
        onSubmitEditing={register}
      />
    ) : null}
    {authMode === 'login' && requestPasswordReset ? (
      <TouchableOpacity
        onPress={requestPasswordReset}
        disabled={passwordResetLoading}
        accessibilityRole="button"
        testID="auth-forgot-password"
      >
        <Text style={styles.linkText}>{passwordResetLoading ? 'Sending a link…' : 'Forgot password?'}</Text>
      </TouchableOpacity>
    ) : null}
    {authMode === 'login' && showResendConfirmation ? (
      <View style={styles.row}>
        <TouchableOpacity
          style={[styles.button, styles.smallButton, resendConfirmationLoading && styles.buttonDisabled]}
          onPress={resendConfirmationEmail}
          disabled={resendConfirmationLoading}
        >
          <Text style={styles.buttonText}>{resendConfirmationLoading ? 'Resending…' : 'Resend confirmation'}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.button, styles.smallButton]}
          onPress={() => setShowResendConfirmation(false)}
        >
          <Text style={styles.buttonText}>Cancel</Text>
        </TouchableOpacity>
      </View>
    ) : null}
    {authErrorMessage ? (
      <View
        style={styles.authErrorBanner}
        testID="auth-form-error-banner"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <Text style={styles.authErrorBannerText}>{authErrorMessage}</Text>
      </View>
    ) : null}
    <TouchableOpacity
      style={styles.button}
      onPress={authMode === 'login' ? loginWithPassword : register}
      accessibilityRole="button"
      accessibilityLabel={authMode === 'login' ? 'Sign in' : 'Create account'}
      testID="auth-form-submit"
    >
      <Text style={styles.buttonText}>{authMode === 'login' ? 'Sign in' : 'Create account'}</Text>
    </TouchableOpacity>
    <View style={themeStyle('components_AuthForm_1', {  }, _styleTheme)}>
      <GoogleSignInButton onPress={loginWithGoogle} testID="auth-form-google" />
    </View>
    {loginWithApple && appleOAuthEnabled ? (
      <View style={themeStyle('components_AuthForm_2', {  }, _styleTheme)}>
        <AppleSignInButton onPress={loginWithApple} testID="auth-form-apple" />
      </View>
    ) : null}

    <View style={themeStyle('components_AuthForm_3', {  }, _styleTheme)}>
      <Text style={[styles.helperText, themeStyle('components_AuthForm_4', {  }, _styleTheme)]}>
        By continuing, you agree to our
      </Text>
      <View style={themeStyle('components_AuthForm_5', {  }, _styleTheme)}>
        <TouchableOpacity accessibilityRole="link" onPress={() => openLegal('terms.html')}>
          <Text style={[styles.linkText, themeStyle('components_AuthForm_6', {  }, _styleTheme)]}>Terms of Service</Text>
        </TouchableOpacity>
        <Text style={[styles.helperText, themeStyle('components_AuthForm_7', {  }, _styleTheme)]}>and</Text>
        <TouchableOpacity accessibilityRole="link" onPress={() => openLegal('privacy.html')}>
          <Text style={[styles.linkText, themeStyle('components_AuthForm_8', {  }, _styleTheme)]}>Privacy Policy</Text>
        </TouchableOpacity>
      </View>
      <TouchableOpacity accessibilityRole="link" onPress={() => openLegal('privacy-choices.html')} style={themeStyle('components_AuthForm_9', {  }, _styleTheme)} testID="auth-privacy-choices-link">
        <Text style={[styles.linkText, themeStyle('components_AuthForm_10', {  }, _styleTheme)]}>Your Privacy Choices</Text>
      </TouchableOpacity>
    </View>
  </View>
);
};

export default AuthForm;
