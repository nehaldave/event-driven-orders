import { Pool, PoolClient } from 'pg';
import { DomainEvent } from './events';
import { Logger } from './logger';

/**
 * Transactional outbox, step 1: store the event in the SAME transaction as the
 * business change. Either both commit or neither does, so we can never save an
 * order but lose its event (or publish an event for an order that rolled back).
 */
export async function addToOutbox(client: PoolClient, event: DomainEvent): Promise<void> {
  await client.query('INSERT INTO outbox (id, event_type, event) VALUES ($1, $2, $3)', [
    event.id,
    event.type,
    JSON.stringify(event),
  ]);
}

export type Publish = (event: DomainEvent) => Promise<void>;

/**
 * Transactional outbox, step 2: a relay polls unpublished rows and publishes
 * them to the broker, then marks them published. `FOR UPDATE SKIP LOCKED`
 * lets several replicas of a service run the relay without double-sending.
 * Delivery is at-least-once (a crash after publish but before the UPDATE
 * re-sends), which is why every consumer is idempotent.
 */
export class OutboxRelay {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly pool: Pool,
    private readonly publish: Publish,
    private readonly logger: Logger,
    private readonly intervalMs = 500,
    private readonly batchSize = 50,
  ) {}

  start(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Publishes one batch. Returns how many events were published. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string; event: DomainEvent }>(
        `SELECT id, event FROM outbox
          WHERE published_at IS NULL
          ORDER BY created_at
          LIMIT $1
          FOR UPDATE SKIP LOCKED`,
        [this.batchSize],
      );
      for (const row of rows) {
        await this.publish(row.event);
        await client.query('UPDATE outbox SET published_at = now() WHERE id = $1', [row.id]);
        this.logger.debug({ eventId: row.id, type: row.event.type }, 'outbox event published');
      }
      await client.query('COMMIT');
      return rows.length;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      this.logger.error({ err: error }, 'outbox relay batch failed; will retry');
      return 0;
    } finally {
      client.release();
      this.running = false;
    }
  }
}
