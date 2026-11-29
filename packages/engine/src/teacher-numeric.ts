import { type CalcVerifyResult, calcVerify } from './calc-verify.js';
import { isCalcFunction } from './calc-verify-math.js';
import type { CopperplateDiagramSpec } from './graph-ir.js';
import type { TeacherCalculation } from './teacher-prompt.js';
import type { TeacherDerivation, TeacherPanel, TeacherTurnOutput } from './teacher-semantics.js';

// ---------------------------------------------------------------------------
// Single-Source-of-Truth Beat Content IR Resolution
// (bindings -> derivation -> table -> content / formula / highlight / voiceover / diagram.spec)
// ---------------------------------------------------------------------------

// Reserve double braces regardless of the characters inside, allowing a balanced TeX group
// around a template (e.g. \boxed{{{key}}}) without consuming that outer pair of braces.
const placeholder = /\{\{([^{}]*)\}\}/g;

interface BoundValue {
  text: string;
  value: number;
}

export interface ResolvedTeacherPanel
  extends Omit<TeacherPanel, 'bindings' | 'derivation' | 'table'> {
  renderedTable?: string;
  resolvedTableRows?: readonly (readonly string[])[];
}

export interface ResolvedTeacherTurn extends Omit<TeacherTurnOutput, 'panels'> {
  panels: ResolvedTeacherPanel[];
}

function formulaAtom(value: string) {
  const [numerator, denominator] = value.split('/');
  if (denominator) return `\\frac{${numerator}}{${denominator}}`;
  return value.startsWith('-') ? `(${value})` : value;
}

function expressionToTex(expr: string): string {
  return expr
    .trim()
    .replace(/\s*\*\s*/g, ' \\times ')
    .replace(/\s+/g, ' ');
}

function matchingBrace(text: string, openIndex: number) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

function hasLatexGroupPrefix(text: string, index: number) {
  let cursor = index;
  while (cursor > 0 && text[cursor - 1] === '}') {
    let depth = 0;
    let open = cursor - 1;
    for (; open >= 0; open--) {
      if (text[open] === '}') depth++;
      else if (text[open] === '{' && --depth === 0) break;
    }
    if (depth !== 0) return false;
    cursor = open;
  }
  return /(?:\\[a-zA-Z]+|[_^])$/.test(text.slice(0, cursor));
}

function hasMalformedTemplate(
  field: 'content' | 'formula' | 'voiceover' | 'other',
  rendered: string,
) {
  if (!rendered.includes('{{')) return false;
  if (field !== 'formula') return true;
  for (let i = rendered.indexOf('{{'); i >= 0; i = rendered.indexOf('{{', i + 1)) {
    const outerEnd = matchingBrace(rendered, i);
    const innerEnd = matchingBrace(rendered, i + 1);
    if (outerEnd < 0 || innerEnd < 0) return true;
    // Adjacent LaTeX subgroup inside an outer group, e.g. {{a}+{b}}.
    if (innerEnd < outerEnd - 1) {
      if (innerEnd === i + 2) return true;
      continue;
    }
    // Redundant LaTeX braces directly attached to a macro/script, e.g. \boxed{{2}}, w_{{new}}.
    if (
      rendered[i - 1] === '{' ||
      rendered[i + 2] === '{' ||
      !rendered.slice(i + 2, innerEnd).trim() ||
      !hasLatexGroupPrefix(rendered, i)
    ) {
      return true;
    }
  }
  return false;
}

function evaluateExact(expression: string, format?: 'decimal' | 'fraction') {
  let result = calcVerify({ expression, format: format ?? 'decimal' });
  if (result.ok && result.approximate && format !== 'fraction') {
    result = calcVerify({ expression, format: 'fraction' });
  }
  return result;
}

function renderMarkdownTable(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  summaryRow?: readonly string[],
): string {
  const escCell = (cell: string) => cell.replaceAll('|', '\\|').replace(/\r?\n/g, ' ');
  const header = `| ${columns.map(escCell).join(' | ')} |`;
  const divider = `| ${columns.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.map(escCell).join(' | ')} |`);
  if (summaryRow) body.push(`| ${summaryRow.map(escCell).join(' | ')} |`);
  return [header, divider, ...body].join('\n');
}

function deriveFormulaFromDerivation(
  derivation: TeacherDerivation,
  evaluatedSteps: readonly {
    label?: string;
    resolvedExpr: string;
    resultText: string;
    reveal: boolean;
  }[],
): string {
  const parts = evaluatedSteps.map((step, index) => {
    const stepLabel = step.label ?? (index === 0 ? derivation.label : undefined);
    const prefix = stepLabel ? `\\text{${stepLabel}} = ` : '';
    const lhs = expressionToTex(step.resolvedExpr);
    const rhs = step.reveal ? formulaAtom(step.resultText) : '?';
    return `${prefix}${lhs} = ${rhs}`;
  });
  return parts.join(', \\quad ');
}

/**
 * Compile single-beat declarative IR (`bindings`, `derivation`, `table`, `diagram.spec`)
 * into deterministically synchronized prose, formula, Markdown table, voiceover, and diagram spec.
 * Quoted student errors (`quoted_error`) are intentionally untouched.
 */
export function bindTeacherNumbers(scene: TeacherTurnOutput) {
  const reasons = new Set<string>();
  const inherited = new Map<string, BoundValue>();
  const ambiguous = new Set<string>();

  const panels: ResolvedTeacherPanel[] = scene.panels.map(
    ({ bindings, derivation, table, ...panel }, index) => {
      const path = `$.panels[${index}]`;
      const values = new Map<string, BoundValue>();
      const declared = new Set<string>();

      const resolve = (key: string): BoundValue | undefined => {
        const local = values.get(key);
        if (local !== undefined) return local;
        return ambiguous.has(key) ? undefined : inherited.get(key);
      };

      const registerBinding = (key: string, bound: BoundValue, at: string) => {
        if (declared.has(key)) {
          reasons.add(`numeric binding at ${at}: duplicate key in this panel`);
          return;
        }
        declared.add(key);
        values.set(key, bound);
      };

      const substituteExpr = (raw: string, at: string): string | undefined => {
        const rendered = raw.replace(placeholder, (token, body: string) => {
          const found = resolve(body.trim());
          if (!found) return token;
          return found.text.startsWith('-') || found.text.includes('/')
            ? `(${found.text})`
            : found.text;
        });
        if (rendered.includes('{{')) {
          reasons.add(`numeric binding at ${at}: undeclared key or malformed template`);
          return undefined;
        }
        return rendered;
      };

      const inline = (
        field: 'content' | 'formula' | 'voiceover' | 'other',
        text: string,
        at: string,
        maxLen?: number,
      ) => {
        const rendered = text.replace(placeholder, (token, body: string) => {
          const found = resolve(body.trim());
          if (found !== undefined)
            return field === 'formula' ? formulaAtom(found.text) : found.text;
          return token;
        });
        if (hasMalformedTemplate(field, rendered)) {
          reasons.add(`numeric binding at ${at}: undeclared key or malformed template`);
        }
        if (maxLen !== undefined && rendered.length > maxLen) {
          reasons.add(`numeric binding at ${at}: expansion is too long`);
        }
        return rendered;
      };

      // 1. Evaluate explicit bindings (supports referencing earlier bindings in order).
      for (const [slot, { key, expression, format }] of (bindings ?? []).entries()) {
        const at = `${path}.bindings[${slot}]`;
        if (declared.has(key)) {
          reasons.add(`numeric binding at ${at}.key: duplicate key in this panel`);
          continue;
        }
        const resolvedExpr = substituteExpr(expression, `${at}.expression`);
        if (resolvedExpr === undefined) continue;
        const result = evaluateExact(resolvedExpr, format);
        if (!result.ok) reasons.add(`numeric binding at ${at}.expression: ${result.error.message}`);
        else if (result.approximate) {
          reasons.add(
            `numeric binding at ${at}.expression: no exact result in the requested format`,
          );
        } else registerBinding(key, { text: result.text, value: result.value }, `${at}.key`);
      }

      // 2. Evaluate declarative derivation steps & register their result_keys.
      let derivedFormula: string | undefined;
      if (derivation) {
        const evaluatedSteps: {
          label?: string;
          resolvedExpr: string;
          resultText: string;
          reveal: boolean;
        }[] = [];
        for (const [stepIndex, step] of derivation.steps.entries()) {
          const at = `${path}.derivation.steps[${stepIndex}]`;
          const resolvedExpr = substituteExpr(step.expression, `${at}.expression`);
          if (resolvedExpr === undefined) continue;
          const result = evaluateExact(resolvedExpr, step.format);
          if (!result.ok) {
            reasons.add(`numeric binding at ${at}.expression: ${result.error.message}`);
            continue;
          }
          if (result.approximate) {
            reasons.add(
              `numeric binding at ${at}.expression: no exact result in the requested format`,
            );
            continue;
          }
          if (step.result_key) {
            registerBinding(
              step.result_key,
              { text: result.text, value: result.value },
              `${at}.result_key`,
            );
          }
          evaluatedSteps.push({
            label: step.label ? inline('other', step.label, `${at}.label`) : undefined,
            resolvedExpr,
            resultText: result.text,
            reveal: step.reveal !== false,
          });
        }
        if (evaluatedSteps.length === derivation.steps.length && evaluatedSteps.length > 0) {
          derivedFormula = deriveFormulaFromDerivation(derivation, evaluatedSteps);
        }
      }

      // 3. Evaluate declarative table rows & optional summary (sum / count) -> deterministic Markdown.
      let renderedTable: string | undefined;
      let resolvedTableRows: string[][] | undefined;
      if (table) {
        const tableAt = `${path}.table`;
        const colCount = table.columns.length;
        const resolvedColumns = table.columns.map((col, colIndex) =>
          inline('other', col, `${tableAt}.columns[${colIndex}]`),
        );
        const resolvedRows = table.rows.map((row, rowIndex) => {
          if (row.length !== colCount) {
            reasons.add(
              `numeric binding at ${tableAt}.rows[${rowIndex}]: expected ${colCount} cells, got ${row.length}`,
            );
          }
          return row.map((cell, colIndex) =>
            inline('other', cell, `${tableAt}.rows[${rowIndex}][${colIndex}]`),
          );
        });
        resolvedTableRows = resolvedRows;
        let summaryRow: string[] | undefined;
        if (table.summary) {
          const { label, column, op = 'sum', result_key } = table.summary;
          const sumAt = `${tableAt}.summary`;
          if (column < 0 || column >= colCount) {
            reasons.add(`numeric binding at ${sumAt}.column: column index ${column} out of bounds`);
          } else {
            let summaryBound: BoundValue | undefined;
            if (op === 'count') {
              summaryBound = { text: String(resolvedRows.length), value: resolvedRows.length };
            } else {
              const expr = resolvedRows.map((row) => `(${row[column] ?? ''})`).join('+');
              const sumResult = evaluateExact(expr, 'decimal');
              if (!sumResult.ok || sumResult.approximate) {
                reasons.add(
                  `numeric binding at ${sumAt}: column ${column} cells are not exact summable numbers`,
                );
              } else {
                summaryBound = { text: sumResult.text, value: sumResult.value };
              }
            }
            if (summaryBound) {
              if (result_key) {
                registerBinding(result_key, summaryBound, `${sumAt}.result_key`);
              }
              summaryRow = Array.from({ length: colCount }, (_, colIndex) => {
                if (colIndex === 0) return `**${inline('other', label, `${sumAt}.label`)}**`;
                if (colIndex === column) return `**${summaryBound.text}**`;
                return '';
              });
            }
          }
        }
        renderedTable = renderMarkdownTable(resolvedColumns, resolvedRows, summaryRow);
      }

      // 4. Interpolate diagram description & CopperplateDiagramSpec with the same bindings.
      const resolveDiagramSpec = (spec: CopperplateDiagramSpec): CopperplateDiagramSpec => {
        const at = `${path}.diagram.spec`;
        const caption =
          spec.caption === undefined ? undefined : inline('other', spec.caption, `${at}.caption`);
        switch (spec.kind) {
          case 'structure':
            return {
              ...spec,
              ...(caption === undefined ? {} : { caption }),
              nodes: spec.nodes.map((node, ni) => ({
                ...node,
                label: inline('other', node.label, `${at}.nodes[${ni}].label`),
                ...(node.sublabel === undefined
                  ? {}
                  : { sublabel: inline('other', node.sublabel, `${at}.nodes[${ni}].sublabel`) }),
              })),
              edges: spec.edges.map((edge, ei) => ({
                ...edge,
                ...(edge.label === undefined
                  ? {}
                  : { label: inline('other', edge.label, `${at}.edges[${ei}].label`) }),
              })),
            };
          case 'distribution':
            return {
              ...spec,
              ...(caption === undefined ? {} : { caption }),
              items: spec.items.map((item, ii) => {
                const itemAt = `${at}.items[${ii}]`;
                let value = item.value;
                let boundExpected: BoundValue | undefined;
                let defaultDisplay: string | undefined;
                if (item.value_binding !== undefined && item.value !== undefined) {
                  reasons.add(
                    `numeric binding at ${itemAt}: specify either value_binding or value, not both`,
                  );
                }
                if (item.value_binding) {
                  const found = resolve(item.value_binding);
                  if (!found) {
                    reasons.add(
                      `numeric binding at ${itemAt}.value_binding: undeclared key ${item.value_binding}`,
                    );
                  } else if (found.value < 0) {
                    reasons.add(
                      `numeric binding at ${itemAt}.value_binding: distribution value must be non-negative`,
                    );
                  } else {
                    value = found.value;
                    boundExpected = found;
                    defaultDisplay = `${found.text}${spec.unit ?? ''}`;
                  }
                } else if (value === undefined) {
                  reasons.add(`numeric binding at ${itemAt}: requires value or value_binding`);
                }
                const resolvedDisplay =
                  item.display !== undefined
                    ? inline('other', item.display, `${itemAt}.display`)
                    : undefined;
                if (resolvedDisplay !== undefined && (boundExpected || value !== undefined)) {
                  const expectedNum = boundExpected ? boundExpected.value : (value ?? 0);
                  const expectedLabel = boundExpected ? boundExpected.text : String(expectedNum);
                  const displayNumbers = [
                    ...resolvedDisplay
                      .normalize('NFKC')
                      .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
                      .matchAll(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?/gi),
                  ];
                  if (displayNumbers.length > 0) {
                    const matchesExpected = (rawTok: string) => {
                      const isPct = rawTok.endsWith('%');
                      const expr = isPct ? `(${rawTok.slice(0, -1)}/100)` : rawTok;
                      const parsed = calcVerify({ expression: expr, format: 'fraction' });
                      if (!parsed.ok) return false;
                      const tol = Math.max(Math.abs(expectedNum), 1) * 1e-6;
                      if (Math.abs(parsed.value - expectedNum) <= tol) return true;
                      // Allow e.g. value: 50 with display: "50%"
                      if (isPct) {
                        const rawVal = Number(rawTok.slice(0, -1));
                        if (Number.isFinite(rawVal) && Math.abs(rawVal - expectedNum) <= tol) {
                          return true;
                        }
                      }
                      return false;
                    };
                    if (!displayNumbers.some((m) => matchesExpected(m[0]))) {
                      reasons.add(
                        `numeric consistency at ${itemAt}.display: "${short(resolvedDisplay)}" conflicts with ${boundExpected ? 'bound value' : 'value'} ${expectedLabel}`,
                      );
                    }
                  }
                }
                const { value_binding: _vb, ...rest } = item;
                return {
                  ...rest,
                  label: inline('other', item.label, `${itemAt}.label`),
                  value: value ?? 0,
                  ...(resolvedDisplay !== undefined
                    ? { display: resolvedDisplay }
                    : defaultDisplay !== undefined
                      ? { display: defaultDisplay }
                      : {}),
                };
              }),
            };
          case 'geometry':
            return {
              ...spec,
              ...(caption === undefined ? {} : { caption }),
              points: spec.points.map((pt, pi) => ({
                ...pt,
                ...(pt.label === undefined
                  ? {}
                  : { label: inline('other', pt.label, `${at}.points[${pi}].label`) }),
              })),
              segments: spec.segments.map((seg, si) => ({
                ...seg,
                ...(seg.label === undefined
                  ? {}
                  : { label: inline('other', seg.label, `${at}.segments[${si}].label`) }),
              })),
            };
        }
      };

      const formula =
        panel.formula !== undefined
          ? inline('formula', panel.formula, `${path}.formula`, 640)
          : derivedFormula;

      const rendered: ResolvedTeacherPanel = {
        ...panel,
        content: inline('content', panel.content, `${path}.content`, 640),
        ...(formula === undefined ? {} : { formula }),
        ...(panel.highlight === undefined
          ? {}
          : { highlight: inline('other', panel.highlight, `${path}.highlight`) }),
        ...(panel.voiceover === undefined
          ? {}
          : { voiceover: inline('voiceover', panel.voiceover, `${path}.voiceover`, 640) }),
        ...(panel.diagram === undefined
          ? {}
          : {
              diagram: {
                ...panel.diagram,
                description: inline(
                  'other',
                  panel.diagram.description,
                  `${path}.diagram.description`,
                ),
                ...(panel.diagram.spec === undefined
                  ? {}
                  : { spec: resolveDiagramSpec(panel.diagram.spec) }),
              },
            }),
        ...(renderedTable === undefined ? {} : { renderedTable }),
        ...(resolvedTableRows === undefined ? {} : { resolvedTableRows }),
      };

      for (const [key, bound] of values) {
        const prior = inherited.get(key);
        if (prior !== undefined && prior.text !== bound.text) ambiguous.add(key);
        else inherited.set(key, bound);
      }
      return rendered;
    },
  );

  return reasons.size
    ? { ok: false as const, reasons: [...reasons].slice(0, 8) }
    : { ok: true as const, scene: { ...scene, panels } };
}

// ---------------------------------------------------------------------------
// Lean Post-Hoc Numeric Safety Net (for freehand prose/formula fallback)
// ---------------------------------------------------------------------------

const decimal = /(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const texStyleArguments = new Map([
  ['textcolor', 1],
  ['colorbox', 1],
  ['fcolorbox', 2],
]);
const texSymbols = new Map([
  ['times', '*'],
  ['cdot', '*'],
  ['div', '/'],
  ['%', '%'],
  ['pi', 'pi'],
  ['to', '→'],
  ['rightarrow', '→'],
  ['approx', '≈'],
  ['simeq', '≈'],
  ['neq', '≠'],
  ['left', ''],
  ['right', ''],
  ['quad', ' '],
  ['qquad', ' '],
  [',', ' '],
  [';', ' '],
  ['displaystyle', ''],
  ['textstyle', ''],
  ['scriptstyle', ''],
  ['scriptscriptstyle', ''],
  ['!', ' '],
  [' ', ' '],
  ['\\', '\n'],
  ['(', ''],
  [')', ''],
  ['[', ''],
  [']', ''],
]);

function peelTex(source: string) {
  let index = 0;
  let unbalanced = false;
  function argument() {
    let start = index;
    while (/[ \t]/.test(source[start] ?? '')) start++;
    if (source[start] !== '{') return undefined;
    index = start + 1;
    return read(true);
  }
  function read(group: boolean): string {
    let text = '';
    while (index < source.length) {
      const char = source[index++];
      if (char === '}' && group) return text;
      if (char === '{') text += read(true);
      else if (char === '^') {
        const exponent = argument();
        text += exponent === undefined ? '^' : `^(${exponent})`;
      } else if (char === '_') {
        const subscript = argument();
        text +=
          subscript === undefined
            ? '_'
            : subscript.includes('=')
              ? `_{${subscript}}`
              : `_${subscript}`;
      } else if (char !== '\\') text += char;
      else {
        const name = /^(?:[a-z]+|.)/is.exec(source.slice(index))?.[0] ?? '';
        index += name.length;
        const symbol = texSymbols.get(name);
        if (symbol !== undefined) {
          text += symbol;
          continue;
        }
        const body = argument();
        if (isCalcFunction(name)) text += body === undefined ? name : `${name}(${body})`;
        else if (body === undefined) text += `\\${name}`;
        else if (name === 'begin' || name === 'end') text += '\n';
        else if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
          const denominator = argument();
          text += denominator === undefined ? '\\frac' : `((${body})/(${denominator}))`;
        } else {
          const styles = texStyleArguments.get(name) ?? 0;
          const args = [body];
          for (let next = argument(); next !== undefined; next = argument()) args.push(next);
          text += args.length === styles + 1 ? args[styles] : `\\${name}{${args.join('}{')}}`;
        }
      }
    }
    unbalanced ||= group;
    return text;
  }
  const text = read(false);
  return unbalanced ? source : text;
}

function mathText(source: string, markdown = false) {
  const text = markdown ? source.replace(/^[ \t]{0,3}(?:[-*+]|\d+[.)])[ \t]+/gm, '') : source;
  const powers = text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g, (digits) => `^(${digits.normalize('NFKC')})`);
  return peelTex(powers.normalize('NFKC'))
    .replace(/−/g, '-')
    .replace(/[×·⋅]/g, '*')
    .replace(/[÷⁄]/g, '/')
    .replace(/(?<![\w)])\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/[`$&]/g, '')
    .replace(/\s*\n\s*(?==)|(?<==)\s*\n\s*/g, ' ')
    .replace(/->/g, '→');
}

const groupedInteger = /(?<![.\w])\d{1,3}(?:,\d{3})+(?!\d|,\d)/y;

function* clauses(source: string) {
  let clause = '';
  const call = /([a-z][\w]*)\s*$/i;
  const parentheses: boolean[] = [];
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (/\d/.test(char) && !parentheses.at(-1)) {
      groupedInteger.lastIndex = i;
      const match = groupedInteger.exec(source)?.[0];
      if (match) {
        clause += match.replaceAll(',', '');
        i += match.length - 1;
        continue;
      }
    }
    if (char === '(') {
      const name = call.exec(clause)?.[1];
      parentheses.push(Boolean(parentheses.at(-1) || (name && isCalcFunction(name))));
    }
    if (char === ')') parentheses.pop();
    const separator = /[;。?,\n|≈≠✔✓]/.test(char) || (char === '!' && source[i + 1] !== '=');
    if (!parentheses.length && separator) {
      yield clause;
      clause = '';
    } else clause += char;
  }
  yield clause;
}

const claimName = /^(?:\p{Script=Han}{1,24}|[a-z][\w ]{0,23})$/iu;
const proseAssignment = /^([\p{Script=Han}]{1,24}?|result)\s*(?:等于|为|是|:)\s*(?=[+\-.(\d])/iu;
const equality = /(?<![!<>=~])=(?![=>])/;
const relationBoundary = /[<>]=?|[≤≥]|!=/;
const primeSuffix = /(?:[′″‴]|[a-zA-Z0-9_)\p{Script=Greek}]['′″‴’]+)$/u;
const percent = new RegExp(`(${decimal.source})\\s*%`, 'g');

function edge(part: string, last: boolean) {
  const text = part.trim();
  const run = last ? /^[\w+*/^().,% \t-]+/.exec(text) : /[\w+*/^().,% \t-]+$/.exec(text);
  if (!run) return '';
  const outside = last ? text[run[0].length] : text[run.index - 1];
  if (outside && /[\\[\]{}=<>~±]/.test(outside)) return '';
  const value = run[0].trim();
  if (!last && outside) {
    if (/\p{L}/u.test(outside) && (/^[+*/(-]/.test(run[0]) || /^[+*/^]/.test(value))) return '';
    if (primeSuffix.test(text.slice(0, run.index)) && /^[+*/^(-]/.test(value)) return '';
  }
  return last && outside ? value.replace(/\($/, '').trim() : value;
}

function* withAsides(clause: string): Generator<string> {
  let start = -1;
  let depth = 0;
  let text = '';
  let offset = 0;
  for (let i = 0; i < clause.length; i++) {
    if (clause[i] === '(') {
      if (depth++ === 0) start = i;
      continue;
    }
    if (clause[i] !== ')' || depth === 0 || --depth !== 0) continue;
    const inner = clause.slice(start + 1, i);
    if (!equality.test(inner)) continue;
    const preceding = clause[start - 1];
    if (preceding && (/[\w).]/.test(preceding) || primeSuffix.test(clause.slice(0, start))))
      continue;
    text += `${clause.slice(offset, start)} `;
    offset = i + 1;
    for (const part of clauses(inner)) yield* withAsides(part);
  }
  yield text + clause.slice(offset);
}

function* equationChains(source: string, standalone: boolean) {
  const annotated = source.replace(/([+*/-])\s*\p{Script=Han}{1,16}\s+(?=\d)/gu, '$1 ');
  for (const block of clauses(annotated)) {
    for (const aside of withAsides(block)) {
      const relations = aside.split(relationBoundary);
      for (const clause of relations) {
        const parts = clause.trim().replace(proseAssignment, '$1=').split(equality);
        if (parts.length === 1 && (!standalone || relations.length > 1)) continue;
        const label =
          parts.length > 1 && claimName.test(parts[0].trim()) ? parts.shift()?.trim() : undefined;
        const terms = parts.map((part, i) => {
          const text = part.trim();
          const term =
            parts.length === 1 && !label
              ? text
              : i === parts.length - 1
                ? edge(text, true)
                : i === 0
                  ? edge(text, false)
                  : text;
          return term.replace(percent, '($1/100)');
        });
        if (terms.some(Boolean)) yield { label, terms };
      }
    }
  }
}

type Field = readonly [path: string, text: string | undefined];
type NumberResult = Extract<CalcVerifyResult, { ok: true }>;
type Claim = {
  path: string;
  label?: string;
  value: string;
  term: string;
  result: NumberResult;
  observed: boolean;
};

function expressionKey(expression: string) {
  let key = expression.replace(/\s+/g, '').replaceAll('**', '^');
  while (key.startsWith('(') && key.endsWith(')')) {
    let depth = 0;
    const end = [...key].findIndex((char) => {
      depth += char === '(' ? 1 : char === ')' ? -1 : 0;
      return depth === 0;
    });
    if (end !== key.length - 1) break;
    key = key.slice(1, -1);
  }
  return key;
}

const short = (text: string) => (text.length <= 48 ? text : `${text.slice(0, 47)}…`);
const literal = /^[+-]?(?:\d+(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/i;
const percentLiteral = /^[+-]?(?:\d+(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?\/100$/i;

function isNonTerminatingRational(result: NumberResult) {
  if (result.approximate) return false;
  const slash = result.text.indexOf('/');
  if (slash < 0) return false;
  let denominator = BigInt(result.text.slice(slash + 1));
  while (denominator % 2n === 0n) denominator /= 2n;
  while (denominator % 5n === 0n) denominator /= 5n;
  return denominator !== 1n;
}

function literalRounding(term: string, allowInteger: boolean) {
  const key = expressionKey(term);
  const pct = percentLiteral.exec(key);
  if (pct) return 0.5 * 10 ** (Number(pct[3] ?? 0) - (pct[1] ?? pct[2] ?? '').length - 2);
  const match = literal.exec(key);
  const fracDigits = (match?.[1] ?? match?.[2] ?? '').length;
  if (!match || (!allowInteger && !fracDigits)) return 0;
  return 0.5 * 10 ** (Number(match[3] ?? 0) - fracDigits);
}

function disagree(a: NumberResult, b: NumberResult, left: string, right: string) {
  const slack = Math.max(Math.abs(a.value), Math.abs(b.value)) * 1e-14;
  if (!a.approximate && !b.approximate) {
    if (a.text === b.text) return false;
    const aNonTerm = isNonTerminatingRational(a);
    const bNonTerm = isNonTerminatingRational(b);
    if (aNonTerm === bNonTerm) return true;
    const tolerance = aNonTerm ? literalRounding(right, false) : literalRounding(left, false);
    return tolerance === 0 || Math.abs(a.value - b.value) > tolerance + slack;
  }
  return (
    Math.abs(a.value - b.value) > literalRounding(left, true) + literalRounding(right, true) + slack
  );
}

// Legacy prose route-weight fallback when a panel did not use declarative derivation/table IR.
const signed = `[+-]?${decimal.source}`;
const edgeList = new RegExp(
  `边权[^\\d+.,;:()=\\-]{0,10}[:=]?\\s*(${signed}(?:\\s*[,、和与及]\\s*${signed})*)(?![\\d./%eE])`,
  'g',
);

function legacyRouteWeights(source: string) {
  const paths = [...source.matchAll(/\b[a-z]\w*(?:\s*→\s*[a-z]\w*){2,}/gi)];
  if (paths.length !== 1) return;
  const [route] = paths;
  const clause = source.slice(route.index + route[0].length).split(/[。;!?\n|]/, 1)[0];
  const weights = [...clause.matchAll(edgeList)].flatMap((match) =>
    match[1].split(/\s*[,、和与及]\s*/),
  );
  if (weights.length >= 2) return { route: expressionKey(route[0]), weights };
}

/** Safety brake for literal arithmetic and legacy unstructured prose claims. */
export function auditTeacherNumbers(
  scene: ResolvedTeacherTurn,
  calculations: readonly TeacherCalculation[],
) {
  const reasons = new Set<string>();
  const cache = new Map<string, CalcVerifyResult>();
  const calc = (expression: string) => {
    const cached = cache.get(expression);
    if (cached) return cached;
    const result = calcVerify({ expression, format: 'fraction' });
    cache.set(expression, result);
    return result;
  };
  const tool = new Map(
    calculations.map(({ expression, exactText }) => [expressionKey(expression), calc(exactText)]),
  );

  function review(fields: Field[], formulaPath?: string) {
    const reports: { path: string; route: string; weights: string[] }[] = [];
    const claims: Claim[] = [];
    const sums: string[] = [];
    for (const [path, text] of fields) {
      if (!text) continue;
      const formula = path === formulaPath;
      const source = mathText(text, path.endsWith('.content'));
      const weights = !formula && formulaPath && legacyRouteWeights(source);
      if (weights) {
        const canonical = weights.weights.map((weight) => {
          const result = calc(weight);
          return result.ok ? result.text : weight;
        });
        reports.push({ path, route: weights.route, weights: canonical });
      }
      for (const { label, terms } of equationChains(source, formula)) {
        const values = terms.map(calc);
        const numbers = values.flatMap((value, i) => {
          if (!value.ok) return [];
          const term = terms[i];
          const observed = tool.get(expressionKey(term));
          return [{ term, value, observed: observed?.ok ? observed : undefined }];
        });
        let conflict = false;
        for (const [i, a] of numbers.entries()) {
          for (const b of numbers.slice(i + 1)) {
            const mismatch = (left: NumberResult, right: NumberResult) =>
              disagree(left, right, a.term, b.term);
            const evidence =
              a.observed && mismatch(a.observed, b.value)
                ? [a.observed.text, b.value.text]
                : b.observed && mismatch(a.value, b.observed)
                  ? [b.observed.text, a.value.text]
                  : undefined;
            if (evidence || mismatch(a.value, b.value)) {
              const [expected, shown] = evidence ?? [a.value.text, b.value.text];
              reasons.add(
                `numeric arithmetic at ${path}: ${evidence ? 'calc_verify gives ' : ''}${short(expected)}, not ${short(shown)}`,
              );
              conflict = true;
            }
          }
        }
        if (numbers.length) {
          for (const value of values) {
            if (!value.ok && ['division_by_zero', 'domain_error'].includes(value.error.code)) {
              reasons.add(`numeric arithmetic at ${path}: ${value.error.message}`);
              conflict = true;
            }
          }
        }
        const primary = numbers.find(({ value }) => isNonTerminatingRational(value)) ?? numbers[0];
        if (
          primary &&
          !conflict &&
          numbers.every(({ value }) => !value.approximate) &&
          (numbers.length >= 2 || (terms.length === 1 && values[0].ok))
        ) {
          claims.push({
            path,
            label,
            value: primary.value.text,
            term: primary.term,
            result: primary.value,
            observed: numbers.some(({ observed }) => observed?.text === primary.value.text),
          });
        }
        const sum = terms[0];
        if (
          formula &&
          values[0].ok &&
          /^[\d.eE()+\s-]+$/.test(sum) &&
          /[\d)]\s*[+-]/.test(sum) &&
          (!label || /路径|路线|绕路|边权|总长|length|weight/i.test(label))
        )
          sums.push(sum);
      }
    }

    const formulas = claims.filter(({ path }) => path === formulaPath);
    const exactFormula = !fields.find(
      ([path, text]) => path === formulaPath && text && /≈|\\approx/.test(text),
    );
    for (const claim of claims) {
      if (claim.path === formulaPath || !claim.label) continue;
      const named = claims.filter(({ label }) => label === claim.label);
      const canCompare = (candidate: Claim) =>
        !named.some(({ path, value }) => path === candidate.path && value !== candidate.value);
      if (!canCompare(claim)) continue;
      const candidates = named.filter((other) => other.path !== claim.path && canCompare(other));
      if (
        !candidates.length &&
        exactFormula &&
        /^(?:(?:计算|运算|算式)?结果|result)$/i.test(claim.label)
      ) {
        const [first] = formulas;
        if (first && formulas.every(({ value }) => value === first.value))
          candidates.push(...formulas);
      }
      const conflicts = candidates.filter((other) =>
        disagree(claim.result, other.result, claim.term, other.term),
      );
      const expected = conflicts.find(({ observed }) => observed) ?? conflicts[0];
      if (expected) {
        reasons.add(
          `numeric consistency at ${claim.path}: ${short(claim.value)} conflicts with ${expected.observed ? 'calc_verify result' : 'result'} ${short(expected.value)} at ${expected.path}`,
        );
      }
    }

    const [sum] = sums;
    for (const [index, report] of reports.entries()) {
      const { path, route, weights } = report;
      for (const other of reports.slice(0, index)) {
        if (route === other.route && weights.join(',') !== other.weights.join(',')) {
          reasons.add(
            `numeric consistency at ${path}: weights [${short(weights.join(', '))}] differ from [${short(other.weights.join(', '))}] at ${other.path}`,
          );
        }
      }
      if (sums.length !== 1 || new Set(reports.map(({ route }) => route)).size !== 1) continue;
      const total = calc(weights.map((weight) => `(${weight})`).join('+'));
      const expression = calc(sum);
      if (total.ok && expression.ok && total.text !== expression.text) {
        reasons.add(
          `numeric consistency at ${formulaPath}: edge sum ${short(sum)} conflicts with weights [${short(weights.join(', '))}] at ${path}`,
        );
      }
    }
  }

  for (const [index, panel] of scene.panels.entries()) {
    const path = `$.panels[${index}]`;
    const formula = `${path}.formula`;
    const panelFields: Field[] = [
      [`${path}.title`, panel.title],
      [`${path}.content`, panel.content],
      [formula, panel.formula],
      [`${path}.voiceover`, panel.voiceover],
    ];
    if (panel.resolvedTableRows) {
      for (const [r, row] of panel.resolvedTableRows.entries()) {
        for (const [c, cell] of row.entries()) {
          panelFields.push([`${path}.table.rows[${r}][${c}]`, cell]);
        }
        if (row.length === 2 && claimName.test(row[0].trim())) {
          const val = row[1].trim();
          if (/^[+-]?(?:\d+(?:,\d{3})*(?:\.\d*)?|\.\d+)(?:%|\s*[人件个行条]*)?$/.test(val)) {
            panelFields.push([`${path}.table.rows[${r}]`, `${row[0].trim()} = ${val}`]);
          }
        }
      }
    }
    if (panel.diagram) {
      panelFields.push([`${path}.diagram.description`, panel.diagram.description]);
      const spec = panel.diagram.spec;
      if (spec) {
        const specPath = `${path}.diagram.spec`;
        if (spec.caption) panelFields.push([`${specPath}.caption`, spec.caption]);
        if (spec.kind === 'structure') {
          for (const [ni, node] of spec.nodes.entries()) {
            panelFields.push([`${specPath}.nodes[${ni}].label`, node.label]);
            if (node.sublabel) {
              panelFields.push([`${specPath}.nodes[${ni}].sublabel`, node.sublabel]);
              if (claimName.test(node.label.trim())) {
                panelFields.push([
                  `${specPath}.nodes[${ni}]`,
                  `${node.label.trim()} = ${node.sublabel.trim()}`,
                ]);
              }
            }
          }
          for (const [ei, edgeItem] of spec.edges.entries()) {
            if (edgeItem.label)
              panelFields.push([`${specPath}.edges[${ei}].label`, edgeItem.label]);
          }
        } else if (spec.kind === 'distribution') {
          for (const [ii, item] of spec.items.entries()) {
            panelFields.push([`${specPath}.items[${ii}].label`, item.label]);
            if (item.display) panelFields.push([`${specPath}.items[${ii}].display`, item.display]);
            if (claimName.test(item.label.trim())) {
              const shown = item.display ?? (item.value !== undefined ? String(item.value) : '');
              if (shown) {
                panelFields.push([`${specPath}.items[${ii}]`, `${item.label.trim()} = ${shown}`]);
              }
            }
          }
        } else if (spec.kind === 'geometry') {
          for (const [pi, pt] of spec.points.entries()) {
            if (pt.label) panelFields.push([`${specPath}.points[${pi}].label`, pt.label]);
          }
          for (const [si, seg] of spec.segments.entries()) {
            if (seg.label) panelFields.push([`${specPath}.segments[${si}].label`, seg.label]);
          }
        }
      }
    }
    review(panelFields, formula);
  }
  if (scene.next_ask) {
    // Audit prompt and hint for explicit arithmetic mistakes; keep choice options exempt so distractors work.
    review([
      ['$.next_ask.prompt', scene.next_ask.prompt],
      ['$.next_ask.hint', scene.next_ask.hint],
    ]);
  }
  if (scene.resolution)
    review([
      ['$.resolution.text', scene.resolution.text],
      ['$.resolution.conclusion', scene.resolution.conclusion],
    ]);
  return [...reasons].slice(0, 8);
}
