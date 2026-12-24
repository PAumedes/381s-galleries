import { useEffect, useRef } from "react";

/**
 * An uncontrolled field that takes `value` whenever it changes (a new
 * `defaultValue` is ignored once mounted), keeping the element and so the
 * focus. Typing is left alone while `value` stays the same, including what was
 * typed into the server page before hydration (nothing is written on mount).
 */
export function useSyncedValue<
  E extends HTMLInputElement | HTMLSelectElement = HTMLInputElement,
>(value: string) {
  const ref = useRef<E>(null);
  const synced = useRef(value);
  useEffect(() => {
    if (synced.current === value) return;
    synced.current = value;
    if (ref.current) ref.current.value = value;
  }, [value]);
  return ref;
}
