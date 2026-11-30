import type { Action } from '@eduharness-studio/engine';
import { Pause, Play, Send, SkipForward, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { cn } from '@/lib/utils';
import { EvidenceLink } from './EvidenceLink';
import { LessonAskCard } from './LessonAskCard';
import type { useLessonPlayback } from './useLessonPlayback';

export function CanvasOverlayBar({
  playback,
  caption,
  ask,
  captionEvidence,
}: {
  playback: ReturnType<typeof useLessonPlayback>;
  caption: string;
  ask?: Extract<Action, { type: 'ask' }>;
  captionEvidence?: {
    number?: number;
    selected: boolean;
    contextual: boolean;
    select: (number: number) => void;
    clear: () => void;
  };
}) {
  const lastRecord = playback.records.at(-1);
  const showPauseNote = playback.paused && !playback.end && !playback.busy && !playback.error;
  const replyWaiting =
    showPauseNote &&
    lastRecord?.kind === 'interrupt' &&
    lastRecord.last_played_step_id === (playback.played.at(-1)?.step_id ?? 0);
  const status =
    playback.end === 'done'
      ? '本课演播完成'
      : playback.end === 'closed'
        ? '演播已结束'
        : playback.busy
          ? '正在处理…'
          : playback.starting
            ? '正在连接课堂'
            : ask
              ? '等待作答'
              : playback.paused
                ? '已暂停'
                : '正在讲解';

  if (ask) {
    return (
      <div className="pointer-events-none hidden items-center justify-between gap-3 px-6 pb-3 lg:flex">
        <span className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-border/85 bg-surface/95 px-3 py-1 text-[11.5px] text-muted backdrop-blur-xs">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-accent/80" />
          {status}
        </span>
      </div>
    );
  }

  return (
    <div className="shrink-0 px-3 pt-1 pb-2 lg:px-5 lg:pb-3">
      <div className="flex flex-col gap-1.5 lg:flex-row lg:items-center lg:justify-between">
        {/* 左下角轻胶囊：暂停 / 单拍 / 状态 */}
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <div className="inline-flex items-center gap-1 rounded-full border border-border/90 bg-surface/95 p-1 backdrop-blur-xs">
            <button
              type="button"
              aria-label={playback.paused ? '继续' : '暂停'}
              onClick={playback.togglePaused}
              disabled={!playback.canToggle}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full bg-ink px-3 text-xs font-medium text-surface transition-colors hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              {playback.paused ? (
                <Play aria-hidden="true" className="size-3" />
              ) : (
                <Pause aria-hidden="true" className="size-3" />
              )}
              {playback.paused ? '继续' : '暂停'}
            </button>
            <button
              type="button"
              aria-label="单拍前进 Step"
              aria-describedby={showPauseNote && !replyWaiting ? 'playback-pause-note' : undefined}
              onClick={playback.stepForward}
              disabled={!playback.canStep}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-recessed hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              <SkipForward aria-hidden="true" className="size-3" />
              单拍 Step
            </button>
            <span className="pr-2 pl-1 text-[11.5px] text-muted">{status}</span>
          </div>
          <p
            id="playback-pause-note"
            role="status"
            className={cn(
              'text-[11.5px]',
              replyWaiting ? 'text-olive' : 'text-muted',
              !showPauseNote && 'sr-only',
            )}
          >
            {showPauseNote &&
              (replyWaiting ? '已收到插话，继续后播放回应。' : '一拍可能只更新字幕、标记或板书。')}
          </p>
        </div>

        {/* 白板底部轻浮实时字幕 */}
        <div
          data-caption-evidence={captionEvidence?.selected || undefined}
          className="min-w-0 max-w-xl rounded-lg px-2 py-0.5 transition-colors data-[caption-evidence=true]:bg-accent-soft/80 data-[caption-evidence=true]:px-3 data-[caption-evidence=true]:py-1.5 lg:text-right"
          aria-live="polite"
        >
          {(captionEvidence?.selected || captionEvidence?.number !== undefined) && (
            <div className="mb-0.5 flex flex-wrap items-center gap-1.5 lg:justify-end">
              <p className="text-[11px] font-medium text-accent">
                {captionEvidence.selected
                  ? captionEvidence.contextual
                    ? '关联字幕'
                    : '证据字幕'
                  : '课堂字幕'}
              </p>
              {captionEvidence.number !== undefined && (
                <EvidenceLink
                  number={captionEvidence.number}
                  onClick={() => {
                    if (captionEvidence.number !== undefined) {
                      captionEvidence.select(captionEvidence.number);
                    }
                  }}
                />
              )}
              {captionEvidence.selected && (
                <button
                  type="button"
                  aria-label="返回实时字幕"
                  title="返回实时字幕"
                  onClick={captionEvidence.clear}
                  className="grid size-5 cursor-pointer place-items-center rounded-md text-accent hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-ink"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              )}
            </div>
          )}
          <p
            data-subtitle="true"
            className="line-clamp-2 text-[13px] leading-relaxed text-ink-secondary"
          >
            {caption}
          </p>
        </div>
      </div>
    </div>
  );
}

export function PlaybackControls({
  playback,
  ask,
}: {
  playback: ReturnType<typeof useLessonPlayback>;
  ask?: Extract<Action, { type: 'ask' }>;
}) {
  const [interruption, setInterruption] = useState('');

  async function interrupt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (await playback.interrupt(interruption)) {
      setInterruption((draft) => (draft === interruption ? '' : draft));
    }
  }

  return (
    <section
      aria-label="课堂播放控制"
      className="shrink-0 border-t border-border-faint bg-surface px-3 py-2.5 shadow-none sm:px-4 sm:py-3"
    >
      {playback.error && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft/75 px-3 py-1.5 text-xs text-accent">
          <p role="alert">{playback.error}</p>
          {playback.retrySave && (
            <button
              type="button"
              onClick={playback.retrySave}
              className="cursor-pointer rounded-md border border-accent/35 px-2 py-0.5 font-medium hover:bg-accent-soft"
            >
              重试保存
            </button>
          )}
        </div>
      )}

      {ask ? (
        <LessonAskCard
          key={ask.step_id}
          ask={ask}
          text={playback.answerText}
          canAnswer={playback.canAnswer}
          busy={playback.busy}
          setText={playback.setAnswerText}
          submit={playback.submitAnswer}
        />
      ) : (
        <form
          onSubmit={interrupt}
          className="flex w-full min-w-0 items-center gap-1.5 rounded-xl border border-border-strong/70 bg-canvas/75 px-2.5 py-1 shadow-none transition-colors focus-within:border-accent/65 focus-within:bg-surface"
        >
          <input
            aria-label="打断插话"
            placeholder="输入问题，随时插话…"
            maxLength={1000}
            value={interruption}
            onChange={(event) => setInterruption(event.target.value)}
            disabled={!playback.canInterrupt}
            className="h-9 min-w-0 flex-1 bg-transparent py-0.5 text-base text-ink outline-none placeholder:text-ink-faint disabled:opacity-50 sm:h-7 sm:text-xs"
          />
          <button
            type="submit"
            disabled={!playback.canInterrupt || !interruption.trim()}
            className="inline-flex h-9 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-lg px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-recessed hover:text-accent disabled:cursor-not-allowed disabled:opacity-35 sm:h-7 sm:min-w-0"
          >
            <Send aria-hidden="true" className="hidden size-3 sm:block" />
            插话
          </button>
        </form>
      )}
    </section>
  );
}
