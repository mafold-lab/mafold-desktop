// Which release lane this computer's shell updates from. Everyone is on
// STABLE; a computer signed in as an account with the `nightlyUpdates` flag is
// on NIGHTLY and gets every release as it is cut (ops 12-22). The page knows
// the flag and says so (`update.setLane`, the `update-lane` cap); the shell
// keeps it in its data directory, beside window-state.json, so the next launch
// asks the right lane before any page has loaded:
//
//   update-channel.json   {"channel":"beta"}     no file = stable
//
// Both lanes share the one feed (config.ts `updateFeed`) and are told apart by
// electron-updater's own channel files: stable reads `latest-mac.yml` /
// `latest.yml`, nightly `beta-mac.yml` / `beta.yml` — `beta` because that is
// the name electron-updater and shells since 0.1.4 know. A release writes
// nightly's files; stable's move when it is promoted (scripts/r2-publish.sh).
// The channel goes into the feed's options rather than `autoUpdater.channel`,
// whose setter also allows downgrades: a computer leaving nightly stays on the
// version it has until stable passes it.
//
// Pure except for the file, like notifyPermission.ts.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { UpdateLane } from "../shared/desktopHost.generated";

export type UpdateChannel = "stable" | "beta";

/** In userData. */
export const CHANNEL_FILE = "update-channel.json";

/** What the file's text (null: there is none) says. Before lanes a person wrote
 *  it by hand: a byte-order mark in front (Windows editors, PowerShell's
 *  `-Encoding UTF8`) is not a different file. */
export function parseUpdateChannel(text: string | null): UpdateChannel {
  try {
    const c = (JSON.parse((text ?? "").replace(/^﻿/, "")) as { channel?: unknown } | null)?.channel;
    return c === "beta" ? "beta" : "stable";
  } catch {
    return "stable";
  }
}

export function readUpdateChannel(dir: string): UpdateChannel {
  let text: string | null = null;
  try {
    text = readFileSync(join(dir, CHANNEL_FILE), "utf8");
  } catch {
    /* not opted in */
  }
  return parseUpdateChannel(text);
}

/** Put this computer on `lane`. True when that is a change. */
export function writeUpdateLane(dir: string, lane: UpdateLane): boolean {
  const channel: UpdateChannel = lane === "nightly" ? "beta" : "stable";
  if (readUpdateChannel(dir) === channel) return false;
  const file = join(dir, CHANNEL_FILE);
  if (channel === "stable") rmSync(file, { force: true });
  else writeFileSync(file, `${JSON.stringify({ channel })}\n`);
  return true;
}

/** What electron-updater's `setFeedURL` takes: our generic feed. */
export type FeedOptions = { provider: "generic"; url: string; channel?: string };

/** electron-updater's generic feed for `channel`: stable is the feed exactly
 *  as it always was (its default `latest` files). */
export function feedOptions(url: string, channel: UpdateChannel): FeedOptions {
  return channel === "beta" ? { provider: "generic", url, channel: "beta" } : { provider: "generic", url };
}

/** What a packaged shell hands `setFeedURL` (updater.ts, as it is): the feed
 *  `url`, for the lane its data directory `userData` says this machine is on.
 *  The one place the file and the feed meet — test/updateChannel.spec.ts runs
 *  it against a real data directory and electron-updater's own provider, and
 *  test/updater.spec.ts holds updater.ts to handing it over unchanged. */
export function feedFor(userData: string, url: string): FeedOptions {
  return feedOptions(url, readUpdateChannel(userData));
}
