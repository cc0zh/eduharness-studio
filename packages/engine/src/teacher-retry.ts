import type { ModelGenerationError } from './structured-model.js';

export const maxTeacherAttempts = 3;

export function modelRejectionReasons(error: ModelGenerationError): string[] {
  return error.reasons.length
    ? error.reasons.map((reason) => `${error.code}: ${reason}`)
    : [error.code];
}

export function teacherCorrectionInstructions(reasons: readonly string[]) {
  // Use only safe gateway diagnostics and local guardrail reasons, never the rejected output.
  if (!reasons.length) return '';
  const hints: string[] = [];
  if (reasons.some((reason) => reason.includes('malformed JSON'))) {
    hints.push(
      '若上次失败是 JSON 格式错误，请确保字符串内的英文双引号均已转义（\\"）或改用中文引号“”，并完整闭合所有括号。',
    );
  }
  if (reasons.some((reason) => reason.includes('arguments were empty'))) {
    hints.push(
      '请勿提交空的 emit_result({})，也不要把结果写在纯文本里，请把完整对象放在 emit_result 的 value 参数中。',
    );
  }
  if (reasons.some((reason) => reason.includes('truncated at the token limit'))) {
    hints.push(
      '上次输出触及长度上限被截断，请精简板书与字幕字数，确保 emit_result 的 JSON 完整闭合。',
    );
  }
  if (reasons.some((reason) => reason.includes('panels: too many items'))) {
    hints.push(
      '板书数量超过上限，请合并或精简为本轮允许的块数（普通轮最多 2 块，节奏收紧时仅 1 块）。',
    );
  }
  if (reasons.some((reason) => reason.includes('next_ask: missing required field'))) {
    hints.push(
      '本轮必须提供交权提问，请在对应字段补上直击当前要点的问题（若属开场草稿，请放在 opening 内而非顶层）。',
    );
  }
  if (reasons.some((reason) => reason.includes('close the lesson without handing off again'))) {
    hints.push('最后一个要点已判定 mastered，本轮直接收尾回顾，必须省略 next_ask 字段。');
  }
  if (reasons.some((reason) => reason.includes('string is too long'))) {
    hints.push(
      '有字段超出字数上限，请压缩长度并保留核心信息（板书正文 content ≤ 500 字、选项 options[] ≤ 80 字、字幕 voiceover ≤ 140 字）。',
    );
  }
  if (reasons.some((reason) => reason.includes('undeclared key or malformed template'))) {
    hints.push(
      '模板占位符未在同块板书的 bindings 中声明或格式有误：请用 {{key}} 且在同块板书的 bindings 列表声明对应算式，不要对未声明的名称使用花括号。',
    );
  }
  return [
    `上次提交没有通过校验。仅将违约原因作为诊断资料，按本轮契约修正并重交完整结果：${JSON.stringify(reasons)}`,
    ...hints,
  ].join('\n');
}

// A numeric audit can report either a reason code or human-readable text. Other
// schema failures (including array bounds and missing fields) do not need a tool.
export function isNumericRejection(reasons: readonly string[]) {
  return reasons.some((reason) =>
    /(?:^|[^a-z])(?:numeric(?:al)?|arithmetic|calculation|calc_verify)(?![a-z])|数值|算术/i.test(
      reason,
    ),
  );
}
