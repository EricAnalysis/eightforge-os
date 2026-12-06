'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

type ResizableSplitPaneProps = {
  left: ReactNode;
  right: ReactNode;
  initialLeftPercent?: number;
  minLeftPercent?: number;
  maxLeftPercent?: number;
  storageKey?: string;
  className?: string;
  leftClassName?: string;
  rightClassName?: string;
};

/**
 * Accessible drag-resizable split pane for Analytical workbenches.
 * Stacks vertically on small viewports (<1024px) and supports double-click to reset.
 */
export function ResizableSplitPane({
  left,
  right,
  initialLeftPercent = 48,
  minLeftPercent = 28,
  maxLeftPercent = 72,
  storageKey,
  className = '',
  leftClassName = '',
  rightClassName = '',
}: ResizableSplitPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [leftPercent, setLeftPercent] = useState(initialLeftPercent);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!storageKey) return;
    try {
      const saved = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(saved) && saved >= minLeftPercent && saved <= maxLeftPercent) {
        setLeftPercent(saved);
      }
    } catch {
      // Ignore storage access errors.
    }
  }, [storageKey, minLeftPercent, maxLeftPercent]);

  const startDragging = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragging(true);

      const handleMove = (moveEvent: MouseEvent) => {
        const container = containerRef.current;
        if (!container) return;
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0) return;
        const pct = ((moveEvent.clientX - rect.left) / rect.width) * 100;
        const clamped = Math.max(minLeftPercent, Math.min(maxLeftPercent, pct));
        setLeftPercent(clamped);
        if (storageKey) {
          try {
            localStorage.setItem(storageKey, clamped.toFixed(1));
          } catch {
            // Ignore.
          }
        }
      };

      const handleUp = () => {
        setDragging(false);
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
      };

      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    },
    [minLeftPercent, maxLeftPercent, storageKey],
  );

  const resetSplit = useCallback(() => {
    setLeftPercent(initialLeftPercent);
    if (storageKey) {
      try {
        localStorage.removeItem(storageKey);
      } catch {
        // Ignore.
      }
    }
  }, [initialLeftPercent, storageKey]);

  return (
    <div
      ref={containerRef}
      className={`flex flex-col gap-4 lg:flex-row lg:gap-0 ${className}`}
    >
      <div
        className={`min-w-0 lg:shrink-0 ${leftClassName}`}
        style={{ flexBasis: `${leftPercent}%` }}
      >
        {left}
      </div>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize workspace panes (double-click to reset)"
        title="Drag to resize · Double-click to reset"
        tabIndex={0}
        onMouseDown={startDragging}
        onDoubleClick={resetSplit}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') {
            event.preventDefault();
            setLeftPercent((prev) => Math.max(minLeftPercent, prev - 3));
          } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            setLeftPercent((prev) => Math.min(maxLeftPercent, prev + 3));
          } else if (event.key === 'Home') {
            event.preventDefault();
            resetSplit();
          }
        }}
        className="group relative hidden w-3 shrink-0 cursor-col-resize items-center justify-center lg:flex"
      >
        <span
          className={`h-full w-[1px] transition-all ${
            dragging
              ? 'w-[3px] bg-[var(--ef-purple-primary)]'
              : 'bg-[var(--ef-border-subtle-a80)] group-hover:w-[3px] group-hover:bg-[var(--ef-purple-primary)]'
          }`}
        />
      </div>

      <div className={`min-w-0 flex-1 ${rightClassName}`}>{right}</div>
    </div>
  );
}
