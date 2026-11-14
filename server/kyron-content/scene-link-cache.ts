import "server-only";

// Scene id -> the scene's signed picture link, for one Kyron activity.
export type SceneLinks = ReadonlyMap<string, string>;

export type SceneLinkCache = {
  // The activity's links: kept ones while they are fresh, else from `read`.
  // Requests at the same time share one read. `reused` is true only for links
  // read before this request (they may have expired in Kyron since).
  links(activityId: number, read: () => Promise<SceneLinks>): { links: Promise<SceneLinks>; reused: boolean };
  // Drops the activity's links, if they are still the ones given.
  forget(activityId: number, links: Promise<SceneLinks>): void;
  clear(): void;
};

type Entry = { links: Promise<SceneLinks>; startedAt: number; expiresAt: number | null };

// A read still running is shared only this long. A Kyron read that hangs is
// then left alone, so a later request (Try again) starts its own read instead
// of waiting on it. Below the picture route's 60 s limit.
const PENDING_MAX_MS = 30_000;

// Each activity's scene picture links, kept in this server's memory for a
// short time, so the pictures of one activity's scenes cost one Kyron read.
// The links are signed: they are kept only here, never stored, logged or
// returned. A failed read is not kept.
export function createSceneLinkCache({
  maxActivities = 200,
  now = () => Date.now(),
  ttlMs = 60_000,
}: { maxActivities?: number; now?: () => number; ttlMs?: number } = {}): SceneLinkCache {
  // In insertion order, so the first entry is the oldest.
  const entries = new Map<number, Entry>();
  const fresh = (entry: Entry, time: number) =>
    entry.expiresAt === null ? time - entry.startedAt < PENDING_MAX_MS : entry.expiresAt > time;

  return {
    links(activityId, read) {
      const time = now();
      const kept = entries.get(activityId);

      if (kept && fresh(kept, time)) {
        // A read still running (not for too long) is this request's read too.
        return { links: kept.links, reused: kept.expiresAt !== null };
      }

      entries.delete(activityId);

      for (const [id, entry] of entries) {
        if (!fresh(entry, time)) {
          entries.delete(id);
        }
      }

      while (entries.size >= maxActivities) {
        const oldest = entries.keys().next();

        if (oldest.done) {
          break;
        }

        entries.delete(oldest.value);
      }

      const links = read();
      const entry: Entry = { links, startedAt: time, expiresAt: null };

      entries.set(activityId, entry);
      // The caller awaits `links` itself; this only keeps or drops the entry.
      links.then(
        () => {
          if (entries.get(activityId) === entry) {
            entry.expiresAt = now() + ttlMs;
          }
        },
        () => {
          if (entries.get(activityId) === entry) {
            entries.delete(activityId);
          }
        },
      );

      return { links, reused: false };
    },
    forget(activityId, links) {
      if (entries.get(activityId)?.links === links) {
        entries.delete(activityId);
      }
    },
    clear() {
      entries.clear();
    },
  };
}
