import { Logger } from '@nestjs/common';
import { Ctx, Hears, On, Sender, Start, Update } from 'nestjs-telegraf';
import { AgentService } from 'src/agent/agent.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { LlmService } from 'src/llm/llm.service';
import { MessageChannel } from 'src/events/sms-received.event';
import { Context } from 'telegraf';

@Update()
export class TelegramUpdate {
  private readonly logger = new Logger(TelegramUpdate.name);

  constructor(
    private readonly agent: AgentService,
    private readonly financeApi: FinanceApiService,
    private readonly llm: LlmService,
  ) {}

  @Start()
  onStart(@Sender('id') senderId: string): string {
    this.logger.log(`User ${senderId} started the bot.`);
    return 'Bienvenido al Mis Finanzas Bot! ¿En qué puedo ayudarte hoy?';
  }

  @Hears(['Hola'])
  async onGreeting(
    @Sender('id') userId: string,
    @Ctx() ctx: Context,
  ): Promise<void> {
    await ctx.reply('¡Hola! tu chat ID es ' + ctx.chat?.id);
  }

  @On('text')
  async onMessage(@Ctx() ctx: Context): Promise<void> {
    const text = (ctx.message as any)?.text as string;
    const chatId = String(ctx.chat?.id ?? '');

    if (!text || !chatId) return;

    if (!this.llm.isAvailable()) {
      await this.savePendingAndReply(ctx, text, chatId);
      return;
    }

    try {
      const { userId } = await this.financeApi.resolveUserByChannel(
        MessageChannel.TELEGRAM,
        chatId,
      );

      if (!userId) {
        await ctx.reply(
          'No se encontró un usuario asociado a este chat. Por favor contacta al administrador.',
        );
        return;
      }

      const reply = await this.agent.handleMessage(userId, text, chatId);
      await ctx.reply(reply);
    } catch (error) {
      this.logger.error('Error handling message', error?.message);
      if (!this.llm.isAvailable()) {
        await this.savePendingAndReply(ctx, text, chatId);
      } else {
        await ctx.reply(
          'Lo siento, hubo un error al procesar tu mensaje. Por favor intenta de nuevo.',
        );
      }
    }
  }

  private async savePendingAndReply(
    ctx: Context,
    text: string,
    chatId: string,
  ): Promise<void> {
    try {
      await this.financeApi.savePendingMessage({
        rawText: text,
        chatId,
        channel: MessageChannel.TELEGRAM,
      });
      await ctx.reply(
        'El servicio está temporalmente no disponible. Tu mensaje ha sido guardado y será procesado pronto.',
      );
    } catch (error) {
      this.logger.error('Failed to save pending message', error?.message);
      await ctx.reply(
        'Lo siento, hubo un error al procesar tu mensaje. Por favor intenta más tarde.',
      );
    }
  }
}
