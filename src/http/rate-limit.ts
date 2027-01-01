import { AppError } from '../domain/errors.js'

/** A small fixed-window limit, kept in this process. */
export class RateLimit {
  private readonly seen = new Map<string, { count: number; resets: number }>()

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  take(key: string, now = Date.now()): void {
    if (this.seen.size > 10_000) for (const [k, v] of this.seen) if (v.resets <= now) this.seen.delete(k)
    const entry = this.seen.get(key)
    if (!entry || entry.resets <= now) {
      this.seen.set(key, { count: 1, resets: now + this.windowMs })
      return
    }
    if (++entry.count > this.max) throw new AppError(429, 'slow_down', 'Too many tries in a short time. Wait a few minutes, then try again.')
  }
}
