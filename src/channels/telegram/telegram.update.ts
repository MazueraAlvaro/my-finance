import { Logger } from '@nestjs/common';
import { Ctx, Hears, On, Sender, Start, Update } from 'nestjs-telegraf';
import { AgentService } from 'src/agent/agent.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { MessageChannel } from 'src/events/sms-received.event';
import { Context } from 'telegraf';

@Update()
export class TelegramUpdate {
  private readonly logger = new Logger(TelegramUpdate.name);

  constructor(
    private readonly agent: AgentService,
    private readonly financeApi: FinanceApiService,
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

    // Sent apart from the handling: a reply that fails to arrive says nothing
    // about what was saved, and telling the owner otherwise would have him send
    // the expense again.
    const reply = await this.answer(chatId, text);
    try {
      await ctx.reply(reply);
    } catch (error) {
      this.logger.error('Failed to send reply', (error as Error).message);
      await this.sendNotice(ctx);
    }
  }

  // Silence could read as success. Fixed and short, so that whatever made
  // Telegram reject the reply, such as its length, does not reject this too.
  private async sendNotice(ctx: Context): Promise<void> {
    try {
      await ctx.reply(
        'No pude enviarte la respuesta. Revisa el dashboard antes de repetir tu mensaje.',
      );
    } catch (error) {
      this.logger.error('Failed to send notice', (error as Error).message);
    }
  }

  private async answer(chatId: string, text: string): Promise<string> {
    try {
      const { userId } = await this.financeApi.resolveUserByChannel(
        MessageChannel.TELEGRAM,
        chatId,
      );

      if (!userId) {
        return 'No se encontró un usuario asociado a este chat. Por favor contacta al administrador.';
      }

      return await this.agent.handleMessage(userId, text);
    } catch (error) {
      this.logger.error('Error handling message', (error as Error).message);
      return 'Lo siento, no puedo ayudarte en este momento. Tu mensaje no quedó guardado; intenta más tarde.';
    }
  }
}
