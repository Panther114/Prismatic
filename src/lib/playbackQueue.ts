import type {QueueSource, RepeatMode} from "../types";

/**
 * The queue has two parts. `order` is what plays, by position, so the same
 * song may appear more than once. Directly after the current position come the
 * `queued` songs the listener added by hand; the rest follows the source list.
 * Queued songs play once and are dropped when the list starts over.
 */
export type QueueState = {
  version: 3;
  order: string[];
  /** The source list in its own order, used to restore after shuffling. */
  baseOrder: string[];
  index: number;
  /** Number of hand-queued songs directly after the current position. */
  queued: number;
  shuffle: boolean;
  repeat: RepeatMode;
  sourceLabel: string;
  /** Stable source identity, so an edited playlist stays in sync while it plays. */
  source?: QueueSource;
  /** Last list supplied by the source, separate from manual edits of the queue. */
  sourceOrder?: string[];
};

export type UpcomingQueueItem = {
  id: string;
  /** Position in `queue.order`, used to play, move and remove the entry. */
  index: number;
  /** 0 for the current pass, 1 for the preview of a repeat. */
  cycle: 0 | 1;
  /** Added by hand rather than taken from the source list. */
  queued: boolean;
};

type CreateOptions = {
  shuffle?: boolean;
  repeat?: RepeatMode;
  startId?: string;
  sourceLabel?: string;
  source?: QueueSource;
};

const QUEUE_KEY = "prismatic.queue.v3";
const OLD_QUEUE_KEY = "prismatic.queue.v2";

export function createQueue(trackIds: string[], options: CreateOptions = {}): QueueState {
  const baseOrder = uniqueIds(trackIds);
  const shuffle = Boolean(options.shuffle);
  let order = shuffle ? shuffleIds(baseOrder) : [...baseOrder];
  let index = options.startId ? Math.max(0, order.indexOf(options.startId)) : 0;
  if (shuffle && index > 0) {
    // The chosen song opens a shuffled queue, so everything else still follows.
    order = [order[index], ...order.filter((_, at) => at !== index)];
    index = 0;
  }
  return {
    version: 3,
    order,
    baseOrder,
    index: order.length ? index : -1,
    queued: 0,
    shuffle,
    repeat: options.repeat ?? "off",
    sourceLabel: options.sourceLabel || "Library",
    ...(options.source ? {source: options.source, sourceOrder: [...baseOrder]} : {}),
  };
}

export function loadQueue(trackIds: string[], fallback: QueueState): QueueState {
  try {
    const raw = JSON.parse(
      localStorage.getItem(QUEUE_KEY) || localStorage.getItem(OLD_QUEUE_KEY) || "null",
    ) as Partial<QueueState> | null;
    if (!raw || !Array.isArray(raw.order) || !Array.isArray(raw.baseOrder)) return fallback;
    const texts = (value: unknown) =>
      Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
    const saved: QueueState = {
      version: 3,
      order: raw.order.map((id) => (typeof id === "string" ? id : "")),
      baseOrder: uniqueIds(texts(raw.baseOrder)),
      index: Number.isInteger(raw.index) ? Math.min(raw.order.length - 1, Math.max(0, raw.index!)) : 0,
      queued: Number.isInteger(raw.queued) ? Math.max(0, raw.queued!) : 0,
      shuffle: Boolean(raw.shuffle),
      repeat: raw.repeat === "all" || raw.repeat === "one" ? raw.repeat : "off",
      sourceLabel: typeof raw.sourceLabel === "string" ? raw.sourceLabel : "Library",
      source: parseQueueSource(raw.source) ?? {kind: "library"},
      sourceOrder: Array.isArray(raw.sourceOrder) ? uniqueIds(texts(raw.sourceOrder)) : undefined,
    };
    const queue = pruneQueueToTrackIds(saved, trackIds);
    return queue.order.length ? queue : fallback;
  } catch {
    return fallback;
  }
}

export function saveQueue(queue: QueueState) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    localStorage.removeItem(OLD_QUEUE_KEY);
  } catch {
    // Storage may be disabled; playback continues in memory.
  }
}

export function currentId(queue: QueueState): string | null {
  return queue.order[queue.index] ?? null;
}

/** Play the songs directly after the current one, in the given order. */
export function enqueueNext(queue: QueueState, trackIds: string | string[]): QueueState {
  return insertQueued(queue, trackIds, 0);
}

/** Play the songs after everything that was queued by hand before. */
export function enqueueLast(queue: QueueState, trackIds: string | string[]): QueueState {
  return insertQueued(queue, trackIds, queue.queued);
}

function insertQueued(queue: QueueState, trackIds: string | string[], offset: number): QueueState {
  const ids = (typeof trackIds === "string" ? [trackIds] : trackIds).filter(Boolean);
  if (!ids.length) return queue;
  if (queue.index < 0) {
    return {...queue, order: [...ids], baseOrder: uniqueIds(ids), index: 0, queued: ids.length - 1};
  }
  const start = queue.index + 1;
  const moved = new Set(ids);
  const manual = queue.order.slice(start, start + queue.queued);
  // A song that the source list would reach later is moved, not played twice.
  const rest = queue.order.slice(start + queue.queued).filter((id) => !moved.has(id));
  manual.splice(offset, 0, ...ids);
  return {...queue, order: [...queue.order.slice(0, start), ...manual, ...rest], queued: manual.length};
}

/** Move one entry; the current song keeps playing. */
export function reorderQueue(queue: QueueState, from: number, to: number): QueueState {
  const {length} = queue.order;
  if (from < 0 || to < 0 || from >= length || to >= length || from === to) return queue;
  const order = [...queue.order];
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  let index = queue.index;
  if (from === index) index = to;
  else if (from < index && to >= index) index -= 1;
  else if (from > index && to <= index) index += 1;
  let queued = queue.queued;
  if (from !== queue.index) {
    const wasQueued = from > queue.index && from <= queue.index + queued;
    if (wasQueued) queued -= 1;
    // Between hand-queued songs, an entry becomes one of them.
    if (to > index && to <= index + queued + (wasQueued ? 1 : 0)) queued += 1;
  }
  return {...queue, order, index, queued};
}

/**
 * Everything that will play after the current song, limited to one pass: with
 * "repeat all" the list starts over once, with "repeat one" the current song
 * is the only entry.
 */
export function getUpcomingQueue(queue: QueueState): UpcomingQueueItem[] {
  const current = currentId(queue);
  if (!current) return queue.order.map((id, index) => ({id, index, cycle: 0 as const, queued: false}));
  if (queue.repeat === "one") return [{id: current, index: queue.index, cycle: 1, queued: false}];
  const upcoming: UpcomingQueueItem[] = [];
  for (let index = queue.index + 1; index < queue.order.length; index += 1) {
    upcoming.push({id: queue.order[index], index, cycle: 0, queued: index <= queue.index + queue.queued});
  }
  if (queue.repeat === "all") {
    const later = new Set(restartOrder(queue));
    for (let index = 0; index <= queue.index; index += 1) {
      const id = queue.order[index];
      if (!later.delete(id)) continue;
      upcoming.push({id, index, cycle: 1, queued: false});
    }
  }
  return upcoming;
}

export function getUpcomingIds(queue: QueueState): string[] {
  return getUpcomingQueue(queue).map(({id}) => id);
}

/** Keep only the current song. */
export function clearUpcoming(queue: QueueState): QueueState {
  const current = currentId(queue);
  return {
    ...queue,
    order: current ? [current] : [],
    baseOrder: current ? [current] : [],
    index: current ? 0 : -1,
    queued: 0,
  };
}

/** Order for the next pass: hand-queued songs have been played and are dropped. */
function restartOrder(queue: QueueState): string[] {
  const base = new Set(queue.baseOrder);
  const kept = uniqueIds(queue.order.filter((id) => base.has(id)));
  return kept.length ? kept : uniqueIds(queue.order);
}

/**
 * Follow a playlist that changed while it plays. The current song is kept when
 * possible; otherwise its first remaining successor takes over. Songs removed
 * from the queue by hand stay removed until the source adds them again, and
 * hand-queued songs stay queued. `libraryIds` limits hand-queued songs to
 * those that still exist.
 */
export function syncQueueToTrackIds(
  queue: QueueState,
  trackIds: string[],
  source?: QueueSource,
  libraryIds?: Iterable<string>,
): QueueState {
  const sourceOrder = uniqueIds(trackIds);
  const inSource = new Set(sourceOrder);
  const previousSource = uniqueIds(queue.sourceOrder ?? queue.baseOrder);
  const wasInSource = new Set(previousSource);
  const exists = libraryIds ? new Set(libraryIds) : null;
  const usable = (id: string) => inSource.has(id) || (!wasInSource.has(id) && (!exists || exists.has(id)));

  const queued = queue.order
    .slice(queue.index + 1, queue.index + 1 + queue.queued)
    .filter((id) => inSource.has(id) || !exists || exists.has(id));
  const listed = queue.order.filter((_, at) => at <= queue.index || at > queue.index + queue.queued);
  const known = new Set(queue.order);
  const removedByHand = new Set(previousSource.filter((id) => inSource.has(id) && !known.has(id)));

  const current = currentId(queue);
  const successor = current && usable(current)
    ? current
    : queued[0] ?? listed.slice(queue.index + 1).find(usable) ?? sourceOrder.find((id) => !removedByHand.has(id)) ?? null;
  if (successor && successor === queued[0] && successor !== current) queued.shift();

  const retained = uniqueIds(listed.filter(usable));
  const added = sourceOrder.filter((id) => !wasInSource.has(id) && !retained.includes(id));
  let order: string[];
  if (queue.shuffle || sameIds(previousSource, sourceOrder)) {
    order = [...retained, ...added];
  } else {
    order = sourceOrder.filter((id) => !removedByHand.has(id));
    // Songs from outside the source keep their place behind their neighbour.
    retained.forEach((id, at) => {
      if (inSource.has(id)) return;
      const neighbour = at > 0 ? order.indexOf(retained[at - 1]) : -1;
      order.splice(neighbour + 1, 0, id);
    });
  }
  if (successor && !order.includes(successor)) order.unshift(successor);
  const index = successor ? order.indexOf(successor) : order.length ? 0 : -1;
  order.splice(index + 1, 0, ...queued);
  const nextSource = source ?? queue.source;
  return {
    ...queue,
    order,
    baseOrder: sourceOrder.filter((id) => !removedByHand.has(id)),
    index: order.length ? Math.max(0, index) : -1,
    queued: queued.length,
    source: nextSource,
    sourceOrder,
    sourceLabel: labelFor(nextSource) ?? queue.sourceLabel,
  };
}

/** Drop songs that left the library. New songs are never added. */
export function pruneQueueToTrackIds(queue: QueueState, trackIds: Iterable<string>): QueueState {
  const available = new Set(trackIds);
  if (queue.order.every((id) => available.has(id)) && queue.baseOrder.every((id) => available.has(id))) return queue;
  return removeWhere(queue, (id) => !available.has(id));
}

/** Remove one entry by position. */
export function removeFromQueue(queue: QueueState, position: number): QueueState {
  const id = queue.order[position];
  if (id === undefined) return queue;
  const next = removeWhere(queue, (_, at) => at === position, true);
  // The last copy is gone: do not bring the song back when shuffle is switched off.
  return next.order.includes(id) ? next : {...next, baseOrder: next.baseOrder.filter((other) => other !== id)};
}

function removeWhere(queue: QueueState, drop: (id: string, at: number) => boolean, orderOnly = false): QueueState {
  const order: string[] = [];
  let index = 0;
  let queued = 0;
  let currentKept = false;
  queue.order.forEach((id, at) => {
    if (drop(id, at)) return;
    if (at < queue.index) index += 1;
    if (at === queue.index) currentKept = true;
    if (at > queue.index && at <= queue.index + queue.queued) queued += 1;
    order.push(id);
  });
  if (!currentKept) {
    // The follower takes over; behind the end a repeating list starts again.
    if (index >= order.length) index = queue.repeat === "off" ? order.length - 1 : 0;
    else if (queued > 0) queued -= 1;
  }
  const keep = (id: string) => !drop(id, -1);
  return {
    ...queue,
    order,
    baseOrder: orderOnly ? queue.baseOrder : queue.baseOrder.filter(keep),
    sourceOrder: orderOnly ? queue.sourceOrder : queue.sourceOrder?.filter(keep),
    index: order.length ? Math.max(0, index) : -1,
    queued,
  };
}

export function setShuffle(queue: QueueState, shuffle: boolean): QueueState {
  if (shuffle === queue.shuffle) return queue;
  const current = currentId(queue);
  const queued = queue.order.slice(queue.index + 1, queue.index + 1 + queue.queued);
  let order: string[];
  let index = 0;
  if (shuffle) {
    const rest = shuffleIds(queue.baseOrder.filter((id) => id !== current));
    order = current ? [current, ...rest] : rest;
  } else {
    order = [...queue.baseOrder];
    if (current && !order.includes(current)) order.unshift(current);
    index = current ? order.indexOf(current) : 0;
  }
  if (current) order.splice(index + 1, 0, ...queued);
  return {...queue, shuffle, order, index: order.length ? index : -1, queued: current ? queued.length : 0};
}

export function setRepeat(queue: QueueState, repeat: RepeatMode): QueueState {
  return {...queue, repeat};
}

export function cycleRepeat(repeat: RepeatMode): RepeatMode {
  if (repeat === "off") return "all";
  if (repeat === "all") return "one";
  return "off";
}

function advance(queue: QueueState): QueueState | null {
  if (queue.index + 1 < queue.order.length) {
    return {...queue, index: queue.index + 1, queued: Math.max(0, queue.queued - 1)};
  }
  return null;
}

const restart = (queue: QueueState): QueueState => ({...queue, order: restartOrder(queue), index: 0, queued: 0});

/** The current song finished. A null id means that playback stops. */
export function onTrackEnded(queue: QueueState): {queue: QueueState; trackId: string | null} {
  if (!currentId(queue)) return {queue, trackId: null};
  if (queue.repeat === "one") return {queue, trackId: currentId(queue)};
  const next = advance(queue) ?? (queue.repeat === "all" ? restart(queue) : null);
  return next ? {queue: next, trackId: currentId(next)} : {queue, trackId: null};
}

/** The listener asks for the next song. At the end of a list without repeat nothing changes. */
export function skipNext(queue: QueueState): {queue: QueueState; trackId: string | null} {
  if (!queue.order.length) return {queue, trackId: null};
  const next = advance(queue) ?? (queue.repeat === "off" ? null : restart(queue));
  return next ? {queue: next, trackId: currentId(next)} : {queue, trackId: null};
}

export function skipPrev(
  queue: QueueState,
  currentTime: number,
  restartThreshold = 3,
): {queue: QueueState; trackId: string | null; restart: boolean} {
  if (!queue.order.length) return {queue, trackId: null, restart: false};
  const last = queue.order.length - 1;
  const target = queue.index > 0 ? queue.index - 1 : queue.repeat === "off" ? -1 : last;
  if (currentTime > restartThreshold || target < 0 || target === queue.index) {
    return {queue, trackId: currentId(queue), restart: true};
  }
  const next = jumpToIndex(queue, target);
  return {queue: next, trackId: currentId(next), restart: false};
}

/** Play the entry at a position. Hand-queued songs stay next. */
export function jumpToIndex(queue: QueueState, position: number): QueueState {
  if (position < 0 || position >= queue.order.length || position === queue.index) return queue;
  const start = queue.index + 1;
  const end = queue.index + queue.queued;
  if (position >= start && position <= end) {
    return {...queue, index: position, queued: end - position};
  }
  const queued = queue.order.slice(start, end + 1);
  const order = queue.order.filter((_, at) => at < start || at > end);
  const index = position > end ? position - queued.length : position;
  order.splice(index + 1, 0, ...queued);
  return {...queue, order, index};
}

/** Remove every copy of a song, for example after it left the library. */
export function removeTrackFromQueue(queue: QueueState, trackId: string): QueueState {
  return removeWhere(queue, (id) => id === trackId);
}

function labelFor(source: QueueSource | undefined): string | undefined {
  if (!source) return undefined;
  return source.kind === "library" ? "Library" : source.name;
}

function shuffleIds(ids: string[]): string[] {
  const result = [...ids];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function uniqueIds(ids: string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

function sameIds(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function parseQueueSource(raw: unknown): QueueSource | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as {kind?: unknown; playlistId?: unknown; name?: unknown};
  if (value.kind === "library") return {kind: "library"};
  if (typeof value.name !== "string") return undefined;
  if (value.kind === "list") return {kind: "list", name: value.name};
  if (value.kind === "playlist" && typeof value.playlistId === "string") {
    return {kind: "playlist", playlistId: value.playlistId, name: value.name};
  }
  return undefined;
}
