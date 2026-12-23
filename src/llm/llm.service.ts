import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';

// A call that never ends would hold its chat's queue, and the bot would stop
// answering there. This bounds each model call, not the turn: a turn that saves
// also makes many API calls one after another, and can outlive the Telegram
// handler's timeout, which cancels nothing (see polling.ts).
const ATTEMPT_TIMEOUT_MS = 40_000;
export const DEADLINE_MS = 80_000;

@Injectable()
export class LlmService {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly logger = new Logger(LlmService.name);

  constructor(private readonly config: ConfigService) {
    this.client = new Anthropic({
      apiKey: this.config.get('ANTHROPIC_API_KEY') || '',
      timeout: ATTEMPT_TIMEOUT_MS,
      maxRetries: 1,
    });
    this.model = this.config.get('LLM_MODEL') || 'claude-sonnet-4-6';
  }

  async chat(
    system: string,
    messages: Anthropic.MessageParam[],
    tools?: Anthropic.Tool[],
  ): Promise<Anthropic.Message> {
    // The SDK's timeout is per attempt and stops at the response headers, and
    // its wait before a retry is whatever the server asks. This bounds it all.
    const deadline = new AbortController();
    const expired = new Promise<never>((_resolve, reject) =>
      deadline.signal.addEventListener('abort', () =>
        reject(new Error(`No answer from the model in ${DEADLINE_MS} ms`)),
      ),
    );
    const timer = setTimeout(() => deadline.abort(), DEADLINE_MS);

    try {
      const response = this.client.messages.create(
        {
          model: this.model,
          max_tokens: 4096,
          system: [
            {
              type: 'text',
              text: system,
              cache_control: { type: 'ephemeral' },
            },
          ],
          messages,
          ...(tools?.length ? { tools } : {}),
          thinking: { type: 'adaptive' },
        },
        { signal: deadline.signal },
      );
      return await Promise.race([response, expired]);
    } catch (error) {
      this.logger.error('LLM call failed', error?.message);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
