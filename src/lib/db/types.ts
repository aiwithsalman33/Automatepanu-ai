import type { PostgrestClient } from '@supabase/postgrest-js';

/**
 * The query surface server code may use: PostgREST tables, RPCs and
 * schema switching on the private PostgREST (src/lib/db/postgrest.ts).
 * Auth lives in Better Auth; there is no storage or realtime here.
 */
export type DbClient = Pick<PostgrestClient, 'from' | 'rpc' | 'schema'>;

/**
 * For helpers shared by server code and the browser (dashboard queries,
 * audience counts, tag writes, delivery leases…): satisfied by both the
 * server's DbClient and the browser data client (src/lib/data/client.ts).
 * The browser side is validated by /api/data, so these helpers may only
 * use the builder subset it supports (see src/lib/data/registry.ts).
 */
export interface SharedDb {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  from(table: string): any;
  rpc(fn: string, args?: Record<string, unknown>): any;
  /* eslint-enable @typescript-eslint/no-explicit-any */
}
