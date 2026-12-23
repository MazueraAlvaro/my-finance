// The shapes the figures are computed from. The budget ones are copied from
// cuentas-claras-api (src/budget/dto/budget.dto.ts and
// src/estimator/estimator.service.ts); change them there first.

export type EstimateBasis = 'declarado' | 'historico' | 'plantilla';

export interface Estimate {
  amount: number;
  basis: EstimateBasis;
  min: number;
  max: number;
  volatile: boolean;
}

export interface BudgetLine {
  // The Expense/Income id. Negative for the line the budget synthesizes when
  // a card has declared charges but no expense declared as its payment: that
  // line carries `-creditCardId`, which is never a real id and stays distinct
  // per card.
  id: number;
  name: string;
  estimate: Estimate;
  creditCardId: number | null;
}

// `creditCard` is the cash rule's own flag and NOT a restatement of
// `creditCardId`: most charge rows in production have the boolean and no id.
// `paymentForCreditCardId` says this expense IS the payment of that card.
export interface BudgetExpenseLine extends BudgetLine {
  creditCard: boolean;
  paymentForCreditCardId: number | null;
}

// What a card's statement payment is expected to be in a month. `declared`
// is a floor on `amount`, never an addend: the historical `baseline` already
// contains past years' charges of the same kind. The floor also moves the
// money: when it bites, the month's payment line is raised to `amount`, so
// `amount` is already inside totalExpenses, cashOutflow and freeAmount and
// must never be added to them again.
export interface CardPaymentDTO {
  creditCardId: number;
  name: string;
  amount: number;
  baseline: number;
  declared: BudgetLine[];
}

export interface BudgetMonthDTO {
  year: number;
  month: number; // 1-based
  source: 'real' | 'proyectado';
  incomes: BudgetLine[];
  expenses: BudgetExpenseLine[];
  totalIncomes: number;
  totalExpenses: number;
  cashOutflow: number;
  freeAmount: number;
  cardPayments: CardPaymentDTO[];
}

// `runningBalance` is deliberately unfloored: a projection that stops at zero
// would hide the month the owner most needs to see coming.
export interface BudgetYearDTO {
  year: number;
  // Null when the previous December has no Month row at all.
  openingBalance: number | null;
  months: Array<BudgetMonthDTO & { runningBalance: number }>;
}

// The part of GET /api/months/byDate/:date (the Month entity) that the
// figures read.
export interface MonthDTO {
  monthIncomes: Array<{
    amount: number;
    received: boolean;
  }>;
  monthExpenses: Array<{
    amount: number;
    paid: boolean;
    // Decides whether the row is cash. `creditCardId` does not: it is null on
    // most charge rows in production.
    creditCard: boolean;
    creditCardId: number | null;
  }>;
}

// What the money already received still covers. Produced by cashPositionOf.
export interface CashPosition {
  received: number;
  paidCash: number;
  unpaidCash: number;
  // received - paidCash - unpaidCash. Positive is money to spare; negative
  // means what is left does not cover what is still unpaid.
  cashLeft: number;
}

export interface CalendarMonth {
  year: number;
  month: number; // 1-based, like the budget DTOs and unlike Date.getMonth()
}

export type StatementMonth =
  | ({ kind: 'exact' } & CalendarMonth)
  | { kind: 'range'; first: CalendarMonth; second: CalendarMonth };
