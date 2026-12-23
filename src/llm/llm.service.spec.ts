// The real SDK, with only the network faked.
// The fakes are async like fetch, with nothing to await.
/* eslint-disable @typescript-eslint/require-await */
import { Logger } from '@nestjs/common';
import { HANDLER_TIMEOUT_MS } from 'src/channels/telegram/polling';
import { DEADLINE_MS, LlmService } from './llm.service';

describe('LlmService time limit', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // Starts a call, and says how it stands after `ms`.
  async function callFor(ms: number, fetch: jest.Mock) {
    const service = new LlmService({ get: () => 'test' } as any);
    (service as any).client.fetch = fetch;
    let state = 'pending';
    service.chat('s', [{ role: 'user', content: 'x' }]).then(
      () => (state = 'answered'),
      () => (state = 'failed'),
    );
    await jest.advanceTimersByTimeAsync(ms);
    return state;
  }

  // A fetch that never answers, and gives up only when aborted.
  const silent = () =>
    jest.fn(
      (_url: string, { signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          ),
        ),
    );

  it('gives one attempt 40 s, then tries once more', async () => {
    const fetch = silent();

    expect(await callFor(39_000, fetch)).toBe('pending');
    expect(fetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('gives up on a silent model at 80 s', async () => {
    const fetch = silent();

    expect(await callFor(80_000, fetch)).toBe('failed');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
  });

  // The SDK's own timeout ends when the headers arrive.
  it('gives up at 80 s on an answer that stops halfway', async () => {
    const fetch = jest.fn(
      async () =>
        new Response(new ReadableStream(), {
          headers: { 'content-type': 'application/json' },
        }),
    );

    expect(await callFor(80_000, fetch)).toBe('failed');
  });

  // The SDK sleeps whatever the server asks before retrying.
  it('gives up at 80 s when told to retry much later', async () => {
    const fetch = jest.fn(
      async () =>
        new Response('{}', {
          status: 429,
          headers: { 'retry-after': '600' },
        }),
    );

    expect(await callFor(80_000, fetch)).toBe('failed');
  });

  it('passes on an answer that arrives in time', async () => {
    const fetch = jest.fn(
      async () =>
        new Response('{"content":[]}', {
          headers: { 'content-type': 'application/json' },
        }),
    );

    expect(await callFor(1_000, fetch)).toBe('answered');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ends a stuck call inside the handler that owns it', () => {
    const registration = 10 * 15_000;
    expect(registration + DEADLINE_MS).toBeLessThan(HANDLER_TIMEOUT_MS);
  });
});
