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
  // A row holds real spending only if it was there before this call. One that
  // the API has just seeded, on adding the line or on generating the month,
  // carries an estimate that must be overwritten and never added to.
  const accumulated = row && !generatedNow ? row.amount : 0;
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

  // The API seeds future months and projects from the line's amount. The
  // purchase is already written, so failing here must not report it as lost:
  // registering it again would count it twice.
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
