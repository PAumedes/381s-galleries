/** Small ring in the current colour; still under prefers-reduced-motion. Decorative. */
export function Spinner() {
  return (
    <span
      data-spinner
      aria-hidden="true"
      className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
    />
  );
}
