import type { KeyboardEvent } from "react";

/**
 * Tab on an empty field takes the value suggested in its placeholder (grey),
 * then moves on as usual. `set` for controlled inputs; uncontrolled ones get
 * the value written directly.
 */
export function tabFill(suggestion: string | null | undefined, set?: (value: string) => void) {
  return (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Tab" || e.shiftKey || !suggestion || e.currentTarget.value !== "") return;
    if (set) set(suggestion);
    else e.currentTarget.value = suggestion;
  };
}
