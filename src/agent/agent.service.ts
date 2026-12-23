import { Injectable, Logger } from '@nestjs/common';
import { ConversationService } from 'src/conversation/conversation.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { LlmService } from 'src/llm/llm.service';
import Anthropic from '@anthropic-ai/sdk';
import { agentTools } from './agent.tools';
import { MonthMarksService } from './month-marks.service';
import {
  budgetStatus,
  Card,
  cardReader,
  describeFailure,
  getCardsAndAccounts,
  listMonthExpenses,
  markExpensePaid,
  registerExpenseTool,
  ToolArgs,
  WRITE_TOOLS,
} from './tool-handlers';

const MAX_ITERATIONS = 5;

function buildSystemPrompt(): string {
  const today = new Date().toISOString().split('T')[0];
  return `Eres un asistente de finanzas personales llamado "Mis Finanzas".
Ayudas al usuario a registrar transacciones bancarias, revisar su gasto y entender su situación financiera.

Cuando el mensaje del usuario sea una notificación bancaria (SMS de banco, alerta de tarjeta, comprobante de pago), extrae los datos y llama a \`register_transaction\` de inmediato, sin pedir confirmación. Si algún campo requerido no puede inferirse del texto, pregunta únicamente por ese campo antes de registrar.

Herramientas disponibles:
- \`register_transaction\`: registra una transacción. El servidor asigna la categoría automáticamente; no la pidas al usuario.
- \`get_credit_cards\`: lista las tarjetas registradas del usuario (incluye últimos 4 dígitos). Úsala cuando el usuario pregunte por sus tarjetas o necesites relacionar una transacción con una tarjeta específica.
- \`get_transactions_by_cards\`: transacciones del período agrupadas por tarjeta. Úsala cuando el usuario quiera ver sus movimientos divididos por tarjeta.
- \`get_category_summary\`: cuánto gastó el usuario en cada categoría (alimentación, transporte, entretenimiento, etc.) en un período. Úsala para preguntas de desglose categórico.
- \`get_month_by_date\`: resumen mensual completo (ingresos, gastos totales y balance) para el mes que contiene la fecha indicada. Úsala para preguntas generales como "¿cómo va mi mes?" o "¿cuánto gasté en marzo?".
- \`get_transaction_categories\`: lista de categorías disponibles en el sistema. Úsala solo si el usuario pregunta explícitamente qué categorías existen.

Responde siempre en el idioma en que escribe el usuario. Sé conciso y directo.
Hoy es ${today}.`;
}

@Injectable()
export class AgentService {
  private readonly logger = new Logger(AgentService.name);

  constructor(
    private readonly llm: LlmService,
    private readonly conversation: ConversationService,
    private readonly financeApi: FinanceApiService,
    private readonly marks: MonthMarksService,
  ) {}

  // askPayment is called when the reply asks where the money came from, with
  // the card and account rows the channel can offer.
  async handleMessage(
    userId: number,
    userMessage: string,
    askPayment?: (rows: Card[]) => void,
  ): Promise<string> {
    const history = await this.conversation.getHistory(String(userId));
    const messages: Anthropic.MessageParam[] = [
      ...history,
      { role: 'user', content: userMessage },
    ];

    // Whether something was, or may have been, saved in this message, and the
    // write tools whose outcome is unknown: those are not run again.
    let wrote = false;
    // The rows to offer, once the model says it is asking for the payment.
    let offer: Card[] | undefined;
    const unconfirmed = new Set<string>();

    const listCards = cardReader(this.financeApi, userId);

    let iterations = 0;
    while (iterations < MAX_ITERATIONS) {
      iterations++;

      let response: Anthropic.Message;
      try {
        response = await this.llm.chat(
          buildSystemPrompt(),
          messages,
          agentTools,
        );
      } catch (error) {
        if (!wrote) throw error;
        return this.closeAfterWrite(userId, userMessage);
      }
      messages.push({ role: 'assistant', content: response.content });

      if (response.stop_reason !== 'tool_use') {
        const textBlock = response.content.find(
          (b): b is Anthropic.TextBlock => b.type === 'text',
        );
        if (!textBlock?.text && wrote) {
          return this.closeAfterWrite(userId, userMessage);
        }
        const reply =
          textBlock?.text || 'Lo siento, no pude procesar tu mensaje.';
        await this.conversation.addMessages(String(userId), [
          { role: 'user', content: userMessage },
          { role: 'assistant', content: response.content },
        ]);
        // Never after a write: a button would invite saving it again.
        if (offer && !wrote) askPayment?.(offer);
        return reply;
      }

      const toolUseBlocks = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of toolUseBlocks) {
        const result = unconfirmed.has(block.name)
          ? {
              outcome: 'not_attempted',
              error:
                'Not run: an earlier call of this tool may already have been ' +
                'saved. Tell the user to check the dashboard first.',
            }
          : await this.executeTool(userId, block, listCards);
        const { outcome, error } = result as {
          outcome?: string;
          error?: string;
        };
        if (
          block.name === 'get_cards_and_accounts' &&
          (block.input as ToolArgs).askingPayment === true &&
          !error
        ) {
          // Already read by that call: this is the same answer.
          offer = await listCards();
        }
        if (outcome === 'unknown') unconfirmed.add(block.name);
        if (
          WRITE_TOOLS.includes(block.name) &&
          (outcome === undefined || outcome === 'unknown')
        ) {
          wrote = true;
        }
        toolResults.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: JSON.stringify(result),
        });
      }
      messages.push({ role: 'user', content: toolResults });
    }

    if (wrote) return this.closeAfterWrite(userId, userMessage);
    return 'Lo siento, no pude completar la operación.';
  }

  // The turn broke after a write. An error here would invite sending the
  // message again, and saving the expense twice.
  private async closeAfterWrite(
    userId: number,
    userMessage: string,
  ): Promise<string> {
    const reply =
      'No pude terminar la respuesta, pero el cambio pudo haber quedado ' +
      'guardado. Revisa el dashboard antes de enviarlo de nuevo.';
    await this.conversation.addMessages(String(userId), [
      { role: 'user', content: userMessage },
      { role: 'assistant', content: reply },
    ]);
    return reply;
  }

  private async executeTool(
    userId: number,
    block: Anthropic.ToolUseBlock,
    listCards: ReturnType<typeof cardReader>,
  ): Promise<unknown> {
    const args = block.input as ToolArgs;
    this.logger.debug(`Executing tool: ${block.name}`, args);

    try {
      switch (block.name) {
        case 'register_expense':
          return await registerExpenseTool(
            this.financeApi,
            this.marks,
            userId,
            args,
            listCards,
          );

        case 'mark_expense_paid':
          return await markExpensePaid(this.financeApi, userId, args);

        case 'budget_status':
          return await budgetStatus(this.financeApi, userId, args, listCards);

        case 'list_month_expenses':
          return await listMonthExpenses(this.financeApi, userId, args);

        case 'get_cards_and_accounts':
          return await getCardsAndAccounts(this.financeApi, userId, listCards);

        default:
          return { error: `Unknown tool: ${block.name}` };
      }
    } catch (error) {
      this.logger.error(`Tool ${block.name} failed`, (error as Error).message);
      return describeFailure(block.name, error);
    }
  }
}
