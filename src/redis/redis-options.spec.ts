// The three services on the real client, against a Redis that stops answering.
// The config fake and the reach into each client are untyped.
/* eslint-disable @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';
import { AddressInfo, createServer, Server, Socket } from 'net';
import { MonthMarksService } from 'src/agent/month-marks.service';
import { PaymentQuestions } from 'src/channels/telegram/payment-question.store';
import { ConversationService } from 'src/conversation/conversation.service';

const HANDSHAKE: Record<string, string> = {
  client: '+OK\r\n',
  info: '$11\r\nloading:0\r\n\r\n',
};
// No history, no mark, and the claim is won.
const DATA: Record<string, string> = { get: '$-1\r\n', eval: ':1\r\n' };

// Answers what the client asks while connecting, if told to, and nothing else.
// Connections after the first `deaf` ones are answered in full.
function deafRedis(handshake: boolean, deaf = Infinity) {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    const healthy = sockets.push(socket) > deaf;
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      const replies = {
        ...(handshake ? HANDSHAKE : {}),
        ...(healthy ? DATA : {}),
      };
      const commands = data.toString().matchAll(/\*\d+\r\n\$\d+\r\n(\w+)/g);
      for (const [, command] of commands) {
        const reply = replies[command.toLowerCase()];
        if (reply) socket.write(reply);
      }
    });
  });
  return { server, sockets };
}

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    ),
  );

// The three services, and the client each one holds.
function services(port: number) {
  const config = {
    get: (key: string) =>
      ({ REDIS_HOST: '127.0.0.1', REDIS_PORT: String(port) })[key],
  } as any;
  const conversation = new ConversationService(config);
  const marks = new MonthMarksService(config);
  const questions = new PaymentQuestions(config);
  const clients = [conversation, marks, questions].map(
    (service) => (service as any).redis,
  );
  clients.forEach((client) => client.on('error', () => undefined));
  return { conversation, marks, questions, clients };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Redis that does not answer', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());
  // ioredis leaves timers of up to 5 s behind, for its commands, sockets and
  // disconnects, and Jest kills a worker that still has them.
  afterAll(() => wait(5_100), 10_000);

  it.each([
    ['accepts and says nothing', false, true],
    ['goes silent once connected', true, true],
    ['is not there', false, false],
  ])(
    '%s: every service gets an answer',
    async (_how, handshake, up) => {
      const { server, sockets } = deafRedis(handshake);
      const port = await listen(server);
      if (!up) server.close();

      const { conversation, marks, questions, clients } = services(port);

      try {
        const [history, mark, claim] = await Promise.allSettled([
          conversation.getHistory('7'),
          marks.get(7, '2026-12-01', 30),
          questions.claim('5', 101),
        ]);

        // History degrades to empty; the other two must not pass for "no".
        expect(history).toEqual({ status: 'fulfilled', value: [] });
        expect(mark.status).toBe('rejected');
        expect(claim.status).toBe('rejected');
      } finally {
        clients.forEach((client) => client.disconnect());
        sockets.forEach((socket) => socket.destroy());
        if (up) server.close();
      }
    },
    4_000,
  );

  // As on a half-open socket: the server is fine, but not on this connection.
  it('replaces a connection that went silent', async () => {
    const { server, sockets } = deafRedis(true, 3);
    const { conversation, marks, questions, clients } = services(
      await listen(server),
    );

    try {
      await Promise.allSettled([
        conversation.getHistory('7'),
        marks.get(7, '2026-12-01', 30),
        questions.claim('5', 101),
      ]);
      await wait(5_000);

      await expect(marks.get(7, '2026-12-01', 30)).resolves.toBeNull();
      await expect(questions.claim('5', 101)).resolves.toBe(true);
      expect(sockets).toHaveLength(6);
    } finally {
      clients.forEach((client) => client.disconnect());
      sockets.forEach((socket) => socket.destroy());
      server.close();
    }
  }, 12_000);

  it('keeps a connection that is only idle', async () => {
    const { server, sockets } = deafRedis(true, 0);
    const { marks, clients } = services(await listen(server));

    try {
      await marks.get(7, '2026-12-01', 30);
      await wait(6_000);
      await marks.get(7, '2026-12-01', 30);

      expect(sockets).toHaveLength(3);
    } finally {
      clients.forEach((client) => client.disconnect());
      sockets.forEach((socket) => socket.destroy());
      server.close();
    }
  }, 12_000);
});
