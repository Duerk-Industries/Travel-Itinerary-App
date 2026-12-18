import { createHash } from 'crypto';
import { Router } from 'express';
import type { TokenPayload } from '../auth';
import { deleteMarketingSignup, listMarketingSignups, writeAuditLog } from '../db';
import { logError } from '../logger';

/** Admin-only view and export of homepage email signups. Mounted behind authenticate + requireAdmin. */
const router = Router();

// Unsubscribe tokens stay server-side: they would let anyone holding the export unsubscribe people.
const publicFields = (signup: Awaited<ReturnType<typeof listMarketingSignups>>[number]) => ({
  email: signup.email, source: signup.source, createdAt: signup.createdAt, unsubscribedAt: signup.unsubscribedAt,
});

router.get('/signups', async (_req, res) => {
  try {
    const signups = await listMarketingSignups();
    res.json({
      total: signups.length,
      subscribed: signups.filter((signup) => !signup.unsubscribedAt).length,
      signups: signups.map(publicFields),
    });
  } catch (error) {
    logError('[admin] failed to list marketing signups', error);
    res.status(500).json({ error: 'Failed to list email signups' });
  }
});

/** A cell safe to open in a spreadsheet: quoted, and never read as a formula. */
export const csvCell = (value: string | null): string => {
  const text = value ?? '';
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

// Only people still subscribed, ready to import into an email tool.
router.get('/signups.csv', async (_req, res) => {
  try {
    const rows = (await listMarketingSignups()).filter((signup) => !signup.unsubscribedAt);
    const lines = ['email,source,signed_up_at', ...rows.map((row) => [row.email, row.source, row.createdAt].map(csvCell).join(','))];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="wanderbunnies-email-signups.csv"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(`${lines.join('\n')}\n`);
  } catch (error) {
    logError('[admin] failed to export marketing signups', error);
    res.status(500).json({ error: 'Failed to export email signups' });
  }
});

// For a deletion request: removes the address completely. The audit log records a hash of the
// address, not the address, so the deletion is real.
router.delete('/signups', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
  if (!email) return res.status(400).json({ error: 'email is required' });
  if (reason.length < 3) return res.status(400).json({ error: 'reason is required (at least 3 characters)' });
  try {
    const deleted = await deleteMarketingSignup(email);
    if (!deleted) return res.status(404).json({ error: 'That email is not on the list' });
    await writeAuditLog({
      actorUserId: (req.user as TokenPayload).userId,
      action: 'MARKETING_SIGNUP_DELETED',
      beforeState: { emailSha256: createHash('sha256').update(email).digest('hex') },
      afterState: null,
      reason,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
    });
    return res.json({ deleted: true });
  } catch (error) {
    logError('[admin] failed to delete marketing signup', error);
    return res.status(500).json({ error: 'Failed to delete the signup' });
  }
});

export default router;
