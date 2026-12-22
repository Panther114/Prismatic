import {describe, expect, it} from "vitest";
import {
  createQueue,
  clearUpcoming,
  currentId,
  enqueueLast,
  enqueueNext,
  getUpcomingIds,
  getUpcomingQueue,
  onTrackEnded,
  jumpToIndex,
  pruneQueueToTrackIds,
  removeFromQueue,
  removeTrackFromQueue,
  reorderQueue,
  setRepeat,
  setShuffle,
  skipNext,
  skipPrev,
  syncQueueToTrackIds,
} from "./playbackQueue";

describe("playback queue", () => {
  it("shuffle without startId plays the first of the shuffled order (not always base[0])", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    // Statistical: across many shuffles, base[0] should not always be current.
    let firstIsA = 0;
    for (let i = 0; i < 40; i += 1) {
      const queue = createQueue(ids, {shuffle: true});
      if (currentId(queue) === "a") firstIsA += 1;
      expect(queue.order).toHaveLength(ids.length);
      expect(new Set(queue.order)).toEqual(new Set(ids));
      expect(queue.index).toBe(0);
    }
    expect(firstIsA).toBeLessThan(40);
  });

  it("shuffle with startId still opens on that track", () => {
    const queue = createQueue(["a", "b", "c", "d"], {shuffle: true, startId: "c"});
    expect(currentId(queue)).toBe("c");
    expect(queue.order[0]).toBe("c");
  });

  it("preserves the current track when items are reordered", () => {
    const queue = createQueue(["a", "b", "c"], {startId: "b"});
    const reordered = reorderQueue(queue, 2, 0);
    expect(reordered.order).toEqual(["c", "a", "b"]);
    expect(currentId(reordered)).toBe("b");
  });

  it("inserts play-next without duplicating a track", () => {
    const queue = createQueue(["a", "b", "c"], {startId: "a"});
    expect(enqueueNext(queue, "c").order).toEqual(["a", "c", "b"]);
  });

  it("plays an earlier song again when it is queued", () => {
    const queue = createQueue(["a", "b", "c"], {startId: "b"});
    const next = enqueueNext(queue, "a");
    expect(currentId(next)).toBe("b");
    expect(getUpcomingIds(next)).toEqual(["a", "c"]);
  });

  it("queues songs in order after the current one, including repeats", () => {
    let queue = createQueue(["a", "b", "c", "d"], {startId: "a"});
    queue = enqueueLast(queue, "d");
    queue = enqueueLast(queue, ["a", "d"]);
    expect(getUpcomingIds(queue)).toEqual(["d", "a", "d", "b", "c"]);
    queue = enqueueNext(queue, ["b", "c"]);
    expect(getUpcomingIds(queue)).toEqual(["b", "c", "d", "a", "d"]);
    expect(getUpcomingQueue(queue).every((item) => item.queued)).toBe(true);
  });

  it("plays queued songs once and leaves them out of the next pass", () => {
    let queue = enqueueLast(setRepeat(createQueue(["a", "b"], {startId: "b"}), "all"), ["b", "x"]);
    const played: string[] = [];
    for (let step = 0; step < 5; step += 1) {
      const result = onTrackEnded(queue);
      queue = result.queue;
      played.push(result.trackId!);
    }
    expect(played).toEqual(["b", "x", "a", "b", "a"]);
    expect(queue.queued).toBe(0);
  });

  it("repeats a single song with repeat-all", () => {
    const queue = setRepeat(createQueue(["a"]), "all");
    expect(onTrackEnded(queue).trackId).toBe("a");
    expect(getUpcomingIds(queue)).toEqual(["a"]);
  });

  it("stops at the end of a list without repeat", () => {
    const queue = createQueue(["a", "b"], {startId: "b"});
    expect(onTrackEnded(queue).trackId).toBeNull();
    expect(skipNext(queue).trackId).toBeNull();
  });

  it("removes and moves one copy of a repeated song", () => {
    const queue = enqueueLast(createQueue(["a", "b", "c"], {startId: "a"}), ["a", "a"]);
    const removed = removeFromQueue(queue, 1);
    expect(removed.order).toEqual(["a", "a", "b", "c"]);
    expect(removed).toMatchObject({index: 0, queued: 1});
    const moved = reorderQueue(removed, 0, 3);
    expect(moved).toMatchObject({order: ["a", "b", "c", "a"], index: 3});
  });

  it("keeps queued songs next when jumping or changing shuffle", () => {
    const queue = enqueueLast(createQueue(["a", "b", "c", "d"], {startId: "a"}), "x");
    const jumped = jumpToIndex(queue, 3);
    expect(currentId(jumped)).toBe("c");
    expect(getUpcomingIds(jumped)).toEqual(["x", "d"]);
    const shuffled = setShuffle(jumped, true);
    expect(getUpcomingIds(shuffled)[0]).toBe("x");
    const restored = setShuffle(shuffled, false);
    expect(restored.order).toEqual(["a", "b", "c", "x", "d"]);
    expect(currentId(restored)).toBe("c");
  });

  it("keeps queued songs from outside a playlist when the playlist is edited", () => {
    const source = {kind: "playlist" as const, playlistId: "mix", name: "Mix"};
    let queue = enqueueLast(createQueue(["a", "b"], {startId: "a", source}), "x");
    queue = syncQueueToTrackIds(queue, ["a", "c", "b"], source, ["a", "b", "c", "x"]);
    expect(getUpcomingIds(queue)).toEqual(["x", "c", "b"]);
    const playing = onTrackEnded(queue).queue;
    expect(currentId(syncQueueToTrackIds(playing, ["b", "a"], source, ["a", "b", "x"]))).toBe("x");
    expect(syncQueueToTrackIds(queue, ["a", "b"], source, ["a", "b"]).order).toEqual(["a", "b"]);
  });

  it("advances, repeats one, and wraps repeat-all", () => {
    const queue = createQueue(["a", "b"], {startId: "a"});
    expect(onTrackEnded(queue).trackId).toBe("b");
    expect(onTrackEnded(setRepeat(queue, "one")).trackId).toBe("a");
    const last = {...setRepeat(queue, "all"), index: 1};
    expect(onTrackEnded(last).trackId).toBe("a");
  });

  it("removes unavailable items while keeping a valid current selection", () => {
    const queue = createQueue(["a", "b", "c"], {startId: "b"});
    const next = removeTrackFromQueue(queue, "a");
    expect(next.order).toEqual(["b", "c"]);
    expect(currentId(next)).toBe("b");
  });

  it("moves to the immediate successor when the current item is removed", () => {
    const queue = createQueue(["a", "b", "c"], {startId: "b"});
    const next = removeTrackFromQueue(queue, "b");
    expect(next.order).toEqual(["a", "c"]);
    expect(currentId(next)).toBe("c");
  });

  it("wraps to the first item when removing the last item in a looping queue", () => {
    const queue = {...setRepeat(createQueue(["a", "b", "c"], {startId: "c"}), "all")};
    const next = removeTrackFromQueue(queue, "c");
    expect(next.order).toEqual(["a", "b"]);
    expect(currentId(next)).toBe("a");
  });

  it("restarts the current track before navigating backward", () => {
    const queue = createQueue(["a", "b"], {startId: "b"});
    expect(skipPrev(queue, 12)).toMatchObject({trackId: "b", restart: true});
    expect(skipPrev(queue, 0)).toMatchObject({trackId: "a", restart: false});
  });

  it("projects a finite upcoming cycle for repeat-all and repeat-one", () => {
    const middle = createQueue(["a", "b", "c"], {startId: "b"});
    expect(getUpcomingIds(middle)).toEqual(["c"]);
    expect(getUpcomingQueue(setRepeat(middle, "all"))).toEqual([
      {id: "c", index: 2, cycle: 0, queued: false},
      {id: "a", index: 0, cycle: 1, queued: false},
      {id: "b", index: 1, cycle: 1, queued: false},
    ]);
    expect(getUpcomingIds(setRepeat(middle, "one"))).toEqual(["b"]);

    const last = {...setRepeat(middle, "all"), index: 2};
    expect(getUpcomingIds(last)).toEqual(["a", "b", "c"]);
  });

  it("clears successors without resurrecting past items in repeat-all", () => {
    const queue = setRepeat(createQueue(["a", "b", "c"], {startId: "b"}), "all");
    const cleared = clearUpcoming(queue);
    expect(cleared.order).toEqual(["b"]);
    expect(getUpcomingIds(cleared)).toEqual(["b"]);
  });

  it("reconciles a playing playlist after tracks are added or removed", () => {
    const queue = createQueue(["a", "b", "c"], {
      startId: "b",
      sourceLabel: "Mix",
      source: {kind: "playlist", playlistId: "mix", name: "Mix"},
    });
    const added = syncQueueToTrackIds(queue, ["a", "b", "c", "d"], queue.source);
    expect(added.order).toEqual(["a", "b", "c", "d"]);
    expect(currentId(added)).toBe("b");
    expect(getUpcomingIds(added)).toEqual(["c", "d"]);

    const removed = syncQueueToTrackIds(added, ["a", "c", "d"], {kind: "playlist", playlistId: "mix", name: "Renamed"});
    expect(removed.order).toEqual(["a", "c", "d"]);
    expect(currentId(removed)).toBe("c");
    expect(removed.sourceLabel).toBe("Renamed");
    expect(removed.source).toEqual({kind: "playlist", playlistId: "mix", name: "Renamed"});
  });

  it("keeps a manually reordered queue when only the playlist name changes", () => {
    const queue = reorderQueue(
      createQueue(["a", "b", "c"], {
        startId: "a",
        source: {kind: "playlist", playlistId: "mix", name: "Mix"},
      }),
      2,
      1,
    );
    const renamed = syncQueueToTrackIds(queue, ["a", "b", "c"], {
      kind: "playlist",
      playlistId: "mix",
      name: "Renamed",
    });
    expect(renamed.order).toEqual(queue.order);
    expect(renamed.sourceLabel).toBe("Renamed");
  });

  it("preserves a queue removal until the source removes and re-adds that id", () => {
    const queue = createQueue(["a", "b", "c"], {
      startId: "a",
      source: {kind: "playlist", playlistId: "mix", name: "Mix"},
    });
    const removed = removeFromQueue(queue, 1);
    const refreshed = syncQueueToTrackIds(removed, ["a", "b", "c"], queue.source);
    expect(refreshed.order).toEqual(["a", "c"]);

    const sourceRemoved = syncQueueToTrackIds(refreshed, ["a", "c"], queue.source);
    const sourceReadded = syncQueueToTrackIds(sourceRemoved, ["a", "b", "c"], queue.source);
    expect(sourceReadded.order).toEqual(["a", "b", "c"]);
  });

  it("applies an external playlist reorder without changing the current id", () => {
    const queue = createQueue(["a", "b", "c"], {
      startId: "b",
      source: {kind: "playlist", playlistId: "mix", name: "Mix"},
    });
    const reordered = syncQueueToTrackIds(queue, ["c", "b", "a"], queue.source);
    expect(reordered.order).toEqual(["c", "b", "a"]);
    expect(currentId(reordered)).toBe("b");
  });

  it("prunes unavailable library tracks without adding new imports", () => {
    const queue = createQueue(["a", "b", "c"], {startId: "b", source: {kind: "library"}});
    const pruned = pruneQueueToTrackIds(queue, ["b", "c", "new"]);
    expect(pruned.order).toEqual(["b", "c"]);
    expect(pruned.baseOrder).toEqual(["b", "c"]);
    expect(currentId(pruned)).toBe("b");
  });
});
