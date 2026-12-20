import nodemailer from 'nodemailer';
import { getBackendUrl, getEnvValue } from './env';
import { logError, logInfo } from './logger';
import {
  sendShareEmailViaSmtpApi,
  sendBillingTrialReminderEmailViaSmtpApi,
  sendTripInviteEmailViaSmtpApi,
  sendVerificationEmailViaSmtpApi,
  sendNotificationEmailViaSmtpApi,
} from './apis/smtpCallers';
import { isCanaryRecipientEmail } from './middleware/canarySafeMode';

const isMailEnabled = (): boolean => {
  const raw = String(process.env.MAIL_ENABLED ?? '').trim().toLowerCase();
  if (!raw) return true;
  return !['0', 'false', 'no', 'off'].includes(raw);
};

const buildTransporter = () => {
  const SMTP_HOST = getEnvValue('SMTP_HOST');
  const SMTP_PORT = getEnvValue('SMTP_PORT');
  const SMTP_USER = getEnvValue('SMTP_USER');
  const SMTP_PASS = getEnvValue('SMTP_PASS');
  const SMTP_FROM = getEnvValue('SMTP_FROM');

  if (!isMailEnabled() || !SMTP_HOST || !SMTP_PORT || !SMTP_FROM || !SMTP_USER || !SMTP_PASS) {
    return { transporter: null, from: SMTP_FROM ?? undefined };
  }

  return {
    transporter: nodemailer.createTransport({
      host: SMTP_HOST,
      port: Number(SMTP_PORT),
      secure: Number(SMTP_PORT) === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    }),
    from: SMTP_FROM,
  };
};

export const isEmailConfigured = (): boolean => {
  if (process.env.NODE_ENV === 'test') return false;
  if (!isMailEnabled()) return false;
  return Boolean(buildTransporter().transporter);
};

export const sendShareEmail = async (to: string, subject: string, body: string): Promise<void> => {
  if (await isCanaryRecipientEmail(to, 'sendShareEmail')) return;
  const { transporter, from } = buildTransporter();
  if (!transporter) {
    throw new Error('Email is not configured; set SMTP_HOST, SMTP_PORT, and SMTP_FROM');
  }

  await sendShareEmailViaSmtpApi(transporter, {
    from,
    to,
    subject,
    text: body,
  });
};

const isRateLimitError = (err: any): boolean => {
  const message = String(err?.message ?? '');
  const response = String(err?.response ?? '');
  const code = String(err?.code ?? '');
  const responseCode = Number(err?.responseCode ?? 0);
  return (
    responseCode === 421 ||
    code === 'ETIMEDOUT' ||
    /421\b/.test(message) ||
    /daily request limit exceeded/i.test(message) ||
    /daily request limit exceeded/i.test(response)
  );
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const sendShareEmailBestEffort = async (
  to: string,
  subject: string,
  body: string,
  options: { maxAttempts?: number; baseDelayMs?: number } = {}
): Promise<{ sent: boolean; attempts: number }> => {
  return sendWithRetry(() => sendShareEmail(to, subject, body), to, options);
};

const sendWithRetry = async (
  sender: () => Promise<void>,
  to: string,
  options: { maxAttempts?: number; baseDelayMs?: number } = {}
): Promise<{ sent: boolean; attempts: number }> => {
  if (!isEmailConfigured()) {
    return { sent: false, attempts: 0 };
  }
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 750;
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      await sender();
      if (attempt > 1) {
        logInfo(`[mailer] succeeded after ${attempt} attempts for ${to}`);
      }
      return { sent: true, attempts: attempt };
    } catch (err) {
      if (!isRateLimitError(err) || attempt >= maxAttempts) {
        logError(`[mailer] failed to send email to ${to}`, err);
        return { sent: false, attempts: attempt };
      }
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await sleep(delay);
    }
  }
  return { sent: false, attempts: maxAttempts };
};

export const sendVerificationEmail = async (to: string, token: string): Promise<void> => {
  if (await isCanaryRecipientEmail(to, 'sendVerificationEmail')) return;
  const { transporter, from } = buildTransporter();
  if (!transporter) {
    throw new Error('Email is not configured; set SMTP_HOST, SMTP_PORT, and SMTP_FROM');
  }
  const rawWebUrl = String(getBackendUrl('https://wander-bunnies.com') ?? 'https://wander-bunnies.com').trim();
  const webUrl = rawWebUrl.endsWith('/') ? rawWebUrl.slice(0, -1) : rawWebUrl;
  const link = `${webUrl}/confirm?token=${encodeURIComponent(token)}`;
  const subject = 'Confirm your Shared Trip Planner account';
  const body = [
    `Hi,`,
    ``,
    `Please confirm your email address to activate your Shared Trip Planner account.`,
    `This link expires in 24 hours.`,
    ``,
    link,
    ``,
    `If you did not create this account, do not open the link. Opening it would activate an account someone else made with your address.`,
  ].join('\n');
  await sendVerificationEmailViaSmtpApi(transporter, {
    from,
    to,
    subject,
    text: body,
  });
};

export const sendVerificationEmailBestEffort = async (
  to: string,
  token: string,
  options: { path?: string; subject?: string; intro?: string } = {}
): Promise<{ sent: boolean; attempts: number }> => {
  if (!options.path && !options.subject && !options.intro) {
    return sendWithRetry(() => sendVerificationEmail(to, token), to);
  }
  const sender = async () => {
    if (await isCanaryRecipientEmail(to, 'sendVerificationEmailBestEffort')) return;
    const { transporter, from } = buildTransporter();
    if (!transporter) {
      throw new Error('Email is not configured; set SMTP_HOST, SMTP_PORT, and SMTP_FROM');
    }
    const rawWebUrl = String(getBackendUrl('https://wander-bunnies.com') ?? 'https://wander-bunnies.com').trim();
    const webUrl = rawWebUrl.endsWith('/') ? rawWebUrl.slice(0, -1) : rawWebUrl;
    const path = options.path ?? '/confirm';
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const link = `${webUrl}${normalizedPath}?token=${encodeURIComponent(token)}`;
    const subject = options.subject ?? 'Confirm your Shared Trip Planner account';
    const intro = options.intro ?? 'Please confirm your email address.';
    const body = ['Hi,', '', intro, 'This link expires in 24 hours.', '', link, '', 'If you did not request this, do not open the link. Opening it would let someone else use this address on their account.'].join('\n');
    await sendVerificationEmailViaSmtpApi(transporter, {
      from,
      to,
      subject,
      text: body,
    });
  };
  return sendWithRetry(sender, to);
};


export const sendTripInviteEmail = async (to: string, tripName: string, inviterEmail?: string | null): Promise<void> => {
  if (await isCanaryRecipientEmail(to, 'sendTripInviteEmail')) return;
  const { transporter, from } = buildTransporter();
  if (!transporter) {
    throw new Error('Email is not configured; set SMTP_HOST, SMTP_PORT, and SMTP_FROM');
  }
  const rawWebUrl = String(getBackendUrl('https://wander-bunnies.com') ?? 'https://wander-bunnies.com').trim();
  const link = rawWebUrl.endsWith('/') ? rawWebUrl.slice(0, -1) : rawWebUrl;
  const subject = inviterEmail
    ? `${inviterEmail} added you to a trip: ${tripName}`
    : `You've been added to a trip: ${tripName}`;
  const body = [
    `Hi,`,
    ``,
    inviterEmail ? `${inviterEmail} added you to the trip "${tripName}".` : `You've been added to the trip "${tripName}".`,
    `Log in to Shared Trip Planner to accept or decline the invite.`,
    ``,
    link,
  ].join('\n');
  await sendTripInviteEmailViaSmtpApi(transporter, {
    from,
    to,
    subject,
    text: body,
  });
};

export const sendTripInviteEmailBestEffort = async (
  to: string,
  tripName: string,
  inviterEmail?: string | null
): Promise<{ sent: boolean; attempts: number }> => {
  return sendWithRetry(() => sendTripInviteEmail(to, tripName, inviterEmail), to);
};

export const sendBillingTrialEndingEmail = async (
  to: string,
  trialEnd: Date,
): Promise<void> => {
  if (await isCanaryRecipientEmail(to, 'sendBillingTrialEndingEmail')) return;
  const { transporter, from } = buildTransporter();
  if (!transporter) {
    throw new Error('Email is not configured; set SMTP_HOST, SMTP_PORT, and SMTP_FROM');
  }
  const rawWebUrl = String(getBackendUrl('https://wander-bunnies.com') ?? 'https://wander-bunnies.com').trim();
  const webUrl = rawWebUrl.endsWith('/') ? rawWebUrl.slice(0, -1) : rawWebUrl;
  const trialEndLabel = trialEnd.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const subject = 'Your WanderBunnies Premium trial ends soon';
  const body = [
    'Hi,',
    '',
    `Your WanderBunnies Premium trial ends on ${trialEndLabel}.`,
    'After the trial ends, your saved payment method will be charged unless you cancel before then.',
    '',
    'You can review or cancel your subscription from Account > Premium in WanderBunnies.',
    '',
    webUrl,
  ].join('\n');
  await sendBillingTrialReminderEmailViaSmtpApi(transporter, {
    from,
    to,
    subject,
    text: body,
  });
};

export const sendBillingTrialEndingEmailBestEffort = async (
  to: string,
  trialEnd: Date,
): Promise<{ sent: boolean; attempts: number }> => {
  return sendWithRetry(() => sendBillingTrialEndingEmail(to, trialEnd), to);
};

const CONNECTED_EMAIL_TIMEOUT_MS = 5000;

/** The link carries its token in the fragment, which browsers never send to a server, so it stays out of access logs. */
export const sendPasswordResetEmailBestEffort = async (to: string, token: string): Promise<void> => {
  const webUrl = String(getBackendUrl('https://wander-bunnies.com') ?? 'https://wander-bunnies.com').trim().replace(/\/$/, '');
  const body = [
    'Someone asked to reset the password of your WanderBunnies account.',
    'To choose a new password, open this link within one hour:',
    '',
    `${webUrl}/reset-password#token=${encodeURIComponent(token)}`,
    '',
    'If this was not you, ignore this email. Your password stays the same.',
  ].join('\n');
  await sendWithRetry(() => sendNotificationEmail(to, 'Reset your WanderBunnies password', body), to);
};

/** A security notice: notification preferences do not apply. */
export const sendPasswordChangedEmailBestEffort = async (to: string): Promise<void> => {
  const body = [
    'The password of your WanderBunnies account was just changed using a link sent to this address.',
    'Other devices were signed out and AI assistants were disconnected.',
    '',
    'If this was not you, someone can read your email. Secure your email account first, then use "Forgot password?" on the WanderBunnies sign-in page.',
  ].join('\n');
  await sendWithRetry(() => sendNotificationEmail(to, 'Your WanderBunnies password was changed', body), to, { maxAttempts: 1 });
};

/**
 * Tells the account owner that an assistant was connected, so they notice one they did not connect. A security notice:
 * notification preferences do not apply. Never throws, and waits at most a few seconds for the mail server.
 */
export const sendAssistantConnectedEmailBestEffort = async (
  to: string,
  assistant: { name: string | null; verified: boolean; host: string | null }
): Promise<void> => {
  // The name of an unverified app is its own claim: one short line of plain text, never a link.
  const name = (assistant.name ?? '').replace(/[^\p{L}\p{N} '&()-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'An assistant';
  const body = [
    `An AI assistant was just connected to your WanderBunnies account: ${name}${assistant.verified ? '' : ' (unverified: the app chose this name)'}.`,
    ...(assistant.host ? [`It signed in from: ${assistant.host}`] : []),
    '',
    'If this was you, there is nothing to do.',
    'If not, open WanderBunnies, go to Account > Preferences > Connected apps and agents and disconnect it. Then change your password.',
  ].join('\n');
  const send = sendWithRetry(() => sendNotificationEmail(to, 'An AI assistant was connected to your account', body), to, { maxAttempts: 1 });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([send, new Promise((resolve) => { timer = setTimeout(resolve, CONNECTED_EMAIL_TIMEOUT_MS); })]);
  clearTimeout(timer);
};

// Generic notification email — reused for every notification category's `email` channel, both
// when a category's preference explicitly requests email and as the delivery worker's fallback
// for a user with no registered push device (notificationOutboxWorker.ts's deliverPush). Throws
// on failure rather than swallowing it, unlike the *BestEffort helpers above: the outbox worker's
// own retry-with-backoff loop (five attempts, exponential) is what should decide whether to give
// up, not this function silently reporting "not sent" as if that were a normal outcome.
export const sendNotificationEmail = async (
  to: string,
  title: string,
  body: string,
  deepLink?: string | null
): Promise<void> => {
  if (await isCanaryRecipientEmail(to, 'sendNotificationEmail')) return;
  const { transporter, from } = buildTransporter();
  if (!transporter) {
    throw new Error('Email is not configured; set SMTP_HOST, SMTP_PORT, and SMTP_FROM');
  }
  const rawWebUrl = String(getBackendUrl('https://wander-bunnies.com') ?? 'https://wander-bunnies.com').trim();
  const webUrl = rawWebUrl.endsWith('/') ? rawWebUrl.slice(0, -1) : rawWebUrl;
  const link = deepLink ? `${webUrl}${deepLink.startsWith('/') ? deepLink : `/${deepLink}`}` : webUrl;
  const text = [body, '', link].join('\n');
  await sendNotificationEmailViaSmtpApi(transporter, {
    from,
    to,
    subject: title,
    text,
  });
};
