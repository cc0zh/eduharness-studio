import type { Static, TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import type { StructuredModelTool } from './structured-model.js';
import {
  hasSensitiveFields,
  parseJsonObjectFromText,
  recoverArgumentsFromError,
  type StructuredToolCall,
  schemaReasons,
  sensitiveOutputReason,
  stripBlankOptionalFields,
  type ToolArgumentsError,
} from './structured-model-output.js';

export type { StructuredToolCall, ToolArgumentsError } from './structured-model-output.js';

interface AssistantContentPart {
  type: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
  argumentsError?: string;
  text?: string;
}

function classifyArgumentsError(argumentsError: string): ToolArgumentsError {
  const firstLine = argumentsError.split('\n', 1)[0] ?? '';
  return firstLine.includes('must be a JSON object') ? 'non_object' : 'malformed_json';
}

export function extractStructuredToolCalls(
  content: readonly AssistantContentPart[],
  stopReason: string,
  outputTool: string,
): StructuredToolCall[] {
  const calls = content.flatMap((part): StructuredToolCall[] => {
    if (part.type !== 'toolCall' || typeof part.id !== 'string' || typeof part.name !== 'string') {
      return [];
    }
    if (part.argumentsError) {
      const recovered = recoverArgumentsFromError(part.argumentsError);
      if (recovered) return [{ id: part.id, name: part.name, arguments: recovered }];
      return [
        {
          id: part.id,
          name: part.name,
          arguments: {},
          argumentsError: classifyArgumentsError(part.argumentsError),
        },
      ];
    }
    return [{ id: part.id, name: part.name, arguments: part.arguments ?? {} }];
  });
  if (
    stopReason === 'toolUse' &&
    calls.length === 1 &&
    calls[0].name === outputTool &&
    !calls[0].argumentsError &&
    Object.keys(calls[0].arguments).length === 0
  ) {
    const text = content
      .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
      .join('\n');
    const recovered = parseJsonObjectFromText(text);
    if (recovered) calls[0] = { ...calls[0], arguments: recovered };
  }
  return calls;
}

export interface StructuredToolDefinition {
  name: string;
  description: string;
  parameters: TSchema;
}

export interface StructuredToolResponse<TMessage> {
  message: TMessage;
  stopReason: string;
  calls: readonly StructuredToolCall[];
}

interface ContentPart {
  type: string;
  id?: string;
  arguments?: Record<string, unknown>;
  argumentsError?: string;
}

interface ToolCallMessage {
  role: string;
  content: string | readonly ContentPart[];
}

export function redactToolCallArguments<TMessage extends ToolCallMessage>(
  message: TMessage,
  calls: readonly StructuredToolCall[],
  rejectedSubmission = false,
): TMessage {
  if (message.role !== 'assistant' || typeof message.content === 'string') return message;
  const callIds = new Set(calls.map(({ id }) => id));
  const secretArgument = /(?:key|token|secret|password|credential|authorization|cookie)/i;
  return {
    ...message,
    content: message.content.flatMap((part) => {
      if (part.type !== 'toolCall' || !part.id || !callIds.has(part.id) || !part.arguments) {
        if (rejectedSubmission) return [];
        if (part.argumentsError === undefined) return [part];
        const { argumentsError: _discarded, ...cleanPart } = part;
        return [cleanPart];
      }
      const { argumentsError: _discarded, ...cleanPart } = part;
      return {
        ...cleanPart,
        arguments: rejectedSubmission
          ? {}
          : Object.fromEntries(
              Object.entries(part.arguments).map(([key, value]) => [
                key,
                secretArgument.test(key) ? '[已隐藏]' : value,
              ]),
            ),
      };
    }),
  } as TMessage;
}

interface LoopOptions<S extends TSchema, TMessage> {
  schema: S;
  messages: readonly TMessage[];
  tools: readonly StructuredModelTool[];
  toolLimit: number;
  attempts: 1 | 2;
  syntaxRetries?: 0 | 1;
  normalizeOutput?: (value: unknown) => unknown;
  reflectsCredential: (value: unknown) => boolean;
  output: StructuredToolDefinition;
  complete: (request: {
    messages: readonly TMessage[];
    tools: readonly StructuredToolDefinition[];
    correction: boolean;
  }) => Promise<StructuredToolResponse<TMessage>>;
  appendToolResult: (call: StructuredToolCall, content: string, isError: boolean) => TMessage;
  redactToolArguments: (
    message: TMessage,
    calls: readonly StructuredToolCall[],
    rejectedSubmission?: boolean,
  ) => TMessage;
}

const safeSyntaxRetryPrompt =
  'emit_result arguments were malformed JSON. Re-emit the complete structured result as a single valid JSON object inside value: use 「」 or “” instead of unescaped ASCII double quotes, avoid trailing commas, and close every brace and bracket.';

function schemaCorrection(reasons: readonly string[]) {
  return `model_invalid_output: the structured result violated these constraints: ${reasons.join('; ')}. Correct only the reported fields; do not repeat rejected values or include secrets.`;
}

function boundedResult(result: unknown) {
  try {
    const content = typeof result === 'string' ? result : JSON.stringify(result);
    return content && content.length <= 2048
      ? { content, isError: false }
      : { content: 'Tool result was empty or exceeded the safe output limit.', isError: true };
  } catch {
    return { content: 'Tool result could not be serialized safely.', isError: true };
  }
}

export async function runStructuredModelLoop<S extends TSchema, TMessage>(
  options: LoopOptions<S, TMessage>,
): Promise<
  { value: Static<S>; toolCallsUsed: number } | { invalidReasons: string[]; toolCallsUsed: number }
> {
  const messages = [...options.messages];
  let toolCallsUsed = 0;
  let toolRoundsLeft = options.toolLimit;
  const maxSyntaxRetries = options.syntaxRetries ?? 0;
  let syntaxRetriesLeft = maxSyntaxRetries;
  let invalidOutputs = 0;
  let invalidReasons = ['expected one final structured result'];

  // Tool exchanges never consume a submission. Once exhausted, only emit_result is offered.
  while (invalidOutputs < options.attempts) {
    const inSyntaxRetry = syntaxRetriesLeft < maxSyntaxRetries;
    const useTools = !inSyntaxRetry && toolRoundsLeft > 0 && toolCallsUsed < options.toolLimit;
    const tools = [
      options.output,
      ...(useTools
        ? options.tools.map(({ name, description, parameters }) => ({
            name,
            description,
            parameters,
          }))
        : []),
    ];
    const response = await options.complete({
      messages,
      tools,
      correction: invalidOutputs > 0 || inSyntaxRetry,
    });
    const [call, extra] = response.calls;
    if (
      options.reflectsCredential(response.message) ||
      response.calls.some((entry) => options.reflectsCredential(entry.arguments))
    ) {
      invalidReasons = [sensitiveOutputReason];
      invalidOutputs++;
      continue;
    }
    if (response.stopReason === 'length') {
      invalidReasons = [
        'emit_result output was truncated at the token limit; return a shorter, valid JSON object',
      ];
      invalidOutputs++;
      continue;
    }
    if (response.stopReason === 'toolUse' && call?.name === options.output.name && !extra) {
      if (call.argumentsError) {
        invalidReasons = [
          call.argumentsError === 'non_object'
            ? 'emit_result arguments must be a valid JSON object containing only the required value field'
            : 'emit_result arguments were malformed JSON; ensure valid JSON string escaping without unescaped double quotes',
        ];
        if (syntaxRetriesLeft > 0) {
          syntaxRetriesLeft--;
          messages.push(options.redactToolArguments(response.message, [call], true));
          messages.push(options.appendToolResult(call, safeSyntaxRetryPrompt, true));
          continue;
        }
        invalidOutputs++;
        if (invalidOutputs < options.attempts) {
          messages.push(options.redactToolArguments(response.message, [call], true));
          messages.push(options.appendToolResult(call, schemaCorrection(invalidReasons), true));
        }
        continue;
      }
      const args = call.arguments;
      const objectArgs = args !== null && typeof args === 'object' && !Array.isArray(args);
      const hasValue = objectArgs && Object.hasOwn(args, 'value');
      const emptyArgs = objectArgs && Object.keys(args).length === 0;
      const badEnvelope = !objectArgs || (hasValue && Object.keys(args).length !== 1);
      const envelopeReason = 'emit_result must contain only the required value field';
      const sensitive = hasSensitiveFields(args);
      invalidReasons = [];
      if (badEnvelope) {
        invalidReasons.push(envelopeReason);
      } else {
        // A bare object can be the complete result. Do not guess when both shapes are present.
        const candidate = (options.normalizeOutput ?? stripBlankOptionalFields)(
          hasValue ? args.value : args,
        );
        if (Value.Check(options.schema, candidate)) {
          if (!sensitive) return { value: candidate, toolCallsUsed };
        } else if (emptyArgs) {
          invalidReasons.push(
            'emit_result arguments were empty; pass the complete structured result inside the required value field',
          );
        } else {
          if (!hasValue) invalidReasons.push(envelopeReason);
          invalidReasons.push(...schemaReasons(options.schema, candidate));
        }
      }
      if (sensitive && !invalidReasons.some((reason) => reason.includes('[sensitive-field]'))) {
        invalidReasons = [sensitiveOutputReason, ...invalidReasons];
      }
      invalidReasons = [
        ...new Set(
          invalidReasons.map((reason) =>
            options.reflectsCredential(reason) ? sensitiveOutputReason : reason,
          ),
        ),
      ];
      invalidOutputs++;
      if (invalidOutputs < options.attempts) {
        messages.push(options.redactToolArguments(response.message, [call], true));
        messages.push(options.appendToolResult(call, schemaCorrection(invalidReasons), true));
      }
      continue;
    }

    if (useTools && response.stopReason === 'toolUse' && response.calls.length > 0) {
      toolRoundsLeft--;
      messages.push(options.redactToolArguments(response.message, response.calls));
      for (const invocation of response.calls) {
        const tool = options.tools.find(({ name }) => name === invocation.name);
        if (invocation.name === options.output.name) {
          messages.push(
            options.appendToolResult(
              invocation,
              'Return the structured result separately, after any other tool calls.',
              true,
            ),
          );
        } else if (invocation.argumentsError) {
          messages.push(
            options.appendToolResult(
              invocation,
              'Tool arguments were malformed JSON; ensure valid JSON object syntax.',
              true,
            ),
          );
        } else if (tool && toolCallsUsed < options.toolLimit) {
          toolCallsUsed++;
          try {
            const result = boundedResult(await tool.run(invocation.arguments));
            messages.push(options.appendToolResult(invocation, result.content, result.isError));
          } catch {
            messages.push(
              options.appendToolResult(
                invocation,
                'Tool execution failed; details were withheld.',
                true,
              ),
            );
          }
        } else {
          messages.push(
            options.appendToolResult(
              invocation,
              tool ? 'The tool-call limit is exhausted.' : 'This tool is not available.',
              true,
            ),
          );
        }
      }
      continue;
    }

    invalidReasons = ['expected one final structured emit_result call'];
    invalidOutputs++;
  }
  return { invalidReasons, toolCallsUsed };
}
