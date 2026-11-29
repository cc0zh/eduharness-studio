import type { Static, TSchema } from '@sinclair/typebox';
import type { ModelCatalogEntry, ModelStatus } from './model-protocol.js';

export const structuredOutputTool = 'emit_result';
export const maxStructuredAttempts = 2;

export function structuredSystemPrompt(hasTools: boolean, correction: boolean): string {
  return `Return exactly one ${structuredOutputTool} tool call with a valid JSON object containing the required value field (use 「」 or “” instead of raw ASCII " inside Chinese string values, escape any remaining " as \\", and never return empty {} arguments).${hasTools ? ' Prefer calling emit_result directly without extra tool calls; only call a calculation tool for non-trivial multi-step, fraction, combinatorics, or probability checks—never for conceptual topics or trivial single-step arithmetic (like 3+1 or 18-5), and use panel bindings for exact expressions.' : ''}${correction ? ' Correct the previous output or tool use.' : ''}`;
}

export interface StructuredModelRequest<S extends TSchema> {
  schema: S;
  prompt: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxTokens?: number;
  /** A caller with its own correction loop can take ownership of retries. */
  attempts?: 1 | 2;
  /** Bounded wire-level retry for malformed emit_result JSON arguments (0 or 1). */
  syntaxRetries?: 0 | 1;
  /** Cheap, request-local syntax cleanup before strict output validation. */
  normalizeOutput?: (value: unknown) => unknown;
  tools?: readonly StructuredModelTool[];
  maxToolCalls?: number;
}

export function validModelRequestBudget({
  timeoutMs = 30_000,
  maxTokens = 2048,
  attempts = maxStructuredAttempts,
  syntaxRetries = 0,
  tools = [],
  maxToolCalls = 0,
}: Pick<
  StructuredModelRequest<TSchema>,
  'timeoutMs' | 'maxTokens' | 'attempts' | 'syntaxRetries' | 'tools' | 'maxToolCalls'
>): boolean {
  return (
    Number.isSafeInteger(timeoutMs) &&
    timeoutMs >= 1 &&
    timeoutMs <= 60_000 &&
    Number.isSafeInteger(maxTokens) &&
    maxTokens >= 1 &&
    (attempts === 1 || attempts === maxStructuredAttempts) &&
    (syntaxRetries === 0 || syntaxRetries === 1) &&
    Number.isSafeInteger(maxToolCalls) &&
    maxToolCalls >= 0 &&
    maxToolCalls <= 2 &&
    (maxToolCalls === 0 || tools.length > 0) &&
    tools.every(({ name }) => name && name !== structuredOutputTool) &&
    new Set(tools.map(({ name }) => name)).size === tools.length
  );
}

export interface StructuredModelTool {
  name: string;
  description: string;
  parameters: TSchema;
  run(input: unknown): unknown | Promise<unknown>;
}

export interface ModelGateway {
  getStatus(): Promise<ModelStatus>;
  getCatalog(): readonly ModelCatalogEntry[];
  setByok(credentials: unknown): boolean;
  clearByok(): void;
  modelListConnection(input: unknown): Promise<{ baseUrl: string; apiKey: string }>;
  generate<S extends TSchema>(
    request: StructuredModelRequest<S>,
  ): Promise<{ value: Static<S>; durationMs: number; toolCallsUsed?: number }>;
}

type FailureCode =
  | 'model_offline'
  | 'model_timeout'
  | 'model_request_failed'
  | 'model_invalid_output'
  | 'model_invalid_options';

export class ModelGenerationError extends Error {
  constructor(
    public readonly code: FailureCode,
    public readonly durationMs: number,
    /** Safe diagnostics only: no provider text, rejected values or credentials. */
    public readonly reasons: readonly string[] = [],
  ) {
    super(code);
    this.name = 'ModelGenerationError';
  }
}
