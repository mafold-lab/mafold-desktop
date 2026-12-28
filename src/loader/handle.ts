// What the loader (index.ts) lends the main process it runs. The binary's
// loader outlives many revisions of the main process, so this is a contract
// between two versions: add to it, never change it (js-abi.json covers it).

export interface Loader {
  /** The revision running; 0: the JavaScript inside the binary. */
  readonly rev: number;
  /** The main process is up — its window made, its doors open. Not said
   *  within a minute of a start, that revision is given up. */
  started(): void;
  /** Ask for a newer revision now; resolves once it is here, or there is none. */
  check(): Promise<void>;
  /** The revision the next start will run, if it isn't this one. */
  staged(): number | null;
  /** Called when `staged` changes. */
  onStaged(fn: (rev: number) => void): void;
}

const KEY = Symbol.for("mafold.loader");
type Holder = { [KEY]?: Loader };

export const lend = (l: Loader): void => void ((globalThis as Holder)[KEY] = l);
/** Null in a unit test, where nothing loaded the main process. */
export const loader = (): Loader | null => (globalThis as Holder)[KEY] ?? null;

/** `0.1.47`, and `0.1.47.3` on the third `desktop.js@` revision over it. */
export const versionWith = (binary: string, rev: number): string => (rev > 0 ? `${binary}.${rev}` : binary);
