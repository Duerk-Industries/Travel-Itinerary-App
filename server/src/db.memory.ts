import { DataType, newDb } from 'pg-mem';
import * as postgresAdapter from './db.postgres';

const formatDate = (value: any, format?: string) => {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString().slice(0, typeof format === 'string' && /HH/i.test(format) ? 19 : 10);
};

// Build an in-memory adapter that reuses the postgres implementation against a pg-mem Pool.
export const createMemoryAdapter = () => {
  // When Jest mocks 'pg' we can reuse that Pool so tests share the same db instance.
  let poolFactory = require('pg').Pool as typeof import('pg').Pool;
  const isJestMock = Boolean((poolFactory as any)?._isMockFunction);

  if (!isJestMock) {
    const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true });
    const pgMem = db.adapters.createPg();
    db.public.registerFunction({ name: 'to_char', args: [DataType.date, DataType.text], returns: DataType.text, implementation: formatDate });
    db.public.registerFunction({
      name: 'to_char',
      args: [DataType.timestamp, DataType.text],
      returns: DataType.text,
      implementation: formatDate,
    });
    db.public.registerFunction({
      name: 'nullif',
      args: [DataType.text, DataType.text],
      returns: DataType.text,
      implementation: (value: string | null, compare: string | null) => {
        if (value == null) return null;
        return value === compare ? null : value;
      },
    });
    db.public.registerFunction({
      name: 'replace',
      args: [DataType.text, DataType.text, DataType.text],
      returns: DataType.text,
      implementation: (value: string | null, find: string | null, replaceWith: string | null) => {
        if (value == null || find == null || replaceWith == null) return value;
        return value.split(find).join(replaceWith);
      },
    });
    poolFactory = pgMem.Pool;
  }

  postgresAdapter.setPoolFactory(poolFactory);

  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'pg-mem://localhost/test';
  }
  process.env.USE_IN_MEMORY_DB = process.env.USE_IN_MEMORY_DB ?? '1';

  return {
    ...postgresAdapter,
    initDb: async () => {
      await postgresAdapter.initDb();
    },
    refreshAirportsDaily: async () => {
      return;
    },
  };
};
