import type { TSchema } from '@sinclair/typebox';
import { type ValueError, ValueErrorType } from '@sinclair/typebox/errors';
import { Value } from '@sinclair/typebox/value';
import { containsCredential } from './model-configuration.js';

const safeSchemaFields = new Set(
  'id count title topic foundation goal units lessons summary depth keypoints objective basis examples misconceptions sources url snippet opening diagnosis status strategy stage say board ask choices verified_keypoint done actions resolution conclusion panels bindings key expression format quoted_error diagram highlight voiceover next_ask transfer type step_id column card_id content formula diagram_kind description page_id target_text style checkpoint mode prompt hint options label keypoint_id insert_keypoint name value svg text field spec kind layout nodes edges sublabel from to dashed caption items value_binding display unit points segments polygons right_angle vertex a b x y fill'.split(
    ' ',
  ),
);
const sensitiveField =
  /(?:api[_-]?key|access[_-]?key|private[_-]?key|token|secret|password|credential|authorization|cookie)/i;

export const sensitiveOutputReason = 'structured output contains a [sensitive-field]';

export type ToolArgumentsError = 'malformed_json' | 'non_object';

export interface StructuredToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  argumentsError?: ToolArgumentsError;
}

const receivedArgumentsMarker = '\n\nReceived arguments:\n';
const validJsonEscapes = new Set(['"', '\\', '/', 'b', 'f', 'n', 'r', 't']);
const maxRepairableJsonLength = 65_536;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nextNonWs(raw: string, start: number): number {
  let index = start;
  while (index < raw.length && /\s/.test(raw[index])) index++;
  return index;
}

const controlEscapes: Record<string, string> = {
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\b': '\\b',
  '\f': '\\f',
};
const escapeControlChar = (ch: string) =>
  controlEscapes[ch] ?? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`;
const objectKeyValueStart = /^"[a-zA-Z_][a-zA-Z0-9_-]{0,63}"\s*:\s*["{[\-0-9tfn]/;
const arrayObjectItemStart = /^\{\s*"[a-zA-Z_][a-zA-Z0-9_-]{0,63}"\s*:/;
function isValidAfterClose(raw: string, afterCloseStart: number, balanced: boolean): boolean {
  const afterIdx = nextNonWs(raw, afterCloseStart);
  const after = raw[afterIdx];
  if (after === undefined || after === ',' || after === '}' || after === ']') return true;
  if (!balanced) return false;
  if (after === '"') return objectKeyValueStart.test(raw.slice(afterIdx, afterIdx + 84));
  if (after === '{') return arrayObjectItemStart.test(raw.slice(afterIdx, afterIdx + 90));
  return false;
}

function isClosingStringQuote(
  raw: string,
  index: number,
  inKey: boolean,
  container: 'object' | 'array' | undefined,
  balanced: boolean,
): boolean {
  const nextIdx = nextNonWs(raw, index + 1);
  if (nextIdx >= raw.length) return true;
  const next = raw[nextIdx];
  if (inKey) return next === ':';
  if (container === 'object') {
    if (next === '}') return isValidAfterClose(raw, nextIdx + 1, balanced);
    if (next === ',') {
      const afterIdx = nextNonWs(raw, nextIdx + 1);
      if (raw[afterIdx] === '}') return isValidAfterClose(raw, afterIdx + 1, balanced);
      return /^"[^"\\\r\n]{1,64}"\s*:\s*["{[\-0-9tfn]/.test(raw.slice(afterIdx, afterIdx + 84));
    }
    return next === '"' && balanced && objectKeyValueStart.test(raw.slice(nextIdx, nextIdx + 84));
  }
  if (container === 'array') {
    if (next === ']') return isValidAfterClose(raw, nextIdx + 1, balanced);
    if (next === ',') {
      const afterIdx = nextNonWs(raw, nextIdx + 1);
      const after = raw[afterIdx];
      if (after === ']') return isValidAfterClose(raw, afterIdx + 1, balanced);
      return balanced && after !== undefined && /["{[\-0-9tfn]/.test(after);
    }
    return next === '"' && balanced && raw.slice(index + 1, nextIdx).includes('\n');
  }
  return false;
}

function repairMalformedJson(raw: string, preferBalanced: boolean): string {
  const stack: { kind: 'object' | 'array'; phase: 'key' | 'colon' | 'value' | 'comma' }[] = [];
  let inString = false;
  let inKey = false;
  let escapedQuotes = 0;
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!inString) {
      if (/\s/.test(ch)) {
        out += ch;
        continue;
      }
      const top = stack.at(-1);
      if (ch === ',') {
        const next = raw[nextNonWs(raw, i + 1)];
        if (next === '}' || next === ']') continue;
        if (top) top.phase = top.kind === 'object' ? 'key' : 'value';
      } else if (ch === '}' || ch === ']') {
        stack.pop();
        out += ch;
        const parent = stack.at(-1);
        if (parent) parent.phase = 'comma';
        if (stack.length === 0 && /^[\s}]+$/.test(raw.slice(i + 1))) break;
        continue;
      } else if (ch === ':') {
        if (top?.kind === 'object') top.phase = 'value';
      } else {
        if (top?.phase === 'comma') {
          if (
            (top.kind === 'object' && ch === '"') ||
            (top.kind === 'array' && /["{[\-0-9tfn]/.test(ch))
          ) {
            out += ',';
            top.phase = top.kind === 'object' ? 'key' : 'value';
          }
        }
        if (ch === '{') stack.push({ kind: 'object', phase: 'key' });
        else if (ch === '[') stack.push({ kind: 'array', phase: 'value' });
        else if (ch === '"') {
          inString = true;
          inKey = top?.kind === 'object' && top.phase === 'key';
          escapedQuotes = 0;
        } else if (top?.phase === 'value' && /[-0-9tfn]/.test(ch)) {
          let end = i + 1;
          while (end < raw.length && /[0-9eE.+\-a-z]/.test(raw[end])) end++;
          out += raw.slice(i, end);
          i = end - 1;
          top.phase = 'comma';
          continue;
        }
      }
      out += ch;
      continue;
    }
    if (ch === '\\') {
      const next = raw[i + 1];
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
        out += raw.slice(i, i + 6);
        i += 5;
      } else if (next !== undefined && validJsonEscapes.has(next)) {
        out += `\\${next}`;
        i += 1;
      } else {
        out += '\\\\';
      }
      continue;
    }
    if (ch === '"') {
      const top = stack.at(-1);
      const balanced = !preferBalanced || escapedQuotes % 2 === 0;
      if (isClosingStringQuote(raw, i, inKey, top?.kind, balanced)) {
        out += '"';
        if (top) top.phase = inKey ? 'colon' : 'comma';
        inString = false;
        inKey = false;
      } else {
        out += '\\"';
        escapedQuotes++;
      }
      continue;
    }
    out += ch.charCodeAt(0) <= 0x1f ? escapeControlChar(ch) : ch;
  }
  return out;
}

function tryParseRepairedObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith('{') || candidate.length > maxRepairableJsonLength) return undefined;
  for (const preferBalanced of [true, false]) {
    try {
      const parsed: unknown = JSON.parse(repairMalformedJson(candidate, preferBalanced));
      if (isPlainObject(parsed)) return parsed;
    } catch {}
  }
  return undefined;
}

export function recoverArgumentsFromError(
  argumentsError: string,
): Record<string, unknown> | undefined {
  const marker = argumentsError.indexOf(receivedArgumentsMarker);
  if (marker === -1) return undefined;
  const raw = argumentsError.slice(marker + receivedArgumentsMarker.length).trim();
  if (!raw || raw.length > maxRepairableJsonLength) return undefined;
  if (raw.startsWith('"')) {
    try {
      const unwrapped: unknown = JSON.parse(raw);
      if (typeof unwrapped !== 'string') return undefined;
      return tryParseRepairedObject(unwrapped);
    } catch {
      return undefined;
    }
  }
  return tryParseRepairedObject(raw);
}

export function parseJsonObjectFromText(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  if (!candidate.startsWith('{') || !candidate.endsWith('}')) return undefined;
  try {
    const parsed: unknown = JSON.parse(candidate);
    return isPlainObject(parsed) && Object.keys(parsed).length > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function anyOutputEntry(value: unknown, test: (value: string, key: boolean) => boolean): boolean {
  const pending = [value];
  const seen = new WeakSet<object>();
  while (pending.length) {
    const entry = pending.pop();
    if (typeof entry === 'string' && test(entry, false)) return true;
    if (entry === null || typeof entry !== 'object' || seen.has(entry)) continue;
    seen.add(entry);
    for (const [key, part] of Object.entries(entry)) {
      if (test(key, true)) return true;
      pending.push(part);
    }
  }
  return false;
}

export function hasSensitiveFields(value: unknown): boolean {
  return anyOutputEntry(value, (text, key) => key && sensitiveField.test(text));
}

export function outputEchoesCredential(value: unknown, ...keys: (string | undefined)[]): boolean {
  return anyOutputEntry(value, (text) => keys.some((key) => containsCredential(text, key)));
}

const issueLabel: Partial<Record<ValueErrorType, string>> = {
  [ValueErrorType.ArrayMaxItems]: 'too many items',
  [ValueErrorType.ArrayMinItems]: 'too few items',
  [ValueErrorType.Array]: 'expected an array',
  [ValueErrorType.Boolean]: 'expected a boolean',
  [ValueErrorType.Integer]: 'expected an integer',
  [ValueErrorType.IntersectUnevaluatedProperties]: 'unexpected field',
  [ValueErrorType.IntegerMaximum]: 'number exceeds allowed maximum',
  [ValueErrorType.IntegerMinimum]: 'number is below allowed minimum',
  [ValueErrorType.ObjectAdditionalProperties]: 'unexpected field',
  [ValueErrorType.ObjectRequiredProperty]: 'missing required field',
  [ValueErrorType.Number]: 'expected a number',
  [ValueErrorType.NumberMaximum]: 'number exceeds allowed maximum',
  [ValueErrorType.NumberMinimum]: 'number is below allowed minimum',
  [ValueErrorType.StringFormat]: 'string has an invalid format',
  [ValueErrorType.StringMaxLength]: 'string is too long',
  [ValueErrorType.StringMinLength]: 'string is too short',
  [ValueErrorType.StringPattern]: 'string does not match the required pattern',
  [ValueErrorType.String]: 'expected a string',
  [ValueErrorType.Union]: 'value does not match an allowed variant',
  [ValueErrorType.Literal]: 'value does not match an allowed literal',
};

function safeSchemaPath(path: string) {
  const segments = path
    .split('/')
    .filter(Boolean)
    .slice(0, 8)
    .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (!segments.length) return '$';
  return segments.reduce((result, segment) => {
    if (/^\d{1,3}$/.test(segment)) return `${result}[${Number(segment)}]`;
    if (sensitiveField.test(segment)) return `${result}.[sensitive-field]`;
    return `${result}.${safeSchemaFields.has(segment) ? segment : '[unexpected-field]'}`;
  }, '$');
}

function leafErrors(error: ValueError): ValueError[] {
  if (error.type === ValueErrorType.Union && error.errors.length > 0) {
    const candidates = error.errors.map((iterator) => [...iterator].flatMap(leafErrors));
    return candidates.sort((left, right) => left.length - right.length)[0] ?? [error];
  }
  const nested = error.errors.flatMap((iterator) => [...iterator]);
  return nested.length ? nested.flatMap(leafErrors) : [error];
}

export function schemaReasons<S extends TSchema>(schema: S, value: unknown) {
  try {
    const errors = [...Value.Errors(schema, value)].flatMap(leafErrors);
    const reasons = [
      ...new Set(
        errors
          .sort((left, right) => {
            const priority = (error: ValueError) =>
              error.type === ValueErrorType.ObjectAdditionalProperties ? 0 : 1;
            return priority(left) - priority(right);
          })
          .map(({ path, type }) => {
            const label = issueLabel[type] ?? 'schema constraint violated';
            return `invalid structured output at ${safeSchemaPath(path)}: ${label}`;
          }),
      ),
    ].slice(0, 8);
    if (errors.length > reasons.length && reasons.length === 8)
      reasons.push('additional schema constraints failed');
    return reasons.length ? reasons : ['structured output did not match its schema'];
  } catch {
    return ['structured output did not match its schema'];
  }
}

const optionalBlankFields = new Set(
  'formula hint title summary depth url basis examples misconceptions sources'.split(' '),
);

export function stripBlankOptionalFields(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => stripBlankOptionalFields(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) =>
      optionalBlankFields.has(key) &&
      (entry === null || (typeof entry === 'string' && !entry.trim()))
        ? []
        : [[key, stripBlankOptionalFields(entry, depth + 1)]],
    ),
  );
}
