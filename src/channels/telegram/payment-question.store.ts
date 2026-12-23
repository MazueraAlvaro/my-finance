import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

// As long as the conversation history (ConversationService): a tap after that
// would reach the agent without the purchase it is about.
const TTL_SECONDS = 3600;

// Compare and delete in one step, so that two taps cannot both win.
const CLAIM = `if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0`;

/**
 * The one keyboard of each chat whose buttons still work. A purchase is written
 * from a tap at most once: the tap takes the keyboard, and a newer keyboard or
 * a typed message retires it. In Redis, so that a restart does not bring back
 * a spent one. Errors propagate: what cannot be checked must not pass.
 */
@Injectable()
export class PaymentQuestions implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    this.redis = new Redis({
      host: config.get('REDIS_HOST') || 'localhost',
      port: parseInt(config.get('REDIS_PORT') || '6379'),
      password: config.get('REDIS_PASSWORD') || undefined,
    });
  }

  private key(chatId: string): string {
    return `telegram:question:v1:${chatId}`;
  }

  async open(chatId: string, messageId: number): Promise<void> {
    await this.redis.set(
      this.key(chatId),
      String(messageId),
      'EX',
      TTL_SECONDS,
    );
  }

  // True once, for the open keyboard only.
  async claim(chatId: string, messageId: number): Promise<boolean> {
    const claimed = await this.redis.eval(
      CLAIM,
      1,
      this.key(chatId),
      String(messageId),
    );
    return claimed === 1;
  }

  async close(chatId: string): Promise<void> {
    await this.redis.del(this.key(chatId));
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
