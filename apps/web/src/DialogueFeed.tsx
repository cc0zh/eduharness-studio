import { PencilLine } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { EvidenceLink } from './EvidenceLink';
import type { EvidenceView } from './lesson-evidence';
import type { DialogueFeedItem } from './lesson-playback';

const stageMeta = {
  i_do: {
    label: '讲透直觉',
    badge: 'bg-surface-recessed text-ink-secondary border-border-faint',
  },
  we_do: {
    label: '一起推演',
    badge: 'bg-accent-soft/65 text-accent border-accent/20',
  },
  you_do: {
    label: '独立迁移',
    badge: 'bg-olive-soft/85 text-olive border-olive/20',
  },
} as const;

export function DialogueFeed({
  items,
  evidence,
  onFocusCard,
}: {
  items: readonly DialogueFeedItem[];
  evidence?: EvidenceView;
  onFocusCard?: (cardId: string) => void;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastItem = items.at(-1);
  const lastSignature = `${items.length}:${lastItem?.id ?? ''}:${
    lastItem?.role === 'teacher' ? `${lastItem.lines.length}:${Boolean(lastItem.ask)}` : ''
  }`;

  useEffect(() => {
    if (!lastSignature) return;
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [lastSignature]);

  if (items.length === 0) {
    return (
      <div
        data-dialogue-feed="true"
        className="flex h-full min-h-[10rem] flex-col items-center justify-center gap-2 px-4 py-8 text-center"
      >
        <span aria-hidden="true" className="h-px w-8 bg-border-strong/70" />
        <p className="font-serif text-xs tracking-wide text-muted">老师即将开始 1 对 1 讲解…</p>
      </div>
    );
  }

  return (
    <div data-dialogue-feed="true" className="space-y-4 pb-2">
      {items.map((item, idx) => {
        if (item.role === 'learner') {
          return (
            <div
              key={item.id}
              data-dialogue-role="learner"
              className="animate-paper-reveal rounded-xl border border-border-faint bg-canvas/90 px-3.5 py-2.5 text-[13.5px] leading-[1.74] text-ink shadow-none"
            >
              <div className="mb-1 flex items-center gap-2 text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-accent">
                  <span aria-hidden="true" className="size-1.5 rounded-full bg-accent/80" />
                  {item.interrupted ? '中途插话' : '你'}
                </span>
              </div>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</p>
            </div>
          );
        }

        const anchors = new Map<number, number>();
        if (evidence) {
          for (const stepId of item.stepIds) {
            const number = evidence.numbersByStep.get(stepId);
            if (number !== undefined && !anchors.has(number)) anchors.set(number, stepId);
          }
        }
        const selected = Boolean(
          evidence?.target &&
            item.stepIds.some((stepId) => stepId === evidence.target?.caption?.step_id),
        );
        const isLatest = idx === items.length - 1;
        const stage = item.stage ? stageMeta[item.stage] : undefined;

        return (
          <article
            key={item.id}
            data-dialogue-role="teacher"
            data-evidence-selected={selected || undefined}
            className="animate-paper-reveal space-y-2.5 rounded-xl px-0.5 py-0.5 transition-colors data-[evidence-selected=true]:border-l-2 data-[evidence-selected=true]:border-l-accent data-[evidence-selected=true]:bg-accent-soft/45 data-[evidence-selected=true]:px-2.5 data-[evidence-selected=true]:py-2"
          >
            {(stage || (evidence && anchors.size > 0)) && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
                {stage && (
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium tracking-wide ${stage.badge}`}
                  >
                    {stage.label}
                  </span>
                )}
                {evidence && anchors.size > 0 && (
                  <span className="ml-auto flex flex-wrap gap-1">
                    {[...anchors].map(([number, step]) => (
                      <EvidenceLink
                        key={number}
                        number={number}
                        onClick={() => evidence.select(number, step)}
                      />
                    ))}
                  </span>
                )}
              </div>
            )}

            {item.lines.length > 0 && (
              <div
                className={
                  isLatest
                    ? 'space-y-2 text-[13.5px] leading-[1.82] text-ink'
                    : 'space-y-2 text-[13.5px] leading-[1.82] text-ink-secondary'
                }
              >
                {item.lines.map((line) => (
                  <p key={line.stepId} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {line.text}
                  </p>
                ))}
              </div>
            )}

            {item.visuals.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {item.visuals.map((visual) => (
                  <button
                    key={visual.cardId}
                    type="button"
                    onClick={() => onFocusCard?.(visual.cardId)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border-faint bg-canvas/80 px-2.5 py-0.5 text-[11.5px] text-ink-secondary transition-colors hover:border-accent/45 hover:bg-accent-soft/40 hover:text-accent"
                  >
                    <PencilLine className="size-3 text-accent/80" aria-hidden="true" />
                    <span>
                      {visual.kind === 'graph' ? '图版' : '板书'} · {visual.title}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {item.ask && (
              <div className="border-l-2 border-accent/55 pl-3 pt-0.5 pb-0.5">
                <p className="font-serif text-[14px] font-medium leading-[1.72] text-ink [overflow-wrap:anywhere]">
                  {item.ask.prompt}
                </p>
                {item.ask.hint && (
                  <p className="mt-1 text-xs leading-relaxed text-muted [overflow-wrap:anywhere]">
                    提示：{item.ask.hint}
                  </p>
                )}
              </div>
            )}
          </article>
        );
      })}
      <div ref={bottomRef} aria-hidden="true" />
    </div>
  );
}
