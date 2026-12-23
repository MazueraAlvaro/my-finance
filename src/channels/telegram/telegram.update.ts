import { Logger } from '@nestjs/common';
import type { AxiosError } from 'axios';
import { Command, Ctx, On, Start, Update } from 'nestjs-telegraf';
import { AgentService } from 'src/agent/agent.service';
import type { Card } from 'src/agent/tool-handlers';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { MessageChannel } from 'src/events/sms-received.event';
import { Context } from 'telegraf';
import { isLinkCodeShaped } from './link-code';
import { paymentKeyboard } from './payment-keyboard';
import { PaymentQuestions } from './payment-question.store';

const STALE =
  'Estos botones ya no están activos. Revisa el dashboard antes de repetir el gasto.';
const UNCHECKED =
  'No pude comprobar estos botones. Escríbeme de dónde salió la plata.';

const WELCOME = 'Bienvenido al Mis Finanzas Bot! ¿En qué puedo ayudarte hoy?';
const START_FAILED =
  'Lo siento, no puedo ayudarte en este momento. Intenta más tarde.';
const BAD_CODE = 'Ese código no sirve, genera otro en la app.';
const LINK_UNREACHABLE =
  'No pude comunicarme con el servidor, así que no pude comprobar tu código. El problema no es el código: intenta de nuevo en unos minutos y, si ya venció, genera otro.';
const LINK_FAILED =
  'No pude vincular este chat por una falla del servicio. El problema no es el código: intenta más tarde.';

// Refusals that another code would not fix.
const LINK_CONFLICTS: Record<string, string> = {
  CHAT_LINKED_ELSEWHERE:
    'Este chat ya está conectado a otra cuenta. Para usarlo con la tuya, desde esa otra cuenta tienen que desconectarlo en Ajustes.',
  ACCOUNT_ALREADY_LINKED:
    'Tu cuenta ya tiene otro chat de Telegram conectado. Desconéctalo primero en Ajustes y vuelve a intentarlo.',
};

// Naming the account is how someone who tapped another person's link finds out.
const linked = (account: string) =>
  `Listo, este chat quedó conectado a la cuenta de ${account}. Si esa no es tu cuenta, no registres gastos aquí y pide que desconecten este chat.`;

// A group is shared: linking one would hand an account to everybody in it.
const isPrivate = (ctx: Context) => ctx.chat?.type === 'private';

// Telegraf waits 500 s for Telegram and has no option for it. These calls
// happen inside a chat's turn.
const TELEGRAM_TIMEOUT_MS = 10_000;

// Gives up waiting; the request itself may still go through.
async function bounded<T>(call: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('Telegram did not answer')),
      TELEGRAM_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([call, expired]);
  } finally {
    clearTimeout(timer);
  }
}

@Update()
export class TelegramUpdate {
  private readonly logger = new Logger(TelegramUpdate.name);

  // The last turn queued in each chat.
  private readonly queues = new Map<string, Promise<unknown>>();

  // How many messages each chat has typed: a question that a newer one
  // overtook gets no buttons.
  private readonly typed = new Map<string, number>();

  constructor(
    private readonly agent: AgentService,
    private readonly financeApi: FinanceApiService,
    private readonly questions: PaymentQuestions,
  ) {}

  // These two stay above @On('text'): handlers run in the order declared here,
  // and that one never calls the next.
  @Start()
  async onStart(@Ctx() ctx: Context): Promise<void> {
    // t.me/bot?start=promo is how a stranger arrives: they get silence.
    await this.onLinkCommand(ctx, { answerAnyCode: false });
  }

  @Command('vincular')
  async onLink(@Ctx() ctx: Context): Promise<void> {
    // Whoever types it knows the command: a mistyped code is told so.
    await this.onLinkCommand(ctx, { answerAnyCode: true });
  }

  @On('text')
  async onMessage(@Ctx() ctx: Context): Promise<void> {
    const text = (ctx.message as any)?.text as string;
    const chatId = String(ctx.chat?.id ?? '');

    if (!text || !chatId || !isPrivate(ctx)) return;

    const turn = (this.typed.get(chatId) ?? 0) + 1;
    this.typed.set(chatId, turn);

    await this.inTurn(chatId, () =>
      this.respond(ctx, chatId, text, {
        // The typed message may answer the open question: its buttons stop
        // working before anything else happens.
        before: () => this.questions.close(chatId),
        failed:
          'Lo siento, no puedo ayudarte en este momento. Tu mensaje no quedó guardado; intenta más tarde.',
        overtaken: () => this.typed.get(chatId) !== turn,
      }),
    );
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

    // At once, and not in turn: Telegram gives a query little time.
    const answered = this.answerTap(ctx);
    if (!text || !chatId || messageId === undefined || !isPrivate(ctx)) {
      return answered;
    }

    await this.inTurn(chatId, async () => {
      await answered;

      let claimed: boolean;
      try {
        claimed = await this.questions.claim(chatId, messageId);
      } catch (error) {
        this.logger.error('Failed to check a tap', (error as Error).message);
        return this.send(ctx, UNCHECKED);
      }
      if (!claimed) return this.send(ctx, STALE);

      try {
        await bounded(ctx.editMessageReplyMarkup(undefined));
      } catch (error) {
        // They are spent either way.
        this.logger.warn(`Failed to remove buttons: ${error}`);
      }

      // The buttons are not given back on failure: a tap is never run twice.
      await this.respond(ctx, chatId, text, {
        failed:
          'Lo siento, no puedo ayudarte en este momento. No quedó guardado; escríbeme el gasto de nuevo más tarde.',
      });
    });
  }

  // A code arrives from the deep link (/start) or typed (/vincular).
  private async onLinkCommand(
    ctx: Context,
    { answerAnyCode }: { answerAnyCode: boolean },
  ): Promise<void> {
    const chatId = String(ctx.chat?.id ?? '');
    if (!chatId || !isPrivate(ctx)) return;
    const code = (ctx as Context & { payload?: string }).payload?.trim();

    // In turn, so that a message sent right after finds the chat linked.
    await this.inTurn(chatId, async () => {
      const reply = code
        ? await this.link(chatId, code, answerAnyCode)
        : await this.welcome(chatId);
      if (reply) await this.send(ctx, reply);
    });
  }

  // Nothing for a chat that is not linked: a stranger learns nothing.
  private async welcome(chatId: string): Promise<string | undefined> {
    try {
      const { userId } = await this.financeApi.resolveUserByChannel(
        MessageChannel.TELEGRAM,
        chatId,
      );
      return userId ? WELCOME : undefined;
    } catch (error) {
      this.logger.error('Error handling /start', (error as Error).message);
      return START_FAILED;
    }
  }

  // The chat is the one Telegram reports, never one written in the message.
  private async link(
    chatId: string,
    code: string,
    answerAnyCode = false,
  ): Promise<string | undefined> {
    try {
      const { account } = await this.financeApi.redeemLinkToken(
        MessageChannel.TELEGRAM,
        chatId,
        code,
      );
      return linked(account);
    } catch (error) {
      const { message, response } = error as AxiosError<{ reason?: string }>;
      const status = response?.status;
      const reason = response?.data?.reason;
      // Never the code itself in a log: it may still be good.
      const failure = `Failed to redeem a link code: ${message}`;

      if (!status || status >= 500) {
        this.logger.warn(failure);
        return LINK_UNREACHABLE;
      }
      const conflict = LINK_CONFLICTS[reason ?? ''];
      const invalid = reason === 'INVALID_LINK_CODE';
      // Anything else is ours to fix, such as a wrong key or address.
      if (conflict || invalid) this.logger.warn(failure);
      else this.logger.error(failure);

      if (conflict) return conflict;
      // Unless any code is answered, only something shaped like one is told it
      // failed. The API also takes spaces inside one.
      if (!answerAnyCode && !isLinkCodeShaped(code.replace(/\s/g, ''))) {
        return undefined;
      }
      return invalid ? BAD_CODE : LINK_FAILED;
    }
  }

  // One turn at a time in each chat. Telegraf handles the updates of a batch
  // at once, and two turns over the same history could both save a purchase.
  // A turn that outlives the handler timeout still holds its place.
  private inTurn(chatId: string, task: () => Promise<void>): Promise<void> {
    const result = (this.queues.get(chatId) ?? Promise.resolve()).then(task);
    const tail: Promise<unknown> = result
      .catch(() => undefined)
      .then(() => {
        if (this.queues.get(chatId) === tail) this.queues.delete(chatId);
      });
    this.queues.set(chatId, tail);
    return result;
  }

  private async send(ctx: Context, message: string): Promise<void> {
    try {
      await bounded(ctx.reply(message));
    } catch (error) {
      this.logger.error('Failed to send a message', (error as Error).message);
    }
  }

  // Stops the button's spinner.
  private async answerTap(ctx: Context): Promise<void> {
    try {
      await bounded(ctx.answerCbQuery());
    } catch (error) {
      this.logger.warn(`Failed to answer a tap: ${error}`);
    }
  }

  private async respond(
    ctx: Context,
    chatId: string,
    text: string,
    {
      before,
      failed,
      overtaken,
    }: {
      before?: () => Promise<void>;
      failed: string;
      overtaken?: () => boolean;
    },
  ): Promise<void> {
    // Sent apart from the handling: a reply that fails to arrive says nothing
    // about what was saved, and telling the owner otherwise would have him send
    // the expense again.
    const { reply, offer } = await this.answer(chatId, text, before, failed);
    if (reply === undefined) return;
    const keyboard = offer && paymentKeyboard(offer);
    try {
      if (keyboard && !overtaken?.()) {
        const sent = await bounded(
          ctx.reply(reply, { reply_markup: keyboard }),
        );
        await this.openQuestion(chatId, sent.message_id);
      } else {
        await bounded(ctx.reply(reply));
      }
    } catch (error) {
      this.logger.error('Failed to send reply', (error as Error).message);
      await this.sendNotice(ctx);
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
      await bounded(
        ctx.reply(
          'No pude enviarte la respuesta. Revisa el dashboard antes de repetir tu mensaje.',
        ),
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
  ): Promise<{ reply?: string; offer?: Card[] }> {
    try {
      await before?.();
      const { userId } = await this.financeApi.resolveUserByChannel(
        MessageChannel.TELEGRAM,
        chatId,
      );

      // A chat nobody linked gets silence, unless it sent what looks like a
      // code: without that, a bad code would look like a dead bot.
      if (!userId) {
        return isLinkCodeShaped(text)
          ? { reply: await this.link(chatId, text.trim()) }
          : {};
      }

      let offer: Card[] | undefined;
      const reply = await this.agent.handleMessage(userId, text, (rows) => {
        offer = rows;
      });
      return { reply, offer };
    } catch (error) {
      this.logger.error('Error handling message', (error as Error).message);
      return { reply: failed };
    }
  }
}
