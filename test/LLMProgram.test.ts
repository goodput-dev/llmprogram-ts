import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import yaml from 'js-yaml';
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

  describe('with an incomplete program file', () => {
    const complete: Record<string, unknown> = {
      name: 'sentiment',
      model: { name: 'gpt-4.1-mini' },
      system_prompt: 'You analyse sentiment.',
      input_schema: { type: 'object' },
      output_schema: { type: 'object' },
      template: '{{ text }}',
    };
    let dir: string;

    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llmprogram-'));
    });

    afterEach(() => {
      fs.rmSync(dir, { recursive: true, force: true });
    });

    function loadError(content: string): unknown {
      const file = path.join(dir, 'sentiment.yaml');
      fs.writeFileSync(file, content);
      try {
        new LLMProgram(file, { api_key: 'test', enable_cache: false });
      } catch (error) {
        return error;
      }
      return undefined;
    }

    it.each([
      ['name', 'name'],
      ['model', 'model.name'],
      ['system_prompt', 'system_prompt'],
      ['template', 'template'],
      ['input_schema', 'input_schema'],
      ['output_schema', 'output_schema'],
    ])('names the file and the field when %s is missing', (key, field) => {
      const { [key]: _removed, ...rest } = complete;
      const error = loadError(yaml.dump(rest));
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as Error).message).toContain(`sentiment.yaml: missing required field "${field}"`);
    });

    it('names model.name when model has no name', () => {
      const error = loadError(yaml.dump({ ...complete, model: { temperature: 0 } }));
      expect((error as Error).message).toContain('missing required field "model.name"');
    });

    it.each([
      ['an empty file', ''],
      ['a list', '- name: sentiment'],
    ])('rejects %s', (_name, content) => {
      const error = loadError(content);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as Error).message).toContain('sentiment.yaml: the program must be a YAML mapping');
    });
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
