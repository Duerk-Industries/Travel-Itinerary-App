// One-time values that arrive in the URL fragment: a password reset link from an email, and Google's answer to a
// Gmail or Google Photos approval. All are read once and taken out of the address bar.

export type GmailApproval = { code: string; state: string };

const fragment = (href: string): { url: URL; params: URLSearchParams } | null => {
  try {
    const url = new URL(href);
    return { url, params: new URLSearchParams(url.hash.replace(/^#/, '')) };
  } catch {
    return null;
  }
};

/** The token of `/reset-password#token=...`, or null. */
export const parseResetToken = (href: string): string | null => {
  const link = fragment(href);
  return link && link.url.pathname.replace(/\/$/, '').endsWith('/reset-password') ? link.params.get('token') || null : null;
};

/** What Google returned after somebody approved Gmail access, or null. */
export const parseGmailApproval = (href: string): GmailApproval | null => {
  const params = fragment(href)?.params;
  const code = params?.get('gmail_import_code');
  const state = params?.get('gmail_import_state');
  return code && state ? { code, state } : null;
};

export type GooglePhotosReturn = { code: string; state: string } | { error: string };
/** Google's answer after somebody was asked to share photos from Google Photos, or null. */
export const parseGooglePhotosReturn = (href: string): GooglePhotosReturn | null => {
  const params = fragment(href)?.params;
  const code = params?.get('google_photos_code'), state = params?.get('google_photos_state'), error = params?.get('google_photos_error');
  return code && state ? { code, state } : error ? { error } : null;
};

/** Whether Gmail access was declined or failed at Google. */
export const isGmailApprovalFailure = (href: string): boolean =>
  Boolean(fragment(href)?.url.searchParams.get('gmail_import_error'));

/** Stores the approved Gmail connection on the signed-in account. The server refuses an approval another account started. */
export const completeGmailConnection = async (
  backendUrl: string,
  token: string,
  approval: GmailApproval
): Promise<{ ok: boolean; message: string }> => {
  const response = await fetch(`${backendUrl}/api/ingestion/gmail/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(approval),
  }).catch(() => null);
  const data = await response?.json().catch(() => ({}));
  return response?.ok
    ? { ok: true, message: data?.emailAddress ? `Gmail connected: ${data.emailAddress}` : 'Gmail connected.' }
    : { ok: false, message: data?.error ?? 'Gmail could not be connected. Please try again.' };
};
