# event-driven-orders

[![CI](https://github.com/nehaldave/event-driven-orders/actions/workflows/ci.yml/badge.svg)](https://github.com/nehaldave/event-driven-orders/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

Three Node.js + TypeScript microservices (**orders**, **payments**, **notifications**) that work together only through events on RabbitMQ. The point of this project is the reliability patterns real event-driven systems need, not the business logic:

- **Transactional outbox**: an order and its event are saved in one database transaction, so an event is never lost and never sent for a change that rolled back.
- **Idempotent consumers**: RabbitMQ delivers *at least once*, so every consumer is safe to run twice on the same message.
- **Retries with exponential backoff** using a delay queue, and a **dead-letter queue** for messages that can never succeed.
- **Database per service**: each service owns its own data. There are no shared tables and no service-to-service HTTP calls.
- **Correlation IDs** flow from the HTTP request through every event and log line.

## Architecture

```mermaid
flowchart LR
    client([Client]) -- "POST /orders" --> order

    subgraph order-service
        order[REST API] --> odb[(orders DB<br/>orders + outbox)]
        orelay[Outbox relay] --> odb
    end

    subgraph payment-service
        pconsumer[Consumer] --> pdb[(payments DB<br/>payments + outbox)]
        prelay[Outbox relay] --> pdb
    end

    subgraph notification-service
        nconsumer[Consumer] --> redis[(Redis<br/>idempotency keys)]
    end

    orelay -- "order.created" --> mq{{RabbitMQ<br/>topic exchange<br/>domain.events}}
    prelay -- "payment.succeeded / failed" --> mq
    mq -- "order.created" --> pconsumer
    mq -- "payment.*" --> oconsumer[order-service consumer] --> odb
    mq -- "payment.*" --> nconsumer
```

### The flow

1. `POST /orders` validates the request (Zod) and saves the order as `PENDING`, writing an `order.created` event to the **outbox table in the same transaction**. It returns `202 Accepted` straight away.
2. The **outbox relay** publishes unsent outbox rows to the `domain.events` topic exchange, waiting for publisher confirms, then marks them sent. `FOR UPDATE SKIP LOCKED` lets several replicas run the relay safely.
3. **payment-service** consumes `order.created`. In **one transaction** it records the message ID, saves the payment and writes `payment.succeeded` or `payment.failed` to its own outbox. (The demo "gateway" declines orders above ₹50,000.)
4. **order-service** consumes the payment result and moves the order to `CONFIRMED` or `CANCELLED` through a small state machine. Late or duplicate events can't change a final order.
5. **notification-service** consumes the payment result and sends one notification per event, using Redis `SET NX` as its idempotency store.

### Failure handling

Each consumer gets three queues:

| Queue | Purpose |
|---|---|
| `<service>.<name>` | Main queue, bound to the events the service needs |
| `<service>.<name>.retry` | No consumers. A failed message waits here for its backoff delay (1s, 2s, 4s… up to 30s, set as a per-message TTL), then RabbitMQ dead-letters it back into the main queue |
| `<service>.<name>.dlq` | Messages that are malformed or ran out of attempts (5 by default), kept with an `x-failure-reason` header for inspection |

The original message is acked only after its retry or DLQ copy is confirmed by the broker, so a crash at any point causes a redelivery, never a lost message.

## Run it

You need Docker.

```bash
docker compose up -d --build --wait   # Postgres, RabbitMQ, Redis + the 3 services
./scripts/demo.sh                     # places one order that pays and one that is declined
```

Expected output: the first order ends `CONFIRMED`, the second `CANCELLED` with `AMOUNT_LIMIT_EXCEEDED`.

**Watch the retries:** start with a flaky notification provider and follow the logs. Failed sends are retried with backoff, and each notification is still sent exactly once.

```bash
NOTIFY_FAILURE_RATE=0.5 docker compose up -d --build --wait
./scripts/demo.sh && docker compose logs -f notification-service
```

The RabbitMQ management UI is at http://localhost:15672 (guest / guest), where you can see the queues, the retry queue and the DLQ.

### API

| Method | Path | Description |
|---|---|---|
| `POST` | `/orders` | Create an order. Body: `{ "customerId": "c-1", "currency": "INR", "items": [{ "sku": "A", "quantity": 1, "unitPriceCents": 1000 }] }`. Returns `202` with the order and a `Location` header. Send `x-correlation-id` to set your own correlation ID. |
| `GET` | `/orders/:id` | Get an order and its current status |
| `GET` | `/health` | Liveness |
| `GET` | `/ready` | Readiness (checks the database) |

## Development

```bash
npm ci
npm run typecheck
npm test              # Jest: domain logic, retry policy, idempotency, HTTP API
npm run test:coverage
```

CI (GitHub Actions) runs the type check, the tests with coverage and the build, then starts the whole stack with Docker Compose and runs an end-to-end smoke test that checks both order outcomes.

## Project structure

```
src/
  common/                 shared building blocks
    events.ts             event envelope, types, parsing
    outbox.ts             transactional outbox writer + relay
    rabbit.ts             topology (main / retry / DLQ), publisher confirms, consumer with retries
    retry.ts              backoff policy and retry-or-dead-letter decision (pure, unit-tested)
    idempotency.ts        idempotency stores (Redis, in-memory) + handleOnce
    db.ts                 transactions, shared tables, message claims
  services/
    order/                REST API, order state machine, repository
    payment/              payment decision, exactly-once charge
    notification/         rendering, channels, notify-once
test/                     Jest tests
db/init.sql               creates one database per service
```

## Design decisions

- **Why an outbox instead of publishing straight after the insert?** If the process crashes between the database commit and the publish, the event is lost and other services never learn about the order. With the outbox, the event is part of the same commit.
- **Why claim the message ID inside the business transaction?** In payment-service the claim, the payment row and the outgoing event commit together. A redelivered message hits the claim and does nothing. For notifications the side effect is outside the database, so they use a Redis claim that is released if sending fails.
- **Why a TTL retry queue instead of `nack` + requeue?** Requeueing retries immediately and can spin on a failing message. A delay queue gives real backoff without any scheduler code.
- **Why 202 instead of 201?** The order is accepted but not yet final; the client polls `GET /orders/:id` (or would subscribe to a webhook in production).

## Roadmap

- [ ] Kubernetes manifests (Deployments, readiness probes, HPA) and a Helm chart
- [ ] Terraform for AWS (Amazon MQ, RDS, ElastiCache, ECS/EKS)
- [ ] OpenTelemetry tracing across services using the correlation ID
- [ ] Integration tests with Testcontainers
- [ ] Saga compensation (refund) when a later step fails

## License

MIT © Nehal Dave
