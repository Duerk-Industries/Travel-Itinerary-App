// Proof that WanderBunnies controls its domain, for the ChatGPT and Google app directories. Each console gives a value to
// serve at a fixed address. The values are public by design. Unset means 404, never the web app's page.
import type express from 'express';
import type { RequestHandler } from 'express';
import { getEnvValue } from '../env';

export const OPENAI_CHALLENGE_PATH = '/.well-known/openai-apps-challenge';
export const GOOGLE_CHALLENGE_PATH = '/.well-known/google-connected-apps';

const openAiChallenge: RequestHandler = (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = getEnvValue('OPENAI_APPS_CHALLENGE_TOKEN')?.trim();
  if (!token) { res.status(404).json({ error: 'Not found' }); return; }
  res.type('text/plain').send(token); // exactly the token: no JSON, no newline
};

const googleChallenge: RequestHandler = (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const raw = getEnvValue('GOOGLE_CONNECTED_APPS_VERIFICATION_JSON')?.trim();
  if (!raw) { res.status(404).json({ error: 'Not found' }); return; }
  try {
    res.json(JSON.parse(raw));
  } catch {
    res.status(500).json({ error: 'GOOGLE_CONNECTED_APPS_VERIFICATION_JSON is not valid JSON' });
  }
};

export const mountDirectoryVerification = (app: express.Express): void => {
  app.get(OPENAI_CHALLENGE_PATH, openAiChallenge);
  app.get(GOOGLE_CHALLENGE_PATH, googleChallenge);
};
