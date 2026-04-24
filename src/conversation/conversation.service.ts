import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import Anthropic from '@anthropic-ai/sdk';

const MAX_TURNS = 20;
const TTL_SECONDS = 3600;

@Injectable()
export class ConversationService implements OnModuleDestroy {
  private readonly redis: Redis;
  private readonly logger = new Logger(ConversationService.name);

  constructor(private readonly config: ConfigService) {
    this.redis = new Redis({
      host: this.config.get('REDIS_HOST') || 'localhost',
      port: parseInt(this.config.get('REDIS_PORT') || '6379'),
      password: this.config.get('REDIS_PASSWORD') || undefined,
    });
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

  async clearHistory(userId: string): Promise<void> {
    await this.redis.del(this.key(userId));
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }
}
