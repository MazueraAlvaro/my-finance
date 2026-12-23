import type { ConfigService } from '@nestjs/config';

// ioredis waits for a reply for as long as the connection looks open, and a
// chat's turn waits with it. A healthy Redis answers in milliseconds, and a
// turn has about 10 s left of the handler's 240 s after its API and model calls.
const COMMAND_TIMEOUT_MS = 2_000;

// For every connection. It rejects the command: each service decides what a
// failure means.
export function redisOptions(config: ConfigService) {
  return {
    host: config.get<string>('REDIS_HOST') || 'localhost',
    port: parseInt(config.get<string>('REDIS_PORT') || '6379'),
    password: config.get<string>('REDIS_PASSWORD') || undefined,
    commandTimeout: COMMAND_TIMEOUT_MS,
  };
}
