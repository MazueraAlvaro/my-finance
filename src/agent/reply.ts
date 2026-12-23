// What the owner reads after a registration. Composed here and not by the
// model: what may be said about a money figure is a rule (design 7.2a, 7.4).

import type {
  CalendarMonth,
  StatementMonth,
} from '../budget-figures/budget-figures.types';
import type { RegisterExpenseResult } from './expense-writer';

// What register_expense returns about the write itself.
export type Registration = RegisterExpenseResult & {
  amount: number;
  date: string; // YYYY-MM-DD
  paidWith: string; // the card's name, or 'cuenta'
  // Only said for a new line, the one case in which the type was applied.
  expenseTypeName?: string;
};

export type ReplyFigures = {
  freeAmount: number;
  // CashPosition.cashLeft before and after. Null when the month was not read,
  // which is not 0.
  cashBefore: number | null;
  cashAfter: number | null;
  statement: StatementMonth | null;
  consumption: Array<
    CalendarMonth & {
      figures: { declared: number; baseline: number } | null;
    }
  >;
  alert: boolean;
  // Say that the month as planned does not close (freeAmount < 0).
  planShort: boolean;
};

const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

const monthName = ({ month }: CalendarMonth) => MONTHS[month - 1];

export const pesos = (amount: number) =>
  `${amount < 0 ? '−' : ''}$${String(Math.abs(Math.round(amount))).replace(
    /\B(?=(\d{3})+$)/g,
    '.',
  )}`;

// The state of the plan, which the cash warning does not cover: it can be
// negative while the money received is still enough (design 7.4).
export function planShortNotice(
  freeAmount: number,
  { year, month }: CalendarMonth,
  today = new Date(),
  // The line above already gave the negative free amount.
  figureGiven = false,
): string {
  const current =
    year === today.getFullYear() && month === today.getMonth() + 1;
  const otherYear = year === today.getFullYear() ? '' : ` de ${year}`;
  const which = current ? 'este mes' : `${MONTHS[month - 1]}${otherYear}`;
  if (figureGiven) {
    return (
      `Ojo: como está planeado, ${which} no cierra. Es el plan del mes ` +
      'completo, no la plata que tienes hoy.'
    );
  }
  return (
    `Ojo: como está planeado, ${which} no cierra: lo que sale supera a lo ` +
    `que entra en ${pesos(-freeAmount)}.`
  );
}

function dayPhrase(date: string, today: Date): string {
  const [year, month, day] = date.split('-').map(Number);
  const daysAgo = (back: number) => {
    const d = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - back,
    );
    return (
      d.getFullYear() === year &&
      d.getMonth() === month - 1 &&
      d.getDate() === day
    );
  };
  if (daysAgo(0)) return 'hoy';
  if (daysAgo(1)) return 'ayer';
  const otherYear = year === today.getFullYear() ? '' : ` de ${year}`;
  return `el ${day} de ${MONTHS[month - 1]}${otherYear}`;
}

function consumptionLine(
  card: string,
  { declared, baseline }: { declared: number; baseline: number },
  statement: string,
): string {
  const lead = statement ? `En el extracto de ${statement} llevas` : 'Llevas';
  const what = `${lead} ${pesos(declared)} declarados en la ${card}`;
  // A card with charges and no payment line has no history to compare with.
  return baseline > 0
    ? `${what}, de los ~${pesos(baseline)} que sueles pagar.`
    : `${what}; no tengo un histórico con qué compararlo.`;
}

// `current` is whether the purchase is dated in the month under way.
function cardLines(
  card: string,
  { statement, consumption }: ReplyFigures,
  current: boolean,
  month: string,
): string[] {
  const cash = current
    ? 'Tu caja de este mes no cambia'
    : `La caja de ${month} no cambia`;
  if (!statement) return [`${cash}.`];

  const when =
    statement.kind === 'exact'
      ? monthName(statement)
      : `${monthName(statement.first)} o ${monthName(statement.second)}, según el corte`;

  return [
    `${cash}: esto se paga en el extracto de ${when}.`,
    ...consumption.map((entry) => {
      // With two candidate months each figure says which one it is.
      const label = statement.kind === 'range' ? monthName(entry) : '';
      return entry.figures
        ? consumptionLine(card, entry.figures, label)
        : `No tengo cifras de la ${card} para el extracto de ${monthName(entry)}.`;
    }),
  ];
}

// `figures` is null when the purchase was saved and they could not be read.
export function buildReply(
  result: Registration,
  figures: ReplyFigures | null,
  today = new Date(),
): string {
  const { amount, date, paidWith, lineName } = result;
  const byCard = paidWith !== 'cuenta';
  const [year, month] = date.split('-').map(Number);
  const current =
    year === today.getFullYear() && month === today.getMonth() + 1;
  const monthLabel = MONTHS[month - 1];

  const lines = [
    `Listo: ${pesos(amount)} ${byCard ? `a la ${paidWith}` : 'de la cuenta'}, ` +
      `${dayPhrase(date, today)}, en la línea «${lineName}».`,
  ];
  if (result.createdLine) {
    const type = result.expenseTypeName
      ? `, de tipo ${result.expenseTypeName}`
      : '';
    lines.push(`Es una línea nueva${type}.`);
  }

  if (!figures) {
    lines.push(
      'Quedó registrado, pero no pude leer las cifras. No lo envíes de nuevo.',
    );
    return lines.join('\n');
  }

  if (byCard) {
    lines.push(...cardLines(paidWith, figures, current, monthLabel));
  } else if (figures.freeAmount < 0) {
    // A negative amount is not money "left".
    const of = current ? 'este mes' : monthLabel;
    lines.push(`Lo libre de ${of} queda en ${pesos(figures.freeAmount)}.`);
  } else {
    const when = current ? 'este mes' : `en ${monthLabel}`;
    lines.push(`Te quedan ${pesos(figures.freeAmount)} libres ${when}.`);
  }

  if (figures.planShort) {
    // An account line has just said that the free amount is negative.
    lines.push(
      planShortNotice(figures.freeAmount, { year, month }, today, !byCard),
    );
  }

  if (figures.alert && figures.cashAfter !== null) {
    lines.push(
      '⚠️ Con lo recibido este mes ya no alcanza para lo que hay que pagar ' +
        `de la cuenta: faltan ${pesos(-figures.cashAfter)}.`,
    );
  }
  return lines.join('\n');
}
