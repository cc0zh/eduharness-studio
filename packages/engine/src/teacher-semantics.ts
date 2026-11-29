import { KindGuard, type Static, type TSchema, Type } from '@sinclair/typebox';
import { CalcVerifyParamsSchema } from './calc-verify.js';
import { CopperplateDiagramSpecSchema } from './graph-ir.js';
import { liveLessonKeypointCount, projectKeypointProgress } from './lesson-playback.js';
import { type Action, DepthTagSchema, type Keypoint } from './protocol.js';
import { stripBlankOptionalFields } from './structured-model-output.js';
import {
  LessonBasisSchema,
  TeacherDiagnosisSchema,
  type TeacherTurnContext,
  teacherAnswerEvidence,
  teacherText as text,
} from './teacher-protocol.js';

const strict = { additionalProperties: false };
const bindingKey = Type.String({ pattern: '^[a-z][a-z0-9_]{0,23}$' });
const bindingFormat = Type.Optional(
  Type.Union([Type.Literal('decimal'), Type.Literal('fraction')], {
    description:
      '通常省略（有限小数输出小数，有理分数自动转最简分数）；仅需强制分数时填 "fraction"。',
  }),
);

// ---------------------------------------------------------------------------
// Pacing & Beat Budget
// ---------------------------------------------------------------------------

export const lessonBeatLimit = 70;
export const minTeachingTurnBeats = 3; // A bare panel may still need a page and a question.

// A pending point needs a cue and an honest outcome. The recap needs a page and a board.
const outcomeBeats = 2;
const recapBeats = 2;
const maxSinglePanelTurnBeats = 8; // One page, board, mark, voiceover, question and outcome.
const closeReserve = (openPoints: number) => outcomeBeats * openPoints + recapBeats;
export const isOpenKeypoint = (point: Keypoint) =>
  point.status === 'pending' || point.status === 'active';

export function teacherPacing(playedBeats: number, keypoints: readonly Keypoint[]) {
  const openPoints = keypoints.filter(isOpenKeypoint).length;
  const teachingBeats = lessonBeatLimit - playedBeats - closeReserve(openPoints);
  return {
    playedBeats,
    openPoints,
    teachingBeats,
    tight: teachingBeats <= maxSinglePanelTurnBeats * Math.max(1, openPoints),
    close: teachingBeats < minTeachingTurnBeats,
  };
}

export type TeacherPacing = ReturnType<typeof teacherPacing>;

export function teacherBeatBudgetReason(
  playedBeats: number,
  actions: readonly Action[],
  keypointsBeforeTurn?: readonly Keypoint[],
  finishing = false,
) {
  if (playedBeats + actions.length > lessonBeatLimit) {
    return keypointsBeforeTurn
      ? `beat budget exceeded: at most ${lessonBeatLimit - playedBeats} new beats; trim panels, highlights or voiceover`
      : `beat budget exhausted: this closure would exceed ${lessonBeatLimit} acknowledged beats`;
  }
  if (!keypointsBeforeTurn) return undefined;

  // A turn can be cut after any acknowledged beat. Only a played outcome releases its reserve.
  // Once all keypoints are resolved on a finishing turn, its recap is bounded by the 70-beat cap.
  const open = new Set(keypointsBeforeTurn.filter(isOpenKeypoint).map(({ id }) => id));
  const available = lessonBeatLimit - playedBeats - closeReserve(open.size);
  let used = 0;
  let peak = 0;
  for (const action of actions) {
    used++;
    if (
      (action.type === 'keypoint_complete' || action.type === 'keypoint_unverified') &&
      open.delete(action.keypoint_id)
    ) {
      used -= outcomeBeats;
    }
    if (!finishing || open.size > 0) peak = Math.max(peak, used);
  }
  return peak > available
    ? `beat budget exceeded: ${available} beats available before the reserved close; trim panels, highlights or voiceover`
    : undefined;
}

// ---------------------------------------------------------------------------
// Single-Beat Declarative Teaching IR Schema
// ---------------------------------------------------------------------------

const GraphDraftSchema = Type.Object(
  {
    diagram_kind: Type.Union([
      Type.Literal('geometry'),
      Type.Literal('structure'),
      Type.Literal('distribution'),
    ]),
    description: text(240),
    spec: Type.Optional(CopperplateDiagramSpecSchema),
  },
  {
    ...strict,
    description:
      '至多一张板书可附配图需求。仅为不易用文字表达的几何位置、结构关系或概率分布配图。推荐直接填写声明式 spec（structure / distribution / geometry）由引擎确定性编译为铜版图；标签和数值可引用同板书 {{key}} 或 value_binding，只描述已有关系、数据与标签，不写 SVG；正文需独立讲清楚，不在图里提前揭晓答案。若需逐字高亮正文，优先展示文字，不请求配图。',
  },
);
export type TeacherGraphDraft = Static<typeof GraphDraftSchema>;

const DerivationStepSchema = Type.Object(
  {
    label: Type.Optional(text(32, '该推导步骤的短标签（如「健康人数」「绕路总长」）。')),
    expression: Type.String({
      ...CalcVerifyParamsSchema.properties.expression,
      description: '可引用先前已声明 {{key}} 的纯数值算式，由引擎精确计算。',
    }),
    result_key: Type.Optional(bindingKey),
    reveal: Type.Optional(
      Type.Boolean({ description: '默认 true 显示结果；设为 false 时渲染为 = ? 留给学生判断。' }),
    ),
    format: bindingFormat,
    note: Type.Optional(text(64)),
  },
  strict,
);

const DerivationSchema = Type.Object(
  {
    label: Type.Optional(text(32)),
    steps: Type.Array(DerivationStepSchema, { minItems: 1, maxItems: 4 }),
  },
  {
    ...strict,
    description:
      '声明式精确推导链。引擎按序计算每步 expression，若指定 result_key 则注册为 {{result_key}} 供正文、表格与配图同源引用；未手写 formula 时自动派生规范 LaTeX 公式。',
  },
);
export type TeacherDerivation = Static<typeof DerivationSchema>;

const TableSummarySchema = Type.Object(
  {
    label: text(24, '汇总行第一列标签（如「合计」「结果行数」）。'),
    column: Type.Integer({
      minimum: 0,
      maximum: 4,
      description: '要汇总或计数的 0-based 列索引。',
    }),
    op: Type.Optional(
      Type.Union([Type.Literal('sum'), Type.Literal('count')], {
        description: '默认 sum（精确累加该列数值）；count 统计表格总行数（避免行数误报）。',
      }),
    ),
    result_key: Type.Optional(bindingKey),
  },
  strict,
);

const TableSchema = Type.Object(
  {
    columns: Type.Array(text(32), { minItems: 2, maxItems: 5 }),
    rows: Type.Array(Type.Array(text(64), { minItems: 2, maxItems: 5 }), {
      minItems: 1,
      maxItems: 8,
    }),
    summary: Type.Optional(TableSummarySchema),
  },
  {
    ...strict,
    description:
      '声明式数据表。单元格可引用 {{key}}，由引擎确定性渲染为 Markdown 表格；可选 summary 自动计算列总和或行数并导出 {{result_key}}，避免手算合计或行数漂移。',
  },
);
export type TeacherTable = Static<typeof TableSchema>;

const boardFields = {
  title: text(48, '短标题。'),
  content: text(500, '独立可读的正文，可用 {{key}} 引用同板书绑定或推导结果。'),
  formula: Type.Optional(text(140, '不带 $ 定界符的 LaTeX；提供 derivation 时可省略自动派生。')),
  highlight: Type.Optional(text(56, '逐字摘自这一分镜板书正文的短语。')),
  voiceover: Type.Optional(text(140, '随这一分镜讲的一句口语字幕，补充板书而非念稿。')),
};

const PanelSchema = Type.Object(
  {
    ...boardFields,
    bindings: Type.Optional(
      Type.Array(
        Type.Object(
          {
            key: bindingKey,
            expression: Type.String({
              ...CalcVerifyParamsSchema.properties.expression,
              description:
                '纯数值算式（可用 + - * / ^ ()、常用数学函数，或引用同板书先前声明的 {{key}}）；仅放有精确值的算式，无理数或四舍五入值直接用 ≈ 写。',
            }),
            format: bindingFormat,
          },
          strict,
        ),
        {
          minItems: 1,
          maxItems: 6,
          description:
            '有精确数值推导时，声明计算结果或复用数；同一板书的正文、公式、表格、字幕与配图统一用 {{key}} 引用。',
        },
      ),
    ),
    derivation: Type.Optional(DerivationSchema),
    table: Type.Optional(TableSchema),
    quoted_error: Type.Optional(
      text(
        280,
        '仅放学生原话、错算或反例，可放 Markdown 表格。教师的正确推导单独写在正文、公式或字幕。',
      ),
    ),
    diagram: Type.Optional(GraphDraftSchema),
  },
  strict,
);
const panelList = {
  minItems: 1,
  maxItems: 2,
  description: '按教学顺序先摆情境或误区，再给对照或推导；不要超过列表上限。',
};

const insertKeypoint = Type.Object(
  {
    id: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' }),
    title: text(48),
    objective: text(140),
    depth: DepthTagSchema,
  },
  {
    ...strict,
    description: '仅在确有关键前置缺口（missing_prereq）时填写一个新要点；本轮改教该要点。',
  },
);

const resolution = Type.Object(
  { text: text(140, '说明过关依据的短字幕。'), conclusion: text(140, '独立可读的一行教学结论。') },
  {
    ...strict,
    description: '检查学生对已展示近迁移题的作答，仅当确实答对（mastered）时给出。',
  },
);

const askFields = {
  prompt: text(140, '直击决策、误区或边界条件的一个小问题。'),
  hint: Type.Optional(text(100, '不揭底的短提示。')),
};

function choices(two: boolean) {
  return Type.Array(text(80), {
    minItems: 2,
    maxItems: two ? 2 : 4,
    description: two
      ? '给简短、互斥的直觉判断，降低作答门槛。'
      : '给不同的可见选项文本，长度口吻接近，干扰项对应真实误解；开放题省略。',
  });
}

const transfer = Type.Optional(
  Type.Literal(true, {
    description:
      '仅在学生已显示基本理解且仍在教当前要点时设为 true；换数字、场景或边界条件出一道新近迁移题，不能重用已展示的问题。',
  }),
);

export const TeacherTurnOutputSchema = Type.Object(
  {
    diagnosis: TeacherDiagnosisSchema,
    insert_keypoint: Type.Optional(insertKeypoint),
    resolution: Type.Optional(resolution),
    panels: Type.Array(PanelSchema, panelList),
    next_ask: Type.Optional(
      Type.Object({ ...askFields, options: Type.Optional(choices(false)), transfer }, strict),
    ),
  },
  strict,
);
export type TeacherTurnOutput = Static<typeof TeacherTurnOutputSchema>;
export type TeacherPanel = TeacherTurnOutput['panels'][number];

// ---------------------------------------------------------------------------
// Turn Policy & Schema Description
// ---------------------------------------------------------------------------

export type TurnPhase =
  | 'opening'
  | 'answer'
  | 'verify'
  | 'interrupt'
  | 'first-low-effort'
  | 'unverified'
  | 'closing'
  | 'budget-close';
export interface TurnPolicy {
  phase: TurnPhase;
  schema: typeof TeacherTurnOutputSchema;
  pacing: TeacherPacing;
}

interface TurnFields {
  phase: TurnPhase;
  diagnoses: readonly TeacherTurnOutput['diagnosis']['status'][];
  insertKeypoint: boolean;
  resolution: boolean;
  transferAsk: boolean;
  diagram: boolean;
  nextAsk: 'required' | 'conditional' | 'omit';
}

export function defineTurnPolicy(policy: TurnFields, pacing: TeacherPacing): TurnPolicy {
  const binary = policy.phase === 'first-low-effort';
  const nextAsk = Type.Object(
    {
      ...askFields,
      options: binary ? choices(true) : Type.Optional(choices(false)),
      ...(policy.transferAsk ? { transfer } : {}),
    },
    {
      ...strict,
      description:
        policy.nextAsk === 'conditional'
          ? '自然交权的问题；仅在最后一个要点确实过关时省略。'
          : '用一个问题自然交权。',
    },
  );
  const schema = Type.Object(
    {
      diagnosis: Type.Object(
        {
          ...TeacherDiagnosisSchema.properties,
          summary: Type.String({ ...TeacherDiagnosisSchema.properties.summary, pattern: '\\S' }),
          strategy: Type.String({ ...TeacherDiagnosisSchema.properties.strategy, pattern: '\\S' }),
          status: Type.Union(policy.diagnoses.map((status) => Type.Literal(status))),
        },
        strict,
      ),
      ...(policy.insertKeypoint && !pacing.tight
        ? { insert_keypoint: Type.Optional(insertKeypoint) }
        : {}),
      ...(policy.resolution ? { resolution: Type.Optional(resolution) } : {}),
      panels: Type.Array(
        policy.diagram ? PanelSchema : Type.Omit(PanelSchema, ['diagram'], strict),
        {
          ...panelList,
          maxItems: pacing.tight ? 1 : panelList.maxItems,
        },
      ),
      ...(policy.nextAsk === 'omit'
        ? {}
        : { next_ask: policy.nextAsk === 'required' ? nextAsk : Type.Optional(nextAsk) }),
    },
    strict,
  );
  // The phase contract is a strict runtime subset of the semantic envelope.
  return {
    phase: policy.phase,
    schema: schema as unknown as typeof TeacherTurnOutputSchema,
    pacing,
  };
}

const commonPolicy = {
  insertKeypoint: false,
  resolution: false,
  transferAsk: false,
  diagram: true,
  nextAsk: 'required',
} as const;
const openingPolicy = {
  ...commonPolicy,
  phase: 'opening',
  diagnoses: ['opening'],
} as const;
export const openingTurnPolicy = defineTurnPolicy(openingPolicy, teacherPacing(0, []));

const normalDiagnoses = [
  'misconception',
  'missing_prereq',
  'answer_seeking',
  'clarifying',
] as const;

export function teacherTurnPolicy(context: TeacherTurnContext): TurnPolicy {
  const { keypoints, currentIndex } = projectKeypointProgress(context.keypoints, context.played);
  const pacing = teacherPacing(context.played.length, keypoints);
  if (pacing.close) {
    return defineTurnPolicy(
      {
        ...commonPolicy,
        phase: 'budget-close',
        diagnoses: ['clarifying'],
        diagram: false,
        nextAsk: 'omit',
      },
      pacing,
    );
  }
  if (context.input.kind === 'opening') return defineTurnPolicy(openingPolicy, pacing);

  const active = keypoints[currentIndex]?.status === 'active';
  const last = currentIndex === keypoints.length - 1;
  if (!active && keypoints.length && context.input.kind === 'interrupt') {
    return defineTurnPolicy(
      { ...commonPolicy, phase: 'closing', diagnoses: ['clarifying'], nextAsk: 'omit' },
      pacing,
    );
  }
  const { ask, effort, substantive } = teacherAnswerEvidence(context);
  if (effort) {
    const unverified = effort === 'skip' || context.progress.lowEffortStreak > 0;
    return defineTurnPolicy(
      {
        ...commonPolicy,
        phase: unverified ? 'unverified' : 'first-low-effort',
        diagnoses: ['low_effort'],
        diagram: false,
        nextAsk: unverified && last ? 'omit' : 'required',
      },
      pacing,
    );
  }

  const canAssess = active && substantive && ask?.checkpoint === 'verify';
  return defineTurnPolicy(
    {
      phase:
        context.input.kind === 'interrupt'
          ? 'interrupt'
          : ask?.checkpoint === 'verify'
            ? 'verify'
            : 'answer',
      diagnoses: canAssess ? [...normalDiagnoses, 'mastered'] : normalDiagnoses,
      insertKeypoint:
        active &&
        !!ask &&
        context.progress.insertedCount < 2 &&
        keypoints.length < liveLessonKeypointCount.maxItems,
      resolution: canAssess,
      transferAsk: active && !!ask && substantive && ask.checkpoint !== 'verify',
      diagram: true,
      nextAsk: canAssess && last ? 'conditional' : 'required',
    },
    pacing,
  );
}

function shape(node: TSchema): string {
  if (KindGuard.IsLiteral(node)) return JSON.stringify(node.const);
  if (KindGuard.IsUnion(node)) return node.anyOf.map(shape).join(' | ');
  if (KindGuard.IsObject(node)) return '对象';
  if (KindGuard.IsArray(node)) {
    const count =
      node.minItems === node.maxItems ? `${node.minItems}` : `${node.minItems}–${node.maxItems}`;
    return `${count} 项列表（${shape(node.items)}）`;
  }
  if (KindGuard.IsString(node)) {
    return [
      '文本',
      ...(node.minLength === undefined ? [] : [`≥${node.minLength} 字`]),
      ...(node.maxLength === undefined ? [] : [`≤${node.maxLength} 字`]),
      ...(node.pattern ? [node.pattern === '\\S' ? '不可空白' : `匹配 ${node.pattern}`] : []),
    ].join('，');
  }
  return node.type;
}

export function describeTeacherTurn(policy: TurnPolicy): string {
  function fields(node: TSchema, path: string): string[] {
    if (KindGuard.IsArray(node)) return fields(node.items, `${path}[]`);
    if (!KindGuard.IsObject(node)) return [];
    return Object.entries(node.properties).flatMap(([name, child]) => {
      const key = path ? `${path}.${name}` : name;
      const optional = node.required?.includes(name) ? '' : '?';
      const instruction = child.description ? `；${child.description}` : '';
      return [`${key}${optional}：${shape(child)}${instruction}`, ...fields(child, key)];
    });
  }
  return `本轮输出字段骨架（? 可省略，[] 为数组项；不写未列出的字段）：\n${fields(policy.schema, '').join('\n')}`;
}

// ---------------------------------------------------------------------------
// Syntax Normalization
// ---------------------------------------------------------------------------

// Attempts to use an obsolete model contract or to smuggle action/SVG fields are not noise.
const reserved = new Set([
  'actions',
  'boards',
  'spoken',
  'verify_feedback',
  'checkpoint',
  'keypoint_complete',
  'keypoint_unverified',
  'svg',
  'svg_markup',
  '__proto__',
  'constructor',
  'prototype',
]);

const sensitiveKey =
  /(?:api[_-]?key|access[_-]?key|private[_-]?key|token|secret|password|credential|authorization|cookie)/i;

function blank(value: unknown) {
  return (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && !value.trim()) ||
    (Array.isArray(value) && !value.length) ||
    (typeof value === 'object' && Object.keys(value).length === 0)
  );
}

function tidy(value: unknown, schema: TSchema, key = ''): unknown {
  if (KindGuard.IsArray(schema) && Array.isArray(value)) {
    const items = key === 'options' ? value.slice(0, 4) : value;
    return items.map((item) => tidy(item, schema.items));
  }
  if (
    !KindGuard.IsObject(schema) ||
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value)
  )
    return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, entry]) => {
      if (!Object.hasOwn(schema.properties, name)) {
        return reserved.has(name) || sensitiveKey.test(name) ? [[name, entry]] : [];
      }
      const field = schema.properties[name];
      if (KindGuard.IsOptional(field) && (blank(entry) || (name === 'transfer' && entry === false)))
        return [];
      return [[name, tidy(entry, field, name)]];
    }),
  );
}

export function normalizeBySchema(value: unknown, schema: TSchema): unknown {
  return tidy(value, schema);
}

/** The gateway screens the raw payload for secrets before accepting this projection. */
export function normalizeTeacherTurn(value: unknown): unknown {
  // Use the full vocabulary, not the phase subset: a recognized forbidden field still fails validation.
  return tidy(value, TeacherTurnOutputSchema);
}

export function normalizeLessonOpening(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const opening = record.opening;
  const openingRecord =
    opening !== null && typeof opening === 'object' && !Array.isArray(opening)
      ? (opening as Record<string, unknown>)
      : undefined;
  const hoistNextAsk =
    openingRecord !== undefined && blank(openingRecord.next_ask) && !blank(record.next_ask);
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, entry]) => {
      if (key === 'next_ask' && hoistNextAsk) return [];
      if (key === 'opening') {
        const merged = hoistNextAsk ? { ...openingRecord, next_ask: record.next_ask } : entry;
        return [[key, normalizeTeacherTurn(merged)]];
      }
      if (key === 'basis') {
        const cleaned = stripBlankOptionalFields(tidy(entry, LessonBasisSchema));
        return blank(cleaned) ||
          (typeof cleaned === 'object' &&
            cleaned !== null &&
            !Array.isArray(cleaned) &&
            Object.values(cleaned).every(blank))
          ? []
          : [[key, cleaned]];
      }
      return [[key, entry]];
    }),
  );
}
