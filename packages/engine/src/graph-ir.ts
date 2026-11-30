import { type Static, Type } from '@sinclair/typebox';
import { COPPERPLATE_PALETTE } from './graph-generator.js';

const strict = { additionalProperties: false };
const labelText = (maxLength = 36) => Type.String({ minLength: 1, maxLength });
const coord = Type.Number({ minimum: 0, maximum: 100 });
const bindingKey = Type.String({ pattern: '^[a-z][a-z0-9_]{0,23}$' });

const StructureNodeSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,24}$' }),
    label: labelText(28),
    sublabel: Type.Optional(labelText(28)),
    highlight: Type.Optional(Type.Boolean()),
  },
  strict,
);

const StructureEdgeSchema = Type.Object(
  {
    from: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,24}$' }),
    to: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,24}$' }),
    label: Type.Optional(labelText(24)),
    highlight: Type.Optional(Type.Boolean()),
    dashed: Type.Optional(Type.Boolean()),
  },
  strict,
);

export const StructureDiagramSpecSchema = Type.Object(
  {
    kind: Type.Literal('structure'),
    layout: Type.Optional(Type.Union([Type.Literal('flow'), Type.Literal('cycle')])),
    nodes: Type.Array(StructureNodeSchema, { minItems: 2, maxItems: 8 }),
    edges: Type.Array(StructureEdgeSchema, { maxItems: 14 }),
    caption: Type.Optional(labelText(48)),
  },
  strict,
);

export const DistributionDiagramSpecSchema = Type.Object(
  {
    kind: Type.Literal('distribution'),
    items: Type.Array(
      Type.Object(
        {
          label: labelText(24),
          value: Type.Optional(Type.Number({ minimum: 0, maximum: 1_000_000_000 })),
          value_binding: Type.Optional(bindingKey),
          display: Type.Optional(labelText(20)),
          highlight: Type.Optional(Type.Boolean()),
        },
        strict,
      ),
      { minItems: 2, maxItems: 6 },
    ),
    unit: Type.Optional(labelText(12)),
    caption: Type.Optional(labelText(48)),
  },
  strict,
);

const GeometryPointSchema = Type.Object(
  {
    id: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,16}$' }),
    x: coord,
    y: coord,
    label: Type.Optional(labelText(20)),
    highlight: Type.Optional(Type.Boolean()),
  },
  strict,
);

const GeometrySegmentSchema = Type.Object(
  {
    from: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,16}$' }),
    to: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,16}$' }),
    label: Type.Optional(labelText(24)),
    dashed: Type.Optional(Type.Boolean()),
    highlight: Type.Optional(Type.Boolean()),
  },
  strict,
);

export const GeometryDiagramSpecSchema = Type.Object(
  {
    kind: Type.Literal('geometry'),
    points: Type.Array(GeometryPointSchema, { minItems: 2, maxItems: 8 }),
    segments: Type.Array(GeometrySegmentSchema, { maxItems: 12 }),
    polygons: Type.Optional(
      Type.Array(
        Type.Object(
          {
            points: Type.Array(Type.String({ pattern: '^[a-zA-Z0-9_-]{1,16}$' }), {
              minItems: 3,
              maxItems: 6,
            }),
            fill: Type.Optional(Type.Union([Type.Literal('amber'), Type.Literal('none')])),
          },
          strict,
        ),
        { maxItems: 3 },
      ),
    ),
    right_angle: Type.Optional(
      Type.Object(
        {
          vertex: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,16}$' }),
          a: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,16}$' }),
          b: Type.String({ pattern: '^[a-zA-Z0-9_-]{1,16}$' }),
        },
        strict,
      ),
    ),
    caption: Type.Optional(labelText(48)),
  },
  strict,
);

export const CopperplateDiagramSpecSchema = Type.Union(
  [StructureDiagramSpecSchema, DistributionDiagramSpecSchema, GeometryDiagramSpecSchema],
  {
    description:
      '声明式铜版风图谱 IR（structure / distribution / geometry）。填写后引擎确定性编译为安全静态 SVG，零额外延迟且零格式失败；标签与数值可引用同板书 {{key}} 或 value_binding。',
  },
);

export type CopperplateDiagramSpec = Static<typeof CopperplateDiagramSpecSchema>;

const P = COPPERPLATE_PALETTE;
const W = 420;
const H = 230;

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

function hatchPath(x: number, y: number, w: number, h: number, step = 8): string {
  const parts: string[] = [];
  for (let d = step; d < w + h; d += step) {
    const x1 = x + Math.max(0, d - h);
    const y1 = y + Math.min(h, d);
    const x2 = x + Math.min(w, d);
    const y2 = y + Math.max(0, d - w);
    parts.push(`M${fmt(x1)} ${fmt(y1)}L${fmt(x2)} ${fmt(y2)}`);
  }
  return parts.join('');
}

function wrapSvg(body: string, caption?: string): string {
  const captionEl = caption
    ? `<text x="${W / 2}" y="${H - 12}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="${P.mutedInk}">${esc(caption)}</text>`
    : '';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" fill="${P.primaryInk}">`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="${P.paper}"/>`,
    `<rect x="6" y="6" width="${W - 12}" height="${H - 12}" fill="none" stroke="${P.mutedInk}" stroke-width="0.7" stroke-opacity="0.45"/>`,
    body,
    captionEl,
    '</svg>',
  ]
    .filter(Boolean)
    .join('');
}

/** Distance from box center to its perimeter along unit direction (ux, uy), plus padding. */
function boxTrim(w: number, h: number, ux: number, uy: number, pad: number): number {
  const tx = Math.abs(ux) > 1e-6 ? w / 2 / Math.abs(ux) : Number.POSITIVE_INFINITY;
  const ty = Math.abs(uy) > 1e-6 ? h / 2 / Math.abs(uy) : Number.POSITIVE_INFINITY;
  return Math.min(tx, ty) + pad;
}

function compileStructure(spec: Static<typeof StructureDiagramSpecSchema>): string {
  const n = spec.nodes.length;
  const positions = new Map<string, { cx: number; cy: number; w: number; h: number }>();
  // Keep boxes slightly leaner so adjacent arrows and elevated edge labels have clear breathing room.
  const boxW = n <= 3 ? 94 : n <= 6 ? 86 : 76;
  const boxH = n <= 6 ? 44 : 38;
  const topH = spec.caption ? H - 30 : H - 14;
  const midY = topH / 2 + 6;
  const isCycle = spec.layout === 'cycle' || (spec.layout !== 'flow' && n >= 4);

  if (isCycle) {
    const rx = Math.min(148, W / 2 - boxW / 2 - 16);
    const ry = Math.min(72, topH / 2 - boxH / 2 - 12);
    spec.nodes.forEach((node, index) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / n;
      positions.set(node.id, {
        cx: W / 2 + rx * Math.cos(angle),
        cy: midY + ry * Math.sin(angle),
        w: boxW,
        h: boxH,
      });
    });
  } else if (n >= 5) {
    const padX = 18;
    const cols = Math.ceil(n / 2);
    const span = W - padX * 2 - boxW;
    const rowGap = Math.min(46, Math.max(32, topH / 4));
    spec.nodes.forEach((node, index) => {
      const row = index < cols ? 0 : 1;
      const rowCount = row === 0 ? cols : n - cols;
      const col = row === 0 ? index : index - cols;
      const cx = rowCount === 1 ? W / 2 : padX + boxW / 2 + (span * col) / (rowCount - 1);
      const cy = row === 0 ? midY - rowGap : midY + rowGap;
      positions.set(node.id, { cx, cy, w: boxW, h: boxH });
    });
  } else {
    const padX = 18;
    const span = W - padX * 2 - boxW;
    spec.nodes.forEach((node, index) => {
      const cx = n === 1 ? W / 2 : padX + boxW / 2 + (span * index) / (n - 1);
      positions.set(node.id, { cx, cy: midY, w: boxW, h: boxH });
    });
  }

  const lines: string[] = [];
  const edgeLabels: string[] = [];
  for (const edge of spec.edges) {
    const a = positions.get(edge.from);
    const b = positions.get(edge.to);
    if (!a || !b || edge.from === edge.to) continue;
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const trimA = boxTrim(a.w, a.h, ux, uy, 3);
    const trimB = boxTrim(b.w, b.h, ux, uy, 5);
    const x1 = a.cx + ux * trimA;
    const y1 = a.cy + uy * trimA;
    const x2 = b.cx - ux * trimB;
    const y2 = b.cy - uy * trimB;
    const stroke = edge.highlight ? P.terracotta : P.secondaryInk;
    const dash = edge.dashed ? ' stroke-dasharray="4 3"' : '';
    lines.push(
      `<line x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="${stroke}" stroke-width="${edge.highlight ? 1.8 : 1.2}"${dash}/>`,
    );
    const arrowLen = 7;
    const ax1 = x2 - ux * arrowLen - uy * 3.5;
    const ay1 = y2 - uy * arrowLen + ux * 3.5;
    const ax2 = x2 - ux * arrowLen + uy * 3.5;
    const ay2 = y2 - uy * arrowLen - ux * 3.5;
    lines.push(
      `<polygon points="${fmt(x2)},${fmt(y2)} ${fmt(ax1)},${fmt(ay1)} ${fmt(ax2)},${fmt(ay2)}" fill="${stroke}"/>`,
    );
    if (edge.label) {
      const midX = (x1 + x2) / 2;
      const midEdgeY = (y1 + y2) / 2;
      let mx: number;
      let my: number;
      if (Math.abs(ux) >= Math.abs(uy)) {
        // Lift label cleanly above horizontal/shallow arrows so it never collides with node boxes.
        mx = midX;
        my = midEdgeY - 11;
      } else {
        // For steep/vertical edges, push label outward from the diagram center.
        const outSign = midX >= W / 2 ? 1 : -1;
        mx = midX + outSign * 14;
        my = midEdgeY;
      }
      edgeLabels.push(
        `<text x="${fmt(mx)}" y="${fmt(my)}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${edge.highlight ? P.terracotta : P.secondaryInk}">${esc(edge.label)}</text>`,
      );
    }
  }

  for (const node of spec.nodes) {
    const pos = positions.get(node.id);
    if (!pos) continue;
    const x = pos.cx - pos.w / 2;
    const y = pos.cy - pos.h / 2;
    const fill = node.highlight ? P.paleAmber : P.paper;
    const stroke = node.highlight ? P.terracotta : P.primaryInk;
    lines.push(
      `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(pos.w)}" height="${fmt(pos.h)}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="${node.highlight ? 1.6 : 1.1}"/>`,
    );
    if (node.highlight) {
      lines.push(
        `<path d="${hatchPath(x + 2, y + 2, pos.w - 4, pos.h - 4, 10)}" stroke="${P.terracotta}" stroke-width="0.5" stroke-opacity="0.35" fill="none"/>`,
      );
    }
    const labelY = node.sublabel ? pos.cy - 3 : pos.cy + 4;
    lines.push(
      `<text x="${fmt(pos.cx)}" y="${fmt(labelY)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="${P.primaryInk}">${esc(node.label)}</text>`,
    );
    if (node.sublabel) {
      lines.push(
        `<text x="${fmt(pos.cx)}" y="${fmt(pos.cy + 12)}" text-anchor="middle" font-family="sans-serif" font-size="9.5" fill="${P.secondaryInk}">${esc(node.sublabel)}</text>`,
      );
    }
  }
  lines.push(...edgeLabels);
  return wrapSvg(lines.join(''), spec.caption);
}

function compileDistribution(spec: Static<typeof DistributionDiagramSpecSchema>): string {
  const numericValues = spec.items.map(({ value }) => value ?? 0);
  const maxVal = Math.max(...numericValues, 1);
  const labelW = 108;
  const barAreaW = W - labelW - 74;
  const topY = 24;
  const usableH = (spec.caption ? H - 36 : H - 22) - topY;
  const rowStep = usableH / spec.items.length;
  const barH = Math.min(24, Math.max(14, rowStep - 10));

  const lines: string[] = [
    `<line x1="${labelW}" y1="${topY - 4}" x2="${labelW}" y2="${fmt(topY + usableH)}" stroke="${P.primaryInk}" stroke-width="1"/>`,
  ];

  spec.items.forEach((item, index) => {
    const val = item.value ?? 0;
    const y = topY + index * rowStep + (rowStep - barH) / 2;
    const barW = Math.max(4, (val / maxVal) * barAreaW);
    const fill = item.highlight ? P.paleAmber : P.paper;
    const stroke = item.highlight ? P.terracotta : P.primaryInk;
    lines.push(
      `<text x="${labelW - 8}" y="${fmt(y + barH / 2 + 4)}" text-anchor="end" font-family="sans-serif" font-size="11" fill="${item.highlight ? P.terracotta : P.primaryInk}">${esc(item.label)}</text>`,
    );
    lines.push(
      `<rect x="${labelW}" y="${fmt(y)}" width="${fmt(barW)}" height="${fmt(barH)}" fill="${fill}" stroke="${stroke}" stroke-width="${item.highlight ? 1.5 : 1}"/>`,
    );
    lines.push(
      `<path d="${hatchPath(labelW + 1, y + 1, Math.max(1, barW - 2), Math.max(1, barH - 2), item.highlight ? 6 : 9)}" stroke="${item.highlight ? P.terracotta : P.mutedInk}" stroke-width="0.6" stroke-opacity="0.55" fill="none"/>`,
    );
    const valueLabel = item.display ?? `${fmt(val)}${spec.unit ?? ''}`;
    lines.push(
      `<text x="${fmt(labelW + barW + 6)}" y="${fmt(y + barH / 2 + 4)}" text-anchor="start" font-family="sans-serif" font-size="10.5" fill="${item.highlight ? P.terracotta : P.secondaryInk}">${esc(valueLabel)}</text>`,
    );
  });

  return wrapSvg(lines.join(''), spec.caption);
}

interface LabelBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const ch of text) {
    units += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 1.0 : 0.62;
  }
  return Math.max(fontSize, units * fontSize);
}

function makeLabelBox(cx: number, baselineY: number, text: string, fontSize: number): LabelBox {
  const halfW = estimateTextWidth(text, fontSize) / 2 + 3;
  return {
    x1: cx - halfW,
    y1: baselineY - fontSize - 1,
    x2: cx + halfW,
    y2: baselineY + 3,
  };
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function compileGeometry(spec: Static<typeof GeometryDiagramSpecSchema>): string {
  const padX = 48;
  const padTop = 24;
  const padBottom = spec.caption ? 40 : 24;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBottom;
  const maxLabelY = spec.caption ? H - 25 : H - 10;
  const mapPoint = (p: { x: number; y: number }) => ({
    x: padX + (p.x / 100) * plotW,
    y: padTop + (p.y / 100) * plotH,
  });
  const pts = new Map(spec.points.map((p) => [p.id, { ...p, ...mapPoint(p) }]));
  const lines: string[] = [];
  const placedLabels: LabelBox[] = [];

  for (const poly of spec.polygons ?? []) {
    const resolved = poly.points.map((id) => pts.get(id)).filter((p) => p !== undefined);
    if (resolved.length < 3) continue;
    const coords = resolved.map((p) => `${fmt(p.x)},${fmt(p.y)}`).join(' ');
    const fill = poly.fill === 'amber' ? P.paleAmber : 'none';
    lines.push(
      `<polygon points="${coords}" fill="${fill}" fill-opacity="0.45" stroke="${P.primaryInk}" stroke-width="1.2"/>`,
    );
  }

  for (const seg of spec.segments) {
    const a = pts.get(seg.from);
    const b = pts.get(seg.to);
    if (!a || !b) continue;
    const stroke = seg.highlight ? P.terracotta : P.primaryInk;
    const dash = seg.dashed ? ' stroke-dasharray="4 3"' : '';
    lines.push(
      `<line x1="${fmt(a.x)}" y1="${fmt(a.y)}" x2="${fmt(b.x)}" y2="${fmt(b.y)}" stroke="${stroke}" stroke-width="${seg.highlight ? 2 : 1.3}"${dash}/>`,
    );
  }

  if (spec.right_angle) {
    const v = pts.get(spec.right_angle.vertex);
    const a = pts.get(spec.right_angle.a);
    const b = pts.get(spec.right_angle.b);
    if (v && a && b) {
      const size = 9;
      const da = Math.hypot(a.x - v.x, a.y - v.y) || 1;
      const db = Math.hypot(b.x - v.x, b.y - v.y) || 1;
      const ux = ((a.x - v.x) / da) * size;
      const uy = ((a.y - v.y) / da) * size;
      const vx = ((b.x - v.x) / db) * size;
      const vy = ((b.y - v.y) / db) * size;
      lines.push(
        `<path d="M${fmt(v.x + ux)} ${fmt(v.y + uy)}L${fmt(v.x + ux + vx)} ${fmt(v.y + uy + vy)}L${fmt(v.x + vx)} ${fmt(v.y + vy)}" fill="none" stroke="${P.terracotta}" stroke-width="1.2"/>`,
      );
    }
  }

  // Place point dots and point labels first so segment labels can avoid colliding with them
  // (e.g. base label "底边 b" vs foot-of-altitude point "H (垂足)").
  for (const p of pts.values()) {
    const color = p.highlight ? P.terracotta : P.primaryInk;
    lines.push(`<circle cx="${fmt(p.x)}" cy="${fmt(p.y)}" r="3" fill="${color}"/>`);
    if (p.label) {
      const preferredY = p.y < padTop + plotH * 0.45 ? p.y - 8 : Math.min(maxLabelY, p.y + 15);
      const box = makeLabelBox(p.x, preferredY, p.label, 11);
      placedLabels.push(box);
      lines.push(
        `<text x="${fmt(p.x)}" y="${fmt(preferredY)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="${color}">${esc(p.label)}</text>`,
      );
    }
  }

  for (const seg of spec.segments) {
    if (!seg.label) continue;
    const a = pts.get(seg.from);
    const b = pts.get(seg.to);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const candidates: [number, number][] = [
      [0.5, 11],
      [0.28, 11],
      [0.72, 11],
      [0.5, -11],
      [0.28, -11],
      [0.72, -11],
      [0.5, 24],
    ];
    let chosenX = (a.x + b.x) / 2 + nx * 11;
    let chosenY = (a.y + b.y) / 2 + ny * 11;
    let chosenBox = makeLabelBox(chosenX, chosenY, seg.label, 10.5);
    for (const [t, offset] of candidates) {
      const cx = a.x + dx * t + nx * offset;
      const cy = a.y + dy * t + ny * offset;
      const box = makeLabelBox(cx, cy, seg.label, 10.5);
      const inBounds = box.x1 >= 10 && box.x2 <= W - 10 && box.y1 >= 10 && box.y2 <= maxLabelY + 2;
      if (inBounds && !placedLabels.some((other) => boxesOverlap(box, other))) {
        chosenX = cx;
        chosenY = cy;
        chosenBox = box;
        break;
      }
    }
    placedLabels.push(chosenBox);
    lines.push(
      `<text x="${fmt(chosenX)}" y="${fmt(chosenY)}" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="${seg.highlight ? P.terracotta : P.secondaryInk}">${esc(seg.label)}</text>`,
    );
  }

  return wrapSvg(lines.join(''), spec.caption);
}

export function compileCopperplateDiagram(spec: CopperplateDiagramSpec): string {
  switch (spec.kind) {
    case 'structure':
      return compileStructure(spec);
    case 'distribution':
      return compileDistribution(spec);
    case 'geometry':
      return compileGeometry(spec);
  }
}
