import IconText from './IconText';
import { resolveComponentTheme as resolveStyleTheme, themeStyle, type AppTheme } from '../theme/theme';

import { useAppTheme as useStyleTheme } from '../theme/ThemeContext';
import React, { useState } from 'react';
import { Image, Linking, Platform, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { SharedScrollView as ScrollView } from './SharedScrollView';

import GoogleSignInButton from './GoogleSignInButton';
import AppleSignInButton from './AppleSignInButton';

export type LandingPageProps = {
  theme: AppTheme;
  logoSource: number;
  /** API base URL for resolving the static legal docs — same pattern as AuthForm's openLegal. */
  backendUrl?: string;
  onLogin: () => void;
  onCreateAccount: () => void;
  onLoginWithGoogle: () => void;
  onLoginWithApple?: () => void;
  /** Hides the Apple button when the backend hasn't enabled the appleOAuthEnabled flag. */
  appleOAuthEnabled?: boolean;
};

// Enumerated so the homepage fully describes app functionality, not just a
// one-line tagline — a stated requirement for Google OAuth consent-screen
// homepage review.
const FEATURES: string[] = [
  'Collaborative Planning: Build a shared day-by-day itinerary with flights, lodging, activities, and car rentals that everyone in your group can see and edit.',
  'Shared Expenses: Split and track shared costs with automatic balances for each traveler, so everyone can settle up.',
  'AI Itinerary Generation: Generate intelligent itinerary suggestions based on your destinations and dates using state-of-the-art AI models.',
  'Real-time Collaboration: Chat with your group and see presence indicators to know who is online and planning with you.',
  'Packing & Notes: Manage shared packing lists and trip-wide notes to keep all your travel details in one central location.',
];

// Real screenshots of the app, from the App Store set (scripts/store-screenshots). Each image
// carries its own headline, so the page adds no caption; the description is for screen readers.
const SCREENSHOTS = [
  { key: 'plan', source: require('../assets/landing/plan-together.jpg'), alt: 'Plan your trip together: one shared day-by-day plan the whole group can see and edit' },
  { key: 'expenses', source: require('../assets/landing/every-expense.jpg'), alt: 'Every meal, ride and ticket: expenses logged day by day and split the way your group wants' },
  { key: 'owe', source: require('../assets/landing/who-owes-whom.jpg'), alt: 'Know who owes whom: settle up before you fly home, no spreadsheets' },
  { key: 'story', source: require('../assets/landing/trip-story.jpg'), alt: "Turn your trip into a story: everyone's photos and memories, day by day" },
];

// Shared with permission by early users.
const QUOTES = [
  { quote: "I haven't been able to organize all my trips together in one place until I found WanderBunnies. Will definitely be using this more!", author: 'Sunny L.' },
  { quote: "I love that you are able to plan trips together with groups. The follower feature also works great, now my kids know what's going on while I am travelling.", author: 'Charlotte C.' },
  { quote: 'Great app! Cost splitting is easier and not locked behind paywalls', author: 'Edward N.' },
];

// Mirrors the seeded tier limits (docs/tiers.md) and the live Premium prices.
const PLANS = [
  {
    key: 'free', name: 'Free', price: '$0', period: 'forever', highlight: false,
    items: ['Up to 3 active trips', 'Up to 6 travelers per trip', 'Shared itinerary, chat and packing lists', 'Cost splitting and settle-up', '5 AI itineraries a month'],
  },
  {
    key: 'premium', name: 'Premium', price: '$5', period: 'a month, or $35 a year', highlight: true,
    items: ['Everything in Free', 'Up to 250 active trips and 200 travelers per trip', 'Unlimited AI itineraries', 'Receipt scanning', 'Import bookings from your email and Gmail'],
  },
];

const APP_STORE_URL = 'https://apps.apple.com/app/id6758962431';
const PUBLIC_PRIVACY_URL = 'https://wander-bunnies.com/privacy.html';
const PUBLIC_TERMS_URL = 'https://wander-bunnies.com/terms.html';
const PUBLIC_COOKIES_URL = 'https://wander-bunnies.com/cookies.html';
const PUBLIC_PRIVACY_CHOICES_URL = 'https://wander-bunnies.com/privacy-choices.html';

/** Shown under the signup form; the server stores the same wording with each signup. */
export const SIGNUP_CONSENT_TEXT = 'Trip-planning tips and launch news, now and then. Unsubscribe any time.';

type PublicLinkProps = {
  href: string;
  children: React.ReactNode;
  onPress?: () => void;
  testID?: string;
  style?: React.ComponentProps<typeof Text>['style'];
};

/**
 * React Native Web supports href on Text and renders it as a real anchor, but
 * the React Native type definition does not include that web-only prop.
 * Keeping the cast here gives crawlers a real URL while preserving native
 * Linking behavior on iOS and Android.
 */
const PublicLink: React.FC<PublicLinkProps> = ({ href, children, onPress, testID, style }) => {
  const LinkText = Text as unknown as React.ComponentType<any>;
  return (
    <LinkText
      href={Platform.OS === 'web' ? href : undefined}
      accessibilityRole="link"
      onPress={Platform.OS === 'web' ? undefined : onPress}
      testID={testID}
      style={style}
    >
      {children}
    </LinkText>
  );
};

type SemanticHeadingProps = {
  level: 1 | 2;
  children: React.ReactNode;
  style?: React.ComponentProps<typeof Text>['style'];
};

/** Emit real heading elements on web while keeping native output as Text. */
const SemanticHeading: React.FC<SemanticHeadingProps> = ({ level, children, style }) => {
  if (Platform.OS === 'web') {
    return React.createElement(level === 1 ? 'h1' : 'h2', { style }, children);
  }
  return (
    <Text accessibilityRole="header" style={style}>
      {children}
    </Text>
  );
};

type SignupState = { status: 'idle' | 'sending' | 'done' | 'error'; message?: string };

/**
 * Public landing page shown before login. Leads with the benefit headline and one
 * "Plan a trip" button (sign-in choices appear after it is pressed), then shows real
 * screenshots, what the app does, what travelers say, pricing and an email signup.
 * It still fully describes app functionality, explains what Google account data is
 * requested and why, and links the privacy policy — all visible without signing in,
 * per Google OAuth consent-screen homepage requirements. The "Sign in with Google"
 * control itself lives in GoogleSignInButton, so this page never has to reproduce
 * Google's branded button.
 */
const LandingPage: React.FC<LandingPageProps> = ({
  theme: _providedTheme,
  logoSource,
  backendUrl,
  onLogin,
  onCreateAccount,
  onLoginWithGoogle,
  onLoginWithApple,
  appleOAuthEnabled,
}) => {
  const _styleTheme = useStyleTheme();
  const theme = resolveStyleTheme(_providedTheme, _styleTheme);
  const { colors, typography, spacing } = theme;
  const { width } = useWindowDimensions();
  const [showSignInChoices, setShowSignInChoices] = useState(false);
  const [signupEmail, setSignupEmail] = useState('');
  const [signupWebsite, setSignupWebsite] = useState('');
  const [signup, setSignup] = useState<SignupState>({ status: 'idle' });

  // Four screenshots across on a wide screen, two across on a phone. The grid's measured width
  // is used once known, since scrollbars and padding make the window width an overestimate.
  const [gridWidth, setGridWidth] = useState(0);
  const contentWidth = gridWidth || Math.min(width - spacing.lg * 2 - 24, 960);
  const perRow = contentWidth >= 760 ? 4 : 2;
  const tileWidth = Math.floor((contentWidth - spacing.lg * (perRow - 1)) / perRow);

  const openLegal = (path: string) => {
    const baseUrl = Platform.OS === 'web' ? window.location.origin : (backendUrl || '').replace(/\/api$/, '');
    void Linking.openURL(`${baseUrl}/${path}`);
  };

  const submitSignup = async () => {
    const email = signupEmail.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setSignup({ status: 'error', message: 'Please enter a valid email address.' });
      return;
    }
    setSignup({ status: 'sending' });
    try {
      const res = await fetch(`${backendUrl ?? ''}/api/marketing/signups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, website: signupWebsite, source: 'homepage' }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSignup({ status: 'error', message: body?.error || 'Something went wrong. Please try again.' });
        return;
      }
      setSignupEmail('');
      setSignup({ status: 'done', message: "Thanks! You're on the list." });
    } catch {
      setSignup({ status: 'error', message: 'Could not reach WanderBunnies. Please try again.' });
    }
  };

  return (
    <ScrollView
      style={themeStyle('components_LandingPage_1', { colors: colors }, (theme ?? _styleTheme))}
      contentContainerStyle={themeStyle('components_LandingPage_2', { spacing: spacing }, (theme ?? _styleTheme))}
      testID="landing-page"
    >
      {/* 1. PRIMARY BRAND IDENTIFICATION - Must match GCP App Name exactly */}
      <View style={themeStyle('components_LandingPage_3', { spacing: spacing }, (theme ?? _styleTheme))}>
        <Image
          source={logoSource}
          style={themeStyle('components_LandingPage_4', { spacing: spacing }, (theme ?? _styleTheme))}
          accessibilityLabel="WanderBunnies Logo"
        />
        <SemanticHeading
          level={1}
          style={themeStyle('components_LandingPage_5', { typography: typography, colors: colors }, (theme ?? _styleTheme))}
        >
          WanderBunnies
        </SemanticHeading>
        {/* The benefit headline and subline come from the Pitch section of the marketing plan. */}
        <SemanticHeading
          level={2}
          style={themeStyle('components_LandingPage_6', { typography: typography, colors: colors, spacing: spacing }, (theme ?? _styleTheme))}
        >
          Group trips without the chaos.
        </SemanticHeading>
        <Text
          testID="landing-hero-subline"
          style={themeStyle('landingHeroSubline', { typography: typography, colors: colors, spacing: spacing }, (theme ?? _styleTheme))}
        >
          Plan the itinerary, chat, and split costs in one shared trip.
        </Text>

        {/* One primary action; the sign-in choices appear once it is pressed. */}
        <View style={themeStyle('landingCtaBlock', {}, (theme ?? _styleTheme))}>
          {!showSignInChoices ? (
            <>
              <TouchableOpacity
                onPress={() => setShowSignInChoices(true)}
                accessibilityRole="button"
                testID="landing-plan-trip"
                style={themeStyle('landingPlanButton', {}, (theme ?? _styleTheme))}
              >
                <Text style={themeStyle('landingPlanButtonText', {}, (theme ?? _styleTheme))}>Plan a trip</Text>
              </TouchableOpacity>
              <Text style={themeStyle('landingMutedCenter', {}, (theme ?? _styleTheme))}>Free to start. No credit card needed.</Text>
              <View style={themeStyle('landingLoginRow', {}, (theme ?? _styleTheme))}>
                <Text style={themeStyle('landingMutedCenter', {}, (theme ?? _styleTheme))}>Already have an account?</Text>
                <TouchableOpacity
                  onPress={onLogin}
                  accessibilityRole="button"
                  testID="landing-login"
                  style={themeStyle('landingLoginButton', {}, (theme ?? _styleTheme))}
                >
                  <Text style={themeStyle('components_LandingPage_15', { colors: colors, typography: typography }, (theme ?? _styleTheme))}>Sign in</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <View testID="landing-signin-choices" style={themeStyle('components_LandingPage_10', { spacing: spacing }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('landingChooseHeading', {}, (theme ?? _styleTheme))}>Create your free account</Text>
              <GoogleSignInButton onPress={onLoginWithGoogle} testID="landing-google-signin" />
              {onLoginWithApple && appleOAuthEnabled ? (
                <AppleSignInButton onPress={onLoginWithApple} testID="landing-apple-signin" />
              ) : null}
              <View style={themeStyle('components_LandingPage_11', { spacing: spacing }, (theme ?? _styleTheme))}>
                <TouchableOpacity
                  onPress={onCreateAccount}
                  accessibilityRole="button"
                  testID="landing-create-account"
                  style={themeStyle('components_LandingPage_12', { colors: colors, spacing: spacing }, (theme ?? _styleTheme))}
                >
                  <Text style={themeStyle('components_LandingPage_13', { typography: typography }, (theme ?? _styleTheme))}>
                    Sign up with email
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={onLogin}
                  accessibilityRole="button"
                  testID="landing-login"
                  style={themeStyle('components_LandingPage_14', { colors: colors, spacing: spacing }, (theme ?? _styleTheme))}
                >
                  <Text style={themeStyle('components_LandingPage_15', { colors: colors, typography: typography }, (theme ?? _styleTheme))}>
                    Sign in
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>

        {/* The App Store badge only makes sense to people browsing the website. */}
        {Platform.OS === 'web' ? (
          <PublicLink href={APP_STORE_URL} testID="landing-app-store" style={themeStyle('landingBadgeLink', {}, (theme ?? _styleTheme))}>
            <Image
              source={require('../assets/landing/app-store-badge.svg')}
              accessibilityLabel="Download on the App Store"
              style={themeStyle('landingBadgeImage', {}, (theme ?? _styleTheme))}
              resizeMode="contain"
            />
          </PublicLink>
        ) : null}
      </View>

      {/* 2. PRODUCT SCREENSHOTS */}
      <View style={themeStyle('landingSection', {}, (theme ?? _styleTheme))} testID="landing-screenshots">
        <View
          style={themeStyle('landingShotGrid', {}, (theme ?? _styleTheme))}
          onLayout={(event) => setGridWidth(Math.floor(event.nativeEvent.layout.width))}
        >
          {SCREENSHOTS.map((shot) => (
            <View key={shot.key} style={themeStyle('landingShotTile', { tileWidth }, (theme ?? _styleTheme))}>
              <Image source={shot.source} accessibilityLabel={shot.alt} resizeMode="cover" style={themeStyle('landingShotImage', { tileWidth }, (theme ?? _styleTheme))} />
            </View>
          ))}
        </View>
      </View>

      {/* 3. FUNCTIONAL PURPOSE STATEMENT AND FEATURES - Describes mechanical operation for reviewers */}
      <View style={themeStyle('components_LandingPage_3', { spacing: spacing }, (theme ?? _styleTheme))}>
        <View style={themeStyle('components_LandingPage_16', { spacing: spacing }, (theme ?? _styleTheme))}>
          <SemanticHeading level={2} style={themeStyle('landingSectionHeading', {}, (theme ?? _styleTheme))}>
            One app instead of three
          </SemanticHeading>
          <View style={themeStyle('components_LandingPage_7', { colors: colors, spacing: spacing }, (theme ?? _styleTheme))}>
            <Text
              style={themeStyle('components_LandingPage_8', { typography: typography, colors: colors }, (theme ?? _styleTheme))}
            >
              WanderBunnies is a collaborative trip-planning app that helps friends, families and travel groups create
              shared itineraries, organize flights and lodging, track expenses, and maintain packing lists. The application
              integrates with <Text style={themeStyle('components_LandingPage_9', {  }, (theme ?? _styleTheme))}>Google APIs</Text> to provide secure authentication.
            </Text>
          </View>
          {FEATURES.map((feature) => (
            <View key={feature} style={themeStyle('components_LandingPage_18', { colors: colors }, (theme ?? _styleTheme))}>
              <IconText style={themeStyle('components_LandingPage_19', { colors: colors, typography: typography }, (theme ?? _styleTheme))}>{'✓'}</IconText>
              <Text style={themeStyle('components_LandingPage_20', { colors: colors, typography: typography }, (theme ?? _styleTheme))}>{feature}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 4. SOCIAL PROOF */}
      <View style={themeStyle('landingSection', {}, (theme ?? _styleTheme))} testID="landing-quotes">
        <SemanticHeading level={2} style={themeStyle('landingSectionHeading', {}, (theme ?? _styleTheme))}>
          What travelers say
        </SemanticHeading>
        <View style={themeStyle('landingCardGrid', {}, (theme ?? _styleTheme))}>
          {QUOTES.map((entry) => (
            <View key={entry.author} style={themeStyle('landingQuoteCard', {}, (theme ?? _styleTheme))}>
              <Text style={themeStyle('landingQuoteText', {}, (theme ?? _styleTheme))}>{`“${entry.quote}”`}</Text>
              <Text style={themeStyle('landingQuoteAuthor', {}, (theme ?? _styleTheme))}>{`— ${entry.author}`}</Text>
            </View>
          ))}
        </View>
      </View>

      {/* 5. PRICING */}
      <View style={themeStyle('landingSection', {}, (theme ?? _styleTheme))} testID="landing-pricing">
        <SemanticHeading level={2} style={themeStyle('landingSectionHeading', {}, (theme ?? _styleTheme))}>
          Pricing
        </SemanticHeading>
        <Text style={themeStyle('landingSectionIntro', {}, (theme ?? _styleTheme))}>
          Planning together and splitting costs are free. Premium is for frequent travelers and big groups.
        </Text>
        <View style={themeStyle('landingCardGrid', {}, (theme ?? _styleTheme))}>
          {PLANS.map((plan) => (
            <View key={plan.key} testID={`landing-plan-${plan.key}`} style={themeStyle('landingPriceCard', { highlight: plan.highlight }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('landingPriceName', {}, (theme ?? _styleTheme))}>{plan.name}</Text>
              <Text style={themeStyle('landingPriceAmount', {}, (theme ?? _styleTheme))}>{plan.price}</Text>
              <Text style={themeStyle('landingPricePeriod', {}, (theme ?? _styleTheme))}>{plan.period}</Text>
              {plan.items.map((item) => (
                <View key={item} style={themeStyle('landingPriceRow', {}, (theme ?? _styleTheme))}>
                  <IconText style={themeStyle('landingPriceItem', {}, (theme ?? _styleTheme))}>{'✓'}</IconText>
                  <Text style={themeStyle('landingPriceItemText', {}, (theme ?? _styleTheme))}>{item}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
        <Text style={themeStyle('landingNote', {}, (theme ?? _styleTheme))}>Prices in US dollars. Sales tax may apply.</Text>
      </View>

      {/* 6. EMAIL SIGNUP */}
      <View style={themeStyle('landingSection', {}, (theme ?? _styleTheme))} testID="landing-email-signup">
        <View style={themeStyle('landingSignupCard', {}, (theme ?? _styleTheme))}>
          <SemanticHeading level={2} style={themeStyle('landingSectionHeading', {}, (theme ?? _styleTheme))}>
            Get group trip tips
          </SemanticHeading>
          <Text style={themeStyle('landingSectionIntro', {}, (theme ?? _styleTheme))}>
            Itinerary ideas, money tips for group trips, and news when new features land.
          </Text>
          <View style={themeStyle('landingSignupRow', {}, (theme ?? _styleTheme))}>
            <TextInput
              value={signupEmail}
              onChangeText={(text) => { setSignupEmail(text); if (signup.status !== 'sending') setSignup({ status: 'idle' }); }}
              onSubmitEditing={() => { void submitSignup(); }}
              placeholder="you@example.com"
              placeholderTextColor={colors.textMuted}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              accessibilityLabel="Email address"
              testID="landing-signup-email"
              style={themeStyle('landingSignupInput', {}, (theme ?? _styleTheme))}
            />
            <TextInput
              value={signupWebsite}
              onChangeText={setSignupWebsite}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              {...({ tabIndex: -1, 'aria-hidden': true } as any)}
              testID="landing-signup-website"
              style={themeStyle('landingHoneypot', {}, (theme ?? _styleTheme))}
            />
            <TouchableOpacity
              onPress={() => { void submitSignup(); }}
              disabled={signup.status === 'sending'}
              accessibilityRole="button"
              testID="landing-signup-submit"
              style={themeStyle('landingSignupButton', {}, (theme ?? _styleTheme))}
            >
              <Text style={themeStyle('landingSignupButtonText', {}, (theme ?? _styleTheme))}>
                {signup.status === 'sending' ? 'Signing up…' : 'Sign me up'}
              </Text>
            </TouchableOpacity>
          </View>
          {signup.message ? (
            <Text testID="landing-signup-message" style={themeStyle('landingSignupMessage', { isError: signup.status === 'error' }, (theme ?? _styleTheme))}>
              {signup.message}
            </Text>
          ) : null}
          <Text style={themeStyle('landingNote', {}, (theme ?? _styleTheme))}>
            {`${SIGNUP_CONSENT_TEXT} See our `}
            <PublicLink href={PUBLIC_PRIVACY_URL} onPress={() => openLegal('privacy.html')} style={themeStyle('components_LandingPage_34', {  }, (theme ?? _styleTheme))}>
              Privacy Policy
            </PublicLink>.
          </Text>
        </View>
      </View>

      {/* 7. TRANSPARENCY SECTION - Explicitly links app features to Google Scopes. Kept on the
          homepage for Google verification, but below the marketing content. */}
      <View
        style={themeStyle('components_LandingPage_21', { spacing: spacing, colors: colors }, (theme ?? _styleTheme))}
        testID="landing-data-use"
      >
        <SemanticHeading
          level={2}
          style={themeStyle('components_LandingPage_22', { typography: typography, colors: colors, spacing: spacing }, (theme ?? _styleTheme))}
        >
          Google User Data Disclosure
        </SemanticHeading>
        <Text style={themeStyle('components_LandingPage_23', { typography: typography, colors: colors }, (theme ?? _styleTheme))}>
          WanderBunnies requests specific permissions from your Google Account to provide its core functionality.
          We adhere to the{' '}
          <PublicLink
            href="https://developers.google.com/terms/api-services-user-data-policy"
            onPress={() => Linking.openURL('https://developers.google.com/terms/api-services-user-data-policy')}
            style={themeStyle('components_LandingPage_24', {  }, (theme ?? _styleTheme))}
          >
            Google API Services User Data Policy
          </PublicLink>, including Limited Use requirements.
        </Text>

        <View style={themeStyle('components_LandingPage_25', {  }, (theme ?? _styleTheme))}>
          <View style={themeStyle('components_LandingPage_26', { colors: colors }, (theme ?? _styleTheme))}>
            <Text style={themeStyle('components_LandingPage_27', { typography: typography, colors: colors }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('components_LandingPage_28', { colors: colors }, (theme ?? _styleTheme))}>Google Identity:</Text> We use your Google profile (name and email) to uniquely identify you within your travel groups and to provide a secure, password-less sign-in experience.
            </Text>
          </View>

          <View style={themeStyle('components_LandingPage_29', { colors: colors }, (theme ?? _styleTheme))}>
            <Text style={themeStyle('components_LandingPage_30', { typography: typography, colors: colors }, (theme ?? _styleTheme))}>
              <Text style={themeStyle('components_LandingPage_31', { colors: colors }, (theme ?? _styleTheme))}>Data Privacy:</Text> Your Google data is used exclusively for the features you authorize. We do not sell your data, use it for advertising, or allow any third-party access except as required to provide the service.
            </Text>
          </View>
        </View>

        <View style={themeStyle('components_LandingPage_32', { spacing: spacing, colors: colors }, (theme ?? _styleTheme))}>
          <Text style={themeStyle('components_LandingPage_33', { typography: typography, colors: colors }, (theme ?? _styleTheme))}>
            Full details are available in our{' '}
            <PublicLink
              href={PUBLIC_PRIVACY_URL}
              onPress={() => openLegal('privacy.html')}
              style={themeStyle('components_LandingPage_34', {  }, (theme ?? _styleTheme))}
            >
              Privacy Policy
            </PublicLink>.
          </Text>
        </View>
      </View>

      <View style={themeStyle('components_LandingPage_44', { spacing: spacing, colors: colors }, (theme ?? _styleTheme))}>
        <View style={themeStyle('components_LandingPage_45', {  }, (theme ?? _styleTheme))}>
          <PublicLink
            href={PUBLIC_PRIVACY_URL}
            onPress={() => openLegal('privacy.html')}
            testID="landing-privacy-link"
            style={themeStyle('components_LandingPage_46', { typography: typography, colors: colors }, (theme ?? _styleTheme))}
          >
            Privacy Policy
          </PublicLink>
          <Text style={themeStyle('components_LandingPage_47', { typography: typography, colors: colors }, (theme ?? _styleTheme))}>·</Text>
          <PublicLink
            href={PUBLIC_TERMS_URL}
            onPress={() => openLegal('terms.html')}
            testID="landing-terms-link"
            style={themeStyle('components_LandingPage_48', { typography: typography, colors: colors }, (theme ?? _styleTheme))}
          >
            Terms of Service
          </PublicLink>
          <Text style={themeStyle('components_LandingPage_49', { typography: typography, colors: colors }, (theme ?? _styleTheme))}>·</Text>
          <PublicLink
            href={PUBLIC_COOKIES_URL}
            onPress={() => openLegal('cookies.html')}
            style={themeStyle('components_LandingPage_50', { typography: typography, colors: colors }, (theme ?? _styleTheme))}
          >
            Cookie Policy
          </PublicLink>
          <Text style={themeStyle('components_LandingPage_51', { typography: typography, colors: colors }, (theme ?? _styleTheme))}>·</Text>
          <PublicLink
            href={PUBLIC_PRIVACY_CHOICES_URL}
            onPress={() => openLegal('privacy-choices.html')}
            testID="landing-privacy-choices-link"
            style={themeStyle('components_LandingPage_52', { typography: typography, colors: colors }, (theme ?? _styleTheme))}
          >
            Your Privacy Choices
          </PublicLink>
        </View>

        {/* 8. CONTROLLER IDENTIFICATION - Aligns with Privacy Policy data controller */}
        <Text style={themeStyle('components_LandingPage_53', { typography: typography, colors: colors, spacing: spacing }, (theme ?? _styleTheme))}>
          &copy; 2026 WanderBunnies · Owned and operated by Tristan Duerk, all rights reserved
        </Text>
      </View>
    </ScrollView>
  );
};

export default LandingPage;
