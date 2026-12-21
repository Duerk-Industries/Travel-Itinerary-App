# Auth Phase 2: Identifier Login + Account Email Management

Phase 2 builds on Phase 1 by enabling username login and user-managed multi-email behavior behind feature flags.

## Feature flags

Configured in `server/config/auth-flags.yaml`:

- `usernameLoginEnabled`
- `multiEmailEnabled`

Both default to `false` in the checked-in config.

## Login payload

`POST /api/web-auth/login` now accepts:

- `identifier`: email or username
- `password`

Backward compatibility:

- `email` is still accepted as an alias for `identifier`.

If `usernameLoginEnabled` is `false`, non-email identifiers are rejected.

## Secondary email verification flow

Added callback endpoint:

- `GET /api/web-auth/confirm-email?token=...`

Used for verifying added secondary emails.

## Account email management endpoints

All below require auth and only operate when `multiEmailEnabled` is `true`.

- `GET /api/account/emails`
  - returns linked emails with `isPrimary` and `isVerified`
- `POST /api/account/emails`
  - body: `{ "email": "..." }`
  - adds a secondary email and sends verification email
- `POST /api/account/emails/:email/resend-verification`
  - issues a new verification link
- `PATCH /api/account/emails/primary`
  - body: `{ "email": "..." }`
  - requires linked+verified email
- `DELETE /api/account/emails/:email`
  - only non-primary
  - blocked if it would violate "at least one verified email remains"

## Who owns an address

Anyone can type any address, so only a confirmed one counts (`server/src/utils/emailOwnership.ts`, both adapters).

| State | Meaning | Effect |
| --- | --- | --- |
| Confirmed | The account proved it reads mail there | Links to Google/Apple sign-in, receives invites, cannot be taken by another account |
| Unconfirmed account | Registered (or made as a family profile) for this address, never confirmed | Google/Apple sign-in or a password reset takes the account over; the earlier password, sessions, pending links and declared age stop counting |
| Unconfirmed extra | Another account lists it without proof | Ignored, and removed from that account when someone else registers, adds, or signs in with the address |

- An expired confirmation link deletes only a registration that was never confirmed.
- Registering never sets a password on an existing account. "Forgot password" does, through the mailbox.
- A family profile can be edited by the person who made it only until its own person signs in.

## Passwords and sessions

- `POST /api/web-auth/password-reset/request` (`{ identifier }`) emails a link to the account's main address and answers
  the same for unknown accounts. `POST /api/web-auth/password-reset/confirm` (`{ token, newPassword, newPasswordConfirm }`)
  sets the password once, within an hour, ends all sessions and disconnects assistants.
- New passwords need 8 to 200 characters. Signing in still accepts older six-character passwords.
- `POST /api/account/sessions/revoke` signs out every other device and returns a new session for this one.
- Google and Apple sign-in carry a `challenge` (SHA-256 of a secret the app keeps); `POST /api/auth/exchange` needs the
  matching `verifier`. App versions that send neither still work.

## Data model additions

Postgres adds:

- `user_email_verifications`
  - per-email verification token lifecycle for secondary emails

- `password_resets`
  - the latest reset link per account, hashed (Firestore: document per user id)

## App changes

- Login form field text updated to `Email or Username`.
- Login sends `identifier` to backend.
- Account section now includes linked email management UI:
  - add secondary email
  - resend verification
  - make verified email primary
  - delete non-primary email
- If `/api/account/emails` returns `404`, the email manager UI remains hidden (for disabled phase flag or non-supporting backend).
