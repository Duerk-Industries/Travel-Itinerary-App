import { loadEnv } from '../src/env_loader';
import { getCurrentDbProvider, initDb, migrateBlogSummaries } from '../src/db';
import { logError, logInfo } from '../src/logger';

async function main() {
  loadEnv();
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply' && arg !== '--dry-run') || args.length > 1) {
    throw new Error('Usage: tsx scripts/migrate-blog-summaries.ts [--dry-run | --apply]');
  }
  const dryRun = !args.includes('--apply');
  await initDb();
  const counts = await migrateBlogSummaries(dryRun);
  logInfo(JSON.stringify({ provider: getCurrentDbProvider(), dryRun, ...counts }));
}

void main().then(() => process.exit(0)).catch(error => {
  logError('Blog summary conversion failed', error);
  process.exit(1);
});
