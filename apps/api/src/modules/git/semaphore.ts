import { GitBusyError } from './git.errors.js';

/**
 * Counting semaphore with a bounded queue (GIT_ENGINE §4.2 rule 9): at most
 * `max` holders, at most `maxQueue` waiters; beyond that acquire() fails
 * fast instead of piling up requests.
 */
export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    readonly max: number,
    readonly maxQueue: number,
  ) {}

  get inUse(): number {
    return this.active;
  }

  get queued(): number {
    return this.waiters.length;
  }

  async acquire(): Promise<() => void> {
    if (this.active < this.max) {
      this.active++;
      return this.releaser();
    }
    if (this.waiters.length >= this.maxQueue) throw new GitBusyError('git process queue is full');
    // The releasing holder hands its slot over, so `active` stays the same.
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    return this.releaser();
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next();
      else this.active--;
    };
  }
}
