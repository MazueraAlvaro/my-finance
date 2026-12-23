// Every number the bot reports comes out of these functions. Pure: plain data
// in, plain data out.

import type {
  BudgetMonthDTO,
  CalendarMonth,
  CashPosition,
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
 * The statement month(s) in which a card charge is paid.
 *
 * `chargeMonth` is what the API calls it: the month of the month row the
 * expense sits in, NOT the day the owner says they bought. Only its year and
 * month are read. A purchase of November 30 registered into December's row is
 * a December charge; passing the purchase date would name a statement a month
 * before the budget ever shows it.
 *
 * A card that closes on the month's last day has one answer. Any other closing
 * day gives a range: which of the two statements takes the charge is decided
 * by the line's `dueDay` (design 7.2a), and this layer does not know it. The
 * purchase day does not decide it.
 */
export function statementMonthOf(
  chargeMonth: Date,
  closingDay: number,
): StatementMonth {
  // Day 0 of the next month is the last day of this one.
  const daysInMonth = new Date(
    chargeMonth.getFullYear(),
    chargeMonth.getMonth() + 1,
    0,
  ).getDate();

  if (closingDay >= daysInMonth) {
    return { kind: 'exact', ...monthAfter(chargeMonth, 1) };
  }
  return {
    kind: 'range',
    first: monthAfter(chargeMonth, 1),
    second: monthAfter(chargeMonth, 2),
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
export function cashPositionOf(month: MonthDTO): CashPosition {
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

  return {
    received,
    paidCash,
    unpaidCash,
    cashLeft: received - paidCash - unpaidCash,
  };
}

/**
 * Alert on crossing into the negative, and otherwise once a day while it stays
 * there. Takes cash positions and not numbers so that `freeAmount` cannot be
 * passed in (design 7.4).
 */
export function shouldAlert(
  before: CashPosition,
  after: CashPosition,
  alertedToday: boolean,
): boolean {
  return after.cashLeft < 0 && (before.cashLeft >= 0 || !alertedToday);
}
