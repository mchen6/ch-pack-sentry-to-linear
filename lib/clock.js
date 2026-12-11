'use strict';
// The scenario's one clock, so tests can move it (the cutoff).
// untilOn(now, t) -> {reached, cancel}: `reached` resolves once the clock `now` reads is at t; cancel() drops the wait
function untilOn(now, t) {
  let id;
  const reached = new Promise((resolve) => { id = setTimeout(resolve, Math.max(0, t - now())); });
  return {reached, cancel: () => clearTimeout(id)};
}
const clock = {now: () => Date.now(), until: (t) => untilOn(clock.now, t), untilOn};
module.exports = clock;
