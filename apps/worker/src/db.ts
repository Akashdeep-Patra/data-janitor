import { Pool } from "pg";

export interface HyperdriveBinding {
  connectionString: string;
}

/**
 * Create a short-lived pool per request. Hyperdrive pools connections at the
 * edge in production; Workers sockets must not be reused across requests.
 * DATABASE_URL is a local-dev fallback.
 */
export function createPool(
  hyperdrive: HyperdriveBinding | undefined,
  databaseUrl: string | undefined,
): Pool | null {
  const url = hyperdrive?.connectionString ?? databaseUrl;
  if (!url) return null;
  return new Pool({ connectionString: url, max: 2, idleTimeoutMillis: 1_000 });
}
