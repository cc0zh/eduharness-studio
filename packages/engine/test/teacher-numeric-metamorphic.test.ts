import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileTeacherTurn } from '../src/teacher.js';
import { answeredContext, scene } from './teacher-scene-fixture.js';

type Calculation = { expression: string; exactText: string };

const arithmetic: readonly Calculation[] = [{ expression: '8 + 4', exactText: '12' }];

function turn(patch: { board?: Record<string, unknown>; say?: string[] }) {
  const base = scene('we_do');
  return {
    ...base,
    board: { ...base.board, ...patch.board },
    ...(patch.say ? { say: patch.say } : {}),
  };
}

function compile(
  patch: { board?: Record<string, unknown>; say?: string[] },
  calculations?: readonly Calculation[],
) {
  return compileTeacherTurn(answeredContext, turn(patch), calculations);
}

function rejection(
  patch: { board?: Record<string, unknown>; say?: string[] },
  calculations?: readonly Calculation[],
) {
  const result = compile(patch, calculations);
  assert.equal(result.ok, false, `expected numeric rejection, got ${JSON.stringify(result)}`);
  return result.ok ? '' : result.reasons.join('\n');
}

function acceptance(
  patch: { board?: Record<string, unknown>; say?: string[] },
  calculations?: readonly Calculation[],
) {
  const result = compile(patch, calculations);
  assert.equal(result.ok, true, `expected numeric acceptance, got ${JSON.stringify(result)}`);
  return result;
}

function assertNumericConflict(
  reasons: string,
  field: 'content' | 'formula' | 'say',
  correct: string,
  conflicting: string,
) {
  const expectedPath = field === 'say' ? '$.say[0]' : `$.board.${field}`;
  assert.ok(
    reasons.split('\n').some((reason) => reason.includes(expectedPath)),
    `expected ${expectedPath} diagnostic path; got: ${reasons}`,
  );
  assert.ok(reasons.includes(correct), `expected correct value ${correct}; got: ${reasons}`);
  assert.ok(
    reasons.includes(conflicting),
    `expected conflicting value ${conflicting}; got: ${reasons}`,
  );
}

const equationFormats: readonly { name: string; render: (equation: string) => string }[] = [
  { name: 'plain', render: (equation) => equation },
  { name: 'inline TeX parentheses', render: (equation) => `\\(${equation}\\)` },
  { name: 'inline TeX dollars', render: (equation) => `$${equation}$` },
  { name: 'boxed equation', render: (equation) => `\\boxed{${equation}}` },
  { name: 'boxed result', render: (equation) => equation.replace(/=(\d+)$/, '=\\boxed{$1}') },
  { name: 'generic balanced wrapper', render: (equation) => `\\smash{${equation}}` },
  { name: 'single-argument layout macro', render: (equation) => `\\mathsf{${equation}}` },
  {
    name: 'nested layout macros',
    render: (equation) => `\\boxed{\\mathsf{${equation}}}`,
  },
  {
    name: 'nested multi-argument layout macros',
    render: (equation) => equation.replace(/=(\d+)$/, '=\\boxed{\\smash{\\textcolor{red}{$1}}}'),
  },
  {
    name: 'calculated endpoints separated by a symbol',
    render: (equation) => equation.replace('=', '=t='),
  },
  {
    name: 'aligned ampersand equals',
    render: (equation) => `\\begin{aligned}${equation.replace('=', '&=')}\\end{aligned}`,
  },
  {
    name: 'aligned line break and ampersand equals',
    render: (equation) => `\\begin{aligned}${equation.replace('=', '\\\\\n&=')}\\end{aligned}`,
  },
  { name: 'left text label', render: (equation) => `\\text{合计}=${equation}` },
  { name: 'completed result on next line', render: (equation) => equation.replace('=', '=\n') },
  { name: 'spaces around completed equality', render: (equation) => equation.replace('=', ' = ') },
  { name: 'trailing question mark', render: (equation) => `${equation}?` },
];

const fields = ['content', 'formula', 'say'] as const;

function patchWithEquation(field: (typeof fields)[number], equation: string) {
  if (field === 'content') return { board: { content: `核对：${equation}` } };
  if (field === 'formula') return { board: { formula: equation } };
  return { say: [`因此，${equation}`] };
}

for (const field of fields) {
  for (const format of equationFormats) {
    test(`numeric audit rejects and accepts metamorphic equations in ${field}: ${format.name}`, () => {
      const bad = format.render('8+4=13');
      const good = format.render('8+4=12');

      assertNumericConflict(rejection(patchWithEquation(field, bad)), field, '12', '13');
      acceptance(patchWithEquation(field, good));
    });
  }
}

test('an unresolved arithmetic question is not mistaken for a wrong numeric result', () => {
  for (const field of fields) {
    assert.ok(
      acceptance(patchWithEquation(field, '8+4=?')).ok,
      `${field} should remain a question`,
    );
  }
});

test('layout arguments are not math, and mathematical arguments are not discarded as layout', () => {
  const formula = (term: number) =>
    String.raw`8+4=\colorbox{#abcd}{\fcolorbox{red}{blue}{${term}}}`;
  assertNumericConflict(rejection({ board: { formula: formula(13) } }), 'formula', '12', '13');
  acceptance({ board: { formula: formula(12) } });
  acceptance({ board: { formula: String.raw`5+5=\binom{5}{2}` } });
  acceptance({ board: { formula: String.raw`2+1=\frac{9}{3}` } });
});

test('symbolic gaps do not hide tool conflicts or turn unrelated inequalities into equalities', () => {
  const formula = '12=a=13=b=8+4';
  const reasons = rejection({ board: { formula } }, arithmetic);
  assertNumericConflict(reasons, 'formula', '12', '13');
  assert.match(reasons, /calc_verify/);
  acceptance({ board: { formula: '12=a=12=b=8+4' } }, arithmetic);
  acceptance({ board: { formula: '8+4=t' } });
  acceptance({ board: { formula: '8+4=x<13' } });
  acceptance({ board: { formula: '8+4=12 < 13=6+7' } });
  assertNumericConflict(rejection({ board: { formula: '8+4=13 < 16' } }), 'formula', '12', '13');
  acceptance({ board: { formula: '8+4=x²' } });
});

const calculations: readonly Calculation[] = [{ expression: '10000 - 100', exactText: '9900' }];
test('agreeing bound formula and say[] still reject drift in board content', () => {
  const boardBase = {
    bindings: [{ key: 'healthy', expression: '10000-100' }],
    formula: String.raw`\text{健康人数}=10000-100={{healthy}},\quad \text{患病人数}=100`,
  };
  const say = ['健康人数为 {{healthy}} 人。'];
  const reasons = rejection(
    { board: { ...boardBase, content: '健康人数为 9000 人。' }, say },
    calculations,
  );
  assertNumericConflict(reasons, 'content', '9900', '9000');
  assert.match(reasons, /calc_verify/);
  acceptance({ board: { ...boardBase, content: '健康人数为 9900 人。' }, say }, calculations);

  const conflicting = rejection({
    board: {
      ...boardBase,
      formula: String.raw`\text{健康人数}=9100`,
      content: '健康人数为 9000 人。',
    },
    say: ['健康人数为 9100 人。'],
  });
  assertNumericConflict(conflicting, 'content', '9100', '9000');
});

test('thousands separators preserve a whole number, without consuming function commas', () => {
  for (const [lhs, correct, wrong] of [
    ['12,000 − 300', '11,700', '11,701'],
    ['12,000 − 300', '11700', '11800'],
    ['１２，０００ − ３００', '１１，７００', '１１，７０１'],
    [String.raw`\frac{12,000}{3}`, '4,000', '4,001'],
  ]) {
    for (const field of fields) {
      acceptance(patchWithEquation(field, `${lhs} = ${correct}`));
      const reasons = rejection(patchWithEquation(field, `${lhs} = ${wrong}`));
      const expected = field === 'say' ? '\\$\\.say\\[0\\]' : `\\$\\.board\\.${field}`;
      assert.match(reasons, new RegExp(expected));
    }
  }
  acceptance({ board: { formula: 'max(12,300)=300' } });
  assertNumericConflict(
    rejection({ board: { formula: 'max(12,300)=12300' } }),
    'formula',
    '300',
    '12300',
  );
  acceptance({ board: { formula: String.raw`C(5,2)=10,\quad 7+2=9` } });
  acceptance({ board: { content: '核对：12,000 − 300 = 11,700,确实没错。' } });
});

const resultFormats = [...equationFormats, { name: 'bare calculation', render: () => '10000-100' }];
for (const field of ['content', 'say'] as const) {
  for (const { name, render } of resultFormats) {
    test(`same calculation, correct formula and drifting ${field}: ${name}`, () => {
      const formula = render('10000-100=9900');
      const patch =
        field === 'content'
          ? { board: { formula, content: '计算结果为 9000 人。' } }
          : { board: { formula }, say: ['计算结果为 9000 人。'] };
      const reasons = rejection(patch, calculations);
      assertNumericConflict(reasons, field, '9900', '9000');
      assert.match(reasons, /calc_verify/);
      const fixed =
        field === 'content'
          ? { board: { formula, content: '计算结果为 9900 人。' } }
          : { board: { formula }, say: ['计算结果为 9900 人。'] };
      acceptance(fixed, calculations);
    });
  }
}

const pathProse = 's→a→t 的边权依次为 −3、−1。';
for (const label of ['', String.raw`\text{绕路总长}=`]) {
  for (const wrapper of [(body: string) => body, (body: string) => `\\boxed{${body}}`]) {
    for (const complete of [false, true]) {
      test(`same path edges versus a different sum: ${label || 'plain'}, ${wrapper('…')}, completed=${complete}`, () => {
        const equation = (sum: string, value: string) =>
          wrapper(`${label}${sum}=${complete ? value : '?'}`);
        const wrong = rejection({
          board: { content: pathProse, formula: equation('1+(-3)+1', '-1') },
        });
        assertNumericConflict(wrong, 'formula', '[-3, -1]', '1+(-3)+1');
        acceptance({ board: { content: pathProse, formula: equation('(-3)+(-1)', '-4') } });
      });
    }
  }
}

test('different reported edge weights on the same route are rejected even if the totals match', () => {
  const content = 's→a→t 的边权依次是 1、5。';
  const formula = String.raw`\text{路径长度}=1+5=6`;
  const wrong = rejection({
    board: { content, formula },
    say: ['s→a→t 的边权依次是 2、4。'],
  });
  assertNumericConflict(wrong, 'say', '[1, 5]', '[2, 4]');
  acceptance({ board: { content, formula }, say: [content] });
});

test('an implausible square-root result is rejected but a reasonable approximation is accepted', () => {
  const wrong = rejection({ board: { formula: 'sqrt(2) = 99' } });
  assertNumericConflict(wrong, 'formula', '1.414', '99');
  acceptance({ board: { formula: 'sqrt(2) = 1.4142' } });
  assert.ok(acceptance({ board: { formula: 'sqrt(2) ≈ 1.4142' } }).ok);
});

test('parenthesized teacher work remains audited', () => {
  for (const render of [
    (rhs: number) => `教师的验算（8+4=${rhs}）。`,
    (rhs: number) => `教师的验算 (8+4=${rhs})。`,
    (rhs: number) => `代入（(6+2)+4=${rhs}），再对照。`,
    (rhs: number) => `验算：8+4=${rhs}（人）。`,
    (rhs: number) => `两步验算（8+4=${rhs}，另算 7+2=9）。`,
  ]) {
    assertNumericConflict(rejection({ board: { content: render(14) } }), 'content', '12', '14');
    acceptance({ board: { content: render(12) } });
  }
  acceptance({ board: { content: '式子里的 (8+4)×2=24；x(8+4)=15。' } });
});

test('derivative and prime function notations are not misread as bare parenthesized numbers', () => {
  for (const good of [
    "f'(-1.4) = 2×(-1.4) = -2.8",
    'f′(-1.4) = 2×(-1.4) = -2.8',
    'f′(-1.4) = -2.8',
    "f''(2) = 4",
    'f’(-1.4) = -2.8',
    "f_1'(-1.4) = -2.8",
    'f_1(-1.4) = -2.8',
    String.raw`\nabla f(-1.4) = -2.8`,
    "w' = 2 - 0.1 * (-2.8) = 2.28",
    "w' + 1 = 3",
    String.raw`f'(x)\big|_{x=-1.4} = -2.8`,
  ]) {
    for (const field of fields) {
      acceptance(patchWithEquation(field, good));
    }
  }
  assertNumericConflict(
    rejection({ board: { content: "计算导数：f'(-1.4) = 2×(-1.4) = -2.9" } }),
    'content',
    '-14/5',
    '-29/10',
  );
  assertNumericConflict(rejection({ board: { content: "他说'8+4=13'" } }), 'content', '12', '13');
});

test('non-terminating fractions tolerate half-ULP rounded decimals and percents without weakening exact checks', () => {
  for (const good of [
    '81/87 = 93.1%',
    '234/270 = 86.7%',
    '90/981 = 9.17%',
    '1/3 = 0.33',
    '(81/87) * 100 = 93.1',
    '81/87 = 0.931 = 93.1%',
  ]) {
    for (const field of fields) {
      acceptance(patchWithEquation(field, good));
    }
  }
  acceptance({
    board: {
      formula: String.raw`\text{成功率}=\frac{81}{87}`,
      content: '成功率 = 93.1%。',
    },
  });
  for (const [bad, correct, conflicting] of [
    ['81/87 = 90%', '27/29', '9/10'],
    ['81/87 = 93.2%', '27/29', '233/250'],
    ['81/87 = 1', '27/29', '1'],
    ['90/981 = 10%', '10/109', '1/10'],
    ['10000 - 100 = 9000', '9900', '9000'],
    ['1/4 = 0.2', '1/4', '1/5'],
    ['81/87 = 93.1% = 93%', '931/1000', '93/100'],
  ] as const) {
    assertNumericConflict(
      rejection({ board: { content: `核对：${bad}` } }),
      'content',
      correct,
      conflicting,
    );
  }
  assertNumericConflict(
    rejection({
      board: {
        formula: String.raw`\text{成功率}=\frac{81}{87}`,
        content: '成功率 = 90%。',
      },
    }),
    'content',
    '27/29',
    '9/10',
  );
});
