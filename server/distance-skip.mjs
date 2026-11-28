// "Next video at every full 0.5 km": watches the distance of the live values and skips to
// the next video each time it crosses a multiple of the step. Off until Jan turns it on.

const EPSILON = 1e-9; // keeps 1.5 / 0.5 from landing just below 3
const RESET_KM = 0.05; // a drop bigger than this is a new workout, not jitter

// The first multiple of step above distance, and not below from.
export function nextBoundary(distance, step, from = 0) {
  const next = (Math.floor(distance / step + EPSILON) + 1) * step;
  const first = Math.ceil(from / step - EPSILON) * step;
  return Number(Math.max(next, first).toFixed(6));
}

// skip() sends the next-video command and resolves with the relay's answer {ok, error?}.
export function createDistanceSkip(skip) {
  let state = { on: false };
  let lastDistance = null;

  const status = () => ({ ...state });

  return {
    // action: on (step and from in km), off or status. distance: the current distance.
    set({ action = 'status', step = 0.5, from = 0 } = {}, distance) {
      if (action === 'on') {
        if (!(step >= 0.01)) throw new Error('step must be at least 0.01 km');
        if (!(from >= 0)) throw new Error('from must be 0 km or more');
        // Without a distance yet (bridge not connected), the first value sets the boundary.
        const nextAt = Number.isFinite(distance) ? nextBoundary(distance, step, from) : null;
        state = { on: true, step, from, nextAt, skips: 0 };
      } else if (action === 'off') {
        state = { on: false };
      } else if (action !== 'status') {
        throw new Error(`unknown action "${action}"`);
      }
      return status();
    },
    // Called with every new live value.
    async update(distance) {
      if (!Number.isFinite(distance)) return;
      const dropped = lastDistance != null && distance < lastDistance - RESET_KM;
      lastDistance = distance;
      if (!state.on) return;
      if (dropped || state.nextAt == null) state.nextAt = nextBoundary(distance, state.step, state.from);
      if (distance < state.nextAt) return;
      // Set the next boundary before waiting, so a slow answer can't skip twice.
      const skipping = state; // set() may replace the state while the answer is on its way
      skipping.nextAt = nextBoundary(distance, skipping.step, skipping.from);
      skipping.skips += 1;
      const answer = await skip();
      skipping.error = answer?.ok ? undefined : answer?.error ?? 'next failed';
    },
    status,
  };
}
