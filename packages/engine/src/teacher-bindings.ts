import { calcVerify } from './calc-verify.js';
import type { TeacherTurnOutput } from './teacher-semantics.js';

// Reserve double braces regardless of the characters inside, allowing a balanced TeX group
// around a template (e.g. \boxed{{{key}}}) without consuming that outer pair of braces.
const placeholder = /\{\{([^{}]*)\}\}/g;

function formulaAtom(value: string) {
  const [numerator, denominator] = value.split('/');
  if (denominator) return `\\frac{${numerator}}{${denominator}}`;
  return value.startsWith('-') ? `(${value})` : value;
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

function hasMalformedTemplate(field: 'content' | 'formula' | 'voiceover', rendered: string) {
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

/** Compute once per panel (with unambiguous earlier-panel fallback). Quoted data is untouched. */
export function bindTeacherNumbers(scene: TeacherTurnOutput) {
  const reasons = new Set<string>();
  const inherited = new Map<string, string>();
  const ambiguous = new Set<string>();
  const panels = scene.panels.map(({ bindings, ...panel }, index) => {
    const path = `$.panels[${index}]`;
    const values = new Map<string, string>();
    const declared = new Set<string>();
    for (const [slot, { key, expression, format }] of (bindings ?? []).entries()) {
      const at = `${path}.bindings[${slot}]`;
      if (declared.has(key)) {
        reasons.add(`numeric binding at ${at}.key: duplicate key in this panel`);
        continue;
      }
      declared.add(key);
      let result = calcVerify({ expression, format: format ?? 'decimal' });
      if (result.ok && result.approximate && format !== 'fraction') {
        result = calcVerify({ expression, format: 'fraction' });
      }
      if (!result.ok) reasons.add(`numeric binding at ${at}.expression: ${result.error.message}`);
      else if (result.approximate) {
        reasons.add(`numeric binding at ${at}.expression: no exact result in the requested format`);
      } else values.set(key, result.text);
    }
    const resolve = (key: string) => {
      const local = values.get(key);
      if (local !== undefined) return local;
      return ambiguous.has(key) ? undefined : inherited.get(key);
    };
    const inline = (field: 'content' | 'formula' | 'voiceover', text: string) => {
      const at = `${path}.${field}`;
      const rendered = text.replace(placeholder, (token, body: string) => {
        const key = body.trim();
        const value = resolve(key);
        if (value !== undefined) return field === 'formula' ? formulaAtom(value) : value;
        return token;
      });
      if (hasMalformedTemplate(field, rendered)) {
        reasons.add(`numeric binding at ${at}: undeclared key or malformed template`);
      }
      if (rendered.length > 640) reasons.add(`numeric binding at ${at}: expansion is too long`);
      return rendered;
    };
    const rendered = {
      ...panel,
      content: inline('content', panel.content),
      ...(panel.formula === undefined ? {} : { formula: inline('formula', panel.formula) }),
      ...(panel.voiceover === undefined ? {} : { voiceover: inline('voiceover', panel.voiceover) }),
    };
    for (const [key, value] of values) {
      const prior = inherited.get(key);
      if (prior !== undefined && prior !== value) ambiguous.add(key);
      else inherited.set(key, value);
    }
    return rendered;
  });
  return reasons.size
    ? { ok: false as const, reasons: [...reasons].slice(0, 8) }
    : { ok: true as const, scene: { ...scene, panels } };
}
