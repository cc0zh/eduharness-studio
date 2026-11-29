import { type CalcVerifyResult, calcVerify } from './calc-verify.js';
import { decimal, equationChains, mathText } from './teacher-equations.js';
import type { TeacherTurnOutput } from './teacher-semantics.js';
import type { TeacherCalculation } from './teacher-tools.js';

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
  // Approximate evaluations are not exact proofs. Accept rounding at the shown literal's precision.
  return (
    Math.abs(a.value - b.value) > literalRounding(left, true) + literalRounding(right, true) + slack
  );
}

const signed = `[+-]?${decimal.source}`;
const edgeList = new RegExp(
  `边权[^\\d+.,;:()=\\-]{0,10}[:=]?\\s*(${signed}(?:\\s*[,、和与及]\\s*${signed})*)(?![\\d./%eE])`,
  'g',
);

function routeWeights(source: string) {
  const paths = [...source.matchAll(/\b[a-z]\w*(?:\s*→\s*[a-z]\w*){2,}/gi)];
  if (paths.length !== 1) return;
  const [route] = paths;
  const clause = source.slice(route.index + route[0].length).split(/[。;!?\n|]/, 1)[0];
  const weights = [...clause.matchAll(edgeList)].flatMap((match) =>
    match[1].split(/\s*[,、和与及]\s*/),
  );
  if (weights.length >= 2) return { route: expressionKey(route[0]), weights };
}

/** A thin brake for literal claims. Prose judgments (e.g. “90%→99% is tenfold”) belong to the judge. */
export function auditTeacherNumbers(
  scene: TeacherTurnOutput,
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
      const weights = !formula && formulaPath && routeWeights(source);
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
        // Numeric equality is transitive through symbolic terms, but rounding tolerance is not.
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
      // A field may intentionally list multiple cases. Deduplicate repeated facts, not distinct cases.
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
    review(
      [
        [`${path}.content`, panel.content],
        [formula, panel.formula],
        [`${path}.voiceover`, panel.voiceover],
      ],
      formula,
    );
  }
  if (scene.resolution)
    review([
      ['$.resolution.text', scene.resolution.text],
      ['$.resolution.conclusion', scene.resolution.conclusion],
    ]);
  return [...reasons].slice(0, 8);
}
