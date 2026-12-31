import * as fs from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { dump, load } from 'js-yaml';
import { OpenAI } from 'openai';
import { createClient } from 'redis';
import { LLMProgram, LLMProgramError, type ProgramConfig, ValidationError } from '../src/LLMProgram';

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

  it.each([
    { model: { name: 'another-model' } },
    { model: { temperature: 0 } },
    { model: { max_tokens: 250 } },
    { model: { response_format: 'text' } },
    { system_prompt: 'Classify this text differently.' },
    { version: '2.0.0' },
  ])('does not reuse a cached answer after changing %j', async (change) => {
    const cache = new Map<string, string>();
    (createClient as jest.Mock).mockReturnValue({
      connect: jest.fn(),
      get: (key: string) => cache.get(key),
      set: (key: string, value: string) => cache.set(key, value),
      quit: jest.fn(),
    });
    mockCreate
      .mockResolvedValueOnce({ choices: [{ message: { content: '{"sentiment":"positive","score":1}' } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: '{"sentiment":"neutral","score":0}' } }] });

    const dir = fs.mkdtempSync(path.join(tmpdir(), 'llmprogram-cache-'));
    const file = path.join(dir, 'program.yaml');
    const config = load(fs.readFileSync(SENTIMENT_YAML, 'utf8')) as ProgramConfig;
    const run = async () => {
      const program = new LLMProgram(file, { api_key: 'test-key' });
      try {
        return await program.call(SENTIMENT_INPUTS);
      } finally {
        await program.close();
      }
    };

    try {
      fs.writeFileSync(file, dump(config));
      expect((await run()).sentiment).toBe('positive');
      fs.writeFileSync(file, dump({ ...config, ...change, model: { ...config.model, ...change.model } }));
      expect((await run()).sentiment).toBe('neutral');
      expect((await run()).sentiment).toBe('neutral');
      expect(mockCreate).toHaveBeenCalledTimes(2);
      expect(cache.size).toBe(2);
    } finally {
      (createClient as jest.Mock).mockReset();
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
});
