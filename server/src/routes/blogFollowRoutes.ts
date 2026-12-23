// Step 3 of docs/social-feed-and-stories-plan.md: public profiles and blog follows. Behind the
// fail-closed flag blog_following.
//
//   GET    /api/people/:handle                  public profile (signed in or not)
//   GET    /api/account/blog-follows            people I follow
//   POST   /api/account/blog-follows            follow { handle }
//   PATCH  /api/account/blog-follows/:handle    { postAlerts } tell me about their new posts
//   DELETE /api/account/blog-follows/:handle    unfollow
//   GET    /api/account/blog-followers          people who follow me
//   DELETE /api/account/blog-followers/:handle  remove a follower
import { Router } from 'express';
import { authenticate, verifyCurrentToken } from '../auth';
import { logError } from '../logger';
import { HttpRateLimitExceededError, reserveHttpRateLimitOrThrow } from '../services/httpRateLimitService';
import {
  BlogFollowError,
  followPerson,
  getPublicProfile,
  listMyBlogFollowers,
  listPeopleIFollow,
  removeBlogFollower,
  setPostAlerts,
  unfollowPerson,
} from '../services/blogFollowService';

const userIdOf = (req: any): string => String(req.user?.userId ?? '');
const clientIp = (req: any): string => String(req.ip || req.socket?.remoteAddress || 'unknown');

const followErrorResponse = (res: any, err: any, context: string): void => {
  if (err instanceof BlogFollowError) {
    res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    return;
  }
  if (err instanceof HttpRateLimitExceededError) {
    res.setHeader('Retry-After', String(err.retryAfterSeconds));
    res.status(429).json({ error: 'Please wait a while before trying that again.' });
    return;
  }
  logError(`[blog-follow] ${context} failed`, err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
};

/** The signed-in person, if the request carries a valid session; never rejects the request. */
export const optionalViewerId = async (req: any): Promise<string | null> => {
  const header = String(req.headers?.authorization ?? '');
  if (!header.startsWith('Bearer ')) return null;
  try {
    return String((await verifyCurrentToken(header.slice(7))).userId);
  } catch {
    return null;
  }
};

export const peopleRouter = Router();

peopleRouter.get('/:handle', async (req, res) => {
  // The response depends on who is asking (Follow state, blocks), so it is never shared-cached.
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    await reserveHttpRateLimitOrThrow({ name: 'people_profile', identity: `ip:${clientIp(req)}`, limit: 60, windowMs: 60_000 });
    res.json(await getPublicProfile(String(req.params.handle), await optionalViewerId(req)));
  } catch (err) {
    followErrorResponse(res, err, 'profile');
  }
});

export const accountBlogFollowRouter = Router();
accountBlogFollowRouter.use(['/blog-follows', '/blog-followers'], authenticate);

accountBlogFollowRouter.get('/blog-follows', async (req, res) => {
  try {
    res.json({ following: await listPeopleIFollow(userIdOf(req)) });
  } catch (err) {
    followErrorResponse(res, err, 'list following');
  }
});

accountBlogFollowRouter.post('/blog-follows', async (req, res) => {
  const handle = typeof req.body?.handle === 'string' ? req.body.handle : '';
  if (!handle) {
    res.status(400).json({ error: 'handle is required' });
    return;
  }
  try {
    res.status(201).json(await followPerson(userIdOf(req), handle));
  } catch (err) {
    followErrorResponse(res, err, 'follow');
  }
});

accountBlogFollowRouter.patch('/blog-follows/:handle', async (req, res) => {
  if (typeof req.body?.postAlerts !== 'boolean') {
    res.status(400).json({ error: 'postAlerts must be true or false' });
    return;
  }
  try {
    res.json(await setPostAlerts(userIdOf(req), String(req.params.handle), req.body.postAlerts));
  } catch (err) {
    followErrorResponse(res, err, 'post alerts');
  }
});

accountBlogFollowRouter.delete('/blog-follows/:handle', async (req, res) => {
  try {
    await unfollowPerson(userIdOf(req), String(req.params.handle));
    res.status(204).end();
  } catch (err) {
    followErrorResponse(res, err, 'unfollow');
  }
});

accountBlogFollowRouter.get('/blog-followers', async (req, res) => {
  try {
    res.json({ followers: await listMyBlogFollowers(userIdOf(req)) });
  } catch (err) {
    followErrorResponse(res, err, 'list followers');
  }
});

accountBlogFollowRouter.delete('/blog-followers/:handle', async (req, res) => {
  try {
    await removeBlogFollower(userIdOf(req), String(req.params.handle));
    res.status(204).end();
  } catch (err) {
    followErrorResponse(res, err, 'remove follower');
  }
});
