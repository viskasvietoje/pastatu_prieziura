"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Keeps the building header at the top while the page scrolls, so it is
 * always clear which building one is in; once scrolled it shrinks to one line.
 */
export function StickyHeader({ children }: { children: React.ReactNode }) {
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <>
      <div ref={sentinel} className="sticky-sentinel" aria-hidden />
      <div className={`sticky-header ${stuck ? "stuck" : ""}`}>{children}</div>
    </>
  );
}
