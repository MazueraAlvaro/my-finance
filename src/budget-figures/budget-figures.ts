// Every number the bot reports comes out of these functions. Pure: plain data
// in, plain data out.

import type {
  BudgetMonthDTO,
  CalendarMonth,
  MonthDTO,
  StatementMonth,
} from './budget-figures.types';

// `offset` months after the month of `date`, with a 1-based month. Date does
// the year rollover.
const monthAfter = (date: Date, offset: number): CalendarMonth => {
  const target = new Date(date.getFullYear(), date.getMonth() + offset, 1);
  return { year: target.getFullYear(), month: target.getMonth() + 1 };
};

/**
 * When a purchase made on `purchaseDate` is paid. A card that closes on the
 * month's last day has one answer. Any other closing day splits the month in
 * two statements (next month, or the one after), and both are returned even
 * though the day would tell them apart: the budget holds one aggregated line
 * per month and cannot honour that precision.
 */
export function statementMonthOf(
  purchaseDate: Date,
  closingDay: number,
): StatementMonth {
  // Day 0 of the next month is the last day of this one.
  const daysInMonth = new Date(
    purchaseDate.getFullYear(),
    purchaseDate.getMonth() + 1,
    0,
  ).getDate();

  if (closingDay >= daysInMonth) {
    return { kind: 'exact', ...monthAfter(purchaseDate, 1) };
  }
  return {
    kind: 'range',
    first: monthAfter(purchaseDate, 1),
    second: monthAfter(purchaseDate, 2),
  };
}

/**
 * The charges declared to a card in a budget month, beside its historical
 * baseline. The two are never added: the baseline already contains charges of
 * the same kind. Null when the month has no payment for the card.
 */
export function cardConsumptionOf(
  budgetMonth: BudgetMonthDTO,
  creditCardId: number,
): { declared: number; baseline: number } | null {
  const payment = budgetMonth.cardPayments.find(
    (card) => card.creditCardId === creditCardId,
  );
  if (!payment) return null;

  return {
    declared: payment.declared.reduce(
      (total, line) => total + line.estimate.amount,
      0,
    ),
    baseline: payment.baseline,
  };
}

/**
 * What the money already received still covers. Deliberately not the API's
 * `freeAmount`, which ignores who has been paid and who has received:
 * subtracting the unpaid rows from it would count them twice.
 */
export function cashPositionOf(month: MonthDTO): {
  received: number;
  paidCash: number;
  unpaidCash: number;
  shortfall: number;
} {
  let received = 0;
  for (const income of month.monthIncomes) {
    if (income.received) received += income.amount;
  }

  let paidCash = 0;
  let unpaidCash = 0;
  for (const expense of month.monthExpenses) {
    if (expense.creditCard) continue;
    if (expense.paid) paidCash += expense.amount;
    else unpaidCash += expense.amount;
  }

  // Negative when what is left does not cover what is still unpaid.
  return {
    received,
    paidCash,
    unpaidCash,
    shortfall: received - paidCash - unpaidCash,
  };
}

/**
 * Alert on crossing into the negative, and otherwise once a day while it stays
 * there.
 */
export function shouldAlert(
  before: number,
  after: number,
  alertedToday: boolean,
): boolean {
  return after < 0 && (before >= 0 || !alertedToday);
}
