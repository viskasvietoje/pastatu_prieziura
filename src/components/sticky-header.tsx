"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The building header stays where it is; once it has scrolled away a compact
 * strip with the building's name slides in at the top. The strip takes no
 * room in the page, so showing it never moves the content (no scroll jitter).
 */
export function StickyHeader({ children, compact }: { children: React.ReactNode; compact: React.ReactNode }) {
  const sentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < 0));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <>
      <div className="sticky-dock" aria-hidden={!stuck}>
        <div className={`sticky-compact ${stuck ? "show" : ""}`}>{compact}</div>
      </div>
      {children}
      <div ref={sentinel} className="sticky-sentinel" aria-hidden />
    </>
  );
}
