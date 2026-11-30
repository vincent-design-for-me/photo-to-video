"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftRightIcon } from "@hugeicons-pro/core-stroke-rounded";
import { Icon } from "@/app/components/Icon";

export type BeforeAfterSliderProps = {
  beforeSrc: string;
  afterSrc: string;
  beforeAlt: string;
  afterAlt: string;
  /** Optional aspect ratio formatted like "16:9" or "3:4". */
  ratio?: string;
  className?: string;
  lazy?: boolean;
  iconSize?: number;
  /** Prevent a drag gesture from firing a parent container's click handler. */
  suppressClickAfterDrag?: boolean;
};

export function BeforeAfterSlider({
  beforeSrc,
  afterSrc,
  beforeAlt,
  afterAlt,
  ratio,
  className = "",
  lazy = false,
  iconSize = 18,
  suppressClickAfterDrag = false,
}: BeforeAfterSliderProps) {
  const [pos, setPos] = useState(50);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const move = useCallback((clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    setPos(Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100)));
  }, []);

  const stopClickAfterDrag = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!suppressClickAfterDrag) return;
      const start = dragStartRef.current;
      dragStartRef.current = null;
      if (!start) return;
      const moved = Math.abs(e.clientX - start.x) > 4 || Math.abs(e.clientY - start.y) > 4;
      if (moved) {
        e.stopPropagation();
      }
    },
    [suppressClickAfterDrag]
  );

  const onDragStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dragCleanupRef.current?.();
      if (suppressClickAfterDrag) {
        dragStartRef.current = { x: e.clientX, y: e.clientY };
      }
      const onMove = (ev: MouseEvent) => move(ev.clientX);
      const cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", cleanup);
        if (dragCleanupRef.current === cleanup) {
          dragCleanupRef.current = null;
        }
      };
      dragCleanupRef.current = cleanup;
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", cleanup);
    },
    [move, suppressClickAfterDrag]
  );

  const loading = lazy ? "lazy" : undefined;

  return (
    <div
      ref={containerRef}
      className={`ba-slider${className ? ` ${className}` : ""}`}
      style={ratio ? { aspectRatio: ratio.replace(":", " / ") } : undefined}
      onMouseDown={(e) => {
        onDragStart(e);
        move(e.clientX);
      }}
      onClick={suppressClickAfterDrag ? stopClickAfterDrag : undefined}
      onTouchStart={(e) => {
        const touch = e.touches[0];
        if (!touch) return;
        if (suppressClickAfterDrag) {
          dragStartRef.current = { x: touch.clientX, y: touch.clientY };
        }
        move(touch.clientX);
      }}
      onTouchMove={(e) => {
        const touch = e.touches[0];
        if (touch) move(touch.clientX);
      }}
    >
      <img className="ba-slider-img" src={afterSrc} alt={afterAlt} loading={loading} />
      <img
        className="ba-slider-img"
        src={beforeSrc}
        alt={beforeAlt}
        loading={loading}
        style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}
      />
      <div
        className="ba-divider"
        style={{ left: `${pos}%` }}
        onMouseDown={(e) => {
          e.stopPropagation();
          onDragStart(e);
        }}
      >
        <div className="ba-handle">
          <Icon icon={ArrowLeftRightIcon} size={iconSize} strokeWidth={2} />
        </div>
      </div>
      <span className="ba-chip ba-chip-left">Before</span>
      <span className="ba-chip ba-chip-right">After</span>
    </div>
  );
}
