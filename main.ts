// Pump.fun 6H paper sprint entry: young broad-demand sniper.
// hello -> batches of events/orders -> done, via the vendored replay shim.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);
await runBot({
  onHello(state) { console.error(`hello slot capital=${state.cash}`); },
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
