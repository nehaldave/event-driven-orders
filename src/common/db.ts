import { Pool, PoolClient } from 'pg';

export function createPool(connectionString: string): Pool {
  return new Pool({ connectionString, max: 10 });
}

/** Runs `work` inside a transaction: commits if it resolves, rolls back if it throws. */
export async function withTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Tables every service that publishes or consumes events needs. */
export const COMMON_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS outbox (
    id           UUID PRIMARY KEY,
    event_type   TEXT        NOT NULL,
    event        JSONB       NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox (created_at) WHERE published_at IS NULL;

  CREATE TABLE IF NOT EXISTS processed_messages (
    message_id   UUID PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
`;

/**
 * Records `messageId` as processed inside the caller's transaction.
 * Returns false if it was already processed (a duplicate delivery).
 */
export async function claimMessage(client: PoolClient, messageId: string): Promise<boolean> {
  const result = await client.query(
    'INSERT INTO processed_messages (message_id) VALUES ($1) ON CONFLICT (message_id) DO NOTHING',
    [messageId],
  );
  return result.rowCount === 1;
}
