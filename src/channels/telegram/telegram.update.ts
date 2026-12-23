import { Logger } from '@nestjs/common';
import { Ctx, Hears, On, Sender, Start, Update } from 'nestjs-telegraf';
import { AgentService } from 'src/agent/agent.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { MessageChannel } from 'src/events/sms-received.event';
import { Context } from 'telegraf';
import { paymentKeyboard } from './payment-keyboard';
import { PaymentQuestions } from './payment-question.store';

const STALE =
  'Estos botones ya no están activos. Revisa el dashboard antes de repetir el gasto.';
const UNCHECKED =
  'No pude comprobar estos botones. Escríbeme de dónde salió la plata.';

@Update()
export class TelegramUpdate {
  private readonly logger = new Logger(TelegramUpdate.name);

  // How many messages and taps each chat has sent: a question that a newer
  // one overtook gets no buttons.
  private readonly turns = new Map<string, number>();

  constructor(
    private readonly agent: AgentService,
    private readonly financeApi: FinanceApiService,
    private readonly questions: PaymentQuestions,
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

    await this.respond(ctx, chatId, text, {
      // The typed message may answer the open question: its buttons stop
      // working before anything else happens.
      before: () => this.questions.close(chatId),
      failed:
        'Lo siento, no puedo ayudarte en este momento. Tu mensaje no quedó guardado; intenta más tarde.',
    });
  }

  // A tapped button is handled as if the owner had typed what it carries.
  @On('callback_query')
  async onCallback(@Ctx() ctx: Context): Promise<void> {
    const query = ctx.callbackQuery as
      | { data?: string; message?: { message_id: number } }
      | undefined;
    const text = query?.data;
    const messageId = query?.message?.message_id;
    const chatId = String(ctx.chat?.id ?? '');

    if (!text || !chatId || messageId === undefined) {
      await this.answerTap(ctx);
      return;
    }

    let claimed: boolean;
    try {
      claimed = await this.questions.claim(chatId, messageId);
    } catch (error) {
      this.logger.error('Failed to check a tap', (error as Error).message);
      await this.answerTap(ctx, UNCHECKED);
      return;
    }
    if (!claimed) {
      await this.answerTap(ctx, STALE);
      return;
    }

    // Before the slow part: Telegram gives a query little time.
    await this.answerTap(ctx);
    try {
      await ctx.editMessageReplyMarkup(undefined);
    } catch (error) {
      // They are spent either way.
      this.logger.warn(`Failed to remove buttons: ${error}`);
    }

    // The buttons are not given back on failure: a tap is never run twice.
    await this.respond(ctx, chatId, text, {
      failed:
        'Lo siento, no puedo ayudarte en este momento. No quedó guardado; escríbeme el gasto de nuevo más tarde.',
    });
  }

  // Stops the button's spinner, and says why when nothing will happen.
  private async answerTap(ctx: Context, alert?: string): Promise<void> {
    try {
      await (alert
        ? ctx.answerCbQuery(alert, { show_alert: true })
        : ctx.answerCbQuery());
    } catch (error) {
      this.logger.warn(`Failed to answer a tap: ${error}`);
    }
  }

  private async respond(
    ctx: Context,
    chatId: string,
    text: string,
    { before, failed }: { before?: () => Promise<void>; failed: string },
  ): Promise<void> {
    const turn = (this.turns.get(chatId) ?? 0) + 1;
    this.turns.set(chatId, turn);

    // Sent apart from the handling: a reply that fails to arrive says nothing
    // about what was saved, and telling the owner otherwise would have him send
    // the expense again.
    const { reply, userId, asking } = await this.answer(
      chatId,
      text,
      before,
      failed,
    );
    const keyboard =
      asking && userId ? await this.keyboardFor(userId) : undefined;
    try {
      if (keyboard && this.turns.get(chatId) === turn) {
        const sent = await ctx.reply(reply, { reply_markup: keyboard });
        await this.openQuestion(chatId, sent.message_id);
      } else {
        await ctx.reply(reply);
      }
    } catch (error) {
      this.logger.error('Failed to send reply', (error as Error).message);
      await this.sendNotice(ctx);
    }
  }

  // Without buttons the question still stands, and can be answered by typing.
  private async keyboardFor(userId: number) {
    try {
      const cards = await this.financeApi.getCreditCards(userId);
      return paymentKeyboard(cards as Parameters<typeof paymentKeyboard>[0]);
    } catch (error) {
      this.logger.error('Failed to build buttons', (error as Error).message);
      return undefined;
    }
  }

  private async openQuestion(chatId: string, messageId: number): Promise<void> {
    try {
      await this.questions.open(chatId, messageId);
    } catch (error) {
      // The buttons will be refused as inactive.
      this.logger.error('Failed to keep a question', (error as Error).message);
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

  private async answer(
    chatId: string,
    text: string,
    before: (() => Promise<void>) | undefined,
    failed: string,
  ): Promise<{ reply: string; userId?: number; asking?: boolean }> {
    try {
      await before?.();
      const { userId } = await this.financeApi.resolveUserByChannel(
        MessageChannel.TELEGRAM,
        chatId,
      );

      if (!userId) {
        return {
          reply:
            'No se encontró un usuario asociado a este chat. Por favor contacta al administrador.',
        };
      }

      let asking = false;
      const reply = await this.agent.handleMessage(userId, text, () => {
        asking = true;
      });
      return { reply, userId, asking };
    } catch (error) {
      this.logger.error('Error handling message', (error as Error).message);
      return { reply: failed };
    }
  }
}
