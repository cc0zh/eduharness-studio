import { render } from 'katex';
import { useLayoutEffect, useRef } from 'react';
import 'katex/dist/katex.min.css';

export function BoardFormula({ formula }: { formula: string }) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    try {
      render(formula, element, { displayMode: true, trust: false, maxSize: 20, strict: 'error' });
    } catch {
      element.textContent = '此公式暂不可显示。';
    }
  }, [formula]);

  return (
    <div
      ref={container}
      className="mt-3.5 overflow-x-auto rounded-xl border border-border-faint bg-surface/80 px-3 py-2.5 text-center text-sm text-ink"
    />
  );
}
