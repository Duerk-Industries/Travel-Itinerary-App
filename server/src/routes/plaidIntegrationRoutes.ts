import { randomUUID } from 'crypto';
import { Router, type Response } from 'express';
import { authenticate } from '../auth';
import { assertCanUseFeature } from '../services/entitlementService';
import { EntitlementError } from '../errors';
import { insertExpense, ensureUserInTrip } from '../db';
import { getDb } from '../db.firebase';
import { logError } from '../logger';
import { FieldValue } from 'firebase-admin/firestore';

const router = Router();

const PLAID_TRANSACTION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// Mirrors NeutralCategory from packages/plaid-transactions/src/lib/categoryMapping.ts —
// keep in sync if that taxonomy changes (same convention as coveredBy.ts's
// client/server mirror; see CLAUDE.md). Duplicated on purpose rather than
// imported: packages/plaid-transactions is a sibling workspace package, and
// server/Dockerfile's build context is the server/ directory alone — it has
// no path back to a sibling package, and this route is the only place server
// code ever touched that package's source, so a real cross-workspace
// dependency (file: reference + widening the Docker build context to the
// repo root) would be a lot of moving parts for one 9-value union type.
type NeutralCategory =
  | 'Food & Drink'
  | 'Travel'
  | 'Shopping'
  | 'Entertainment'
  | 'Health'
  | 'Services'
  | 'Transfer'
  | 'Income'
  | 'Other';

router.use(authenticate);

const handlePlaidRouteError = (res: Response, err: unknown, logContext: string, fallbackMessage: string): void => {
  if (err instanceof EntitlementError) {
    res.status(err.code === 'FEATURE_DISABLED' ? 404 : 402).json({ error: err.message, code: err.code });
    return;
  }
  logError(`[plaid-integration] ${logContext}`, err);
  res.status(500).json({ error: fallbackMessage });
};

const isNonEmptyStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string' && entry.trim().length > 0);

// These would normally be imported from the module if we were deploying them here,
// but they are deployed as separate Firebase Functions.
// For v1, the server can proxy them or the client can call them directly.
// We'll provide proxy endpoints here for convenience.

router.post('/link-token', async (req: any, res) => {
  try {
    await assertCanUseFeature(req.user.userId, 'expense_import_plaid_link', req.user.role);
    // In a real app, this would call the deployed Firebase Function 'plaidCreateLinkToken'
    // For this integrated demo, we'll return a 501 or a mock if not fully deployed.
    res.status(501).json({ error: 'Please call the plaidCreateLinkToken Firebase Function directly from the mobile app.' });
  } catch (err) {
    handlePlaidRouteError(res, err, 'Failed to create link token', 'Failed to initialize bank link');
  }
});

router.post('/exchange-token', async (req: any, res) => {
  try {
    await assertCanUseFeature(req.user.userId, 'expense_import_plaid_link', req.user.role);
    res.status(501).json({ error: 'Please call the plaidExchangePublicToken Firebase Function directly from the mobile app.' });
  } catch (err) {
    handlePlaidRouteError(res, err, 'Failed to exchange token', 'Failed to link bank account');
  }
});

const mapNeutralToExpenseCategory = (neutral: NeutralCategory): string => {
  switch (neutral) {
    case 'Food & Drink': return 'Dinner'; // Default to Dinner for now
    case 'Travel': return 'Rides'; // Default to Rides
    case 'Transfer': return 'Other';
    case 'Income': return 'Other';
    default: return 'Other';
  }
};

/**
 * Lists Plaid transaction candidates for the authenticated user.
 */
router.get('/candidates', async (req: any, res) => {
  try {
    await assertCanUseFeature(req.user.userId, 'expense_import_plaid', req.user.role);

    // Fetch directly from Firestore using the module's schema
    const db = getDb() as any; // Cast to Firestore if using firebase provider
    if (typeof db.collectionGroup !== 'function') {
      return res.status(501).json({ error: 'Expense import requires Firebase DB provider' });
    }

    const transactionsSnap = await db
      .collection('users')
      .doc(String(req.user.userId))
      .collection('plaidTransactions')
      .where('removed', '==', false)
      .where('consumerLink', '==', null)
      .orderBy('date', 'desc')
      .limit(50)
      .get();

    const candidates = transactionsSnap.docs.map((doc: any) => ({
      id: doc.id,
      ...doc.data(),
    }));

    res.json({ candidates });
  } catch (err) {
    handlePlaidRouteError(res, err, 'Failed to list candidates', 'Failed to load transaction candidates');
  }
});

/**
 * Assigns a Plaid transaction to a trip, creating an Expense.
 */
router.post('/assign', async (req: any, res) => {
  try {
    const { transactionId, tripId, category, payerIds, forIds, notes } = req.body ?? {};

    if (
      typeof transactionId !== 'string' ||
      typeof tripId !== 'string' ||
      typeof category !== 'string' ||
      !tripId.trim() ||
      !category.trim() ||
      !isNonEmptyStringArray(payerIds) ||
      !isNonEmptyStringArray(forIds)
    ) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    if (!PLAID_TRANSACTION_ID_RE.test(transactionId)) {
      return res.status(400).json({ error: 'Invalid transactionId' });
    }

    if (notes !== undefined && notes !== null && (typeof notes !== 'string' || notes.length > 2000)) {
      return res.status(400).json({ error: 'Invalid notes' });
    }

    await assertCanUseFeature(req.user.userId, 'expense_import_plaid', req.user.role);
    const membership = await ensureUserInTrip(tripId, req.user.userId);
    if (!membership) {
      return res.status(403).json({ error: 'You must be in the group for this trip' });
    }

    const db = getDb() as any;
    if (typeof db.collection !== 'function' || typeof db.runTransaction !== 'function') {
      return res.status(501).json({ error: 'Expense import requires Firebase DB provider' });
    }

    const transactionRef = db
      .collection('users')
      .doc(String(req.user.userId))
      .collection('plaidTransactions')
      .doc(transactionId);

    const claimId = randomUUID();
    const claimResult = await db.runTransaction(async (tx: any) => {
      const snap = await tx.get(transactionRef);
      if (!snap.exists) return { status: 'not_found' as const };
      const data = snap.data();
      if (data?.removed === true) return { status: 'not_found' as const };
      if (data?.consumerLink) return { status: 'already_assigned' as const };
      tx.update(transactionRef, {
        consumerLink: {
          status: 'pending',
          claimId,
          claimedAt: FieldValue.serverTimestamp(),
        },
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { status: 'claimed' as const, data };
    });

    if (claimResult.status === 'not_found') {
      return res.status(404).json({ error: 'Transaction candidate not found' });
    }
    if (claimResult.status === 'already_assigned') {
      return res.status(409).json({ error: 'Transaction already assigned' });
    }

    const tData = claimResult.data;
    let expense: any;
    try {
      expense = await insertExpense({
        tripId,
        groupId: membership.groupId,
        userId: req.user.userId,
        expenseDate: tData.date,
        category,
        amount: tData.amount,
        currency: tData.isoCurrencyCode,
        vendor: tData.merchantName,
        notes: notes || tData.personalFinanceCategory || null,
        payerIds,
        forIds,
        sourceType: 'plaid_transaction',
        sourceId: transactionId,
      });
    } catch (insertErr) {
      await db.runTransaction(async (tx: any) => {
        const snap = await tx.get(transactionRef);
        if (snap.exists && snap.data()?.consumerLink?.claimId === claimId) {
          tx.update(transactionRef, {
            consumerLink: null,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      }).catch((rollbackErr: unknown) => {
        logError('[plaid-integration] Failed to release transaction claim after expense insert error', rollbackErr);
      });
      throw insertErr;
    }

    await transactionRef.update({
      consumerLink: {
        consumerType: 'WanderBunnies:Expense',
        consumerRecordId: expense.id,
        linkedAt: FieldValue.serverTimestamp(),
      },
      updatedAt: FieldValue.serverTimestamp(),
    });

    res.status(201).json(expense);
  } catch (err) {
    handlePlaidRouteError(res, err, 'Failed to assign transaction', 'Failed to assign transaction');
  }
});

export default router;
