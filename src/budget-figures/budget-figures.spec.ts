import {
  cardConsumptionOf,
  cashPositionOf,
  shouldAlert,
  statementMonthOf,
} from './budget-figures';
import type {
  BudgetLine,
  BudgetMonthDTO,
  CardPaymentDTO,
  MonthDTO,
} from './budget-figures.types';

// Dates are built from local components: an ISO string is UTC midnight, which
// is the previous day in the owner's timezone. Date months are 0-based here
// (11 = December); the expected statement months are 1-based.

describe('statementMonthOf', () => {
  // Closing on 31: the calendar month is the billing cycle.
  it('returns exact January for a December purchase on a card closing on 31', () => {
    expect(statementMonthOf(new Date(2026, 11, 22), 31)).toEqual({
      kind: 'exact',
      year: 2027,
      month: 1,
    });
  });

  it('returns exact next month for any day of the month on a card closing on 31', () => {
    const april = { kind: 'exact', year: 2027, month: 4 };
    for (const day of [1, 15, 16, 31]) {
      expect(statementMonthOf(new Date(2027, 2, day), 31)).toEqual(april);
    }
    // A closing day at or past the month's length is its last day too.
    expect(statementMonthOf(new Date(2027, 1, 10), 30)).toEqual({
      kind: 'exact',
      year: 2027,
      month: 3,
    });
    expect(statementMonthOf(new Date(2027, 3, 1), 30)).toEqual({
      kind: 'exact',
      year: 2027,
      month: 5,
    });
  });

  // Closing on 15: two purchases of one month fall in different statements,
  // and the aggregated budget line can only sit in one of them.
  it('returns a range for a card closing on 15', () => {
    const range = {
      kind: 'range',
      first: { year: 2027, month: 1 },
      second: { year: 2027, month: 2 },
    };
    for (const day of [5, 15, 22]) {
      expect(statementMonthOf(new Date(2026, 11, day), 15)).toEqual(range);
    }
  });

  it('rolls the year over for a December purchase', () => {
    expect(statementMonthOf(new Date(2026, 11, 31), 31)).toEqual({
      kind: 'exact',
      year: 2027,
      month: 1,
    });
    // Only the second month of the range crosses into the next year.
    expect(statementMonthOf(new Date(2026, 10, 20), 15)).toEqual({
      kind: 'range',
      first: { year: 2026, month: 12 },
      second: { year: 2027, month: 1 },
    });
  });
});

describe('cardConsumptionOf', () => {
  const charge = (id: number, amount: number): BudgetLine => ({
    id,
    name: `charge ${id}`,
    estimate: {
      amount,
      basis: 'declarado',
      min: amount,
      max: amount,
      volatile: false,
    },
    creditCardId: 1,
  });

  const budgetMonth = (cardPayments: CardPaymentDTO[]): BudgetMonthDTO => ({
    year: 2027,
    month: 1,
    source: 'proyectado',
    incomes: [],
    expenses: [],
    totalIncomes: 0,
    totalExpenses: 0,
    cashOutflow: 0,
    freeAmount: 0,
    cardPayments,
  });

  const otherCard: CardPaymentDTO = {
    creditCardId: 2,
    name: 'other',
    amount: 999_000,
    baseline: 999_000,
    declared: [charge(99, 500_000)],
  };

  it('sums the declared estimates and returns the baseline of that card', () => {
    const month = budgetMonth([
      otherCard,
      {
        creditCardId: 1,
        name: 'VISA',
        amount: 4_000_000,
        baseline: 4_000_000,
        declared: [charge(2, 1_200_000), charge(3, 300_000)],
      },
    ]);
    expect(cardConsumptionOf(month, 1)).toEqual({
      declared: 1_500_000,
      baseline: 4_000_000,
    });
  });

  it('returns null when the month declares no payment for that card', () => {
    expect(cardConsumptionOf(budgetMonth([otherCard]), 1)).toBeNull();
  });

  it('returns declared 0 with the baseline when the card has a payment and no charges', () => {
    const month = budgetMonth([
      {
        creditCardId: 1,
        name: 'VISA',
        amount: 4_000_000,
        baseline: 4_000_000,
        declared: [],
      },
    ]);
    expect(cardConsumptionOf(month, 1)).toEqual({
      declared: 0,
      baseline: 4_000_000,
    });
  });
});

describe('cashPositionOf', () => {
  const cash = (amount: number, paid: boolean) => ({
    amount,
    paid,
    creditCard: false,
    creditCardId: null,
  });

  // received - paidCash - unpaidCash. NOT freeAmount, which ignores who has
  // been paid and who has received.
  it('counts only received incomes and only cash expenses', () => {
    const month: MonthDTO = {
      monthIncomes: [
        { amount: 5_000_000, received: true },
        { amount: 2_000_000, received: false },
      ],
      monthExpenses: [
        cash(1_000_000, true),
        cash(700_000, false),
        cash(300_000, false),
        { amount: 450_000, paid: false, creditCard: true, creditCardId: 1 },
      ],
    };
    expect(cashPositionOf(month)).toEqual({
      received: 5_000_000,
      paidCash: 1_000_000,
      unpaidCash: 1_000_000,
      cashLeft: 3_000_000,
    });
  });

  it('ignores credit card rows entirely', () => {
    const month: MonthDTO = {
      monthIncomes: [{ amount: 1_000_000, received: true }],
      monthExpenses: [
        { amount: 400_000, paid: true, creditCard: true, creditCardId: 1 },
        // The common production shape: the flag without the id.
        { amount: 600_000, paid: false, creditCard: true, creditCardId: null },
      ],
    };
    expect(cashPositionOf(month)).toEqual({
      received: 1_000_000,
      paidCash: 0,
      unpaidCash: 0,
      cashLeft: 1_000_000,
    });
  });

  it('returns a negative cashLeft when what is left does not cover what is unpaid', () => {
    const month: MonthDTO = {
      monthIncomes: [{ amount: 1_000_000, received: true }],
      monthExpenses: [cash(800_000, true), cash(500_000, false)],
    };
    expect(cashPositionOf(month).cashLeft).toBe(-300_000);
  });
});

describe('shouldAlert', () => {
  // Built by cashPositionOf, as a caller gets it.
  const position = (cashLeft: number) =>
    cashPositionOf({
      monthIncomes: [{ amount: 1_000_000, received: true }],
      monthExpenses: [
        {
          amount: 1_000_000 - cashLeft,
          paid: false,
          creditCard: false,
          creditCardId: null,
        },
      ],
    });

  // alertedToday is true so that only the transition can make this pass.
  it('is true when it was non-negative and is now negative', () => {
    expect(shouldAlert(position(100_000), position(-1), true)).toBe(true);
    expect(shouldAlert(position(0), position(-1), true)).toBe(true);
  });

  // The branch that makes the alert exist: the current month is already
  // negative, so a transition-only alert would never fire.
  it('is true when it was already negative and today has no alert yet', () => {
    expect(shouldAlert(position(-651_254), position(-700_000), false)).toBe(
      true,
    );
  });

  it('is false when it was already negative and today already alerted', () => {
    expect(shouldAlert(position(-651_254), position(-700_000), true)).toBe(
      false,
    );
  });

  it('is false when it stays non-negative', () => {
    expect(shouldAlert(position(500_000), position(100_000), false)).toBe(
      false,
    );
    expect(shouldAlert(position(500_000), position(0), false)).toBe(false);
  });

  // A compile-time test: freeAmount ignores who has been paid and who has
  // received, so a bare number must not type-check. Never called.
  it('does not accept a bare number such as freeAmount', () => {
    const misuse = (freeBefore: number, freeAfter: number) =>
      // @ts-expect-error only the result of cashPositionOf is accepted
      shouldAlert(freeBefore, freeAfter, false);
    expect(misuse).toBeDefined();
  });
});
