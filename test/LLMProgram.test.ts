import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OpenAI } from 'openai';
import { createClient } from 'redis';
import { LLMProgram, LLMProgramError, ValidationError } from '../src/LLMProgram';

jest.mock('openai', () => ({
  OpenAI: jest.fn(),
}));

jest.mock('redis', () => ({
  createClient: jest.fn(),
}));

const SENTIMENT_YAML = path.resolve(__dirname, '../examples/sentiment_analysis.yaml');
const SENTIMENT_INPUTS = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../examples/sentiment_inputs.json'), 'utf8')
);

function writeProgramVariant(mutate: (source: string) => string): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmprogram-test-'));
  const file = path.join(dir, 'program.yaml');
  const source = fs.readFileSync(SENTIMENT_YAML, 'utf8');
  const changed = mutate(source);
  if (changed === source) {
    throw new Error('program variant did not change');
  }
  fs.writeFileSync(file, changed);
  return { dir, file };
}

function installFakeRedis(): Map<string, string> {
  const store = new Map<string, string>();
  (createClient as unknown as jest.Mock).mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    quit: jest.fn().mockResolvedValue(undefined),
  }));
  return store;
}

describe('LLMProgram', () => {
  const mockCreate = jest.fn();

  beforeEach(() => {
    mockCreate.mockReset();
    (createClient as unknown as jest.Mock).mockReset();
    (OpenAI as unknown as jest.Mock).mockImplementation(() => ({
      chat: {
        completions: {
          create: mockCreate,
        },
      },
    }));
  });

  it('throws ENOENT when YAML file does not exist', () => {
    expect(
      () => new LLMProgram(path.resolve(__dirname, '../examples/does-not-exist.yaml'), { api_key: 'test', enable_cache: false })
    ).toThrow(/ENOENT/);
  });

  it('loads sentiment_analysis.yaml and runs call() with a mocked OpenAI client', async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({ sentiment: 'positive', score: 0.95 }) } }],
    });

    const program = new LLMProgram(SENTIMENT_YAML, {
      api_key: 'test-key',
      enable_cache: false,
    });

    const result = await program.call(SENTIMENT_INPUTS);
    expect(result).toMatchObject({ sentiment: 'positive', score: 0.95 });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    const callArgs = mockCreate.mock.calls[0][0];
    expect(callArgs.model).toBe('gpt-4.1-mini');
    expect(callArgs.messages[1].content).toContain('I love this product!');
  });

  it('rejects with LLMProgramError when input fails input_schema', async () => {
    const program = new LLMProgram(SENTIMENT_YAML, {
      api_key: 'test-key',
      enable_cache: false,
    });

    await expect(program.call({} as any)).rejects.toThrow(/Input validation failed/);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('rejects with LLMProgramError when mocked OpenAI response fails output_schema', async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({ sentiment: 'invalid_label', score: 2 }) } }],
    });

    const program = new LLMProgram(SENTIMENT_YAML, {
      api_key: 'test-key',
      enable_cache: false,
    });

    await expect(program.call(SENTIMENT_INPUTS)).rejects.toThrow(/Output validation failed/);
  });

  it('does not HTML-escape special characters when rendering the template', () => {
    const program = new LLMProgram(SENTIMENT_YAML, {
      api_key: 'test-key',
      enable_cache: false,
    });

    const rendered = (program as any).renderTemplate({
      text: 'I don\'t like <this> & "that"',
    });
    expect(rendered).toContain('I don\'t like <this> & "that"');
  });

  it('uses a different cache key when model.name changes and reuses the key for the same input', async () => {
    installFakeRedis();
    const variant = writeProgramVariant((source) => source.replace('name: gpt-4.1-mini', 'name: gpt-4.1'));
    const response = {
      choices: [{ message: { content: JSON.stringify({ sentiment: 'positive', score: 0.95 }) } }],
    };
    mockCreate.mockResolvedValue(response);

    try {
      const original = new LLMProgram(SENTIMENT_YAML, { api_key: 'test-key', enable_cache: true });
      const changedModel = new LLMProgram(variant.file, { api_key: 'test-key', enable_cache: true });

      await original.call(SENTIMENT_INPUTS);
      await changedModel.call(SENTIMENT_INPUTS);
      expect(mockCreate).toHaveBeenCalledTimes(2);
      expect(mockCreate.mock.calls[0][0].model).toBe('gpt-4.1-mini');
      expect(mockCreate.mock.calls[1][0].model).toBe('gpt-4.1');

      // Same program and input: served from the local cache.
      await original.call(SENTIMENT_INPUTS);
      expect(mockCreate).toHaveBeenCalledTimes(2);

      // Fresh instance with the same program and input: served from the shared cache.
      const sameProgram = new LLMProgram(SENTIMENT_YAML, { api_key: 'test-key', enable_cache: true });
      await sameProgram.call(SENTIMENT_INPUTS);
      expect(mockCreate).toHaveBeenCalledTimes(2);
    } finally {
      fs.rmSync(variant.dir, { recursive: true, force: true });
    }
  });

  it('uses a different cache key when system_prompt changes', async () => {
    installFakeRedis();
    const variant = writeProgramVariant((source) =>
      source.replace('You are a sentiment analysis expert.', 'You are a strict sentiment classifier.')
    );
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: JSON.stringify({ sentiment: 'positive', score: 0.95 }) } }],
    });

    try {
      const original = new LLMProgram(SENTIMENT_YAML, { api_key: 'test-key', enable_cache: true });
      const changedPrompt = new LLMProgram(variant.file, { api_key: 'test-key', enable_cache: true });

      await original.call(SENTIMENT_INPUTS);
      await changedPrompt.call(SENTIMENT_INPUTS);
      expect(mockCreate).toHaveBeenCalledTimes(2);
      expect(mockCreate.mock.calls[0][0].messages[0].content).toContain('You are a sentiment analysis expert.');
      expect(mockCreate.mock.calls[1][0].messages[0].content).toContain('You are a strict sentiment classifier.');
    } finally {
      fs.rmSync(variant.dir, { recursive: true, force: true });
    }
  });

  it('does not create a Redis client when enable_cache is false and logs progress to stderr', async () => {
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: JSON.stringify({ sentiment: 'positive', score: 0.95 }) } }],
    });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const program = new LLMProgram(SENTIMENT_YAML, {
        api_key: 'test-key',
        enable_cache: false,
      });
      const result = await program.call(SENTIMENT_INPUTS);
      expect(result).toMatchObject({ sentiment: 'positive', score: 0.95 });
      expect(createClient).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
