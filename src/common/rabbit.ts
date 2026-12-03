import amqp, { Channel, ConfirmChannel, ConsumeMessage } from 'amqplib';
import { DomainEvent, EVENTS_EXCHANGE, EventType, MalformedEventError, parseEvent } from './events';
import { Logger } from './logger';
import { decideOnFailure, DEFAULT_RETRY_POLICY, errorMessage, RetryPolicy } from './retry';

export const ATTEMPT_HEADER = 'x-attempt';

export interface Broker {
  channel: ConfirmChannel;
  close(): Promise<void>;
}

/** Connects with simple retries, so services can start before RabbitMQ is fully up. */
export async function connectBroker(url: string, logger: Logger, attempts = 20): Promise<Broker> {
  for (let attempt = 1; ; attempt++) {
    try {
      const connection = await amqp.connect(url);
      const channel = await connection.createConfirmChannel();
      await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
      connection.on('error', (err) => logger.error({ err }, 'RabbitMQ connection error'));
      return {
        channel,
        close: async () => {
          await channel.close();
          await connection.close();
        },
      };
    } catch (error) {
      if (attempt >= attempts) throw error;
      logger.warn({ attempt, err: errorMessage(error) }, 'RabbitMQ not ready, retrying in 2s');
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}

/** Publishes an event and waits for the broker to confirm it was stored. */
export async function publishEvent(channel: ConfirmChannel, event: DomainEvent): Promise<void> {
  channel.publish(EVENTS_EXCHANGE, event.type, Buffer.from(JSON.stringify(event)), {
    persistent: true,
    contentType: 'application/json',
    messageId: event.id,
    correlationId: event.correlationId,
    type: event.type,
  });
  await channel.waitForConfirms();
}

export interface QueueNames {
  main: string;
  retry: string;
  deadLetter: string;
}

export function queueNames(queue: string): QueueNames {
  return { main: queue, retry: `${queue}.retry`, deadLetter: `${queue}.dlq` };
}

/**
 * Declares a service's queues:
 *  - main: bound to the events it cares about
 *  - retry: no consumers; each message waits there for its own TTL (the backoff
 *    delay), then RabbitMQ dead-letters it back into the main queue
 *  - dlq: messages that failed permanently or ran out of attempts, kept for inspection
 */
export async function setupQueue(channel: Channel, queue: string, bindings: EventType[]): Promise<QueueNames> {
  const names = queueNames(queue);
  await channel.assertQueue(names.main, { durable: true });
  for (const routingKey of bindings) {
    await channel.bindQueue(names.main, EVENTS_EXCHANGE, routingKey);
  }
  await channel.assertQueue(names.retry, {
    durable: true,
    deadLetterExchange: '',
    deadLetterRoutingKey: names.main,
  });
  await channel.assertQueue(names.deadLetter, { durable: true });
  return names;
}

export type EventHandler = (event: DomainEvent) => Promise<void>;

export interface ConsumeOptions {
  policy?: RetryPolicy;
  prefetch?: number;
}

/**
 * Consumes `queue`. On success the message is acked. On failure it is moved to the
 * retry queue with an exponential-backoff TTL, or to the DLQ once attempts run
 * out (or straight away for malformed messages). The original is acked after the
 * copy is confirmed, so a crash in between means a redelivery, never a lost message.
 */
export async function consume(
  channel: ConfirmChannel,
  names: QueueNames,
  handler: EventHandler,
  logger: Logger,
  options: ConsumeOptions = {},
): Promise<void> {
  const policy = options.policy ?? DEFAULT_RETRY_POLICY;
  await channel.prefetch(options.prefetch ?? 10);

  await channel.consume(names.main, async (message: ConsumeMessage | null) => {
    if (!message) return;
    const attempt = Number(message.properties.headers?.[ATTEMPT_HEADER] ?? 1);
    let event: DomainEvent | undefined;
    try {
      event = parseEvent(message.content);
      await handler(event);
      channel.ack(message);
    } catch (error) {
      const decision = decideOnFailure(attempt, error, policy, (err) => err instanceof MalformedEventError);
      const log = logger.child({ eventId: event?.id, type: event?.type, correlationId: event?.correlationId, attempt });
      const baseOptions = {
        persistent: true,
        contentType: 'application/json',
        messageId: message.properties.messageId,
        correlationId: message.properties.correlationId,
        type: message.properties.type,
      };
      try {
        if (decision.action === 'retry') {
          log.warn({ err: errorMessage(error), delayMs: decision.delayMs }, 'handler failed, scheduling retry');
          channel.sendToQueue(names.retry, message.content, {
            ...baseOptions,
            expiration: String(decision.delayMs),
            headers: { ...message.properties.headers, [ATTEMPT_HEADER]: decision.nextAttempt },
          });
        } else {
          log.error({ reason: decision.reason }, 'moving message to dead-letter queue');
          channel.sendToQueue(names.deadLetter, message.content, {
            ...baseOptions,
            headers: { ...message.properties.headers, [ATTEMPT_HEADER]: attempt, 'x-failure-reason': decision.reason },
          });
        }
        await channel.waitForConfirms();
        channel.ack(message);
      } catch (republishError) {
        log.error({ err: errorMessage(republishError) }, 'could not reroute failed message; requeueing');
        channel.nack(message, false, true);
      }
    }
  });
}
