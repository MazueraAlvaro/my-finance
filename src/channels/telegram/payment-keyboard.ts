// The buttons for "where did the money come from". What a button carries is
// read by the agent as if the owner had typed it.

interface CardRow {
  id: number;
  name: string;
  lastDigits?: string;
  isAccount: boolean;
}

// Telegram's limit on callback_data, in bytes.
const MAX_DATA_BYTES = 64;

const ACCOUNT_LABEL = 'De la cuenta';
// The value register_expense takes for the account, so that nothing has to
// translate the tap.
const ACCOUNT_DATA = 'cuenta';

function cardData({ id, name }: CardRow): string {
  const chars = Array.from(name);
  const data = () => `Con la tarjeta ${chars.join('')} (id ${id})`;
  while (chars.length > 0 && Buffer.byteLength(data()) > MAX_DATA_BYTES) {
    chars.pop();
  }
  return data();
}

// Undefined without a real card: a lone account button would push every
// purchase into cash. Account rows get no button of their own, as paying from
// any of them is paying from the account.
export function paymentKeyboard(rows: CardRow[]) {
  const cards = rows.filter((row) => row.isAccount === false);
  if (cards.length === 0) return undefined;
  return {
    inline_keyboard: [
      ...cards.map((card) => [
        {
          text: card.lastDigits
            ? `${card.name} ·${card.lastDigits}`
            : card.name,
          callback_data: cardData(card),
        },
      ]),
      [{ text: ACCOUNT_LABEL, callback_data: ACCOUNT_DATA }],
    ],
  };
}
