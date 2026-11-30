import { KindGuard, type Static, type TSchema, Type } from '@sinclair/typebox';
import { CalcVerifyParamsSchema } from './calc-verify.js';
import { CopperplateDiagramSpecSchema } from './graph-ir.js';
import { liveLessonKeypointCount, projectKeypointProgress } from './lesson-playback.js';
import { DepthTagSchema, type Keypoint, TeachingStageSchema } from './protocol.js';
import { reduceTeachingStage, type StageProgress } from './state.js';
import { stripBlankOptionalFields } from './structured-model-output.js';
import {
  isStuckOrLowEffort,
  LessonBasisSchema,
  type TeacherTurnContext,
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
// Lesson Turn Ceiling (Hard Redline #2, replacing legacy 70-beat compression)
// ---------------------------------------------------------------------------

export const maxLessonTurns = 16;

export const isOpenKeypoint = (point: Keypoint) =>
  point.status === 'pending' || point.status === 'active';

// ---------------------------------------------------------------------------
// Atomic Dialogue-First Turn Schema
// ---------------------------------------------------------------------------

const BindingsSchema = Type.Array(
  Type.Object(
    {
      key: bindingKey,
      expression: Type.String({
        ...CalcVerifyParamsSchema.properties.expression,
        description:
          '纯数值算式（可用 + - * / ^ ()、常用数学函数，或引用先前声明的 {{key}}）；仅在需要精确数值计算时填写。',
      }),
      format: bindingFormat,
    },
    strict,
  ),
  {
    minItems: 1,
    maxItems: 12,
    description:
      '仅在有精确数值推导时填写；非数学课请省略。同回合板书正文、公式、口语与配图可用 {{key}} 引用。',
  },
);

export const BoardDraftSchema = Type.Object(
  {
    title: text(48, '短标题。'),
    content: text(
      150,
      '极简板书正文（≤150 字，提纲、关键结论或紧凑小表）；声明了 bindings 时可用 {{key}} 引用。',
    ),
    formula: Type.Optional(text(140, '不带 $ 定界符的 LaTeX。')),
    highlight: Type.Optional(text(56, '逐字摘自本块板书正文的短语；找不到时引擎静默丢弃。')),
    bindings: Type.Optional(BindingsSchema),
  },
  {
    ...strict,
    description: '可选单块板书（0–1 块，≤150 字）；纯口语追问、纠偏或过渡回合直接省略。',
  },
);
export type TeacherBoardDraft = Static<typeof BoardDraftSchema>;

const GraphDraftSchema = Type.Object(
  {
    title: Type.Optional(text(48, '图示短标题（省略时默认使用板书或当前要点标题）。')),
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
      '可选配图需求（0–1 幅）。学生要求画图或概念需要几何/结构/分布图辅助时填写；推荐直接提供 spec 由引擎零延迟编译为铜版图。',
  },
);
export type TeacherGraphDraft = Static<typeof GraphDraftSchema>;

const insertKeypoint = Type.Object(
  {
    id: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,64}$' }),
    title: text(48),
    objective: text(140),
    depth: DepthTagSchema,
  },
  {
    ...strict,
    description: '仅在学生明显缺少关键前置概念时填写一个新要点；本轮先补该要点。',
  },
);

const verifiedKeypoint = Type.Object(
  {
    conclusion: text(140, '内部记录的一行教学结论（不向学生播报）。'),
  },
  {
    ...strict,
    description:
      '仅在 you_do 阶段学生完整、无误地独立作答并证明掌握当前要点时填写（回答自相矛盾或仍需纠偏时勿填）；作为内部元数据记录，不向学生播报。',
  },
);

const choicesSchema = Type.Array(text(80), {
  minItems: 2,
  maxItems: 4,
  description:
    '仅 we_do 阶段学生卡壳或敷衍时允许给 2–3 个直觉选项降低门槛；常规回合与 you_do 禁止使用。',
});

export const TeacherTurnOutputSchema = Type.Object(
  {
    stage: TeachingStageSchema,
    say: Type.Array(text(220), {
      minItems: 1,
      maxItems: 4,
      description: '必选口语数组（1–4 句，第二人称自然对话，禁用第三人称评语与假学生引语）。',
    }),
    board: Type.Optional(BoardDraftSchema),
    diagram: Type.Optional(GraphDraftSchema),
    ask: Type.Optional(text(140, '终结交权的开放式提问；本课收尾 done=true 时省略。')),
    hint: Type.Optional(text(100, '可选不揭底短提示。')),
    choices: Type.Optional(choicesSchema),
    insert_keypoint: Type.Optional(insertKeypoint),
    verified_keypoint: Type.Optional(verifiedKeypoint),
    done: Type.Optional(
      Type.Literal(true, {
        description: '本课自然收尾结课时设为 true，并省略 ask。',
      }),
    ),
  },
  strict,
);
export type TeacherTurnOutput = Static<typeof TeacherTurnOutputSchema>;

// ---------------------------------------------------------------------------
// Turn Policy (Macro 3-Stage Soft Context + Minimal Schema Gate)
// ---------------------------------------------------------------------------

export interface TurnPolicy {
  mode: 'opening' | 'turn' | 'turn-limit-close';
  stageProgress: StageProgress;
  allowChoices: boolean;
  allowInsertKeypoint: boolean;
  maxTurns: number;
  schema: typeof TeacherTurnOutputSchema;
}

function buildPolicySchema(options: {
  opening: boolean;
  allowChoices: boolean;
  allowInsertKeypoint: boolean;
}): typeof TeacherTurnOutputSchema {
  const schema = Type.Object(
    {
      stage: TeachingStageSchema,
      say: TeacherTurnOutputSchema.properties.say,
      board: Type.Optional(BoardDraftSchema),
      diagram: Type.Optional(GraphDraftSchema),
      ...(options.opening
        ? {
            ask: text(140, '开场结尾的低门槛开放式问题，把话头自然交给学生。'),
            hint: Type.Optional(text(100, '可选不揭底短提示。')),
          }
        : {
            ask: Type.Optional(text(140, '终结交权的开放式提问；本课收尾 done=true 时省略。')),
            hint: Type.Optional(text(100, '可选不揭底短提示。')),
            ...(options.allowChoices ? { choices: Type.Optional(choicesSchema) } : {}),
            ...(options.allowInsertKeypoint
              ? { insert_keypoint: Type.Optional(insertKeypoint) }
              : {}),
            verified_keypoint: Type.Optional(verifiedKeypoint),
            done: Type.Optional(TeacherTurnOutputSchema.properties.done),
          }),
    },
    strict,
  );
  return schema as unknown as typeof TeacherTurnOutputSchema;
}

export const openingTurnPolicy: TurnPolicy = {
  mode: 'opening',
  stageProgress: { stage: 'i_do', turnsInStage: 0, totalTurns: 0, stageHistory: [] },
  allowChoices: false,
  allowInsertKeypoint: false,
  maxTurns: maxLessonTurns,
  schema: buildPolicySchema({ opening: true, allowChoices: false, allowInsertKeypoint: false }),
};

export function teacherTurnPolicy(context: TeacherTurnContext): TurnPolicy {
  const { keypoints, currentIndex } = projectKeypointProgress(context.keypoints, context.played);
  const reduced = reduceTeachingStage(context.played);
  const stageProgress: StageProgress = {
    ...reduced,
    totalTurns: Math.max(reduced.totalTurns, context.progress.turnCount ?? 0),
  };

  if (context.input.kind === 'opening') {
    return {
      ...openingTurnPolicy,
      stageProgress,
    };
  }

  if (stageProgress.totalTurns >= maxLessonTurns) {
    return {
      mode: 'turn-limit-close',
      stageProgress,
      allowChoices: false,
      allowInsertKeypoint: false,
      maxTurns: maxLessonTurns,
      schema: buildPolicySchema({
        opening: false,
        allowChoices: false,
        allowInsertKeypoint: false,
      }),
    };
  }

  const active = keypoints[currentIndex]?.status === 'active';
  const allowChoices = isStuckOrLowEffort(context.input);
  const allowInsertKeypoint =
    active &&
    context.progress.insertedCount < 2 &&
    keypoints.length < liveLessonKeypointCount.maxItems;

  return {
    mode: 'turn',
    stageProgress,
    allowChoices,
    allowInsertKeypoint,
    maxTurns: maxLessonTurns,
    schema: buildPolicySchema({ opening: false, allowChoices, allowInsertKeypoint }),
  };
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
  'panels',
  'resolution',
  'next_ask',
  'quoted_error',
  'spoken',
  'verify_feedback',
  'checkpoint',
  'keypoint_complete',
  'keypoint_unverified',
  'mark_unverified',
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
    const items = key === 'choices' ? value.slice(0, 4) : value;
    return items.map((item) => tidy(item, schema.items));
  }
  if (
    KindGuard.IsUnion(schema) &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  ) {
    const kind = (value as Record<string, unknown>).kind;
    if (typeof kind === 'string') {
      const matched = schema.anyOf.find(
        (member) =>
          KindGuard.IsObject(member) &&
          Object.hasOwn(member.properties, 'kind') &&
          KindGuard.IsLiteral(member.properties.kind) &&
          member.properties.kind.const === kind,
      );
      if (matched) return tidy(value, matched, key);
    }
    return value;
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
      if (KindGuard.IsOptional(field) && (blank(entry) || (name === 'done' && entry === false)))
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
  const hoistAsk = openingRecord !== undefined && blank(openingRecord.ask) && !blank(record.ask);
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, entry]) => {
      if (key === 'ask' && hoistAsk) return [];
      if (key === 'opening') {
        const merged = hoistAsk ? { ...openingRecord, ask: record.ask } : entry;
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
