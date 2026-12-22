/**
 * The one place the server asks "what time is it?". Tests replace it to move time forward,
 * which is how the 20-minute lock and the session expiry are verified without waiting.
 */
let source: () => Date = () => new Date();

export const now = (): Date => source();

export function setClockForTests(fn: (() => Date) | null) {
  source = fn ?? (() => new Date());
}
