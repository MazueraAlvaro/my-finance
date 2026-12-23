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
}

interface Month {
  id: number;
  monthExpenses: Array<{ id: number; expenseId: number; amount: number }>;
}

// Which lines the bot has already written in which month.
export interface MonthMarks {
  has(userId: number, month: string, expenseId: number): Promise<boolean>;
  set(userId: number, month: string, expenseId: number): Promise<void>;
}

const logger = new Logger('ExpenseWriter');

// Built from local components: an ISO string would move the day in UTC-5.
const firstOfMonth = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`;

const sameName = (a: string, b: string) =>
  a.trim().toLocaleLowerCase('es') === b.trim().toLocaleLowerCase('es');

// True if this call created the month, false if it was already there.
async function ensureMonth(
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

export async function registerExpense(
  api: FinanceApiService,
  marks: MonthMarks,
  input: RegisterExpenseInput,
): Promise<RegisterExpenseResult> {
  const { userId, amount, date, creditCardId } = input;
  const monthDate = firstOfMonth(date);

  const generatedNow = await ensureMonth(api, userId, monthDate);
  let month = (await api.getMonthByDate(userId, monthDate)) as Month;

  const lines = (await api.getExpenses(userId)) as ExpenseLine[];
  let line = lines.find((candidate) => sameName(candidate.name, input.name));
  const createdLine = !line;
  line ??= (await api.createExpense(userId, {
    name: input.name.trim(),
    description: 'Registrado desde Telegram',
    amount,
    isRecurring: false,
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
  // The API seeds a row with a projection, on generating the month or adding
  // the line, and nothing in the row tells it from real spending. The mark
  // does: without it this is the bot's first write of the line in the month,
  // which overwrites. A row born in this call is a seed whatever the mark says.
  // An unreadable mark throws: neither adding nor overwriting would be safe.
  const accumulated =
    row && !generatedNow && (await marks.has(userId, monthDate, lineId))
      ? row.amount
      : 0;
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

  const newMonthTotal = accumulated + amount;
  await api.updateMonthExpense(userId, month.id, row.id, {
    amount: newMonthTotal,
    // The cash rule's flag. An account purchase has already left the account;
    // a card one is paid later, with the statement.
    ...(creditCardId !== null
      ? { creditCard: true }
      : { creditCard: false, paid: true }),
  });

  // Only after the row is written, so that a retry of a failed write still
  // overwrites. From here on the purchase is registered: reporting a failure
  // would have it registered twice.
  try {
    await marks.set(userId, monthDate, lineId);
  } catch (error) {
    logger.warn(`Could not mark line ${lineId} in ${monthDate}: ${error}`);
  }

  // The API seeds future months and projects from the line's amount. Failing
  // here must not report the purchase as lost either.
  if (!createdLine) {
    try {
      await api.updateExpense(userId, lineId, { amount: newMonthTotal });
    } catch (error) {
      logger.warn(`Could not update the amount of line ${lineId}: ${error}`);
    }
  }

  return {
    monthExpenseId: row.id,
    expenseId: lineId,
    lineName: line.name,
    createdLine,
    newMonthTotal,
  };
}
