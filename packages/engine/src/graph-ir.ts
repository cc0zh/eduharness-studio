import { type Static, Type } from '@sinclair/typebox';
import { COPPERPLATE_PALETTE } from './graph-generator.js';

const strict = { additionalProperties: false };
const labelText = (maxLength = 36) => Type.String({ minLength: 1, maxLength });
const coord = Type.Number({ minimum: 0, maximum: 100 });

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
    nodes: Type.Array(StructureNodeSchema, { minItems: 2, maxItems: 6 }),
    edges: Type.Array(StructureEdgeSchema, { maxItems: 10 }),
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
          value: Type.Number({ minimum: 0, maximum: 1_000_000_000 }),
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
      '声明式铜版风图谱 IR（structure / distribution / geometry）。填写后引擎确定性编译为安全静态 SVG，零额外延迟且零格式失败。',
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

function compileStructure(spec: Static<typeof StructureDiagramSpecSchema>): string {
  const n = spec.nodes.length;
  const positions = new Map<string, { cx: number; cy: number; w: number; h: number }>();
  const boxW = n <= 3 ? 104 : 92;
  const boxH = 44;
  const topH = spec.caption ? H - 30 : H - 14;

  if (spec.layout === 'cycle' || (spec.layout !== 'flow' && n >= 4)) {
    const rx = Math.min(138, W / 2 - boxW / 2 - 20);
    const ry = Math.min(68, topH / 2 - boxH / 2 - 14);
    const midY = topH / 2 + 4;
    spec.nodes.forEach((node, index) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * index) / n;
      positions.set(node.id, {
        cx: W / 2 + rx * Math.cos(angle),
        cy: midY + ry * Math.sin(angle),
        w: boxW,
        h: boxH,
      });
    });
  } else {
    const padX = 24;
    const span = W - padX * 2 - boxW;
    const midY = topH / 2 + 4;
    spec.nodes.forEach((node, index) => {
      const cx = n === 1 ? W / 2 : padX + boxW / 2 + (span * index) / (n - 1);
      positions.set(node.id, { cx, cy: midY, w: boxW, h: boxH });
    });
  }

  const lines: string[] = [];
  for (const edge of spec.edges) {
    const a = positions.get(edge.from);
    const b = positions.get(edge.to);
    if (!a || !b || edge.from === edge.to) continue;
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const trimA = Math.min(a.w / 2, a.h / 2) + 8;
    const trimB = Math.min(b.w / 2, b.h / 2) + 10;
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
      const mx = (x1 + x2) / 2 - uy * 10;
      const my = (y1 + y2) / 2 + ux * 10;
      lines.push(
        `<text x="${fmt(mx)}" y="${fmt(my)}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="${edge.highlight ? P.terracotta : P.secondaryInk}">${esc(edge.label)}</text>`,
      );
    }
  }

  for (const node of spec.nodes) {
    const pos = positions.get(node.id)!;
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
  return wrapSvg(lines.join(''), spec.caption);
}

function compileDistribution(spec: Static<typeof DistributionDiagramSpecSchema>): string {
  const maxVal = Math.max(...spec.items.map(({ value }) => value), 1);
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
    const y = topY + index * rowStep + (rowStep - barH) / 2;
    const barW = Math.max(4, (item.value / maxVal) * barAreaW);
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
    const valueLabel = item.display ?? `${fmt(item.value)}${spec.unit ?? ''}`;
    lines.push(
      `<text x="${fmt(labelW + barW + 6)}" y="${fmt(y + barH / 2 + 4)}" text-anchor="start" font-family="sans-serif" font-size="10.5" fill="${item.highlight ? P.terracotta : P.secondaryInk}">${esc(valueLabel)}</text>`,
    );
  });

  return wrapSvg(lines.join(''), spec.caption);
}

function compileGeometry(spec: Static<typeof GeometryDiagramSpecSchema>): string {
  const padX = 48;
  const padTop = 24;
  const padBottom = spec.caption ? 38 : 24;
  const plotW = W - padX * 2;
  const plotH = H - padTop - padBottom;
  const mapPoint = (p: { x: number; y: number }) => ({
    x: padX + (p.x / 100) * plotW,
    y: padTop + (p.y / 100) * plotH,
  });
  const pts = new Map(spec.points.map((p) => [p.id, { ...p, ...mapPoint(p) }]));
  const lines: string[] = [];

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
    if (seg.label) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const mx = (a.x + b.x) / 2 - (dy / len) * 11;
      const my = (a.y + b.y) / 2 + (dx / len) * 11;
      lines.push(
        `<text x="${fmt(mx)}" y="${fmt(my)}" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="${seg.highlight ? P.terracotta : P.secondaryInk}">${esc(seg.label)}</text>`,
      );
    }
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

  for (const p of pts.values()) {
    const color = p.highlight ? P.terracotta : P.primaryInk;
    lines.push(`<circle cx="${fmt(p.x)}" cy="${fmt(p.y)}" r="3" fill="${color}"/>`);
    if (p.label) {
      const ly = p.y < padTop + plotH * 0.45 ? p.y - 8 : p.y + 15;
      lines.push(
        `<text x="${fmt(p.x)}" y="${fmt(ly)}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="${color}">${esc(p.label)}</text>`,
      );
    }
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
