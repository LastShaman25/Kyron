import "server-only";

// Scene id -> the scene's signed picture link, for one Kyron activity.
export type SceneLinks = ReadonlyMap<string, string>;

// T: what one read of the activity keeps (by default, its scenes' picture
// links; the rendered videos keep their links and states).
export type SceneLinkCache<T = SceneLinks> = {
  // The activity's links: kept ones while they are fresh, else from `read`.
  // Requests at the same time share one read. `reused` is true only for links
  // read before this request (they may have expired in Kyron since).
  links(activityId: number, read: () => Promise<T>): { links: Promise<T>; reused: boolean };
  // Drops the activity's links, if they are still the ones given.
  forget(activityId: number, links: Promise<T>): void;
  // Keeps a read made apart from links() (a refresh that replaces kept links
  // only once it succeeded), as a fresh entry.
  put(activityId: number, value: T): void;
  clear(): void;
};

type Entry<T> = { links: Promise<T>; startedAt: number; expiresAt: number | null };

// A read still running is shared only this long (by default). A Kyron read
// that hangs is then left alone, so a later request (Try again) starts its own
// read instead of waiting on it. Below the picture route's 60 s limit.
const PENDING_MAX_MS = 30_000;

// Each activity's scene picture links, kept in this server's memory for a
// short time, so the pictures of one activity's scenes cost one Kyron read.
// The links are signed: they are kept only here, never stored, logged or
// returned. A failed read is not kept.
export function createSceneLinkCache<T = SceneLinks>({
  maxActivities = 200,
  now = () => Date.now(),
  pendingMaxMs = PENDING_MAX_MS,
  ttlMs = 60_000,
}: { maxActivities?: number; now?: () => number; pendingMaxMs?: number; ttlMs?: number } = {}): SceneLinkCache<T> {
  // In insertion order, so the first entry is the oldest.
  const entries = new Map<number, Entry<T>>();
  const fresh = (entry: Entry<T>, time: number) =>
    entry.expiresAt === null ? time - entry.startedAt < pendingMaxMs : entry.expiresAt > time;
  // Drops the activity's entry, every entry that is no longer fresh, and the
  // oldest ones while the cache is full.
  const makeRoom = (activityId: number, time: number) => {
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
  };

  return {
    links(activityId, read) {
      const time = now();
      const kept = entries.get(activityId);

      if (kept && fresh(kept, time)) {
        // A read still running (not for too long) is this request's read too.
        return { links: kept.links, reused: kept.expiresAt !== null };
      }

      makeRoom(activityId, time);

      const links = read();
      const entry: Entry<T> = { links, startedAt: time, expiresAt: null };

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
    put(activityId, value) {
      const time = now();

      makeRoom(activityId, time);
      entries.set(activityId, { links: Promise.resolve(value), startedAt: time, expiresAt: time + ttlMs });
    },
    clear() {
      entries.clear();
    },
  };
}
