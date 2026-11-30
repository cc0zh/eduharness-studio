import type { Action } from '@eduharness-studio/engine';
import { Send } from 'lucide-react';
import { useEffect, useRef } from 'react';

export function LessonAskCard({
  ask,
  text,
  canAnswer,
  busy,
  setText,
  submit,
}: {
  ask: Extract<Action, { type: 'ask' }>;
  text: string;
  canAnswer: boolean;
  busy: boolean;
  setText: (text: string) => void;
  submit: (optionId?: string) => Promise<void>;
}) {
  const options = ask.mode === 'choice' && ask.stage !== 'you_do' ? ask.options : undefined;
  const description = ask.hint ? 'ask-prompt ask-hint' : 'ask-prompt';
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastFocused = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!canAnswer || (lastFocused.current && document.activeElement !== document.body)) return;
    (lastFocused.current ?? textareaRef.current)?.focus();
  }, [canAnswer]);

  return (
    <section
      data-ask-card="true"
      aria-labelledby="ask-prompt"
      className="animate-paper-reveal space-y-2.5 shadow-none"
      onFocus={(event) => {
        lastFocused.current = event.target;
      }}
    >
      <div className="space-y-1 [overflow-wrap:anywhere]">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium tracking-wide text-accent">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
            轮到你回答
          </span>
          {busy ? (
            <span role="status" className="text-muted">
              正在处理…
            </span>
          ) : (
            <span className="hidden font-mono text-[10px] text-ink-faint sm:inline">
              Enter 发送
            </span>
          )}
        </div>
        <p
          id="ask-prompt"
          className="line-clamp-2 font-serif text-[13.5px] font-medium leading-snug text-ink"
        >
          {ask.prompt}
        </p>
        {ask.hint && (
          <p id="ask-hint" className="text-[11.5px] leading-snug text-muted">
            提示：{ask.hint}
          </p>
        )}
      </div>

      {options && options.length > 0 && (
        <fieldset
          disabled={!canAnswer}
          aria-describedby={description}
          data-choice-capsules="true"
          className="min-w-0"
        >
          <legend className="sr-only">点选一个回答即可提交</legend>
          <div className="flex flex-wrap gap-1.5">
            {options.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => void submit(id)}
                className="min-h-8 max-w-full cursor-pointer rounded-full border border-border-strong/75 bg-canvas px-3.5 py-1 text-left text-[12px] font-medium leading-snug text-ink shadow-none transition-colors [overflow-wrap:anywhere] hover:border-accent/65 hover:bg-accent-soft/50 hover:text-accent focus-visible:outline-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-45"
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <form
        className="flex items-end gap-1.5 rounded-xl border border-border-strong/75 bg-canvas/75 p-1.5 shadow-none transition-colors focus-within:border-accent/70 focus-within:bg-surface"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label htmlFor="class-answer" className="sr-only">
          写下你的回答
        </label>
        <textarea
          ref={textareaRef}
          id="class-answer"
          aria-describedby={description}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              if (canAnswer && text.trim()) {
                event.preventDefault();
                void submit();
              }
            }
          }}
          disabled={!canAnswer}
          rows={1}
          maxLength={1000}
          placeholder={options ? '点选快捷思路，或用自己的话回答…' : '输入你的想法…'}
          className="min-h-9 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-1.5 text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-faint"
        />
        <button
          type="submit"
          disabled={!canAnswer || !text.trim()}
          className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-ink px-3.5 text-xs font-medium text-surface shadow-none transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-35"
        >
          <Send aria-hidden="true" className="size-3.5" />
          提交回答
        </button>
      </form>
    </section>
  );
}
