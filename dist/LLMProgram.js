"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LLMProgram = exports.RedisCacheManager = exports.SQLiteLogger = exports.ValidationError = exports.LLMProgramError = void 0;
const fs_1 = __importDefault(require("fs"));
const openai_1 = require("openai");
const js_yaml_1 = __importDefault(require("js-yaml"));
const handlebars_1 = __importDefault(require("handlebars"));
const ajv_1 = __importDefault(require("ajv"));
const crypto_1 = require("crypto");
const redis_1 = require("redis");
class LLMProgramError extends Error {
    constructor(message) {
        super(message);
        this.name = 'LLMProgramError';
    }
}
exports.LLMProgramError = LLMProgramError;
class ValidationError extends LLMProgramError {
    constructor(message) {
        super(message);
        this.name = 'ValidationError';
    }
}
exports.ValidationError = ValidationError;
class SQLiteLogger {
    constructor(program_path, db_path) {
        this.program_path = program_path;
        this.db_path = db_path;
        this.initialized = false;
        this.queue = [];
        this.processing = false;
        if (!db_path) {
            this.db_path = program_path.replace(/\.[^/.]+$/, '') + '.db';
        }
    }
    async ensureInitialized() {
        if (this.initialized)
            return;
        // In a real implementation, we would initialize the SQLite database here
        // For now, we'll just mark it as initialized
        this.initialized = true;
    }
    async logExecution(function_input, function_output, llm_input, llm_output, function_version, response_metadata, execution_time) {
        await this.ensureInitialized();
        // In a real implementation, we would log to the database here
        // For now, we'll just return a mock log ID
        const log_id = Math.random().toString(36).substring(2, 15);
        return log_id;
    }
}
exports.SQLiteLogger = SQLiteLogger;
class RedisCacheManager {
    constructor(redis_url = "redis://localhost:6379", ttl = 3600) {
        this.redis_url = redis_url;
        this.ttl = ttl;
        this.redis = null;
        this.initialized = false;
    }
    async ensureConnection() {
        if (this.initialized)
            return;
        try {
            this.redis = (0, redis_1.createClient)({ url: this.redis_url });
            await this.redis.connect();
            this.initialized = true;
        }
        catch (error) {
            throw new LLMProgramError(`Redis connection failed: ${error.message}`);
        }
    }
    generateCacheKey(prompt, params) {
        const cacheData = {
            prompt,
            params
        };
        return `llm_cache:${(0, crypto_1.createHash)('md5')
            .update(JSON.stringify(cacheData))
            .digest('hex')}`;
    }
    async get(key) {
        await this.ensureConnection();
        if (!this.redis)
            return null;
        try {
            const cachedData = await this.redis.get(key);
            return cachedData ? JSON.parse(cachedData) : null;
        }
        catch (error) {
            console.error(`Failed to retrieve from Redis cache: ${error.message}`);
            return null;
        }
    }
    async set(key, value) {
        await this.ensureConnection();
        if (!this.redis)
            return;
        try {
            await this.redis.set(key, JSON.stringify(value), { EX: this.ttl });
        }
        catch (error) {
            console.error(`Failed to store in Redis cache: ${error.message}`);
        }
    }
    async close() {
        if (this.redis) {
            await this.redis.quit();
            this.initialized = false;
        }
    }
}
exports.RedisCacheManager = RedisCacheManager;
class LLMProgram {
    constructor(program_path, options = {}) {
        this.program_path = program_path;
        this.tools = [];
        this.local_cache = new Map();
        this.local_cache_ttl = 300; // 5 minutes
        // Load config
        this.config = this.loadConfig();
        this.compiledTemplate = handlebars_1.default.compile(this.config.template, { noEscape: true });
        // Initialize OpenAI client
        this.client = new openai_1.OpenAI({
            apiKey: options.api_key || process.env.OPENAI_API_KEY,
            baseURL: options.base_url
        });
        // Initialize cache manager
        this.cache_manager = options.enable_cache !== false ?
            new RedisCacheManager(options.redis_url, options.cache_ttl) : null;
        // Initialize metrics
        this.metrics = {
            total_calls: 0,
            cache_hits: 0,
            total_tokens: 0,
            total_cost: 0,
            avg_response_time: 0,
            tool_calls: 0
        };
        // Initialize logger
        const dbPath = this.config.database?.path;
        this.logger = new SQLiteLogger(program_path, dbPath);
        // Set version
        this.version = this.config.version || '1.0.0';
        // Set tools
        if (options.tools) {
            this.tools = options.tools;
        }
    }
    loadConfig() {
        const fileContent = fs_1.default.readFileSync(this.program_path, 'utf8');
        return js_yaml_1.default.load(fileContent);
    }
    renderTemplate(context) {
        return this.compiledTemplate(context);
    }
    validateInput(inputData) {
        const ajv = new ajv_1.default();
        const validate = ajv.compile(this.config.input_schema);
        if (!validate(inputData)) {
            throw new ValidationError(`Input validation failed: ${JSON.stringify(validate.errors)}`);
        }
    }
    validateOutput(outputData) {
        const ajv = new ajv_1.default();
        const validate = ajv.compile(this.config.output_schema);
        if (!validate(outputData)) {
            throw new ValidationError(`Output validation failed: ${JSON.stringify(validate.errors)}`);
        }
    }
    cleanLocalCache() {
        const now = Date.now();
        for (const [key, entry] of this.local_cache.entries()) {
            if (now - entry.timestamp > this.local_cache_ttl * 1000) {
                this.local_cache.delete(key);
            }
        }
    }
    async batchProcess(inputs) {
        // Clean local cache before processing
        this.cleanLocalCache();
        // Process inputs in parallel
        const results = await Promise.all(inputs.map(input => this.call(input)));
        return results;
    }
    async call(input) {
        const startTime = Date.now();
        try {
            // Validate input
            this.validateInput(input);
            // Render template
            const userPrompt = this.renderTemplate(input);
            // Check local cache first
            const cacheKey = this.cache_manager?.generateCacheKey(userPrompt, input);
            if (cacheKey) {
                const cachedEntry = this.local_cache.get(cacheKey);
                if (cachedEntry && Date.now() - cachedEntry.timestamp <= this.local_cache_ttl * 1000) {
                    this.metrics.cache_hits++;
                    console.error(`Local cache hit for program ${this.program_path}`);
                    // Log the cached execution
                    const executionTime = (Date.now() - startTime) / 1000;
                    const logId = await this.logger.logExecution(input, cachedEntry.value, userPrompt, JSON.stringify(cachedEntry.value), this.version, { cache_hit: true, cache_source: 'local' }, executionTime);
                    return { ...cachedEntry.value, log_id: logId };
                }
            }
            // Check Redis cache if enabled
            if (this.cache_manager && cacheKey) {
                const cachedResponse = await this.cache_manager.get(cacheKey);
                if (cachedResponse) {
                    this.metrics.cache_hits++;
                    console.error(`Redis cache hit for program ${this.program_path}`);
                    // Update local cache
                    this.local_cache.set(cacheKey, {
                        value: cachedResponse,
                        timestamp: Date.now()
                    });
                    // Log the cached execution
                    const executionTime = (Date.now() - startTime) / 1000;
                    const logId = await this.logger.logExecution(input, cachedResponse, userPrompt, JSON.stringify(cachedResponse), this.version, { cache_hit: true, cache_source: 'redis' }, executionTime);
                    return { ...cachedResponse, log_id: logId };
                }
            }
            // Prepare messages
            const messages = [
                { role: "system", content: this.config.system_prompt },
                { role: "user", content: userPrompt }
            ];
            // Make API call
            const response = await this.client.chat.completions.create({
                model: this.config.model.name,
                messages: messages,
                temperature: this.config.model.temperature,
                max_tokens: this.config.model.max_tokens,
                response_format: { type: this.config.model.response_format }
            });
            // Parse and validate response
            const result = JSON.parse(response.choices[0].message.content || '{}');
            this.validateOutput(result);
            // Update metrics
            const executionTime = (Date.now() - startTime) / 1000;
            this.metrics.total_calls++;
            this.metrics.avg_response_time = this.metrics.total_calls > 1 ?
                ((this.metrics.avg_response_time * (this.metrics.total_calls - 1) + executionTime) /
                    this.metrics.total_calls) : executionTime;
            if (response.usage) {
                this.metrics.total_tokens += response.usage.total_tokens;
                // Approximate cost calculation
                const costPer1kTokens = 0.002; // Example rate
                this.metrics.total_cost += (response.usage.total_tokens / 1000) * costPer1kTokens;
            }
            // Cache the result if caching is enabled
            if (this.cache_manager && cacheKey) {
                await this.cache_manager.set(cacheKey, result);
                // Update local cache
                this.local_cache.set(cacheKey, {
                    value: result,
                    timestamp: Date.now()
                });
            }
            // Log the execution
            const logId = await this.logger.logExecution(input, result, userPrompt, JSON.stringify(result), this.version, {}, executionTime);
            // Add log ID to the result
            result.log_id = logId;
            console.error(`Program ${this.program_path} executed successfully in ${executionTime.toFixed(2)}s`);
            return result;
        }
        catch (error) {
            if (error instanceof Error) {
                throw new LLMProgramError(`LLM program execution failed: ${error.message}`);
            }
            else {
                throw new LLMProgramError(`LLM program execution failed: ${String(error)}`);
            }
        }
    }
    getMetrics() {
        return { ...this.metrics };
    }
    async close() {
        if (this.cache_manager) {
            await this.cache_manager.close();
        }
    }
}
exports.LLMProgram = LLMProgram;
exports.default = LLMProgram;
//# sourceMappingURL=LLMProgram.js.map