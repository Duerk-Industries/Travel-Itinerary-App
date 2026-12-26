import { createHash } from 'crypto';

export type SummaryOutcome = 'converted' | 'duplicate' | 'alreadyConverted' | 'empty' | 'missingAuthor';
export type SummaryMigrationCounts = Record<SummaryOutcome, number> & {
  /** Copied itinerary text the day editor hides, and the edited or uncertain text it leaves in place. */
  hiddenFragments: number; keptFragments: number;
};
export const summaryCounts = (): SummaryMigrationCounts => ({
  converted: 0, duplicate: 0, alreadyConverted: 0, empty: 0, missingAuthor: 0, hiddenFragments: 0, keptFragments: 0,
});

/** Sorts before every other entry's key, whichever collation the database uses. */
export const SUMMARY_SORT_KEY = '0';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const storyPlainText = (html: string): string => html.replace(/<[^>]*>/g, ' ')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (!code.startsWith('#')) return ENTITIES[code.toLowerCase()] ?? entity;
    const hex = code[1].toLowerCase() === 'x';
    const value = Number.parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
    return value <= 0x10FFFF ? String.fromCodePoint(value) : entity;
  }).replace(/\s+/g, ' ').trim();

export const summaryHtml = (text: string): string => '<p>' + text.replace(/[&<>]/g, char =>
  char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;').replace(/\r?\n/g, '<br>') + '</p>';

export const summaryStoryId = (dayId: string, body: string): string => {
  const hex = createHash('sha256').update(`blog-summary:${dayId}:${body}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

/** Pass only entries this reader may see: the excerpt is built from whatever is given. */
export const dayExcerpt = (entries: readonly { kindKey?: string; body?: string | null; sourceType?: string | null }[], headline?: string | null): string | null => {
  const text = entries.filter(entry => entry.kindKey === 'core.text' && entry.sourceType !== 'place_rating')
    .map(entry => storyPlainText(entry.body ?? '')).find(Boolean) || headline?.trim() || '';
  if (!text) return null;
  const chars = [...text];
  if (chars.length <= 160) return text;
  const prefix = chars.slice(0, 160).join('');
  // One unbroken 160-character word has no boundary to cut at.
  return (chars[160] === ' ' || !prefix.includes(' ') ? prefix : prefix.slice(0, prefix.lastIndexOf(' '))).trim();
};
