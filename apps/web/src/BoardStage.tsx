import { type DepthTag, sanitizeSvg } from '@eduharness-studio/engine';
import { Archive, ChevronDown, ChevronRight } from 'lucide-react';
import { type CSSProperties, useEffect, useId, useRef, useState } from 'react';
import { BoardContent } from './BoardContent';
import { BoardFormula } from './BoardFormula';
import { EvidenceLink } from './EvidenceLink';
import type { EvidenceView } from './lesson-evidence';
import type { BoardCard, BoardPage } from './lesson-playback';

const depthLabel: Record<DepthTag, string> = {
  intuition: '直觉',
  definition: '定义',
  derivation: '推导',
  theory: '理论',
  application: '应用',
};

const ACTIVE_CARD_BUDGET = 8;

export function BoardStage({
  pages,
  droppedHighlights = 0,
  focusedCardId,
  evidence,
}: {
  pages: readonly BoardPage[];
  droppedHighlights?: number;
  focusedCardId?: string;
  evidence?: EvidenceView;
}) {
  const stage = useRef<HTMLElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [archiveExpanded, setArchiveExpanded] = useState(false);

  const nonEmptyPages = pages.filter((page) => page.cards.length > 0);
  const totalCards = nonEmptyPages.reduce((sum, page) => sum + page.cards.length, 0);

  let splitIndex = 0;
  if (totalCards > ACTIVE_CARD_BUDGET && nonEmptyPages.length > 1) {
    let keptCards = 0;
    for (let i = nonEmptyPages.length - 1; i >= 0; i--) {
      keptCards += nonEmptyPages[i].cards.length;
      splitIndex = i;
      if (keptCards >= ACTIVE_CARD_BUDGET) break;
    }
  }
  const archivedPages = nonEmptyPages.slice(0, splitIndex);
  const activePages = nonEmptyPages.slice(splitIndex);
  const archivedCardCount = archivedPages.reduce((sum, page) => sum + page.cards.length, 0);

  const target = evidence?.target;
  const targetInArchive =
    target !== undefined &&
    archivedPages.some((page) =>
      page.cards.some(({ action }) => target.cardIds.includes(action.card_id)),
    );
  const focusInArchive =
    focusedCardId !== undefined &&
    archivedPages.some((page) => page.cards.some(({ action }) => action.card_id === focusedCardId));

  useEffect(() => {
    if (targetInArchive || focusInArchive) setArchiveExpanded(true);
  }, [targetInArchive, focusInArchive]);

  useEffect(() => {
    if (!target) return;
    const card = stage.current?.querySelector('[data-evidence-primary="true"]');
    (card ?? stage.current)?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [target]);

  useEffect(() => {
    if (!focusedCardId) return;
    const card = stage.current?.querySelector(`[data-board-card="${focusedCardId}"]`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [focusedCardId]);

  useEffect(() => {
    if (target || focusedCardId || totalCards === 0) return;
    bottomRef.current?.scrollIntoView({ block: 'nearest' });
  }, [totalCards, target, focusedCardId]);

  return (
    <section
      aria-label="白板画布"
      ref={stage}
      data-persistent-board="true"
      data-dropped-highlights={droppedHighlights}
      className="mx-auto max-w-4xl space-y-10 pb-8"
    >
      {nonEmptyPages.length === 0 ? (
        <div className="flex min-h-[14rem] flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <span aria-hidden="true" className="h-px w-10 bg-accent/45" />
          <p className="font-serif text-sm tracking-wide text-muted">
            白板草稿纸 · 关键结论、表格与示意图会直接写在这里
          </p>
        </div>
      ) : (
        <>
          {archivedPages.length > 0 && (
            <div className="rounded-xl border border-border/80 bg-surface/70 px-3.5 py-2">
              <button
                type="button"
                aria-expanded={archiveExpanded}
                onClick={() => setArchiveExpanded((open) => !open)}
                className="flex w-full cursor-pointer items-center gap-2 text-left text-xs font-medium text-ink-secondary hover:text-ink"
              >
                <Archive className="size-3.5 text-muted" aria-hidden="true" />
                <span>
                  已归档历史板书（{archivedPages.length} 节 · {archivedCardCount} 块）
                </span>
                {archiveExpanded ? (
                  <ChevronDown className="ml-auto size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="ml-auto size-3.5" aria-hidden="true" />
                )}
              </button>
              {archiveExpanded && (
                <div className="mt-4 space-y-8 border-t border-border-faint pt-4">
                  {archivedPages.map((page, idx) => (
                    <BoardPageSection
                      key={page.id}
                      page={page}
                      index={idx}
                      showHeader={nonEmptyPages.length > 1}
                      evidence={evidence}
                      focusedCardId={focusedCardId}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="space-y-10">
            {activePages.map((page, idx) => (
              <BoardPageSection
                key={page.id}
                page={page}
                index={archivedPages.length + idx}
                showHeader={nonEmptyPages.length > 1 || page.title !== '白板课堂'}
                evidence={evidence}
                focusedCardId={focusedCardId}
              />
            ))}
          </div>
          <div ref={bottomRef} aria-hidden="true" />
        </>
      )}
    </section>
  );
}

function BoardPageSection({
  page,
  index,
  showHeader,
  evidence,
  focusedCardId,
}: {
  page: BoardPage;
  index: number;
  showHeader: boolean;
  evidence?: EvidenceView;
  focusedCardId?: string;
}) {
  return (
    <div className="space-y-4">
      {showHeader && (
        <div className="flex items-center gap-2.5 pb-1">
          <span className="shrink-0 font-mono text-[10.5px] font-semibold tracking-[0.12em] text-accent">
            P.{String(index + 1).padStart(2, '0')}
          </span>
          <span
            data-page-title
            className="shrink-0 font-serif text-xs font-medium tracking-wide text-muted [overflow-wrap:anywhere]"
          >
            {page.title}
          </span>
          <span aria-hidden="true" className="h-px flex-1 bg-border-faint/90" />
        </div>
      )}
      <BoardColumns page={page} evidence={evidence} focusedCardId={focusedCardId} />
    </div>
  );
}

function BoardColumns({
  page,
  evidence,
  focusedCardId,
}: {
  page: BoardPage;
  evidence?: EvidenceView;
  focusedCardId?: string;
}) {
  const grid = useRef<HTMLElement>(null);
  const gridId = useId();
  const [overflow, setOverflow] = useState(false);
  const columnCount = page.columns;
  const slots = columnSlots(columnCount);
  const gridStyle = {
    '--board-cols': String(columnCount),
    '--board-visual-cols': String(columnCount),
  } as CSSProperties;

  useEffect(() => {
    const scroller = grid.current;
    if (!scroller || columnCount < 2) return;
    const measure = () => setOverflow(scroller.scrollWidth > scroller.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    measure();
    return () => observer.disconnect();
  }, [columnCount]);

  function showColumn(number: number) {
    const scroller = grid.current;
    const column = scroller?.children.item(number - 1);
    if (!scroller || !column) return;
    scroller.scrollLeft +=
      column.getBoundingClientRect().left - scroller.getBoundingClientRect().left;
  }

  return (
    <>
      {columnCount > 1 && overflow && (
        <nav
          aria-label="板书分栏定位"
          className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-full border border-border-faint bg-surface/85 px-3 py-1"
        >
          <span className="text-xs text-ink-secondary">横滑白板，或点选栏号</span>
          <div className="flex flex-wrap gap-1.5">
            {slots.map(({ id, number }) => (
              <button
                key={id}
                type="button"
                aria-controls={gridId}
                aria-label={`查看第 ${number} 栏`}
                onClick={() => showColumn(number)}
                className="min-h-7 cursor-pointer rounded-full border border-border bg-canvas px-2.5 text-xs font-medium text-ink-secondary hover:border-ink/35 hover:text-accent focus-visible:outline-2 focus-visible:outline-ink"
              >
                第 {number} 栏
              </button>
            ))}
          </div>
        </nav>
      )}
      <section
        ref={grid}
        id={gridId}
        aria-label="板书分栏"
        data-board-page={page.id}
        data-board-columns={columnCount}
        className="board-columns-grid grid min-w-0 items-start gap-x-0 gap-y-7 overflow-x-auto overscroll-x-contain pb-1"
        style={gridStyle}
      >
        {slots.map(({ id, number }) => (
          <section
            key={id}
            aria-label={`板书第 ${number} 栏`}
            className={`min-w-0 space-y-7 ${
              number > 1 ? 'border-border-faint md:border-l md:pl-8' : ''
            } ${number < columnCount ? 'md:pr-8' : ''}`}
          >
            {page.cards
              .filter(({ action }) => action.column === number)
              .map((card) => (
                <BoardCardView
                  key={card.action.card_id}
                  card={card}
                  evidence={evidence}
                  focused={focusedCardId === card.action.card_id}
                />
              ))}
          </section>
        ))}
      </section>
    </>
  );
}

function BoardCardView({
  card,
  evidence,
  focused,
}: {
  card: BoardCard;
  evidence?: EvidenceView;
  focused?: boolean;
}) {
  const { action, marks } = card;
  const title = action.title ?? '板书';
  const depth = action.depth ?? 'intuition';
  const svg = action.type === 'graph' ? sanitizeSvg(action.svg_markup) : undefined;
  const anchors = new Map<number, number>();
  if (evidence) {
    for (const { step_id } of [action, ...marks]) {
      const number = evidence.numbersByStep.get(step_id);
      if (number !== undefined && !anchors.has(number)) anchors.set(number, step_id);
    }
  }
  const highlighted = Boolean(evidence?.target?.cardIds.includes(action.card_id) || focused);
  return (
    <article
      data-board-card={action.card_id}
      data-card-kind={action.type}
      data-evidence-selected={highlighted || undefined}
      data-evidence-primary={evidence?.target?.firstCard === action.card_id || undefined}
      className="animate-paper-reveal scroll-m-4 py-0.5 transition-colors data-[evidence-selected=true]:rounded-sm data-[evidence-selected=true]:border-l-2 data-[evidence-selected=true]:border-l-accent data-[evidence-selected=true]:bg-accent-soft/65 data-[evidence-selected=true]:px-2.5 data-[evidence-selected=true]:py-2"
    >
      <div className="flex flex-wrap items-baseline gap-2.5">
        <span className="rounded-sm border border-highlight/60 bg-highlight/35 px-1.5 py-0.5 font-mono text-[10.5px] tracking-wide text-ink-secondary">
          {depthLabel[depth]}
          {action.type === 'graph' ? ' · 图版' : ''}
        </span>
        <h2 className="font-serif text-[19.5px] font-semibold leading-snug tracking-[-0.01em] text-ink">
          {title}
        </h2>
        {evidence && anchors.size > 0 && (
          <div className="ml-auto flex flex-wrap gap-1">
            {[...anchors].map(([number, step]) => (
              <EvidenceLink
                key={number}
                number={number}
                onClick={() => evidence.select(number, step)}
              />
            ))}
          </div>
        )}
      </div>
      {action.type === 'board' ? (
        <BoardContent content={action.content} marks={marks} />
      ) : svg ? (
        <figure
          data-graph="true"
          className="mt-3 rounded-xl border border-border-faint/90 bg-surface/85 px-4 py-3"
        >
          <figcaption className="sr-only">{title}：示意图</figcaption>
          <img
            src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`}
            alt={title}
            className="mx-auto block max-h-[260px] w-auto max-w-full"
          />
        </figure>
      ) : (
        <p className="mt-2.5 text-sm text-muted">这张示意图暂不可显示。</p>
      )}
      {action.formula && <BoardFormula formula={action.formula} />}
    </article>
  );
}

function columnSlots(count: number) {
  return Array.from({ length: count }, (_, position) => ({
    id: `column-${position + 1}`,
    number: position + 1,
  }));
}
