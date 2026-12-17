// The page an agent's program runs in and the shell (cap `browser-runs`): its
// preload (src/preload/runner.ts) and runner.ts take what they say to each
// other from here, and nothing else in the preload's bundle.

/** One call of the program's, as JSON; answered with JSON (`plan.ts`). */
export const RUN_CALL = "mafold-run:call";
/** One line of the program's console. */
export const RUN_LOG = "mafold-run:log";

/** The most one call may be, and one line of the console. */
export const MAX_CALL = 64 * 1024;
export const MAX_LOG_LINE = 4 * 1024;
