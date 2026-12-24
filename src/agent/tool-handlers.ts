// What each tool does against the API. Errors are thrown; describeFailure
// says what the owner can be told about them.

import { Logger } from '@nestjs/common';
import {
  cardConsumptionOf,
  cashPositionOf,
  statementMonthOf,
} from '../budget-figures/budget-figures';
import type {
  BudgetMonthDTO,
  CalendarMonth,
  CashPosition,
  MonthDTO,
  StatementMonth,
} from '../budget-figures/budget-figures.types';
import type { FinanceApiService } from '../finance-api/finance-api.service';
import {
  ensureMonth,
  firstOfMonth,
  MonthMarks,
  oneAtATime,
  registerExpense,
} from './expense-writer';

const logger = new Logger('ToolHandlers');

export type ToolArgs = Record<string, unknown>;

export const WRITE_TOOLS = ['register_expense', 'mark_expense_paid'];

export interface Card {
  id: number;
  name: string;
  bank: string;
  franchise: string;
  lastDigits: string;
  closingDay: number;
  isAccount: boolean;
  // Null on a card the owner has not hidden.
  archivedAt?: string | null;
}

// What a month row carries beyond the figures' needs.
interface MonthRow {
  id: number;
  expenseId: number;
  expense?: { name: string };
}

type MonthRead = Omit<MonthDTO, 'monthExpenses'> & {
  id: number;
  month: string; // YYYY-MM-DD
  monthExpenses: Array<MonthDTO['monthExpenses'][number] & MonthRow>;
};

// Failures that happen before the request leaves this machine.
const NEVER_SENT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'];

interface HttpFailure {
  message?: string;
  code?: string;
  config?: { method?: string };
  response?: { status: number };
}

// True unless it is certain that nothing changed: a write that got no answer,
// or a server error, may have been applied.
function mayHaveBeenApplied({ code, config, response }: HttpFailure) {
  if (!code && !config && !response) return false; // Raised by the bot itself.
  if (response && response.status < 500) return false;
  if (config?.method === 'get') return false;
  return !NEVER_SENT.includes(code ?? '');
}

export function describeFailure(tool: string, error: unknown) {
  const failure = error as HttpFailure;
  const reason = failure.message || 'Tool execution failed';
  if (!WRITE_TOOLS.includes(tool)) return { error: reason };

  const done = tool === 'register_expense' ? 'registered' : 'marked as paid';
  if (mayHaveBeenApplied(failure)) {
    return {
      outcome: 'unknown',
      error:
        `The API did not confirm (${reason}). It MAY have been ${done}. ` +
        'Do not try it again. Tell the user it may have been saved and to ' +
        'check the dashboard before sending it again.',
    };
  }
  return {
    outcome: 'not_registered',
    error: `It was not ${done}. ${reason}`,
  };
}

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

function integerArg(args: ToolArgs, key: string): number {
  const value = args[key];
  if (!isPositiveInteger(value)) {
    throw new Error(`${key} must be a positive integer, got ${String(value)}`);
  }
  return value;
}

// Local components: `new Date('2026-12-01')` is November 30 in UTC-5.
function parseDate(value: unknown): Date {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (parts) {
    const [, year, month, day] = parts.map(Number);
    const date = new Date(year, month - 1, day);
    if (date.getMonth() === month - 1 && date.getDate() === day) return date;
  }
  throw new Error(
    `date must be a real day as YYYY-MM-DD, got ${String(value)}`,
  );
}

// Models send null for an optional parameter they leave out.
const optionalDate = (value: unknown) =>
  value == null || value === '' ? new Date() : parseDate(value);

const calendarMonth = (date: Date): CalendarMonth => ({
  year: date.getFullYear(),
  month: date.getMonth() + 1,
});

const isNotFound = (error: unknown) =>
  (error as HttpFailure).response?.status === 404;

// The card list, read once per message: the API sends every card with all its
// transactions. A failed read is not kept. `onRead` sees each list that is.
// Hidden cards take no new charges, so only what reports on what is owed asks
// for them, with a reader of its own.
export function cardReader(
  api: FinanceApiService,
  userId: number,
  onRead?: (cards: Card[]) => void,
  includeArchived = false,
) {
  let read: Promise<Card[]> | undefined;
  return () => {
    read ??= (
      api.getCreditCards(userId, includeArchived) as Promise<Card[]>
    ).then(
      (cards) => {
        onRead?.(cards);
        return cards;
      },
      (error: unknown) => {
        read = undefined;
        throw error;
      },
    );
    return read;
  };
}

type CardReader = ReturnType<typeof cardReader>;

// Null when the month has not been generated.
async function findMonth(
  api: FinanceApiService,
  userId: number,
  monthDate: string,
): Promise<MonthRead | null> {
  try {
    return (await api.getMonthByDate(userId, monthDate)) as MonthRead;
  } catch (error) {
    if (!isNotFound(error)) throw error;
    return null;
  }
}

// The current month may not be generated yet, and without its rows nothing can
// be marked as paid and there is no cash to report. Other months are not
// created just by looking.
async function findOrGenerateMonth(
  api: FinanceApiService,
  userId: number,
  monthDate: string,
): Promise<MonthRead | null> {
  const month = await findMonth(api, userId, monthDate);
  if (month || monthDate !== firstOfMonth(new Date())) return month;
  // Queued with the registrations, which generate months too.
  await oneAtATime(userId, () => ensureMonth(api, userId, monthDate));
  return findMonth(api, userId, monthDate);
}

// Each budget month is read once, however many cards ask for it.
function budgetReader(api: FinanceApiService, userId: number) {
  const reads = new Map<string, Promise<BudgetMonthDTO>>();
  return ({ year, month }: CalendarMonth) => {
    const key = `${year}-${month}`;
    let read = reads.get(key);
    if (!read) {
      read = api.getBudgetMonth(userId, year, month) as Promise<BudgetMonthDTO>;
      reads.set(key, read);
    }
    return read;
  };
}

// The card's figures in every statement that can take a charge of this month.
function consumptionOf(
  budgetOf: ReturnType<typeof budgetReader>,
  cardId: number,
  statement: StatementMonth,
) {
  const months: CalendarMonth[] =
    statement.kind === 'exact'
      ? [statement]
      : [statement.first, statement.second];
  return Promise.all(
    months.map(async ({ year, month }) => ({
      year,
      month,
      figures: cardConsumptionOf(await budgetOf({ year, month }), cardId),
    })),
  );
}

export async function registerExpenseTool(
  api: FinanceApiService,
  marks: MonthMarks,
  userId: number,
  args: ToolArgs,
  listCards: CardReader,
) {
  const name = typeof args.name === 'string' ? args.name.trim() : '';
  if (!name) throw new Error('name is required');
  const amount = integerArg(args, 'amount');
  const expenseTypeId = integerArg(args, 'expenseTypeId');
  const date = parseDate(args.date);
  const paidWith = (
    typeof args.paidWith === 'number' ? `${args.paidWith}` : args.paidWith
  ) as string | undefined;

  // Never guessed: it decides which month the money leaves in.
  let card: Card | undefined;
  if (paidWith?.trim().toLowerCase() !== 'cuenta') {
    card = (await listCards()).find(
      (candidate) => String(candidate.id) === String(paidWith).trim(),
    );
    if (!card) {
      throw new Error(
        `paidWith "${paidWith}" is neither "cuenta" nor the id of a card or ` +
          'account. Ask the user where the money came from.',
      );
    }
    // Money moved from an account row leaves now: it is cash.
    if (card.isAccount) card = undefined;
  }

  const monthDate = firstOfMonth(date);
  const cashNow = async (): Promise<CashPosition | null> => {
    const month = await findMonth(api, userId, monthDate);
    return month && cashPositionOf(month);
  };
  // Only a figure: failing to read it must not stop the registration.
  const cashBefore = await cashNow().catch(() => null);

  const written = await registerExpense(api, marks, {
    userId,
    name,
    amount,
    date,
    creditCardId: card?.id ?? null,
    expenseTypeId,
  });
  const registered = {
    registered: true,
    ...written,
    amount,
    date: args.date,
    paidWith: card?.name ?? 'cuenta',
  };

  // The purchase is saved by now: a failed read must not read as a failure.
  try {
    const budgetOf = budgetReader(api, userId);
    const statement = card ? statementMonthOf(date, card.closingDay) : null;
    return {
      ...registered,
      cashBefore,
      cashAfter: await cashNow(),
      freeAmount: (await budgetOf(calendarMonth(date))).freeAmount,
      statement,
      consumption:
        card && statement
          ? await consumptionOf(budgetOf, card.id, statement)
          : null,
    };
  } catch (error) {
    return {
      ...registered,
      figuresUnavailable:
        'It was registered, but the figures could not be read: ' +
        (error as Error).message,
    };
  }
}

// What the reply needs to know of a row, whatever becomes of the write.
export interface SeenRows {
  rowNames: Map<number, string>;
  // The amount a row had before being given another one.
  replaced: Map<number, number>;
}

export async function markExpensePaid(
  api: FinanceApiService,
  marks: MonthMarks,
  userId: number,
  args: ToolArgs,
  seen: SeenRows,
) {
  const monthId = integerArg(args, 'monthId');
  const monthExpenseId = integerArg(args, 'monthExpenseId');
  // What was really paid replaces the estimate in the row.
  const amount = args.amount == null ? undefined : integerArg(args, 'amount');

  // Queued with the registrations, which read and write the same marks.
  return oneAtATime(userId, async () => {
    // The ids come from the model: a row it picked wrongly must at least be
    // named, and one that is not of this month is not written.
    const month = (await api.getMonthById(userId, monthId)) as MonthRead | null;
    const row = month?.monthExpenses?.find(({ id }) => id === monthExpenseId);
    if (!month || !row) {
      throw new Error(
        `Row ${monthExpenseId} is not in month ${monthId}. Look it up with ` +
          'list_month_expenses.',
      );
    }
    const name = row.expense?.name;
    if (name) seen.rowNames.set(monthExpenseId, name);
    // A row of the bot holds a total of purchases: overwriting it must show.
    const changes = amount !== undefined && amount !== row.amount;
    if (changes) seen.replaced.set(monthExpenseId, row.amount);
    else seen.replaced.delete(monthExpenseId);

    // From here the row is not the API's projection any more, and a later
    // purchase on its line must add to it. Until the new amount is confirmed, a
    // row nothing has written keeps its seed as the mark, as in a registration:
    // still holding it, the write never landed.
    const monthDate = `${String(month.month).slice(0, 7)}-01`;
    const mark = await marks.get(userId, monthDate, row.expenseId);
    const unwritten = mark === null || mark === row.amount;
    await marks.set(
      userId,
      monthDate,
      row.expenseId,
      unwritten && changes ? row.amount : 'done',
    );

    await api.updateMonthExpense(userId, monthId, monthExpenseId, {
      paid: true,
      ...(amount !== undefined ? { amount } : {}),
    });

    // Marked by now: a mark left pending still reads right.
    try {
      await marks.set(userId, monthDate, row.expenseId, 'done');
    } catch (error) {
      logger.warn(`Could not mark line ${row.expenseId}: ${error}`);
    }
    return { markedPaid: true, name };
  });
}

export async function listMonthExpenses(
  api: FinanceApiService,
  userId: number,
  args: ToolArgs,
) {
  const monthDate = firstOfMonth(optionalDate(args.date));
  const month = await findOrGenerateMonth(api, userId, monthDate);
  if (!month) return { monthGenerated: false, expenses: [] };

  return {
    monthId: month.id,
    expenses: month.monthExpenses.map((row) => ({
      monthExpenseId: row.id,
      name: row.expense?.name,
      amount: row.amount,
      paid: row.paid,
      creditCard: row.creditCard,
      creditCardId: row.creditCardId,
    })),
  };
}

export async function budgetStatus(
  api: FinanceApiService,
  userId: number,
  args: ToolArgs,
  listAllCards: CardReader,
) {
  const date = optionalDate(args.date);
  const budgetOf = budgetReader(api, userId);
  // Before the budget: generating the month changes what the budget reads.
  const month = await findOrGenerateMonth(api, userId, firstOfMonth(date));
  const [budget, cards] = await Promise.all([
    budgetOf(calendarMonth(date)),
    // A hidden card still owes what it owes.
    listAllCards(),
  ]);

  return {
    month: calendarMonth(date),
    cash: month && cashPositionOf(month),
    freeAmount: budget.freeAmount,
    cards: await Promise.all(
      cards
        .filter((card) => !card.isAccount)
        .map(async (card) => {
          const statement = statementMonthOf(date, card.closingDay);
          return {
            creditCardId: card.id,
            name: card.name,
            hidden: !!card.archivedAt,
            statement,
            consumption: await consumptionOf(budgetOf, card.id, statement),
          };
        }),
    ),
  };
}

export async function getCardsAndAccounts(
  api: FinanceApiService,
  userId: number,
  listCards: CardReader,
) {
  const [rows, types] = await Promise.all([
    listCards(),
    api.getExpenseTypes(userId) as Promise<Array<{ id: number; name: string }>>,
  ]);

  return {
    cards: rows
      .filter((row) => !row.isAccount)
      // The API sends each card with its transactions; they stay out.
      .map(({ id, name, bank, franchise, lastDigits, closingDay }) => ({
        id,
        name,
        bank,
        franchise,
        lastDigits,
        closingDay,
      })),
    // Paying from any of these is paying from "cuenta".
    accounts: rows
      .filter((row) => row.isAccount)
      .map(({ id, name }) => ({ id, name })),
    expenseTypes: types.map(({ id, name }) => ({ id, name })),
  };
}
