import { Pool } from "pg";
const globalForPg = globalThis as typeof globalThis & { roadIntelPool?: Pool };
function createPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not configured");
  return new Pool({
    connectionString,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ...(process.env.DATABASE_SSL === "true" ? { ssl: { rejectUnauthorized: true } } : {})
  });
}
export function getPool() {
  if (!globalForPg.roadIntelPool) globalForPg.roadIntelPool = createPool();
  return globalForPg.roadIntelPool;
}
