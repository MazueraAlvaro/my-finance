import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AgentService } from 'src/agent/agent.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { LlmService } from 'src/llm/llm.service';

interface PendingMessage {
  id: number;
  channel: string;
  chatId: string;
  rawText: string;
}

@Injectable()
export class PendingMessagesService {
  private readonly logger = new Logger(PendingMessagesService.name);
  private processing = false;

  constructor(
    private readonly financeApi: FinanceApiService,
    private readonly agent: AgentService,
    private readonly llm: LlmService,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async processPendingMessages() {
    if (this.processing || !this.llm.isAvailable()) return;

    this.processing = true;
    try {
      const pending =
        (await this.financeApi.getPendingMessages()) as PendingMessage[];
      if (!pending?.length) return;

      this.logger.log(`Processing ${pending.length} pending messages`);

      for (const msg of pending) {
        try {
          await this.financeApi.markMessageProcessing(msg.id);

          const { userId } = await this.financeApi.resolveUserByChannel(
            msg.channel,
            msg.chatId,
          );

          if (!userId) {
            await this.financeApi.markMessageFailed(
              msg.id,
              'User not found for channel/chatId',
            );
            continue;
          }

          await this.agent.handleMessage(userId, msg.rawText);
          await this.financeApi.markMessageDone(msg.id);
        } catch (error) {
          this.logger.error(
            `Failed to process pending message ${msg.id}`,
            error?.message,
          );
          await this.financeApi.markMessageFailed(
            msg.id,
            error?.message || 'Unknown error',
          );
        }
      }
    } catch (error) {
      this.logger.error('Failed to fetch pending messages', error?.message);
    } finally {
      this.processing = false;
    }
  }
}
