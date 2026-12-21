import { Router } from 'express';
import bodyParser from 'body-parser';
import { authenticate } from '../auth';
import { z } from 'zod';
import { logError } from '../logger';
import {
  createTrait,
  deleteTrait,
  listTraits,
  updateTrait,
  getUserDemographics,
  saveUserDemographics,
} from '../db';

// Traits API: profile traits and selections for the authenticated user.
const router = Router();
router.use(bodyParser.json());
router.use(authenticate);
const traitFields = z.object({
  name: z.string().trim().min(1).max(200),
  level: z.number().int().min(1).max(5).nullable().optional(),
  notes: z.string().max(10_000).nullable().optional(),
}).strict();
const patchFields = traitFields.partial().extend({ level: z.number().int().min(1).max(5).optional() }).refine(data => Object.keys(data).length > 0);
const validId = (id: string) => z.string().uuid().safeParse(id).success;
const traitFailure = (error: unknown, action: string): { status: number; error: string } => {
  if (error instanceof Error && (error.message === 'Trait not found' || error.message === 'Not authorized')) return { status: 404, error: 'Trait not found' };
  if (error instanceof Error && error.message === 'Trait already exists for this user') return { status: 400, error: error.message };
  // Database errors may embed SQL parameters or private notes. Keep both the
  // response and the operational log free of that untrusted detail.
  logError(`[traits] ${action} failed`);
  return { status: 500, error: `Unable to ${action} trait` };
};

router.get('/', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const traits = await listTraits(userId);
  res.json(traits);
});

router.post('/', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const parsed = traitFields.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a name, a level from 1 to 5, and text notes up to 10000 characters.' });
    return;
  }
  try {
    const { name, level, notes } = parsed.data;
    const trait = await createTrait(userId, name, level ?? undefined, notes ?? undefined);
    res.status(201).json(trait);
  } catch (err) {
    const failure = traitFailure(err, 'create');
    res.status(failure.status).json({ error: failure.error });
  }
});

router.patch('/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const parsed = patchFields.safeParse(req.body);
  if (!validId(req.params.id) || !parsed.success) {
    res.status(400).json({ error: 'Invalid trait update.' });
    return;
  }
  try {
    const { name, level, notes } = parsed.data;
    const updated = await updateTrait(userId, req.params.id, {
      ...(name !== undefined ? { name } : {}),
      ...(level != null ? { level } : {}),
      ...(notes !== undefined ? { notes } : {}),
    });
    res.json(updated);
  } catch (err) {
    const failure = traitFailure(err, 'update');
    res.status(failure.status).json({ error: failure.error });
  }
});

router.delete('/:id', async (req, res) => {
  const userId = (req as any).user.userId as string;
  if (!validId(req.params.id)) { res.status(400).json({ error: 'Invalid trait ID.' }); return; }
  try {
    await deleteTrait(userId, req.params.id);
    res.status(204).send();
  } catch (err) {
    const failure = traitFailure(err, 'delete');
    res.status(failure.status).json({ error: failure.error });
  }
});

router.get('/profile/demographics', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const data = await getUserDemographics(userId);
  res.json(data);
});

router.post('/profile/demographics', async (req, res) => {
  const userId = (req as any).user.userId as string;
  const { age, gender } = req.body ?? {};
  const parsedAge = age != null ? Number(age) : null;
  const safeAge = parsedAge !== null && Number.isFinite(parsedAge) && parsedAge > 0 ? parsedAge : null;
  const safeGender =
    gender === 'female' || gender === 'male' || gender === 'nonbinary' || gender === 'prefer-not'
      ? gender
      : null;
  await saveUserDemographics(userId, { age: safeAge, gender: safeGender });
  res.status(204).send();
});

export default router;
