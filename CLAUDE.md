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

This is a **Telegram finance bot** built with NestJS. Users send financial messages (SMS-like text) via Telegram, which are processed by a conversational LLM agent that can register transactions and query financial data.

**Data flow:**
1. User sends text → `TelegramUpdate` (nestjs-telegraf handler)
2. `TelegramUpdate` resolves the user via `FinanceApiService` and calls `AgentService.handleMessage()`
3. `AgentService` retrieves conversation history from Redis, calls `LlmService.chat()`, and runs the tool-use loop
4. Tools call `FinanceApiService` (register transactions, query cards/categories/summaries)
5. If LLM is unavailable, messages are saved as pending via `FinanceApiService` and drained by a cron (`PendingMessagesService`)

**Module structure:**
- `src/channels/telegram/` — Telegram bot handlers (`@Start`, `@Hears`, `@On('text')`)
- `src/agent/` — LLM agent loop with tool definitions (`agent.service.ts`, `agent.tools.ts`)
- `src/llm/` — Anthropic SDK client wrapper (`llm.service.ts`)
- `src/conversation/` — Redis-backed conversation history (`conversation.service.ts`)
- `src/finance-api/` — HTTP client to the finance backend
- `src/pending-messages/` — Cron job that drains unprocessed messages
- `src/events/` — Domain event definitions
- `src/middleware/` — Telegraf session middleware

**External services (configured via `.env`):**
- Telegram Bot API — `TELEGRAM_BOT_TOKEN`
- Anthropic Claude — `ANTHROPIC_API_KEY`, model `claude-sonnet-4-6` (via `LLM_MODEL`)
- Redis — `REDIS_HOST/PORT/PASSWORD` — stores conversation history (namespace `conversation:v2:<userId>`, TTL 1h)
- Finance API — `FINANCE_API_URL`, `SERVICE_API_KEY`

**Port:** 3001 (dev), 3000 (Docker)
