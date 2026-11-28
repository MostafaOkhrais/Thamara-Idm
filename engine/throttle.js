'use strict';
/** Token-bucket limiter. rate in bytes/sec (0 = unlimited). Can be shared between downloads. */
class Limiter {
  constructor(rate = 0) {
    this.setRate(rate);
    this.tokens = this.capacity;
    this.last = Date.now();
    this.queue = Promise.resolve();
  }
  setRate(rate) {
    this.rate = Math.max(0, Number(rate) || 0);
    this.capacity = this.rate ? Math.max(this.rate / 4, 16 * 1024) : 0;
    if (this.tokens > this.capacity) this.tokens = this.capacity;
  }
  /** Resolve once `n` bytes may be consumed. Calls are serialised so the limit is global. */
  take(n) {
    if (!this.rate) return Promise.resolve();
    const run = async () => {
      let need = n;
      // Allow chunks larger than the bucket by consuming in bucket-sized parts.
      while (need > 0 && this.rate) {
        const now = Date.now();
        this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.rate);
        this.last = now;
        const part = Math.min(need, this.capacity);
        if (this.tokens >= part) {
          this.tokens -= part;
          need -= part;
        } else {
          const wait = Math.ceil(((part - this.tokens) / this.rate) * 1000);
          await new Promise((r) => setTimeout(r, Math.max(1, wait)));
        }
      }
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
}
module.exports = { Limiter };
