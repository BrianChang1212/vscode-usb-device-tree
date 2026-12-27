class AutoRefreshScheduler {
  constructor(refresh, { setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
    this.refresh = refresh;
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;
    this.intervalMs = undefined;
    this.timer = undefined;
    this.running = false;
    this.refreshing = false;
  }

  start(intervalMs) {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError('Auto-refresh interval must be a positive number.');
    }
    if (this.running && this.intervalMs === intervalMs) return;

    this.stop();
    this.intervalMs = intervalMs;
    this.running = true;
    this.scheduleNext();
  }

  stop() {
    this.running = false;
    if (this.timer !== undefined) {
      this.clearTimeoutImpl(this.timer);
      this.timer = undefined;
    }
  }

  scheduleNext() {
    if (this.refreshing) return;
    const timer = this.setTimeoutImpl(async () => {
      if (!this.running || this.timer !== timer) return;
      this.timer = undefined;
      this.refreshing = true;

      try {
        await this.refresh();
      } catch {
        // The refresh command owns user-facing and stale-data error handling.
      } finally {
        this.refreshing = false;
        if (this.running) this.scheduleNext();
      }
    }, this.intervalMs);
    this.timer = timer;
  }
}

module.exports = { AutoRefreshScheduler };
