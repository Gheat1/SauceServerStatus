// The decision logic, kept free of Discord and of the network so it can be
// tested: it is handed two probe functions and a clock.
//
// Rules:
//  - A failed check only counts if our own connection is proven to work at
//    that moment. Otherwise the check is "blind" and changes nothing.
//  - Down needs `failThreshold` counted failures in a row; up needs
//    `okThreshold` successes in a row. One blip never flips the status.
//  - `announced` is the last status the channels were told. A message is owed
//    only while `status !== announced`, so a restart with nothing changed says
//    nothing, and an outage nobody was told about ends silently.

function freshState(now) {
  return { status: 'up', announced: 'up', since: now, downSince: null, lastCheck: null, lastMs: null };
}

class Monitor {
  constructor({ probeTarget, probeControl, now = Date.now, state, failThreshold = 3, okThreshold = 2 }) {
    this.probeTarget = probeTarget;
    this.probeControl = probeControl;
    this.now = now;
    this.failThreshold = failThreshold;
    this.okThreshold = okThreshold;
    this.state = { ...freshState(now()), ...(state || {}) };
    this.fails = 0;
    this.oks = 0;
    this.firstFailAt = null;
  }

  // True while a change of status is being confirmed: check again soon.
  get unsettled() {
    return this.fails > 0 || (this.state.status === 'down' && this.oks > 0);
  }

  // Runs one check. Returns 'ok', 'fail' or 'blind'.
  async tick() {
    const s = this.state;
    const r = await this.probeTarget();
    const now = this.now();

    if (r.ok) {
      this.fails = 0;
      this.firstFailAt = null;
      this.oks += 1;
      s.lastCheck = now;
      s.lastMs = r.ms;
      if (s.status === 'down' && this.oks >= this.okThreshold) {
        s.status = 'up';
        s.since = now;
      }
      return 'ok';
    }

    this.oks = 0;
    if (!(await this.probeControl())) {
      // We cannot see the internet, so we know nothing about Shredsauce.
      this.fails = 0;
      this.firstFailAt = null;
      return 'blind';
    }

    this.fails += 1;
    this.firstFailAt ??= now;
    s.lastCheck = now;
    s.lastMs = null;
    if (s.status === 'up' && this.fails >= this.failThreshold) {
      s.status = 'down';
      s.since = this.firstFailAt;
      s.downSince = this.firstFailAt;
    }
    return 'fail';
  }

  // The message owed to the channels, or null.
  pending() {
    const s = this.state;
    if (s.status === s.announced) return null;
    return s.status === 'down'
      ? { status: 'down', since: s.since }
      : { status: 'up', since: s.since, outageMs: s.downSince ? s.since - s.downSince : null };
  }

  markAnnounced() {
    this.state.announced = this.state.status;
  }
}

module.exports = { Monitor, freshState };
