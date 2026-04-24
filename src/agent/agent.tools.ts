import Anthropic from '@anthropic-ai/sdk';

export const agentTools: Anthropic.Tool[] = [
  {
    name: 'register_transaction',
    description:
      'Registra una nueva transacción bancaria del usuario. Úsala cuando el mensaje contenga una notificación bancaria (SMS, alerta de tarjeta, comprobante). El servidor asigna la categoría automáticamente; no incluyas ni preguntes por el campo de categoría. El datetime debe estar en formato ISO 8601 usando la hora local del usuario.',
    input_schema: {
      type: 'object',
      properties: {
        bank: { type: 'string', description: 'Nombre del banco' },
        merchant: {
          type: 'string',
          description: 'Nombre del comercio o destinatario',
        },
        amount: { type: 'number', description: 'Monto de la transacción' },
        type: {
          type: 'string',
          enum: ['DEBIT', 'CREDIT'],
          description:
            'DEBIT para compras/retiros, CREDIT para abonos/pagos recibidos',
        },
        datetime: {
          type: 'string',
          description:
            'Fecha y hora de la transacción en formato ISO 8601 (ej. 2024-03-15T14:30:00). Usa la hora mencionada en el mensaje; si no hay hora, usa T00:00:00.',
        },
        cardLastDigits: {
          type: 'string',
          description: 'Últimos 4 dígitos de la tarjeta usada',
        },
      },
      required: ['merchant', 'amount', 'type', 'datetime'],
    },
  },
  {
    name: 'get_transactions_by_cards',
    description:
      'Obtiene las transacciones del usuario en un período, agrupadas por tarjeta de crédito/débito. Útil cuando el usuario quiere ver sus movimientos organizados por tarjeta o comparar el gasto entre tarjetas.',
    input_schema: {
      type: 'object',
      properties: {
        from: {
          type: 'string',
          description: 'Fecha de inicio del período (YYYY-MM-DD)',
        },
        to: {
          type: 'string',
          description: 'Fecha de fin del período (YYYY-MM-DD)',
        },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'get_category_summary',
    description:
      'Obtiene el resumen de gasto del usuario desglosado por categoría (alimentación, transporte, entretenimiento, etc.) para un período. Úsala para preguntas como "¿cuánto gasté en comida?" o "¿en qué categoría gasté más?".',
    input_schema: {
      type: 'object',
      properties: {
        from: {
          type: 'string',
          description: 'Fecha de inicio del período (YYYY-MM-DD)',
        },
        to: {
          type: 'string',
          description: 'Fecha de fin del período (YYYY-MM-DD)',
        },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'get_credit_cards',
    description:
      'Lista las tarjetas registradas del usuario incluyendo los últimos 4 dígitos de cada una. Úsala cuando el usuario pregunte por sus tarjetas o cuando necesites identificar a cuál tarjeta corresponde una transacción.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_transaction_categories',
    description:
      'Obtiene la lista de categorías de transacción disponibles en el sistema. Úsala únicamente cuando el usuario pregunte explícitamente qué categorías existen.',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_month_by_date',
    description:
      'Obtiene el resumen financiero mensual completo del usuario (ingresos totales, gastos totales y balance) para el mes que contiene la fecha indicada. Úsala para preguntas generales como "¿cómo va mi mes?", "¿cuánto gasté en enero?" o "¿cuál es mi balance de marzo?". Para ver el desglose por categoría usa get_category_summary en su lugar.',
    input_schema: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          description:
            'Cualquier fecha dentro del mes deseado en formato YYYY-MM-DD (ej. 2024-03-01 para marzo 2024)',
        },
      },
      required: ['date'],
    },
  },
];
