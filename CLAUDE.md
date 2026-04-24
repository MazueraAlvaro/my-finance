# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development
npm run start:dev       # Run with watch mode
npm run start:debug     # Run with debugger and watch mode

# Build
npm run build           # Compile TypeScript to dist/
npm run start:prod      # Run compiled production build

# Testing
npm run test            # Unit tests
npm run test:watch      # Unit tests in watch mode
npm run test:cov        # Unit tests with coverage
npm run test:e2e        # End-to-end tests

# Code quality
npm run lint            # ESLint with auto-fix
npm run format          # Prettier formatting
```

Run a single test file:
```bash
npx jest src/app.controller.spec.ts
```

## Architecture

This is a **Telegram finance bot** built with NestJS. Users send financial messages (SMS-like text) via Telegram, which are then forwarded to a RabbitMQ queue for downstream processing.

**Data flow:**
1. User sends text → `TelegramUpdate` (nestjs-telegraf handler)
2. `TelegramUpdate` calls `SmsIngestionService.receiveSms()`
3. `SmsIngestionService` creates a `SmsReceivedEvent` with UUID + SHA-256 idempotency key
4. Event is emitted to RabbitMQ queue `q.sms.received`
5. Failed messages route to dead letter queue `sms.received.dlq`

**Module structure:**
- `src/channels/telegram/` — Telegram bot handlers (`@Start`, `@Hears`, `@On('text')`)
- `src/sms-ingestion/` — RabbitMQ client publishing `SmsReceivedEvent` via `ClientProxy`
- `src/events/` — Domain event definitions
- `src/middleware/` — Telegraf session middleware

**External services (configured via `.env`):**
- Telegram Bot API — `TELEGRAM_BOT_TOKEN`
- RabbitMQ — `RABBITMQ_URL`, queues: `RABBITMQ_SMS_RECEIVED_QUEUE` (+ retry + DLQ)
- OpenAI — `OPENAI_KEY`, `OPENAI_URL` (configured but not yet wired into services)
- Redis — `REDIS_HOST/PORT/PASSWORD` (configured but not yet used)

**Port:** 3001 (dev), 3000 (Docker)
