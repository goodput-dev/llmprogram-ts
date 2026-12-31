#!/usr/bin/env node

import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { LLMProgram, ValidationError } from './LLMProgram';

interface ProgramInfo {
  name: string;
  description?: string;
  version?: string;
}

interface ProgramRequest {
  inputs: any;
  stream?: boolean;
}

interface ProgramResponse {
  result: any;
  log_id?: string;
}

function loadProgramsFromDirectory(directory: string): Map<string, LLMProgram> {
  const programs = new Map<string, LLMProgram>();
  
  if (!fs.existsSync(directory)) {
    throw new Error(`Directory ${directory} does not exist`);
  }
  
  const dirPath = path.resolve(directory);
  const files = fs.readdirSync(dirPath);
  
  for (const file of files) {
    if (file.endsWith('.yaml') || file.endsWith('.yml')) {
      try {
        const programPath = path.join(dirPath, file);
        const programName = path.basename(file, path.extname(file));
        const program = new LLMProgram(programPath);
        programs.set(programName, program);
      } catch (error: any) {
        console.warn(`Warning: Could not load program from ${file}: ${error.message}`);
      }
    }
  }
  
  return programs;
}

function createApp(programsDirectory: string = 'examples'): express.Application {
  const app = express();
  app.use(express.json());
  
  // Load programs
  let programs: Map<string, LLMProgram>;
  try {
    programs = loadProgramsFromDirectory(programsDirectory);
  } catch (error: any) {
    console.error(`Error loading programs: ${error.message}`);
    programs = new Map();
  }
  
  // Root endpoint
  app.get('/', (req: Request, res: Response) => {
    res.json({
      message: 'LLM Program API',
      programs: Array.from(programs.keys()),
      docs: '/docs',
      openapi: '/openapi.json'
    });
  });
  
  // List all available programs
  app.get('/programs', (req: Request, res: Response) => {
    const programInfos: ProgramInfo[] = [];
    
    for (const [name, program] of programs) {
      try {
        // In a real implementation, we would access the config properly
        programInfos.push({
          name,
          description: 'Description not available',
          version: '1.0.0'
        });
      } catch (error) {
        programInfos.push({ name });
      }
    }
    
    res.json(programInfos);
  });
  
  // Get detailed information about a specific program
  app.get('/programs/:programName', (req: Request, res: Response) => {
    const { programName } = req.params;
    
    if (!programs.has(programName)) {
      return res.status(404).json({ error: 'Program not found' });
    }
    
    // In a real implementation, we would return the actual program config
    res.json({ message: `Program ${programName} info would be returned here` });
  });
  
  // Run a specific program
  app.post('/programs/:programName/run', async (req: Request, res: Response) => {
    const { programName } = req.params;
    const programRequest: ProgramRequest = req.body;
    
    if (!programs.has(programName)) {
      return res.status(404).json({ error: 'Program not found' });
    }
    
    const program = programs.get(programName)!;
    const { inputs = {} } = programRequest ?? {};
    
    try {
      const result = await program.call(inputs);
      const response: ProgramResponse = { result };
      res.json(response);
    } catch (error: any) {
      // Input that fails the program's input_schema is the client's fault.
      // Output validation and other failures stay 500.
      const status = error instanceof ValidationError && error.kind === 'input' ? 400 : 500;
      res.status(status).json({ error: `Error running program: ${error.message}` });
    }
  });
  
  // Analytics endpoints would go here
  app.get('/analytics/llm-calls', (req: Request, res: Response) => {
    res.json({ message: 'LLM call stats would be returned here' });
  });
  
  app.get('/analytics/program-usage', (req: Request, res: Response) => {
    res.json({ message: 'Program usage stats would be returned here' });
  });
  
  app.get('/analytics/token-usage', (req: Request, res: Response) => {
    res.json({ message: 'Token usage stats would be returned here' });
  });
  
  return app;
}

function runServer(
  programsDirectory: string = 'examples',
  host: string = '127.0.0.1',
  port: number = 8000
): void {
  const app = createApp(programsDirectory);
  
  app.listen(port, host, () => {
    console.log(`LLM Program API server running at http://${host}:${port}/`);
  });
}

// If run directly
if (require.main === module) {
  const args = process.argv.slice(2);
  let directory = 'examples';
  let host = '127.0.0.1';
  let port = 8000;
  
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--directory' || args[i] === '-d') {
      directory = args[i + 1];
      i++;
    } else if (args[i] === '--host') {
      host = args[i + 1];
      i++;
    } else if (args[i] === '--port') {
      port = parseInt(args[i + 1], 10);
      i++;
    }
  }
  
  runServer(directory, host, port);
}

export { createApp, runServer };
