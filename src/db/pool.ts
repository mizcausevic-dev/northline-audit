import pg from "pg";
import { loadEnvFile } from "../env-file.js";
import { databaseUrl } from "../env.js";

loadEnvFile();

const { Pool } = pg;

export const pool = new Pool({ connectionString: databaseUrl() });

export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export type Db = pg.Pool | pg.PoolClient;
