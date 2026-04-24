import { Injectable, Logger } from '@nestjs/common';
import { ConversationService } from 'src/conversation/conversation.service';
import { FinanceApiService } from 'src/finance-api/finance-api.service';
import { LlmService } from 'src/llm/llm.service';
import Anthropic from '@anthropic-ai/sdk';
import { agentTools } from './agent.tools';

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
  ) {}

  async handleMessage(userId: number, userMessage: string): Promise<string> {
    const history = await this.conversation.getHistory(String(userId));
    const messages: Anthropic.MessageParam[] = [
      ...history,
      { role: 'user', content: userMessage },
    ];

    let iterations = 0;
    while (iterations < MAX_ITERATIONS) {
      iterations++;

      const response = await this.llm.chat(
        buildSystemPrompt(),
        messages,
        agentTools,
      );
      messages.push({ role: 'assistant', content: response.content });

      if (response.stop_reason !== 'tool_use') {
        const textBlock = response.content.find(
          (b): b is Anthropic.TextBlock => b.type === 'text',
        );
        const reply =
          textBlock?.text || 'Lo siento, no pude procesar tu mensaje.';
        await this.conversation.addMessages(String(userId), [
          { role: 'user', content: userMessage },
          { role: 'assistant', content: response.content },
        ]);
        return reply;
      }

      const toolUseBlocks = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
      );
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of toolUseBlocks) {
        const result = await this.executeTool(userId, block);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: JSON.stringify(result),
        });
      }
      messages.push({ role: 'user', content: toolResults });
    }

    return 'Lo siento, no pude completar la operación.';
  }

  private async executeTool(
    userId: number,
    block: Anthropic.ToolUseBlock,
  ): Promise<unknown> {
    const args = block.input as Record<string, any>;
    this.logger.debug(`Executing tool: ${block.name}`, args);

    try {
      switch (block.name) {
        case 'register_transaction':
          return await this.financeApi.registerTransaction(userId, args);

        case 'get_transactions_by_cards':
          return await this.financeApi.getTransactionsByCards(
            userId,
            args.from,
            args.to,
          );

        case 'get_category_summary':
          return await this.financeApi.getCategorySummary(
            userId,
            args.from,
            args.to,
          );

        case 'get_credit_cards':
          return await this.financeApi.getCreditCards(userId);

        case 'get_transaction_categories':
          return await this.financeApi.getTransactionCategories();

        case 'get_month_by_date':
          return await this.financeApi.getMonthByDate(userId, args.date);

        default:
          return { error: `Unknown tool: ${block.name}` };
      }
    } catch (error) {
      this.logger.error(`Tool ${block.name} failed`, error?.message);
      return { error: error?.message || 'Tool execution failed' };
    }
  }
}
