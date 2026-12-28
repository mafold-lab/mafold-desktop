// GENERATED from client-shared/browserSignIn.ts — DO NOT EDIT.
// Sign in with Mafold in Mafold's own browser (ops 11-29 「inapp browser的登陆态
// 穿透 … 类似chrome的Google account」, flag `browserSignIn`): a tab's
// mafold.com pages are signed in with the accounts this app holds, so a site's
// "Sign in with Mafold" opens on the account chooser (web `AccountChooserDoor`)
// instead of a sign-in form, the way Chrome's Google account carries into its
// tabs. Settings ▸ Connections ▸ Browsers says which accounts and which
// browsers; incognito never.
//
// The app lends; the tab's own storage is the tab's. What is lent is written
// into the tab's mafold.com `localStorage` (the same keys the web app reads,
// `lib/session.ts`) before its page runs — by the desktop shell's site
// preload, and on the phone by the browser's injected script (`lendScript`).
// `mafold.lent.v1` remembers which accounts came from the app, so taking one
// back removes only those, and a sign-out in the tab stays signed out: the
// accounts stay in its chooser, one tap away, but nothing signs the tab in
// again by itself.

/** The keys of the web app's session (mafold-web `lib/session.ts`). */
export const SESSION_KEY = "mafold.session.v1";
export const ACCOUNTS_KEY = "mafold.accounts.v1";
/** The usernames (lower-case) the app lent this tab last time. */
export const LENT_KEY = "mafold.lent.v1";
/** In a tab's own `sessionStorage`, for one page: who an agent's tab opens a
 *  `mafold://` file or app as (cap `browser-runs`). The page takes it out as it
 *  starts (web lib/placeAlone.ts); the tab's `localStorage`, which every other
 *  tab shares, never has it. */
export const PLACE_KEY = "mafold.place.v1";
/** This device's choices, in the app's own storage (never a tab's). */
export const PREFS_KEY = "mafold.browserSignIn.v1";

export interface LentSession {
  userId: string;
  username: string;
  token: string;
}

/** A saved account as the web app keeps it: its token and its row's face. */
export interface LentAccount {
  token: string;
  username: string;
  userId: string;
  display_name?: string;
  avatar?: unknown;
  kind?: "human" | "bot";
}

/** What one browser's tabs are given: the accounts, and which of them a tab
 *  that has never been lent anything starts signed in as. */
export interface Lend {
  session: LentSession | null;
  accounts: LentAccount[];
}

/** Settings ▸ Connections ▸ Browsers ▸ Sign in with Mafold. What is left
 *  out, so an account signed in later, or a profile brought in later, is
 *  offered from the start. */
export interface SignInPrefs {
  off: boolean;
  /** Usernames, lower-case. */
  skipAccounts: string[];
  /** Imported browser profiles' ids (`BrowserProfile.id`). */
  skipProfiles: string[];
}

export const DEFAULT_PREFS: SignInPrefs = { off: false, skipAccounts: [], skipProfiles: [] };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

export function readPrefs(raw: string | null | undefined): SignInPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    return { off: o.off === true, skipAccounts: strings(o.skipAccounts).map((u) => u.toLowerCase()), skipProfiles: strings(o.skipProfiles) };
  } catch {
    return DEFAULT_PREFS;
  }
}

/** One switch flipped: `on` false leaves `item` out. */
export function toggled(list: readonly string[], item: string, on: boolean): string[] {
  const rest = list.filter((x) => x !== item);
  return on ? rest : [...rest, item];
}

/** What a browser's tabs get from these accounts. Null: nothing (switched
 *  off, or every account left out) — a tab lent something before gives it
 *  back. `profile`: an imported Chrome/Safari profile's id; absent for
 *  Mafold's own tabs. Incognito tabs never ask. */
export function lendFor(
  prefs: SignInPrefs,
  session: LentSession | null,
  accounts: readonly LentAccount[],
  profile?: string,
): Lend | null {
  if (prefs.off) return null;
  if (profile && prefs.skipProfiles.includes(profile)) return null;
  const skip = new Set(prefs.skipAccounts);
  const offered = accounts.filter((a) => a.token && a.username && !skip.has(a.username.toLowerCase()));
  if (!offered.length) return null;
  const lc = session?.username.toLowerCase();
  const own = lc ? offered.find((a) => a.username.toLowerCase() === lc) : undefined;
  return {
    session: own ? { userId: own.userId, username: own.username, token: own.token } : null,
    accounts: offered.map((a) => ({ ...a })),
  };
}

/** A tab's storage, as far as lending needs it. */
export interface LendStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

function parse<T>(raw: string | null, ok: (v: unknown) => v is T): T | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return ok(v) ? v : null;
  } catch {
    return null;
  }
}
const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const isSession = (v: unknown): v is LentSession =>
  !!v && typeof v === "object" && typeof (v as LentSession).username === "string" && typeof (v as LentSession).token === "string";

/** Bring a tab's storage in line with what is lent now (`lend`), or take back
 *  what was (null). Everything else in it is the tab's and stays:
 *  - accounts lent before and not now go; the ones lent now are added or
 *    refreshed (a token the app renewed replaces the tab's copy);
 *  - a tab signed in as an account taken back is signed out;
 *  - a tab signed in as a lent account gets its fresh token;
 *  - a tab signed out is signed in only the first time it is lent anything.
 *  Mirrored for the phone by `lendScript`; browserSignIn.spec.ts holds both
 *  to the same cases. */
export function applyLend(st: LendStore, lend: Lend | null): void {
  const before = new Set(strings(parse(st.get(LENT_KEY), isList)).map((u) => u.toLowerCase()));
  const offered = lend?.accounts ?? [];
  const now = new Set(offered.map((a) => a.username.toLowerCase()));
  const gone = (u: string) => before.has(u.toLowerCase()) && !now.has(u.toLowerCase());
  if (!before.size && !now.size) return;

  const had = (parse(st.get(ACCOUNTS_KEY), isList) ?? []).filter(
    (a): a is LentAccount => !!a && typeof a === "object" && typeof (a as LentAccount).username === "string",
  );
  const list = had.filter((a) => !gone(a.username));
  for (const a of offered) {
    const i = list.findIndex((x) => x.username.toLowerCase() === a.username.toLowerCase());
    if (i >= 0) list[i] = { ...list[i], ...a };
    else list.push({ ...a });
  }
  if (list.length) st.set(ACCOUNTS_KEY, JSON.stringify(list));
  else st.remove(ACCOUNTS_KEY);

  let session = parse(st.get(SESSION_KEY), isSession);
  if (session && gone(session.username)) session = null;
  const fresh = session && offered.find((a) => a.username.toLowerCase() === session!.username.toLowerCase());
  if (session && fresh) session = { userId: fresh.userId, username: fresh.username, token: fresh.token };
  if (!session && !before.size && lend) {
    const first = lend.session ?? (offered[0] ? { userId: offered[0].userId, username: offered[0].username, token: offered[0].token } : null);
    session = first;
  }
  if (session) st.set(SESSION_KEY, JSON.stringify(session));
  else st.remove(SESSION_KEY);

  if (now.size) st.set(LENT_KEY, JSON.stringify([...now]));
  else st.remove(LENT_KEY);
}

/** The phone browser's script (react-native-webview's
 *  `injectedJavaScriptBeforeContentLoaded`): `applyLend` on the tab's own
 *  `localStorage`, on `origin`'s pages only, before they run. It goes into
 *  every page the tab opens, so it carries `lend` as data and does nothing
 *  anywhere else; null still runs there, to take back what was lent. Android
 *  runs it when the page starts, which can be after the page read its
 *  storage: a page already past loading that this changed loads once more
 *  (the second time changes nothing). Written
 *  out by hand because Hermes keeps no function source to stringify — keep it
 *  step for step with `applyLend`. */
export function lendScript(origin: string, lend: Lend | null): string {
  return `(function(){try{
if(location.origin!==${JSON.stringify(origin)})return;
var L=${JSON.stringify(lend)},S=localStorage,K=${JSON.stringify({ s: SESSION_KEY, a: ACCOUNTS_KEY, l: LENT_KEY })};
function p(k){try{var v=S.getItem(k);return v?JSON.parse(v):null}catch(e){return null}}
var was=JSON.stringify([S.getItem(K.s),S.getItem(K.a),S.getItem(K.l)]);
function lc(u){return String(u).toLowerCase()}
var b0=p(K.l),before={},bn=0,now={},nn=0,i,j;
if(Object.prototype.toString.call(b0)==="[object Array]")for(i=0;i<b0.length;i++)if(typeof b0[i]==="string"){before[lc(b0[i])]=1;bn++}
var off=L?L.accounts:[];
for(i=0;i<off.length;i++){now[lc(off[i].username)]=1;nn++}
function gone(u){return !!before[lc(u)]&&!now[lc(u)]}
if(!bn&&!nn)return;
var had=p(K.a),list=[];
if(Object.prototype.toString.call(had)==="[object Array]")for(i=0;i<had.length;i++){var a=had[i];if(a&&typeof a==="object"&&typeof a.username==="string"&&!gone(a.username))list.push(a)}
for(i=0;i<off.length;i++){var f=-1;for(j=0;j<list.length;j++)if(lc(list[j].username)===lc(off[i].username)){f=j;break}
var m={},k;if(f>=0)for(k in list[f])m[k]=list[f][k];for(k in off[i])m[k]=off[i][k];if(f>=0)list[f]=m;else list.push(m)}
if(list.length)S.setItem(K.a,JSON.stringify(list));else S.removeItem(K.a);
var s=p(K.s);if(!(s&&typeof s==="object"&&typeof s.username==="string"&&typeof s.token==="string"))s=null;
if(s&&gone(s.username))s=null;
if(s)for(i=0;i<off.length;i++)if(lc(off[i].username)===lc(s.username)){s={userId:off[i].userId,username:off[i].username,token:off[i].token};break}
if(!s&&!bn&&L){s=L.session||(off[0]?{userId:off[0].userId,username:off[0].username,token:off[0].token}:null)}
if(s)S.setItem(K.s,JSON.stringify(s));else S.removeItem(K.s);
var nl=[];for(k in now)nl.push(k);
if(nn)S.setItem(K.l,JSON.stringify(nl));else S.removeItem(K.l);
if(typeof document!=="undefined"&&document.readyState!=="loading"&&JSON.stringify([S.getItem(K.s),S.getItem(K.a),S.getItem(K.l)])!==was)location.reload();
}catch(e){}})();true;`;
}
