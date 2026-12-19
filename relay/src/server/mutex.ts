/**
 * Runs async functions one at a time per key. Different keys run in parallel.
 *
 * The relay is one process with one SQLite file, so this is all the coordination it needs: two
 * requests for the same idempotency key, prepared transfer or account address queue up, and the
 * second one sees what the first stored. The relay's source account uses one fixed key, because
 * transactions from one account must go out one after another (sequence numbers).
 */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(fn, fn); // a failed predecessor must not block the next caller
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
