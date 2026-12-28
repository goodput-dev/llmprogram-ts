import * as fs from 'fs';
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

describe('LLMProgram', () => {
  const mockCreate = jest.fn();

  beforeEach(() => {
    mockCreate.mockReset();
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

  describe('caching', () => {
    const sentiment = { sentiment: 'positive', score: 0.95 };
    function mockRedis(cached: string | null) {
      const redis = {
        connect: jest.fn(),
        get: jest.fn().mockResolvedValue(cached),
        set: jest.fn(),
        quit: jest.fn(),
      };
      (createClient as jest.Mock).mockReturnValue(redis);
      return redis;
    }

    afterEach(() => {
      (createClient as jest.Mock).mockReset();
    });

    it('writes a miss with the configured TTL and serves the next call locally', async () => {
      const redis = mockRedis(null);
      mockCreate.mockResolvedValueOnce({
        choices: [{ message: { content: JSON.stringify(sentiment) } }],
      });
      const program = new LLMProgram(SENTIMENT_YAML, { api_key: 'test-key', cache_ttl: 60 });

      const first = await program.call(SENTIMENT_INPUTS);
      const second = await program.call(SENTIMENT_INPUTS);
      await program.close();

      // Each execution gets its own log_id, including cache hits.
      expect(first).toMatchObject(sentiment);
      expect(second).toMatchObject(sentiment);
      expect(program.getMetrics().cache_hits).toBe(1);
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(redis.connect).toHaveBeenCalledTimes(1);
      expect(redis.get).toHaveBeenCalledTimes(1);
      expect(redis.set).toHaveBeenCalledTimes(1);
      expect(redis.set).toHaveBeenCalledWith(
        redis.get.mock.calls[0][0], JSON.stringify(sentiment), { EX: 60 }
      );
      expect(redis.quit).toHaveBeenCalledTimes(1);
    });

    it('uses a Redis hit without calling the model or writing the entry back', async () => {
      const redis = mockRedis(JSON.stringify(sentiment));
      const program = new LLMProgram(SENTIMENT_YAML, { api_key: 'test-key' });

      const result = await program.call(SENTIMENT_INPUTS);
      await program.close();

      expect(result).toMatchObject(sentiment);
      expect(program.getMetrics().cache_hits).toBe(1);
      expect(mockCreate).not.toHaveBeenCalled();
      expect(redis.set).not.toHaveBeenCalled();
    });
  });
});
