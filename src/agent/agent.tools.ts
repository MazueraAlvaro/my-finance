import Anthropic from '@anthropic-ai/sdk';

export const agentTools: Anthropic.Tool[] = [
  {
    name: 'register_transaction',
    description: 'Register a new bank transaction for the user',
    input_schema: {
      type: 'object',
      properties: {
        bank: { type: 'string', description: 'Bank name' },
        merchant: { type: 'string', description: 'Merchant or payee name' },
        amount: { type: 'number', description: 'Transaction amount' },
        type: {
          type: 'string',
          enum: ['DEBIT', 'CREDIT'],
          description: 'Transaction type',
        },
        datetime: {
          type: 'string',
          description: 'ISO 8601 datetime of the transaction',
        },
        cardLastDigits: {
          type: 'string',
          description: 'Last 4 digits of the card used',
        },
      },
      required: ['merchant', 'amount', 'type', 'datetime'],
    },
  },
  {
    name: 'get_transactions_by_cards',
    description: 'Get transactions grouped by credit card for a date range',
    input_schema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
        to: { type: 'string', description: 'End date (YYYY-MM-DD)' },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'get_category_summary',
    description: 'Get spending summary by category for a date range',
    input_schema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
        to: { type: 'string', description: 'End date (YYYY-MM-DD)' },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'get_credit_cards',
    description: "Get the user's registered credit cards",
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_transaction_categories',
    description: 'Get available transaction categories',
    input_schema: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'get_month_by_date',
    description:
      "Get the user's monthly financial summary for a specific date (uses any date within the desired month)",
    input_schema: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          description: 'Any date within the month in YYYY-MM-DD format',
        },
      },
      required: ['date'],
    },
  },
];
