import {
  type LessonMetadata,
  type PlayedDialogue,
  projectKeypointProgress,
  projectPlayedDialogue,
} from '@eduharness-studio/engine';
import { ChevronDown, ChevronUp, MessageSquareText, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useRead } from '@/lib/courses';
import { cn } from '@/lib/utils';
import { BoardStage } from './BoardStage';
import { DialogueFeed } from './DialogueFeed';
import { EditorialSkeleton } from './EditorialSkeleton';
import { LessonProgress } from './LessonProgress';
import {
  type EvidenceTarget,
  type EvidenceView,
  locateEvidence,
  teacherNumbers,
} from './lesson-evidence';
import { latestCaption, projectDialogueFeed, projectPersistentBoard } from './lesson-playback';
import { CanvasOverlayBar, PlaybackControls } from './PlaybackControls';
import { RecordSheet } from './RecordSheet';
import { useLessonPlayback } from './useLessonPlayback';
import { XRayDrawer } from './XRayDrawer';

type LessonProps = {
  path: string;
  title: string;
  summary: string;
  xrayOpen: boolean;
  closeXray: () => void;
};

export function LessonWhiteboard(props: LessonProps) {
  const { data: lesson, error: keypointError, retry } = useRead<LessonMetadata>(props.path);
  if (!lesson) {
    return (
      <div className="mx-auto max-w-4xl px-5 py-12">
        {keypointError ? (
          <div className="space-y-3 border-l-2 border-accent pl-4">
            <p role="alert" className="text-sm text-accent">
              {keypointError}
            </p>
            <Button variant="outline" size="sm" onClick={retry}>
              重新加载
            </Button>
          </div>
        ) : (
          <EditorialSkeleton label="正在准备本课要点与讲义…" rows={3} />
        )}
      </div>
    );
  }
  return <PlayingLesson {...props} keypoints={lesson.keypoints} />;
}

function PlayingLesson({
  path,
  title,
  summary,
  keypoints,
  xrayOpen,
  closeXray,
}: LessonProps & LessonMetadata) {
  const playback = useLessonPlayback(path);
  const { sessionId } = playback;
  const [selection, setSelection] = useState<{ sessionId: string; target: EvidenceTarget }>();
  const [focusedCardId, setFocusedCardId] = useState<string>();
  const [mobileBoardOpen, setMobileBoardOpen] = useState(true);

  useEffect(() => {
    if (!xrayOpen) setSelection(undefined);
  }, [xrayOpen]);

  // 键盘快捷键：Space 暂停/继续，→ 单拍前进（输入框内自动忽略）
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      if (event.code === 'Space' && playback.canToggle && !(active instanceof HTMLButtonElement)) {
        event.preventDefault();
        playback.togglePaused();
      } else if (event.code === 'ArrowRight' && playback.canStep) {
        event.preventDefault();
        playback.stepForward();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [playback]);

  const target = xrayOpen && selection?.sessionId === sessionId ? selection?.target : undefined;
  const { pages, droppedHighlights } = projectPersistentBoard(playback.played);
  const feedItems = projectDialogueFeed(playback.played, playback.records);
  const dialogue = xrayOpen ? projectPlayedDialogue(playback.played, playback.records) : undefined;
  function select(number: number, source: PlayedDialogue, preferredStep?: number) {
    if (!sessionId) return;
    const found = locateEvidence(source, number, playback.played, pages, preferredStep);
    if (found) {
      setMobileBoardOpen(true);
      setSelection({ sessionId, target: found });
    }
  }
  const evidence: EvidenceView | undefined = dialogue
    ? {
        numbersByStep: teacherNumbers(dialogue.turns),
        target,
        select: (number, preferredStep) => select(number, dialogue, preferredStep),
      }
    : undefined;
  const progress = projectKeypointProgress(playback.keypoints ?? keypoints, playback.played);
  const unverifiedCount = progress.keypoints.filter(({ status }) => status === 'unverified').length;
  const askAction = playback.played.find(
    ({ type, step_id }) => type === 'ask' && step_id === playback.askStep,
  );
  const ask = askAction?.type === 'ask' ? askAction : undefined;
  const lastAction = playback.played.at(-1);
  const caption = target?.caption ?? latestCaption(playback.played);
  const activeCaptionNumber = caption ? evidence?.numbersByStep.get(caption.step_id) : undefined;

  return (
    <div
      className={cn(
        'editorial-paper flex min-w-0 flex-col overflow-hidden lg:flex-row lg:gap-4 lg:p-3.5',
        xrayOpen
          ? 'h-[calc(100dvh-3.5rem-var(--lesson-xray-short-height))] lg:mr-[var(--lesson-xray-width)] lg:h-[calc(100dvh-3.5rem)]'
          : 'h-[calc(100dvh-3.5rem)]',
      )}
      data-session-id={sessionId}
      data-generation={playback.generation}
      data-played-step={lastAction?.step_id ?? 0}
      data-played-action={lastAction?.type ?? 'waiting'}
    >
      {/* 左侧主区域（约 74%）：留白持久大白板 + 悬浮胶囊顶栏 + 底部轻浮字幕/节拍 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* 悬浮胶囊顶栏 */}
        <header className="shrink-0 px-2.5 pt-2 pb-1.5 lg:px-4 lg:pt-1 lg:pb-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-2xl border border-border/85 bg-surface/95 px-3.5 py-1.5 backdrop-blur-xs sm:rounded-full">
              <h1
                id="lesson-title"
                className="font-serif text-sm font-semibold tracking-tight text-ink sm:text-[15px] [overflow-wrap:anywhere]"
                title={summary}
              >
                {title}
              </h1>
              <span className="hidden h-3.5 w-px bg-border sm:inline-block" aria-hidden="true" />
              <LessonProgress keypoints={progress.keypoints} currentIndex={progress.currentIndex} />
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-full border border-border/85 bg-surface/95 px-1.5 py-1 backdrop-blur-xs">
              <RecordSheet
                key={sessionId}
                records={playback.records}
                numbers={dialogue?.recordTurnNumbers}
                evidence={evidence}
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={!playback.canRestart}
                onClick={() => void playback.restart()}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                重新开始本课
              </Button>
              <button
                type="button"
                onClick={() => setMobileBoardOpen((open) => !open)}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2 text-xs text-ink-secondary hover:bg-surface-recessed lg:hidden"
              >
                {mobileBoardOpen ? (
                  <>
                    收起白板 <ChevronUp className="size-3" aria-hidden="true" />
                  </>
                ) : (
                  <>
                    展开白板 <ChevronDown className="size-3" aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </div>
        </header>

        {/* 无边框大留白画布 */}
        <div
          className={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pt-2 pb-4 sm:px-6 lg:px-10 lg:pt-4 lg:[scrollbar-gutter:stable]',
            mobileBoardOpen
              ? 'min-h-[8rem] max-h-[38dvh] lg:min-h-0 lg:max-h-none'
              : 'hidden lg:block',
          )}
          data-lesson-stage
        >
          {sessionId ? (
            <BoardStage
              key={sessionId}
              pages={pages}
              droppedHighlights={droppedHighlights}
              focusedCardId={focusedCardId}
              evidence={evidence}
            />
          ) : !playback.end ? (
            <EditorialSkeleton label="正在恢复本课白板…" rows={3} />
          ) : null}
        </div>

        {/* 白板左下角轻控制 + 底部轻浮字幕 */}
        <CanvasOverlayBar
          playback={playback}
          caption={caption?.text ?? '老师正在整理白板…'}
          ask={ask}
          captionEvidence={
            evidence && {
              number: activeCaptionNumber,
              selected: Boolean(target?.caption),
              contextual: target?.number !== activeCaptionNumber,
              select: (number) => evidence.select(number, caption?.step_id),
              clear: () => setSelection(undefined),
            }
          }
        />
      </div>

      {/* 右侧对话栏（约 26%）：纯平棉纸边框，无阴影，对话历史 + 底部常驻输入框 */}
      <aside
        aria-label="对话流"
        className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-border bg-surface shadow-none lg:w-[380px] lg:flex-none lg:shrink-0 lg:rounded-2xl lg:border lg:border-border xl:w-[408px]"
      >
        <div className="hidden shrink-0 items-center justify-between border-b border-border-faint/90 bg-surface px-4 py-3 lg:flex">
          <div className="flex items-center gap-2 text-[13.5px] font-medium tracking-tight text-ink">
            <MessageSquareText className="size-3.5 text-accent/85" aria-hidden="true" />
            <span className="font-serif">对话历史</span>
          </div>
          <span className="rounded-full border border-border-faint bg-canvas px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-muted">
            {feedItems.length}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-3.5 sm:px-4 [scrollbar-gutter:stable]">
          <DialogueFeed
            items={feedItems}
            evidence={evidence}
            onFocusCard={(cardId) => {
              setMobileBoardOpen(true);
              setFocusedCardId(cardId);
            }}
          />
        </div>

        <PlaybackControls key={`playback-${sessionId}`} playback={playback} ask={ask} />
      </aside>

      {dialogue && (
        <XRayDrawer
          key={`xray-${sessionId}`}
          playback={playback}
          dialogue={dialogue}
          onEvidence={select}
          onClose={closeXray}
        />
      )}
      <span className="sr-only" aria-live="polite">
        {progress.keypoints.filter(({ status }) => status === 'completed').length}/
        {progress.keypoints.length} 个要点已过关
        {unverifiedCount > 0 && `，${unverifiedCount} 个未验证`}
      </span>
    </div>
  );
}
