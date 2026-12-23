// Writes an expense the way the dashboard writes one: an expense line plus its
// row in the month, so every screen and the budget already read it.

import { Logger } from '@nestjs/common';
import type { FinanceApiService } from '../finance-api/finance-api.service';

export interface RegisterExpenseInput {
  userId: number;
  // The line: one per kind and payment medium ("Mercado VISA BdO").
  name: string;
  amount: number;
  date: Date;
  // Null when the money comes out of an account.
  creditCardId: number | null;
  expenseTypeId: number;
}

export interface RegisterExpenseResult {
  monthExpenseId: number;
  expenseId: number;
  lineName: string;
  createdLine: boolean;
  newMonthTotal: number;
}

interface ExpenseLine {
  id: number;
  name: string;
  description: string;
  creditCardId: number | null;
}

interface Month {
  id: number;
  monthExpenses: Array<{ id: number; expenseId: number; amount: number }>;
}

// What the bot knows of its writes to a line in a month: 'done' once the row
// holds real spending, or the amount the row had before a first write that has
// not been confirmed.
export type MonthMark = number | 'done';

export interface MonthMarks {
  get(
    userId: number,
    month: string,
    expenseId: number,
  ): Promise<MonthMark | null>;
  set(
    userId: number,
    month: string,
    expenseId: number,
    mark: MonthMark,
  ): Promise<void>;
}

const logger = new Logger('ExpenseWriter');

// The stamp on the lines the bot creates, and the only ones it writes to.
const BOT_LINE = 'Registrado desde Telegram';

// The last write queued for each user.
const queues = new Map<number, Promise<unknown>>();

// A registration reads a row and writes it back, and the API has no increment:
// two at once would lose one. Generating a month is a check and then an insert
// with nothing unique behind it: two at once could create it twice. One bot
// process polls Telegram, so queueing in memory is enough. Not reentrant: a
// queued task that queues another for the same user waits for itself.
export function oneAtATime<T>(
  userId: number,
  task: () => Promise<T>,
): Promise<T> {
  const result = (queues.get(userId) ?? Promise.resolve()).then(task);
  const tail: Promise<unknown> = result
    .catch(() => undefined)
    .then(() => {
      if (queues.get(userId) === tail) queues.delete(userId);
    });
  queues.set(userId, tail);
  return result;
}

// The bot's line for this name and medium, undefined if it has to be created.
// A row keeps its line's card, so a line of another medium is another line.
// A line declared by the owner is refused: writing to it would replace a
// figure that nothing can restore.
function findLine(
  lines: ExpenseLine[],
  { name, creditCardId }: RegisterExpenseInput,
): ExpenseLine | undefined {
  const matches = lines.filter(
    (line) =>
      sameName(line.name, name) && (line.creditCardId ?? null) === creditCardId,
  );
  const own = matches.find((line) => line.description === BOT_LINE);
  if (!own && matches.length > 0) {
    throw new Error(
      `"${matches[0].name}" does not have the description "${BOT_LINE}", so ` +
        'the bot does not write to it. Nothing was written. If it is a line ' +
        'of the bot whose description was edited, setting it back to exactly ' +
        `"${BOT_LINE}" in the dashboard re-enables it. Otherwise register ` +
        'under another name, or mark it as paid if this is its payment.',
    );
  }
  return own;
}

// Built from local components: an ISO string would move the day in UTC-5.
export const firstOfMonth = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`;

const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase('es') === b.trim().toLocaleLowerCase('es');

// True if this call created the month, false if it was already there.
export async function ensureMonth(
  api: FinanceApiService,
  userId: number,
  month: string,
): Promise<boolean> {
  try {
    await api.generateMonth(userId, month);
    return true;
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response
      ?.status;
    if (status !== 403) throw error;
    return false;
  }
}

export function registerExpense(
  api: FinanceApiService,
  marks: MonthMarks,
  input: RegisterExpenseInput,
): Promise<RegisterExpenseResult> {
  return oneAtATime(input.userId, () => write(api, marks, input));
}

async function write(
  api: FinanceApiService,
  marks: MonthMarks,
  input: RegisterExpenseInput,
): Promise<RegisterExpenseResult> {
  const { userId, amount, date, creditCardId } = input;
  const monthDate = firstOfMonth(date);

  const lines = (await api.getExpenses(userId)) as ExpenseLine[];
  // Before anything is written, so that a refusal leaves no trace.
  let line = findLine(lines, input);

  const generatedNow = await ensureMonth(api, userId, monthDate);
  let month = (await api.getMonthByDate(userId, monthDate)) as Month;

  const createdLine = !line;
  line ??= (await api.createExpense(userId, {
    name: input.name.trim(),
    description: BOT_LINE,
    // The API seeds the row with this amount. At 0 the row can show whether
    // the first write landed; it gets the real total once it is written.
    amount: 0,
    // The API's convention: MONTHLY goes with isRecurring.
    isRecurring: true,
    dueDay: date.getDate(),
    startAt: monthDate,
    expenseType: input.expenseTypeId,
    // Projectable, or the year view would overstate what is left (design 7.9).
    frequency: 'MONTHLY',
    projectable: true,
    ...(creditCardId !== null ? { creditCardId } : {}),
  })) as ExpenseLine;

  const lineId = line.id;
  const findRow = () =>
    month.monthExpenses.find((candidate) => candidate.expenseId === lineId);

  let row = findRow();
  // Read before anything else changes. Unreadable throws: neither adding nor
  // overwriting would be safe.
  const mark = await marks.get(userId, monthDate, lineId);
  const bornNow = !row || generatedNow;
  if (!row) {
    await api.addExpenseToMonth(userId, month.id, lineId);
    month = (await api.getMonthByDate(userId, monthDate)) as Month;
    row = findRow();
    if (!row) {
      throw new Error(
        `Line ${lineId} is not in month ${month.id} after adding`,
      );
    }
  }

  // The API seeds a row with a projection, and nothing in the row tells it from
  // real spending. It is overwritten when it was born in this call, when the
  // bot never wrote it, or when it still holds the amount it had before a first
  // write that was not confirmed: that write never landed. Otherwise add.
  const replaces = bornNow || mark === null || mark === row.amount;
  const newMonthTotal = replaces ? amount : row.amount + amount;

  // A pending write is told apart by the row moving off its seed, which it
  // cannot do if the purchase equals the seed (a fixed price, seeded with that
  // very price every month). Move the seed one peso up first. Not down to 0: if
  // the write then fails and is never resent, the row must not read low.
  if (replaces && row.amount === amount) {
    row.amount = amount + 1;
    await api.updateMonthExpense(userId, month.id, row.id, {
      amount: row.amount,
    });
  }

  // Saved before the row is written, so that a write that lands but times out
  // is still known. A replacing write keeps the seed, for the row to show
  // whether it landed. When adding, the mark is 'done' and never a new seed:
  // a failure would then make the next write replace real spending. The
  // purchase is not written yet, so a mark that cannot be saved fails the call.
  if (replaces || mark !== 'done') {
    await marks.set(userId, monthDate, lineId, replaces ? row.amount : 'done');
  }

  await api.updateMonthExpense(userId, month.id, row.id, {
    amount: newMonthTotal,
    // The cash rule's flag. An account purchase has already left the account;
    // a card one is paid later, with the statement.
    ...(creditCardId !== null
      ? { creditCard: true }
      : { creditCard: false, paid: true }),
  });

  // From here on the purchase is registered: reporting a failure would have it
  // registered twice. A mark left pending still reads right.
  try {
    await marks.set(userId, monthDate, lineId, 'done');
  } catch (error) {
    logger.warn(`Could not mark line ${lineId} in ${monthDate}: ${error}`);
  }

  // The API seeds future months and projects from the line's amount. Failing
  // here must not report the purchase as lost either.
  try {
    await api.updateExpense(userId, lineId, { amount: newMonthTotal });
  } catch (error) {
    logger.warn(`Could not update the amount of line ${lineId}: ${error}`);
  }

  return {
    monthExpenseId: row.id,
    expenseId: lineId,
    lineName: line.name,
    createdLine,
    newMonthTotal,
  };
}
