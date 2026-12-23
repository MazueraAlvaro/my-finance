import Anthropic from '@anthropic-ai/sdk';

const optionalDate = {
  type: 'string',
  description:
    'Cualquier día del mes que interesa, en formato YYYY-MM-DD. Si se omite, el mes en curso.',
} as const;

export const agentTools: Anthropic.Tool[] = [
  {
    name: 'register_expense',
    description:
      'Registra un gasto que el usuario acaba de contar. Antes de llamarla hay que saber de dónde salió la plata (paidWith): si no lo dijo, pregúntalo, nunca lo supongas. La fecha (hoy), la línea y el tipo se asumen y se le cuentan. Devuelve el total del mes en esa línea y las cifras sin interpretar: caja antes y después, libre del mes y, con tarjeta, el extracto y lo que lleva declarado en él. Si devuelve un error, haz lo que el error dice y no vuelvas a llamarla por tu cuenta.',
    input_schema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description:
            'Nombre de la línea: uno por tipo de gasto y medio de pago, como "Mercado VISA BdO" o "Mercado cuenta". Usa el mismo nombre para el mismo gasto.',
        },
        amount: {
          type: 'integer',
          description: 'Monto en pesos, sin separadores ("80 mil" es 80000)',
        },
        date: {
          type: 'string',
          description: 'Fecha del gasto, YYYY-MM-DD. Hoy si no dijo otra.',
        },
        paidWith: {
          type: 'string',
          description:
            'El id de la tarjeta o cuenta que da get_cards_and_accounts, o "cuenta" si salió de la cuenta.',
        },
        expenseTypeId: {
          type: 'integer',
          description: 'El id del tipo de gasto que da get_cards_and_accounts',
        },
      },
      required: ['name', 'amount', 'date', 'paidWith', 'expenseTypeId'],
    },
  },
  {
    name: 'mark_expense_paid',
    description:
      'Marca como pagado un gasto que ya está en el mes ("ya pagué el arriendo"). Los ids salen de list_month_expenses. Si dijo cuánto pagó ("ya pagué la VISA, fueron 4.800.000"), pásalo en amount: reemplaza el estimado de la fila. No registra un gasto nuevo. Si devuelve un error, haz lo que el error dice y no vuelvas a llamarla por tu cuenta.',
    input_schema: {
      type: 'object',
      properties: {
        monthId: { type: 'integer', description: 'monthId de la lista' },
        monthExpenseId: {
          type: 'integer',
          description: 'monthExpenseId de la fila pagada',
        },
        amount: {
          type: 'integer',
          description:
            'Lo que de verdad pagó, en pesos sin separadores. Solo si lo dijo.',
        },
      },
      required: ['monthId', 'monthExpenseId'],
    },
  },
  {
    name: 'budget_status',
    description:
      'Cómo va el mes: caja (recibido, pagado, por pagar y lo que queda), libre según el presupuesto, y por cada tarjeta lo declarado y lo que históricamente se paga en los extractos donde caen los gastos de ese mes. Las dos cifras de una tarjeta no se suman.',
    input_schema: {
      type: 'object',
      properties: { date: optionalDate },
      required: [],
    },
  },
  {
    name: 'list_month_expenses',
    description:
      'Las filas de gasto del mes, con su monto, si están pagadas y si van con tarjeta. Úsala para encontrar qué marcar como pagado y para decir qué falta por pagar.',
    input_schema: {
      type: 'object',
      properties: { date: optionalDate },
      required: [],
    },
  },
  {
    name: 'get_cards_and_accounts',
    description:
      'Las tarjetas de crédito, las cuentas y los tipos de gasto. Úsala para saber el id de paidWith y el de expenseTypeId, y para ofrecer las opciones de pago.',
    input_schema: {
      type: 'object',
      properties: {
        askingPayment: {
          type: 'boolean',
          description:
            'true cuando vas a preguntarle al usuario de dónde salió la plata: el chat le muestra un botón por tarjeta y uno de la cuenta, así que no hace falta que las enumeres. Pregunta por un solo gasto a la vez.',
        },
      },
      required: [],
    },
  },
];
