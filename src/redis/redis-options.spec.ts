// The three services on the real client, against a Redis that stops answering.
// The config fake and the reach into each client are untyped.
/* eslint-disable @typescript-eslint/no-unsafe-return */
import { Logger } from '@nestjs/common';
import { AddressInfo, createServer, Server, Socket } from 'net';
import { MonthMarksService } from 'src/agent/month-marks.service';
import { PaymentQuestions } from 'src/channels/telegram/payment-question.store';
import { ConversationService } from 'src/conversation/conversation.service';

// Answers what the client asks while connecting, if told to, and nothing else.
function deafRedis(handshake: boolean) {
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.on('data', (data) => {
      if (!handshake) return;
      const commands = data.toString().matchAll(/\*\d+\r\n\$\d+\r\n(\w+)/g);
      for (const [, command] of commands) {
        if (/^client$/i.test(command)) socket.write('+OK\r\n');
        if (/^info$/i.test(command)) socket.write('$11\r\nloading:0\r\n\r\n');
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

describe('Redis that does not answer', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());
  // ioredis leaves 2 s timers behind, for its commands and its disconnects,
  // and Jest kills a worker that still has them.
  afterAll(() => new Promise((resolve) => setTimeout(resolve, 2_100)));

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
});
