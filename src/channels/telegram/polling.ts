// What keeps the bot listening. Telegraf polls in batches and fetches the next
// one only when every update of the last is handled or has timed out.

import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectBot } from 'nestjs-telegraf';
import { Context, Telegraf } from 'telegraf';

// A registration makes many API calls one after another, each with its own
// timeout, plus the model: no limit here covers the slowest case. After four
// minutes the bot goes back to listening anyway.
// Timing out does not cancel the work: its reply is still sent when it ends.
export const HANDLER_TIMEOUT_MS = 240_000;

export function telegrafOptions(config: ConfigService) {
  return {
    token: config.get<string>('TELEGRAM_BOT_TOKEN') || '',
    options: { handlerTimeout: HANDLER_TIMEOUT_MS },
  };
}

@Injectable()
export class PollingGuard implements OnModuleInit {
  private readonly logger = new Logger(PollingGuard.name);

  constructor(@InjectBot() private readonly bot: Telegraf<Context>) {}

  // Telegraf's own handler rethrows, which ends polling for good.
  // nestjs-telegraf replaces it too; this does not depend on that.
  onModuleInit() {
    this.bot.catch((error, ctx) => {
      const { message, stack } = error as Error;
      this.logger.error(
        `Update ${ctx.update.update_id} failed: ${message}`,
        stack,
      );
    });
  }
}
