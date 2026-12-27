import { useCallback, useRef, useState } from "preact/hooks";

export function Tooltip(
  { text, children }: {
    text: preact.ComponentChildren;
    children: preact.ComponentChildren;
  },
) {
  const [visible, setVisible] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean }>(
    { left: 0, top: 0, below: true },
  );
  const triggerRef = useRef<HTMLSpanElement>(null);

  const show = useCallback(() => {
    const el = triggerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      const width = 320; // max-w-xs
      let left = rect.left;
      if (left + width > innerWidth - 12) {
        left = Math.max(12, innerWidth - width - 12);
      }
      const below = rect.top < 140;
      const top = below ? rect.bottom + 6 : rect.top - 6;
      setPos({ left, top, below });
    }
    setVisible(true);
  }, []);

  return (
    <span
      ref={triggerRef}
      class="inline-flex"
      onMouseEnter={show}
      onMouseLeave={() => setVisible(false)}
      onFocus={show}
      onBlur={() => setVisible(false)}
    >
      {children}
      {visible && (
        <span
          role="tooltip"
          class={`fixed bg-gray-950 border border-gray-600 text-gray-200 text-xs shadow-xl rounded-md px-3 py-2 max-w-xs z-[100] pointer-events-none whitespace-pre-line ${
            pos.below ? "" : "-translate-y-full"
          }`}
          style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
        >
          {text}
        </span>
      )}
    </span>
  );
}

export function FieldLabel({
  label,
  hint,
  defaultHint,
  htmlFor,
  asSpan = false,
}: {
  label: string;
  hint: string;
  defaultHint?: string;
  htmlFor?: string;
  asSpan?: boolean;
}) {
  const full = defaultHint ? `${hint}\n\nDefault: ${defaultHint}` : hint;
  const content = (
    <>
      {label}
      <span
        class="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-gray-700 text-gray-300 text-[9px] cursor-help"
        tabIndex={0}
        title={full}
      >
        ?
      </span>
    </>
  );
  return (
    <Tooltip text={full}>
      {asSpan
        ? (
          <span
            class="text-xs text-gray-400 flex items-center gap-1 cursor-help"
            title={full}
          >
            {content}
          </span>
        )
        : (
          <label
            class="text-xs text-gray-400 flex items-center gap-1 cursor-help"
            for={htmlFor}
            title={full}
          >
            {content}
          </label>
        )}
    </Tooltip>
  );
}
