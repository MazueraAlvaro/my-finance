import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { redisOptions } from 'src/redis/redis-options';
import Anthropic from '@anthropic-ai/sdk';
import type { CalendarMonth } from 'src/budget-figures/budget-figures.types';

const MAX_TURNS = 20;
const TTL_SECONDS = 3600;
// Outlives the day it marks; the key itself carries the day.
const ALERT_TTL_SECONDS = 48 * 3600;
// Only the current month is detected, so this outlives any use of the key.
const PLAN_SHORT_TTL_SECONDS = 40 * 24 * 3600;

@Injectable()
export class ConversationService implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly logger = new Logger(ConversationService.name);

  constructor(private readonly config: ConfigService) {
    this.redis = new Redis(redisOptions(this.config));
  }

  private key(userId: string): string {
    return `conversation:v2:${userId}`;
  }

  async getHistory(userId: string): Promise<Anthropic.MessageParam[]> {
    try {
      const raw = await this.redis.get(this.key(userId));
      return raw ? (JSON.parse(raw) as Anthropic.MessageParam[]) : [];
    } catch (error) {
      this.logger.error('Failed to get conversation history', error?.message);
      return [];
    }
  }

  async addMessages(
    userId: string,
    messages: Anthropic.MessageParam[],
  ): Promise<void> {
    try {
      const history = await this.getHistory(userId);
      const updated = [...history, ...messages].slice(-MAX_TURNS * 2);
      await this.redis.set(
        this.key(userId),
        JSON.stringify(updated),
        'EX',
        TTL_SECONDS,
      );
    } catch (error) {
      this.logger.error('Failed to save conversation history', error?.message);
    }
  }

  // The owner's day, from local components.
  private alertKey(userId: number): string {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `alert:${userId}:${now.getFullYear()}-${month}-${day}`;
  }

  private planShortKey(userId: number, { year, month }: CalendarMonth): string {
    return `plan-short:${userId}:${year}-${String(month).padStart(2, '0')}`;
  }

  wasAlertedToday(userId: number): Promise<boolean> {
    return this.isMarked(this.alertKey(userId));
  }

  markAlertedToday(userId: number): Promise<void> {
    return this.mark(this.alertKey(userId), ALERT_TTL_SECONDS);
  }

  wasPlanShortTold(userId: number, month: CalendarMonth): Promise<boolean> {
    return this.isMarked(this.planShortKey(userId, month));
  }

  markPlanShortTold(userId: number, month: CalendarMonth): Promise<void> {
    return this.mark(this.planShortKey(userId, month), PLAN_SHORT_TTL_SECONDS);
  }

  // True when it cannot be told: a missed reminder is better than a warning on
  // every message.
  private async isMarked(key: string): Promise<boolean> {
    try {
      return (await this.redis.exists(key)) === 1;
    } catch (error) {
      this.logger.error(`Failed to read ${key}`, error?.message);
      return true;
    }
  }

  // Never throws: the purchase that raised the warning is already saved.
  private async mark(key: string, ttlSeconds: number): Promise<void> {
    try {
      await this.redis.set(key, '1', 'EX', ttlSeconds);
    } catch (error) {
      this.logger.error(`Failed to save ${key}`, error?.message);
    }
  }

  async clearHistory(userId: string): Promise<void> {
    await this.redis.del(this.key(userId));
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
