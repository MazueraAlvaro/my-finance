import { paymentKeyboard } from './payment-keyboard';

describe('paymentKeyboard', () => {
  it('sends "cuenta", the value the register tool takes', () => {
    const keyboard = paymentKeyboard([
      { id: 1, name: 'VISA', isAccount: false },
    ]);

    expect(keyboard?.inline_keyboard.at(-1)).toEqual([
      { text: 'De la cuenta', callback_data: 'cuenta' },
    ]);
  });

  // Without the guard this never returns.
  it('ends when the id alone is over the limit', () => {
    const id = '9'.repeat(80) as unknown as number;

    expect(
      paymentKeyboard([{ id, name: 'VISA', isAccount: false }]),
    ).toBeDefined();
  });

  it('offers nothing without a real card', () => {
    expect(
      paymentKeyboard([{ id: 4, name: 'Ahorros', isAccount: true }]),
    ).toBeUndefined();
  });
});
