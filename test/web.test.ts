import type { Server } from 'http';
import type { AddressInfo } from 'net';
import * as path from 'path';
import { OpenAI } from 'openai';
import { createClient } from 'redis';
import { createApp } from '../src/web';

jest.mock('openai', () => ({
  OpenAI: jest.fn(),
}));

jest.mock('redis', () => ({
  createClient: jest.fn(),
}));

const EXAMPLES_DIR = path.resolve(__dirname, '../examples');

describe('Web Module', () => {
  it('should create an express app', () => {
    const app = createApp();
    expect(app).toBeDefined();
    expect(typeof app).toBe('function'); // Express app is a function
  });
});

describe('POST /programs/:programName/run', () => {
  const mockCreate = jest.fn();
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    (OpenAI as unknown as jest.Mock).mockImplementation(() => ({
      chat: { completions: { create: mockCreate } },
    }));
    (createClient as jest.Mock).mockImplementation(() => ({
      connect: jest.fn().mockResolvedValue(undefined),
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue(undefined),
    }));

    const app = createApp(EXAMPLES_DIR);
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    mockCreate.mockReset();
  });

  const run = (body: unknown) =>
    fetch(`${baseUrl}/programs/sentiment_analysis/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('returns 400 for input that fails input_schema and does not call the model', async () => {
    const res = await run({ inputs: {} });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/Input validation failed/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it.each([false, 0, '', null])('validates %p without replacing it with an empty object', async (inputs) => {
    const res = await run({ inputs });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('"keyword":"type"');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('returns 500 when the model output fails output_schema', async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({ sentiment: 'invalid_label', score: 2 }) } }],
    });
    const res = await run({ inputs: { text: 'output check' } });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/Output validation failed/);
  });

  it('returns 500 when the model call fails', async () => {
    mockCreate.mockRejectedValueOnce(new Error('offline'));
    const res = await run({ inputs: { text: 'provider check' } });
    expect(res.status).toBe(500);
  });
});
