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

  it.each([
    { choices: [], message: 'model returned no choices' },
    { choices: [{ message: { content: null } }], message: 'model returned empty content' },
    { choices: [{ message: { content: '   ' } }], message: 'model returned empty content' },
    { choices: [{ message: { content: 'not json' } }], message: 'model response is not valid JSON: not json' },
  ])('reports $message', async ({ choices, message }) => {
    mockCreate.mockResolvedValueOnce({ choices });
    const program = new LLMProgram(SENTIMENT_YAML, { api_key: 'test-key', enable_cache: false });

    const call = program.call(SENTIMENT_INPUTS);
    await expect(call).rejects.toBeInstanceOf(LLMProgramError);
    await expect(call).rejects.toThrow(message);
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
