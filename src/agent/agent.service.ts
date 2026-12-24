import { Injectable, Logger } from '@nestjs/common';
import { ConversationService } from 'src/conversation/conversation.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { LlmService } from 'src/llm/llm.service';
import Anthropic from '@anthropic-ai/sdk';
import { shouldAlert } from 'src/budget-figures/budget-figures';
import type {
  CalendarMonth,
  CashPosition,
  StatementMonth,
} from 'src/budget-figures/budget-figures.types';
import { agentTools } from './agent.tools';
import { firstOfMonth } from './expense-writer';
import {
  buildReply,
  pesos,
  planShortNotice,
  Registration,
  ReplyFigures,
} from './reply';
import { MonthMarksService } from './month-marks.service';
import {
  budgetStatus,
  Card,
  cardReader,
  describeFailure,
  getCardsAndAccounts,
  listMonthExpenses,
  markExpensePaid,
  registerExpenseTool,
  ToolArgs,
  WRITE_TOOLS,
} from './tool-handlers';

const MAX_ITERATIONS = 5;

// Without the mark the API cannot tell an account from a card (design 7.5), and
// nothing here may guess it from a name. Only the owner can set it.
const NO_ACCOUNT_MARKED =
  '⚠️ Ninguna fila está marcada como cuenta, así que las trato todas como ' +
  'tarjetas de crédito, también las que sean cuentas de ahorros. Si pagaste ' +
  'por transferencia o débito, elige «De la cuenta», no el nombre de la ' +
  'cuenta; si ya quedó como tarjeta, corrígelo en el dashboard. Se arregla ' +
  'marcando esas filas como cuenta (isAccount) en el API o la base de datos: ' +
  'la web todavía no lo permite.';

export function buildSystemPrompt(): string {
  const now = new Date();
  // Local components: an ISO string names tomorrow after 19:00 in UTC-5.
  const day = String(now.getDate()).padStart(2, '0');
  const today = `${firstOfMonth(now).slice(0, 8)}${day}`;
  return `Eres "Mis Finanzas", el asistente de gastos de una sola persona. Haces tres cosas: registrar gastos, marcar como pagado un gasto que ya estaba en el mes y contar cómo va el mes.

Registrar un gasto (\`register_expense\`):
- Lo único que preguntas es de dónde salió la plata, si no lo dijo. Nunca lo supongas.
- La fecha (hoy, si no dice otra), la línea y el tipo los asumes sin preguntar; la respuesta se los dice para que corrija.
- Cada línea es un tipo de gasto en un medio de pago ("Mercado VISA BdO", "Mercado cuenta"). Usa el mismo nombre para el mismo gasto.
- Los ids de tarjetas, cuentas y tipos salen de \`get_cards_and_accounts\`.
- Solo está registrado lo que \`register_expense\` confirmó. Nunca digas que anotaste algo sin haberla llamado.
- La confirmación y sus cifras las escribe el sistema y van antes de tu texto. No las repitas ni las recalcules: escribe solo lo demás que quede por contestar o preguntar, y nada si no queda nada.
- Si una herramienta devuelve un error, haz lo que el error dice.

Preguntar de dónde salió la plata:
- Cada vez que vayas a preguntarlo, llama antes \`get_cards_and_accounts\` con askingPayment: true. Es lo único que muestra los botones.
- Pregunta por un solo gasto a la vez.
- Un botón de tarjeta llega como "Con la tarjeta VISA (id 3)": paidWith es el número del id, 3, no el texto. El de la cuenta llega como "cuenta": paidWith es "cuenta".

Marcar pagado ("ya pagué el arriendo"): busca la fila con \`list_month_expenses\` y márcala con \`mark_expense_paid\`. No lo registres como gasto nuevo. La confirmación la escribe el sistema y va antes de tu texto: no la repitas.

Cómo va el mes: usa \`budget_status\`, y \`list_month_expenses\` para lo que falta por pagar.
- Para cualquier pregunta sobre el mes llama \`budget_status\` antes de contestar, aunque creas saber la respuesta. Nunca cites cifras de un mensaje anterior: pueden haber cambiado.
- cash.cashLeft positivo es lo que sobra de lo recibido; negativo, lo que falta. freeAmount es otra cifra: lo libre según el plan del mes.
- En las tarjetas, declared y baseline (lo que suele pagarse) no se suman. Con baseline 0 no hay histórico. Con figures null no hay cifras, que no es cero.
- Si el extracto es un rango, nombra los dos meses ("enero o febrero, según el corte"), nunca uno solo.

Responde en español, breve y directo, con montos como $80.000.
Hoy es ${today}.`;
}

// The part of register_expense's result that the reply is composed from.
type Registered = Registration & {
  cashBefore?: CashPosition | null;
  cashAfter?: CashPosition | null;
  freeAmount?: number;
  statement?: StatementMonth | null;
  consumption?: ReplyFigures['consumption'] | null;
  figuresUnavailable?: string;
};

// What a turn did, for the reply that the code writes.
interface Turn {
  registered: Array<Registered & { expenseTypeId: number }>;
  // Attempts that did not register, or may have.
  failed: Array<{ name: string; amount: number; unknown: boolean }>;
  // What else the code has to say.
  notes: string[];
  // Whether a write may or may not have been applied.
  inDoubt: boolean;
  // Names of the rows listed, by id.
  rowNames: Map<number, string>;
  // The amount a row had before a mark gave it another one, by id.
  replaced: Map<number, number>;
  // The months asked about that do not close, by `year-month`.
  askedShort: Map<string, CalendarMonth & { freeAmount: number }>;
  // The card list was read and no row of it is marked as an account.
  noAccountMarked: boolean;
  // For the log: the tools called, how budget_status went, and whether the
  // owner was told that a month does not close.
  calls: string[];
  budgetStatus: 'no' | 'ok' | 'failed';
  shortNotice: boolean;
}

const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase('es') === b.trim().toLocaleLowerCase('es');

// The attempts that did not register, or may have.
function failureLines(turn: Turn): string[] {
  const lines: string[] = [];
  // A failed attempt that was then retried successfully is not news.
  const retries = [...turn.registered];
  for (const attempt of turn.failed) {
    const retry = retries.findIndex(
      (result) =>
        result.amount === attempt.amount &&
        sameName(result.lineName, attempt.name),
    );
    if (retry >= 0 && !attempt.unknown) {
      retries.splice(retry, 1);
      continue;
    }
    const what = `${pesos(attempt.amount)} en «${attempt.name}»`;
    lines.push(
      attempt.unknown
        ? `El registro de ${what} puede haber quedado guardado. Revisa el dashboard antes de enviarlo de nuevo.`
        : `El intento de registrar ${what} no se guardó.`,
    );
  }
  return lines;
}

function record(
  turn: Turn,
  block: Anthropic.ToolUseBlock,
  result: unknown,
): void {
  const args = block.input as ToolArgs;
  const { registered, outcome, markedPaid, expenses, month, freeAmount } =
    result as {
      registered?: boolean;
      outcome?: string;
      markedPaid?: boolean;
      expenses?: Array<{ monthExpenseId: number; name?: string }>;
      month?: CalendarMonth;
      freeAmount?: number;
    };

  if (outcome === 'unknown') turn.inDoubt = true;
  turn.calls.push(block.name);
  if (block.name === 'budget_status') {
    if (month) turn.budgetStatus = 'ok';
    else if (turn.budgetStatus === 'no') turn.budgetStatus = 'failed';
  }

  for (const row of expenses ?? []) {
    if (row.name) turn.rowNames.set(row.monthExpenseId, row.name);
  }

  if (block.name === 'register_expense') {
    if (registered) {
      turn.registered.push({
        ...(result as Registered),
        expenseTypeId: args.expenseTypeId as number,
      });
    } else {
      turn.failed.push({
        name: String(args.name),
        amount: Number(args.amount),
        unknown: outcome === 'unknown',
      });
    }
  }

  if (block.name === 'mark_expense_paid') {
    const id = args.monthExpenseId as number;
    const name = turn.rowNames.get(id);
    const what = name ? `«${name}»` : 'un gasto';
    const before = turn.replaced.get(id);
    // Validated by the handler: it did not write anything else.
    const amount =
      typeof args.amount === 'number'
        ? ` por ${pesos(args.amount)}` +
          (before === undefined ? '' : ` (antes ${pesos(before)})`)
        : '';
    if (markedPaid) turn.notes.push(`Marqué ${what} como pagado${amount}.`);
    else if (outcome === 'unknown') {
      turn.notes.push(
        `No sé si ${what} quedó como pagado${amount}. Revisa el dashboard.`,
      );
    } else turn.notes.push(`No pude marcar ${what} como pagado.`);
  }

  if (block.name === 'budget_status' && month && freeAmount! < 0) {
    turn.askedShort.set(`${month.year}-${month.month}`, {
      ...month,
      freeAmount: freeAmount!,
    });
  }
}

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly llm: LlmService,
    private readonly conversation: ConversationService,
    private readonly financeApi: FinanceApiService,
    private readonly marks: MonthMarksService,
  ) {}

  // askPayment is called when the reply asks where the money came from, with
  // the card and account rows the channel can offer.
  async handleMessage(
    userId: number,
    userMessage: string,
    askPayment?: (rows: Card[]) => void,
  ): Promise<string> {
    const turn: Turn = {
      registered: [],
      failed: [],
      notes: [],
      inDoubt: false,
      rowNames: new Map(),
      replaced: new Map(),
      askedShort: new Map(),
      noAccountMarked: false,
      calls: [],
      budgetStatus: 'no',
      shortNotice: false,
    };
    let reply: string | undefined;
    try {
      reply = await this.runTurn(userId, userMessage, turn, askPayment);
      return reply;
    } finally {
      this.logTurn(turn, reply);
    }
  }

  // A question about the month answered without budget_status quotes figures
  // from the history and skips the notice, and nothing can force the call: this
  // is what shows how often. Never the text of either side.
  private logTurn(turn: Turn, reply: string | undefined): void {
    const yesNo = (value: boolean) => (value ? 'yes' : 'no');
    this.logger.log(
      `Turn: tools=${turn.calls.join(',') || 'none'} ` +
        `budget_status=${turn.budgetStatus} ` +
        `shortNotice=${yesNo(turn.shortNotice)} ` +
        `amountInReply=${yesNo(/\$\s?\d/.test(reply ?? ''))}`,
    );
  }

  private async runTurn(
    userId: number,
    userMessage: string,
    turn: Turn,
    askPayment?: (rows: Card[]) => void,
  ): Promise<string> {
    const history = await this.conversation.getHistory(String(userId));
    const messages: Anthropic.MessageParam[] = [
      ...history,
      { role: 'user', content: userMessage },
    ];

    // Whether something was, or may have been, saved in this message, and the
    // write tools whose outcome is unknown: those are not run again.
    let wrote = false;
    // The rows to offer, once the model says it is asking for the payment.
    let offer: Card[] | undefined;
    const unconfirmed = new Set<string>();

    const checkAccountMarks = (rows: Card[]) => {
      // A hidden account row must not vouch for the rows still in use.
      const cards = rows.filter((card) => !card.archivedAt);
      // With no rows there is nothing to mistake for a card.
      if (cards.length === 0 || cards.some((card) => card.isAccount)) return;
      // Both readers come through here: said and logged once.
      if (turn.noAccountMarked) return;
      turn.noAccountMarked = true;
      this.logger.error(
        `User ${userId}: none of the ${cards.length} card rows has isAccount. ` +
          'Any savings account among them is being treated as a credit card.',
      );
    };
    // What can be paid with, and what is owed, hidden cards included.
    const listCards = cardReader(this.financeApi, userId, checkAccountMarks);
    const listAllCards = cardReader(
      this.financeApi,
      userId,
      checkAccountMarks,
      true,
    );

    let iterations = 0;
    while (iterations < MAX_ITERATIONS) {
      iterations++;

      let response: Anthropic.Message;
      try {
        response = await this.llm.chat(
          buildSystemPrompt(),
          messages,
          agentTools,
        );
      } catch (error) {
        if (!wrote) throw error;
        return this.closeAfterWrite(userId, userMessage, turn);
      }
      messages.push({ role: 'assistant', content: response.content });

      if (response.stop_reason !== 'tool_use') {
        const textBlock = response.content.find(
          (b): b is Anthropic.TextBlock => b.type === 'text',
        );
        // The figures of a registration are composed here; whatever else the
        // model has to say follows them.
        if (turn.registered.length > 0) {
          const rest = textBlock?.text ?? '';
          return this.reportRegistrations(userId, userMessage, turn, rest);
        }
        if (!textBlock?.text && wrote) {
          return this.closeAfterWrite(userId, userMessage, turn, false);
        }
        // What did not register and what was marked are said by the code,
        // whatever the model makes of them.
        const done = [...failureLines(turn), ...turn.notes];
        const notices = await this.notices(userId, turn);
        const said =
          textBlock?.text ||
          (done.length > 0 ? '' : 'Lo siento, no pude procesar tu mensaje.');
        const reply = [...done, ...(said ? [said] : []), ...notices].join(
          '\n\n',
        );
        await this.conversation.addMessages(String(userId), [
          { role: 'user', content: userMessage },
          {
            role: 'assistant',
            content:
              done.length + notices.length > 0 ? reply : response.content,
          },
        ]);
        // Never after a write: a button would invite saving it again.
        if (offer && !wrote) askPayment?.(offer);
        return reply;
      }

      const toolUseBlocks = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of toolUseBlocks) {
        const result = unconfirmed.has(block.name)
          ? {
              outcome: 'not_attempted',
              error:
                'Not run: an earlier call of this tool may already have been ' +
                'saved. Tell the user to check the dashboard first.',
            }
          : await this.executeTool(
              userId,
              block,
              listCards,
              listAllCards,
              turn,
            );
        const { outcome, error } = result as {
          outcome?: string;
          error?: string;
        };
        if (
          block.name === 'get_cards_and_accounts' &&
          (block.input as ToolArgs).askingPayment === true &&
          !error
        ) {
          // Already read by that call: this is the same answer.
          offer = await listCards();
        }
        if (outcome === 'unknown') unconfirmed.add(block.name);
        if (
          WRITE_TOOLS.includes(block.name) &&
          (outcome === undefined || outcome === 'unknown')
        ) {
          wrote = true;
        }
        record(turn, block, result);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: JSON.stringify(result),
        });
      }
      messages.push({ role: 'user', content: toolResults });
    }

    if (wrote) return this.closeAfterWrite(userId, userMessage, turn);
    return 'Lo siento, no pude completar la operación.';
  }

  // One block per purchase, then what else happened, in the code's words.
  private async reportRegistrations(
    userId: number,
    userMessage: string,
    turn: Turn,
    rest: string,
  ): Promise<string> {
    const today = new Date();
    const thisMonth = firstOfMonth(today).slice(0, 8);
    // The warning is about making it to the end of the current month.
    const alerting = await this.alertFor(
      userId,
      turn.registered.filter((result) => result.date.startsWith(thisMonth)),
    );

    const unasked = await this.planShortFor(userId, turn, thisMonth);

    const blocks: string[] = [];
    for (const result of turn.registered) {
      const figures: ReplyFigures | null = result.figuresUnavailable
        ? null
        : {
            freeAmount: result.freeAmount!,
            cashBefore: result.cashBefore?.cashLeft ?? null,
            cashAfter: result.cashAfter?.cashLeft ?? null,
            statement: result.statement ?? null,
            consumption: result.consumption ?? [],
            alert: result === alerting,
            planShort: result === unasked,
          };
      const expenseTypeName = result.createdLine
        ? await this.typeName(userId, result.expenseTypeId)
        : undefined;
      blocks.push(buildReply({ ...result, expenseTypeName }, figures, today));
    }

    blocks.push(...failureLines(turn));
    blocks.push(...turn.notes);
    if (rest) blocks.push(rest);
    blocks.push(...(await this.notices(userId, turn)));

    const reply = blocks.join('\n\n');
    await this.conversation.addMessages(String(userId), [
      { role: 'user', content: userMessage },
      { role: 'assistant', content: reply },
    ]);
    return reply;
  }

  // What the code adds after everything else.
  private async notices(userId: number, turn: Turn): Promise<string[]> {
    const notices = await this.askedNotices(userId, turn);
    if (turn.noAccountMarked) notices.push(NO_ACCOUNT_MARKED);
    return notices;
  }

  // Said whenever the month is asked about, whether or not it was said before.
  private async askedNotices(userId: number, turn: Turn): Promise<string[]> {
    const notices: string[] = [];
    for (const { freeAmount, ...month } of turn.askedShort.values()) {
      const prefix = `${month.year}-${String(month.month).padStart(2, '0')}-`;
      const given = turn.registered.some(
        (result) =>
          result.paidWith === 'cuenta' &&
          result.date.startsWith(prefix) &&
          !result.figuresUnavailable &&
          result.freeAmount! < 0,
      );
      notices.push(planShortNotice(freeAmount, month, new Date(), given));
      turn.shortNotice = true;
      await this.conversation.markPlanShortTold(userId, month);
    }
    return notices;
  }

  // Unasked, it is said once: the purchase to hang it on, if this is the turn
  // that finds the current month short.
  private async planShortFor(
    userId: number,
    turn: Turn,
    thisMonth: string,
  ): Promise<Registered | undefined> {
    const last = turn.registered
      .filter(
        (result) =>
          result.date.startsWith(thisMonth) && !result.figuresUnavailable,
      )
      .at(-1);
    if (!last || last.freeAmount! >= 0) return undefined;

    const [year, month] = last.date.split('-').map(Number);
    // The answer to a question in this same message already says it.
    if (turn.askedShort.has(`${year}-${month}`)) return undefined;
    if (await this.conversation.wasPlanShortTold(userId, { year, month })) {
      return undefined;
    }
    await this.conversation.markPlanShortTold(userId, { year, month });
    turn.shortNotice = true;
    return last;
  }

  // The purchase to hang the warning on, if it is due. One position for the
  // turn: before the first purchase that was read, after the last.
  private async alertFor(
    userId: number,
    current: Registered[],
  ): Promise<Registered | undefined> {
    const read = current.filter((result) => result.cashAfter);
    const last = read.at(-1);
    const after = last?.cashAfter;
    if (!after) return undefined;
    // With no reading from before, a crossing cannot be told apart from a
    // month that was already short: only the once-a-day rule applies.
    const before = read[0].cashBefore ?? after;
    const alertedToday = await this.conversation.wasAlertedToday(userId);
    if (!shouldAlert(before, after, alertedToday)) return undefined;
    await this.conversation.markAlertedToday(userId);
    return last;
  }

  // Only a label: the purchase is saved whether or not it can be read.
  private async typeName(
    userId: number,
    typeId: number,
  ): Promise<string | undefined> {
    try {
      const types = (await this.financeApi.getExpenseTypes(userId)) as Array<{
        id: number;
        name: string;
      }>;
      return types.find((type) => type.id === typeId)?.name;
    } catch (error) {
      this.logger.warn(`Could not read the expense types: ${error}`);
      return undefined;
    }
  }

  // The turn broke after a write. An error here would invite sending the
  // message again, and saving the expense twice.
  private async closeAfterWrite(
    userId: number,
    userMessage: string,
    turn: Turn,
    // False when the model finished and only had nothing to add.
    cutShort = true,
  ): Promise<string> {
    // What is known to be saved is said; only the rest is in doubt.
    if (turn.registered.length > 0) {
      return this.reportRegistrations(
        userId,
        userMessage,
        turn,
        'No pude terminar el resto de tu mensaje. Revisa el dashboard antes de repetirlo.',
      );
    }
    const blocks = [...failureLines(turn), ...turn.notes];
    // Doubt only where there is some: sending the owner to check something
    // that is known to be saved helps nobody.
    if (turn.notes.length === 0 || turn.inDoubt) {
      blocks.push(
        'No pude terminar la respuesta, pero el cambio pudo haber quedado ' +
          'guardado. Revisa el dashboard antes de enviarlo de nuevo.',
      );
    } else if (cutShort) {
      blocks.push('No pude terminar el resto de tu mensaje.');
    }
    blocks.push(...(await this.notices(userId, turn)));
    const reply = blocks.join('\n\n');
    await this.conversation.addMessages(String(userId), [
      { role: 'user', content: userMessage },
      { role: 'assistant', content: reply },
    ]);
    return reply;
  }

  private async executeTool(
    userId: number,
    block: Anthropic.ToolUseBlock,
    listCards: ReturnType<typeof cardReader>,
    listAllCards: ReturnType<typeof cardReader>,
    turn: Turn,
  ): Promise<unknown> {
    const args = block.input as ToolArgs;
    this.logger.debug(`Executing tool: ${block.name}`, args);

    try {
      switch (block.name) {
        case 'register_expense':
          return await registerExpenseTool(
            this.financeApi,
            this.marks,
            userId,
            args,
            listCards,
          );

        case 'mark_expense_paid':
          return await markExpensePaid(
            this.financeApi,
            this.marks,
            userId,
            args,
            turn,
          );

        case 'budget_status':
          return await budgetStatus(
            this.financeApi,
            userId,
            args,
            listAllCards,
          );

        case 'list_month_expenses':
          return await listMonthExpenses(this.financeApi, userId, args);

        case 'get_cards_and_accounts':
          return await getCardsAndAccounts(this.financeApi, userId, listCards);

        default:
          return { error: `Unknown tool: ${block.name}` };
      }
    } catch (error) {
      this.logger.error(`Tool ${block.name} failed`, (error as Error).message);
      return describeFailure(block.name, error);
    }
  }
}
