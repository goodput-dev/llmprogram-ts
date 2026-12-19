export interface ModelConfig {
    provider: string;
    name: string;
    temperature: number;
    max_tokens: number;
    response_format: string;
}
export interface ProgramConfig {
    name: string;
    description?: string;
    version?: string;
    model: ModelConfig;
    system_prompt: string;
    input_schema: any;
    output_schema: any;
    template: string;
    database?: {
        path?: string;
    };
}
export interface LLMProgramOptions {
    enable_cache?: boolean;
    redis_url?: string;
    cache_ttl?: number;
    max_workers?: number;
    tools?: Array<any>;
    api_key?: string;
    base_url?: string;
}
export interface LLMResponse {
    [key: string]: any;
    log_id?: string;
}
export interface Metrics {
    total_calls: number;
    cache_hits: number;
    total_tokens: number;
    total_cost: number;
    avg_response_time: number;
    tool_calls: number;
}
export declare class LLMProgramError extends Error {
    constructor(message: string);
}
export declare class ValidationError extends LLMProgramError {
    constructor(message: string);
}
export declare class SQLiteLogger {
    private program_path;
    private db_path?;
    private db;
    private initialized;
    private queue;
    private processing;
    constructor(program_path: string, db_path?: string | undefined);
    ensureInitialized(): Promise<void>;
    logExecution(function_input: any, function_output: any, llm_input: string, llm_output: string, function_version: string, response_metadata: any, execution_time: number): Promise<string>;
}
export declare class RedisCacheManager {
    private redis_url;
    private ttl;
    private redis;
    private initialized;
    constructor(redis_url?: string, ttl?: number);
    ensureConnection(): Promise<void>;
    generateCacheKey(prompt: string, params: any): string;
    get(key: string): Promise<any | null>;
    set(key: string, value: any): Promise<void>;
    close(): Promise<void>;
}
export declare class LLMProgram {
    private program_path;
    private config;
    private client;
    private cache_manager;
    private metrics;
    private logger;
    private version;
    private tools;
    private local_cache;
    private local_cache_ttl;
    private compiledTemplate;
    constructor(program_path: string, options?: LLMProgramOptions);
    private loadConfig;
    private renderTemplate;
    private validateInput;
    private validateOutput;
    private cleanLocalCache;
    batchProcess(inputs: Array<any>): Promise<Array<any>>;
    call(input: any): Promise<LLMResponse>;
    getMetrics(): Metrics;
    close(): Promise<void>;
}
export default LLMProgram;
//# sourceMappingURL=LLMProgram.d.ts.map