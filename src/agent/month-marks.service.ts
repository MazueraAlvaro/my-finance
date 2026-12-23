import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import type { MonthMark, MonthMarks } from './expense-writer';

// Longer than a month is written to: the month itself plus late entries.
const TTL_SECONDS = 70 * 24 * 60 * 60;

/**
 * Remembers which lines the bot has written in which month, so that it knows a
 * row's amount is real spending and not the API's projection.
 *
 * Apart from ConversationService because a failure means something else here:
 * history degrades to empty, while a mark that cannot be read must not pass
 * for a mark that is not there. So errors propagate.
 */
@Injectable()
export class MonthMarksService implements MonthMarks, OnModuleDestroy {
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    this.redis = new Redis({
      host: config.get('REDIS_HOST') || 'localhost',
      port: parseInt(config.get('REDIS_PORT') || '6379'),
      password: config.get('REDIS_PASSWORD') || undefined,
    });
  }

  // `month` is the month's first day, 'YYYY-MM-01'.
  private key(userId: number, month: string, expenseId: number): string {
    return `written:v1:${userId}:${month.slice(0, 7)}:${expenseId}`;
  }

  async get(userId: number, month: string, expenseId: number) {
    const raw = await this.redis.get(this.key(userId, month, expenseId));
    if (raw === null) return null;
    return raw === 'done' ? raw : Number(raw);
  }

  async set(userId: number, month: string, expenseId: number, mark: MonthMark) {
    await this.redis.set(
      this.key(userId, month, expenseId),
      String(mark),
      'EX',
      TTL_SECONDS,
    );
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
