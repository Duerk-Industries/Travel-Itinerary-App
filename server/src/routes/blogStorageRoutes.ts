import { Router } from 'express';
import { authenticate } from '../auth';
import { blogMediaRepository } from '../blog/repository';
import { logError } from '../logger';

const router = Router();
router.use(authenticate);
router.get('/blog-storage', async (req: any, res) => {
  try { res.json(await blogMediaRepository().getStorageSummary(String(req.user.userId))); }
  catch (err) {
    logError('[blog-storage] Failed to load storage summary', err);
    res.status(500).json({ error: 'Failed to load blog storage summary' });
  }
});
router.get('/blog-storage/grace-media', async (req: any, res) => {
  try { res.json({ media: await blogMediaRepository().listGraceMedia(String(req.user.userId)) }); }
  catch (err) {
    logError('[blog-storage] Failed to load grace media', err);
    res.status(500).json({ error: 'Failed to load grace-period media' });
  }
});
export default router;
