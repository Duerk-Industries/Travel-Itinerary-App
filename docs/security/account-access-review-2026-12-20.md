# Account access review

Reviewed and fixed December 20, 2026, in the working tree. Every problem was reproduced on the Firestore emulator before the fix. This is not a production sign-off: production needs the new server, web app and Firestore rules.

| Priority | Finding | Fix |
| --- | --- | --- |
| High | A stranger who registered someone's address first kept a working password after the owner signed in with Google or Apple. An address a stranger only listed on their account captured the owner's sign-in. | Only a confirmed address links accounts. See [who owns an address](../auth/phase2-identifier-login-multi-email.md#who-owns-an-address). |
| High | On Firestore, an account could switch its main address to one it never confirmed, and whoever added a relative could change that person's address, even on a real account. | The main address must be confirmed. Only family profiles nobody signs in to can be edited. |
| High | Gmail approval was stored on whichever account created the link, whoever approved it. | The signed-in person finishes the connection, and only if they started it. |
| High | A lodging could be moved into, and read from, a stranger's trip by its ID. | Editing needs access to both trips. |
| Medium | An old, expired confirmation link deleted a confirmed account. | Only a registration nobody confirmed is removed. |
| Medium | A finished Google or Apple sign-in link, or a link carrying a session token, could sign a person in to someone else's account. | One-time codes are tied to the app that started the sign-in. The app no longer accepts a session from a link. |
| Medium | People who use only Google or Apple could not sign out other devices. | Account → Profile → Sign out other devices. |
| Medium | No password recovery, and six-character passwords. | "Forgot password?" by email; eight characters for new passwords. |

Regression tests: `server/__tests__/accountOwnership.test.ts`, `googleOAuthRoutes.test.ts`, `ingestion.gmail.test.ts`; app `returnLinks`, `resetPasswordForm`, `authForm`, `AccountProfileManagement`.

## After release

The fixes stop new cases; they do not undo old ones. Check production once for:

1. Google or Apple accounts that were registered with a password before they were linked. Such a password may belong to someone else.
2. Unconfirmed extra addresses (`user_emails` with `isPrimary: false`, `isVerified: false`).
3. Gmail connections whose address differs from the account's own addresses.
4. Accounts where `users.email` and `web_users.email` differ.
