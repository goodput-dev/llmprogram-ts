#!/usr/bin/env node
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const commander_1 = require("commander");
const fs_1 = __importDefault(require("fs"));
const js_yaml_1 = __importDefault(require("js-yaml"));
const LLMProgram_1 = require("./LLMProgram");
const program = new commander_1.Command();
program
    .name('llmprogram')
    .description('CLI for running LLM programs')
    .version('0.1.0');
// Generate dataset command
program
    .command('generate-dataset')
    .description('Generate an instruction dataset for LLM fine-tuning')
    .argument('<database_path>', 'The path to the SQLite database file')
    .argument('<output_path>', 'The path to write the generated dataset to')
    .action((databasePath, outputPath) => {
    console.log(`Generating dataset from ${databasePath} to ${outputPath}`);
    // Implementation would go here
    console.log('Dataset generation not yet implemented');
});
// Run command
program
    .command('run')
    .description('Run an LLM program with inputs')
    .argument('<program_path>', 'The path to the program YAML file')
    .option('-i, --inputs <path>', 'Path to JSON/YAML file containing inputs')
    .option('-o, --output <path>', 'Path to output file (default: stdout)')
    .option('-s, --stream', 'Stream the response')
    .option('--input-json <json>', 'JSON string of inputs')
    .option('--no-cache', 'Disable Redis and local caching')
    .option('--redis-url <url>', 'Redis connection URL')
    .option('--base-url <url>', 'OpenAI-compatible base URL')
    .option('--api-key <key>', 'API key for the LLM provider')
    .action(async (programPath, options) => {
    try {
        let inputs = {};
        if (options.inputJson) {
            inputs = JSON.parse(options.inputJson);
        }
        else if (options.inputs) {
            const fileContent = fs_1.default.readFileSync(options.inputs, 'utf8');
            if (options.inputs.endsWith('.yaml') || options.inputs.endsWith('.yml')) {
                inputs = js_yaml_1.default.load(fileContent);
            }
            else {
                inputs = JSON.parse(fileContent);
            }
        }
        const llmProgram = new LLMProgram_1.LLMProgram(programPath, {
            enable_cache: options.cache,
            redis_url: options.redisUrl,
            base_url: options.baseUrl,
            api_key: options.apiKey,
        });
        const result = await llmProgram.call(inputs);
        if (options.output) {
            fs_1.default.writeFileSync(options.output, JSON.stringify(result, null, 2));
            console.log(`Results saved to ${options.output}`);
        }
        else {
            console.log(JSON.stringify(result, null, 2));
        }
        await llmProgram.close();
    }
    catch (error) {
        console.error(`Error running program: ${error.message}`);
        process.exit(1);
    }
});
// Generate YAML command
program
    .command('generate-yaml')
    .description('Generate an LLM program YAML file based on description')
    .argument('<description>', 'Description of what the LLM program should do')
    .option('--example-input <input>', 'Example of the input the program will receive')
    .option('--example-output <output>', 'Example of the output the program should generate')
    .option('-o, --output <path>', 'Path to output YAML file (default: stdout)')
    .option('--api-key <key>', 'OpenAI API key (optional, defaults to OPENAI_API_KEY env var)')
    .action((description, options) => {
    console.log(`Generating YAML program based on: ${description}`);
    // Implementation would go here
    console.log('YAML generation not yet implemented');
});
// Analytics command
program
    .command('analytics')
    .description('Show analytics data')
    .option('--db-path <path>', 'Path to the analytics database', 'llmprogram_analytics.duckdb')
    .option('--program <name>', 'Filter by program name')
    .option('--model <name>', 'Filter by model name')
    .action((options) => {
    console.log(`Showing analytics from ${options.dbPath}`);
    // Implementation would go here
    console.log('Analytics not yet implemented');
});
program.parse();
//# sourceMappingURL=cli.js.map