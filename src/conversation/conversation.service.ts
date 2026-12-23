import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { redisOptions } from 'src/redis/redis-options';
import Anthropic from '@anthropic-ai/sdk';

const MAX_TURNS = 20;
const TTL_SECONDS = 3600;
// Outlives the day it marks; the key itself carries the day.
const ALERT_TTL_SECONDS = 48 * 3600;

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

  // True when it cannot be told: a missed reminder is better than a warning on
  // every message.
  async wasAlertedToday(userId: number): Promise<boolean> {
    try {
      return (await this.redis.exists(this.alertKey(userId))) === 1;
    } catch (error) {
      this.logger.error('Failed to read the alert mark', error?.message);
      return true;
    }
  }

  // Never throws: the purchase that raised the warning is already saved.
  async markAlertedToday(userId: number): Promise<void> {
    try {
      await this.redis.set(this.alertKey(userId), '1', 'EX', ALERT_TTL_SECONDS);
    } catch (error) {
      this.logger.error('Failed to save the alert mark', error?.message);
    }
  }

  async clearHistory(userId: string): Promise<void> {
    await this.redis.del(this.key(userId));
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
