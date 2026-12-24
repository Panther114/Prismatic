import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {api} from "../api";
import {EnhancementChain} from "../lib/audioEnhance";
import {clientLibrary} from "../lib/clientLibrary";
import {isRealCover} from "../lib/coverUtils";
import {DEFAULT_ENHANCER} from "../lib/enhancerSettings";
import {errorText} from "../lib/errors";
import {limiterStore} from "../lib/limiterStore";
import {referenceLoudness, volumeToGain} from "../lib/loudness";
import {
  createQueue, currentId, loadQueue, onTrackEnded, pruneQueueToTrackIds, saveQueue, skipNext, skipPrev,
  syncQueueToTrackIds, type QueueState,
} from "../lib/playbackQueue";
import {loadResumePoint, saveResumePoint, shouldResume, type ResumePoint} from "../lib/resumeStore";
import {timeStore} from "../lib/timeStore";
import {toast} from "../lib/toast";
import type {PlayerPrefs, Playlist, QueueSource, Track, TrackQuality} from "../types";
import {useEvent} from "./useEvent";
import {useSleepTimer} from "./useSleepTimer";

/** Longest wait for a first loudness measurement; later results fade in. */
const MEASURE_WAIT_MS = 1200;
const RESUME_SAVE_MS = 5000;
const MAX_FAILURES = 5;

const delay = (ms: number) => new Promise<null>((resolve) => window.setTimeout(() => resolve(null), ms));

type Options = {
  tracks: Track[];
  tracksById: Map<string, Track>;
  playlists: Playlist[];
  /** True once songs and playlists are loaded. */
  ready: boolean;
  prefs: PlayerPrefs;
  /** The stage with the live spectrum is on screen. */
  visualizing: boolean;
  onQuality: (id: string, quality: TrackQuality) => void;
  onMaterialized: (track: Track) => void;
};

/**
 * Playback. The queue is the only record of the current song: every change
 * goes through `show`, and loading follows from the current entry.
 */
export function usePlayer({tracks, tracksById, playlists, ready, prefs, visualizing, onQuality, onMaterialized}: Options) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [queue, setQueue] = useState<QueueState>(() => createQueue([]));
  const queueRef = useRef(queue);
  /** The listener wants sound; true while a song is still loading. */
  const [playing, setPlaying] = useState(false);
  const wanted = useRef(false);
  const [busy, setBusy] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [device, setDevice] = useState<string | null>(null);
  const [comparing, setComparing] = useState(false);

  const loadedId = useRef<string | null>(null);
  const loading = useRef(false);
  /** Whether the next loaded song starts; null keeps the present state. */
  const intent = useRef<boolean | null>(null);
  /** Outdates a start that is still waiting when something newer happens. */
  const ticket = useRef(0);
  const failures = useRef(0);
  const pendingResume = useRef<ResumePoint | null>(null);
  const lastResumeSave = useRef(0);
  const graph = useRef<{context: AudioContext; chain: EnhancementChain; tap: GainNode | null} | null>(null);
  const graphPromise = useRef<Promise<void> | null>(null);

  const track = tracksById.get(currentId(queue) ?? "");
  const enhancer = prefs.enhancer ?? DEFAULT_ENHANCER;
  const level = prefs.muted ? 0 : volumeToGain(prefs.volume);
  const rate = prefs.playbackRate ?? 1;

  const setWanted = (value: boolean) => {
    wanted.current = value;
    setPlaying(value);
  };

  const pause = useEvent(() => {
    ticket.current += 1;
    setBusy(false);
    setWanted(false);
    audioRef.current?.pause();
  });

  const sleep = useSleepTimer({
    audioRef,
    getVolume: () => level,
    onSleep: () => {
      pause();
      toast.info("Sleep timer finished. Playback is paused.");
    },
  });

  // Loading the worklet is asynchronous. A new track or device may have
  // been selected before the graph becomes available.
  const configureGraph = useEvent((chain: EnhancementChain) => {
    chain.configure(enhancer, device);
    chain.setVolume(prefs.muted ? 0 : prefs.volume);
    chain.setTrack(track?.quality ?? null, reference.current);
    chain.setComparing(comparing);
  });

  /** Route the audio element through the enhancer. The element plays directly until this succeeds. */
  const buildGraph = useEvent(async () => {
    const audio = audioRef.current;
    if (!audio || graph.current) return;
    const context = new AudioContext({latencyHint: "playback"});
    // Without a user gesture the context stays suspended and would swallow the sound.
    await Promise.race([context.resume(), delay(1000)]);
    if (context.state !== "running") {
      void context.close();
      throw new Error("Audio processing could not be started.");
    }
    const chain = new EnhancementChain(context);
    chain.onReduction = limiterStore.set;
    await chain.loadLimiter(new URL("limiter-worklet.js", document.baseURI).href)
      .catch((cause: unknown) => console.warn("Limiter unavailable", cause));
    configureGraph(chain);
    context.createMediaElementSource(audio).connect(chain.input);
    chain.output.connect(context.destination);
    graph.current = {context, chain, tap: null};
  });

  const ensureGraph = useCallback(() => {
    graphPromise.current ??= buildGraph().catch((cause: unknown) => {
      graphPromise.current = null;
      throw cause;
    });
    return graphPromise.current.then(() => {
      const context = graph.current?.context;
      return context?.state === "suspended" ? context.resume() : undefined;
    });
  }, [buildGraph]);

  /** Typical loudness of the library, fixed for the duration of a song. */
  const libraryReference = useMemo(() => referenceLoudness(tracks), [tracks]);
  const reference = useRef(libraryReference);
  const leveledId = useRef<string | null>(null);
  useEffect(() => {
    const sameSong = leveledId.current === (track?.id ?? null);
    if (!sameSong) reference.current = libraryReference;
    leveledId.current = track?.id ?? null;
    graph.current?.chain.setTrack(track?.quality ?? null, reference.current, sameSong && wanted.current);
    // The reference is deliberately read at the start of a song only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.id, track?.quality]);

  useEffect(() => {
    graph.current?.chain.configure(enhancer, device);
    if (enhancer.enabled && playing) void ensureGraph().catch(() => undefined);
  }, [enhancer, device, playing, ensureGraph]);

  useEffect(() => {
    graph.current?.chain.setComparing(comparing);
  }, [comparing]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = level;
    graph.current?.chain.setVolume(prefs.muted ? 0 : prefs.volume);
    // The spectrum shows the music, not the volume setting.
    if (graph.current?.tap) graph.current.tap.gain.value = 1 / Math.max(0.01, level);
  }, [level, prefs.muted, prefs.volume]);

  useEffect(() => {
    if (!visualizing || !playing) return;
    void ensureGraph().then(() => {
      const current = graph.current;
      if (!current || current.tap) return;
      const tap = current.context.createGain();
      tap.gain.value = 1 / Math.max(0.01, audioRef.current?.volume ?? 1);
      const node = current.context.createAnalyser();
      node.fftSize = 4096;
      node.smoothingTimeConstant = 0;
      current.chain.output.connect(tap).connect(node);
      current.tap = tap;
      setAnalyser(node);
    }).catch(() => undefined);
  }, [visualizing, playing, ensureGraph]);

  const start = useEvent(async () => {
    const audio = audioRef.current;
    const song = tracksById.get(currentId(queueRef.current) ?? "");
    if (!audio || !song || loadedId.current !== song.id) return;
    ticket.current += 1;
    const mine = ticket.current;
    setWanted(true);
    const indicator = window.setTimeout(() => setBusy(true), 200);
    try {
      if (enhancer.enabled || graph.current) await ensureGraph().catch(() => undefined);
      if (enhancer.enabled && enhancer.matchLoudness && !song.quality && !song.unmeasurable && api.artwork) {
        const measured = api.artwork.trackAnalysis(song.id).then((quality) => {
          onQuality(song.id, quality);
          return quality;
        }).catch(() => null);
        const quality = await Promise.race([measured, delay(MEASURE_WAIT_MS)]);
        if (quality && mine === ticket.current) graph.current?.chain.setTrack(quality, reference.current);
      }
      if (mine !== ticket.current) return;
      await audio.play();
    } catch (cause) {
      // An unreadable file is reported by the element's error event.
      if (mine === ticket.current && (cause as {name?: string}).name === "NotAllowedError") setWanted(false);
    } finally {
      window.clearTimeout(indicator);
      if (mine === ticket.current) setBusy(false);
    }
  });

  /**
   * Make a queue current. `play` starts or pauses, undefined keeps the present
   * state; `restart` begins the song again when it is already loaded.
   */
  const show = useEvent((next: QueueState, play?: boolean, restart = false) => {
    queueRef.current = next;
    setQueue(next);
    const id = currentId(next);
    if (id !== null && id === loadedId.current) {
      intent.current = null;
      if (restart && audioRef.current) {
        audioRef.current.currentTime = 0;
        timeStore.set(0);
      }
      if (play) void start();
      else if (play === false) pause();
      return;
    }
    if (play !== undefined) intent.current = play;
  });

  const edit = useCallback((change: (queue: QueueState) => QueueState) => show(change(queueRef.current)), [show]);

  // Load the current song.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const play = intent.current ?? wanted.current;
    intent.current = null;
    ticket.current += 1;
    setBusy(false);
    if (!track) {
      loadedId.current = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      timeStore.set(0);
      setWanted(false);
      return;
    }
    const position = loadedId.current === track.id ? audio.currentTime : 0;
    if (track.mediaUrl.startsWith("client-audio:")) {
      // Songs stored in the browser are read on demand.
      audio.pause();
      setWanted(play);
      let cancelled = false;
      void clientLibrary.materialize(track.id).then((ready) => {
        if (cancelled) return;
        if (!ready) throw new Error("The song is no longer stored in this browser.");
        onMaterialized(ready);
      }).catch((cause: unknown) => {
        if (cancelled) return;
        setWanted(false);
        toast.error(errorText(cause));
      });
      return () => {
        cancelled = true;
      };
    }
    loadedId.current = track.id;
    loading.current = true;
    if (position > 0) pendingResume.current = {trackId: track.id, position};
    else timeStore.set(0);
    audio.src = track.mediaUrl;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
    if (play) void start();
    else setWanted(false);
    // Only a different song or file location may reload the element.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.id, track?.mediaUrl]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  }, [rate]);

  /** First load: continue with the queue of the last session. */
  const restore = useEvent((stored: PlayerPrefs, library: Track[]) => {
    if (queueRef.current.order.length || !library.length) return;
    const ids = library.map((item) => item.id);
    const fallback = createQueue(ids, {shuffle: stored.shuffle, repeat: stored.repeat, source: {kind: "library"}});
    const next = loadQueue(ids, fallback);
    if (stored.resumeBehavior !== "track") {
      const point = loadResumePoint();
      if (point?.trackId === currentId(next)) pendingResume.current = point;
    }
    show(next, false);
  });

  // Follow changes of the library and of the playlist that is playing.
  useEffect(() => {
    if (!ready) return;
    const current = queueRef.current;
    if (!current.order.length) return;
    const {source} = current;
    let next: QueueState;
    if (source?.kind === "playlist") {
      const playlist = playlists.find((item) => item.id === source.playlistId);
      next = playlist
        ? syncQueueToTrackIds(
          current,
          playlist.trackIds.filter((id) => tracksById.has(id)),
          {...source, name: playlist.name},
          tracksById.keys(),
        )
        : {...pruneQueueToTrackIds(current, tracksById.keys()), source: {kind: "list", name: source.name}};
    } else {
      next = pruneQueueToTrackIds(current, tracksById.keys());
    }
    if (next !== current) show(next);
  }, [playlists, tracksById, ready, show]);

  useEffect(() => {
    if (ready) saveQueue(queue);
  }, [queue, ready]);

  const saveResume = useEvent(() => {
    const audio = audioRef.current;
    if (!audio || !loadedId.current || pendingResume.current || prefs.resumeBehavior === "track") return;
    lastResumeSave.current = Date.now();
    saveResumePoint({trackId: loadedId.current, position: audio.currentTime});
  });

  const onEnded = useEvent(() => {
    if (sleep.mode?.type === "track") {
      sleep.setMode(null);
      pause();
      toast.info("Sleep timer finished. Playback stopped after this song.");
      return;
    }
    const result = onTrackEnded(queueRef.current);
    if (result.trackId) show(result.queue, true, true);
    else pause();
  });

  /** A missing or damaged file is named and, during playback, skipped. */
  const onError = useEvent(() => {
    const audio = audioRef.current;
    if (!audio?.error || !track || loadedId.current !== track.id) return;
    toast.error(`“${track.title}” cannot be played: the file is missing or damaged.`);
    if (!wanted.current) return;
    failures.current += 1;
    const result = skipNext(queueRef.current);
    if (result.trackId && result.trackId !== track.id && failures.current < MAX_FAILURES) show(result.queue, true);
    else {
      failures.current = 0;
      pause();
    }
  });

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const handlers: Array<[string, () => void]> = [
      ["loadedmetadata", () => {
        loading.current = false;
        const point = pendingResume.current;
        pendingResume.current = null;
        if (point?.trackId === loadedId.current && shouldResume(point.position, audio.duration)) {
          audio.currentTime = point.position;
          timeStore.set(point.position);
        }
      }],
      ["playing", () => {
        failures.current = 0;
        setBusy(false);
      }],
      ["waiting", () => {
        if (wanted.current) setBusy(true);
      }],
      ["play", () => setWanted(true)],
      ["pause", () => {
        timeStore.set(audio.currentTime);
        saveResume();
        // The system paused playback, for example because headphones were removed.
        if (audio.paused && !audio.ended && !loading.current) setWanted(false);
      }],
      ["seeked", () => timeStore.set(audio.currentTime)],
      ["timeupdate", () => {
        timeStore.set(audio.currentTime);
        if (Date.now() - lastResumeSave.current >= RESUME_SAVE_MS) saveResume();
      }],
      ["ended", onEnded],
      ["error", onError],
    ];
    for (const [name, handler] of handlers) audio.addEventListener(name, handler);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") saveResume();
      else timeStore.set(audio.currentTime);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("beforeunload", saveResume);
    return () => {
      for (const [name, handler] of handlers) audio.removeEventListener(name, handler);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("beforeunload", saveResume);
    };
  }, [onEnded, onError, saveResume]);

  // Measure the next song in advance, so that it starts at its final level without a wait.
  useEffect(() => {
    const next = tracksById.get(queue.order[queue.index + 1] ?? (queue.repeat === "all" ? queue.order[0] : ""));
    if (!playing || !next || next.quality || next.unmeasurable || !api.artwork || !enhancer.enabled) return;
    void api.artwork.trackAnalysis(next.id).then((quality) => onQuality(next.id, quality)).catch(() => undefined);
  }, [queue, playing, tracksById, enhancer.enabled, onQuality]);

  // The headphone correction follows the playback device.
  useEffect(() => {
    if (!api.outputDevice) return;
    const read = api.outputDevice;
    const update = () => void read().then(setDevice).catch(() => undefined);
    update();
    const timer = playing ? window.setInterval(update, 10_000) : undefined;
    navigator.mediaDevices?.addEventListener("devicechange", update);
    window.addEventListener("focus", update);
    return () => {
      window.clearInterval(timer);
      navigator.mediaDevices?.removeEventListener("devicechange", update);
      window.removeEventListener("focus", update);
    };
  }, [playing]);

  const playList = useEvent((ids: string[], options: {
    source: QueueSource;
    startId?: string;
    shuffle?: boolean;
  }) => {
    const available = ids.filter((id) => tracksById.has(id));
    if (!available.length) {
      toast.info("No songs are available to play.");
      return;
    }
    const {source, startId} = options;
    // Choosing the loaded song continues it within its new list.
    show(createQueue(available, {
      shuffle: options.shuffle ?? queueRef.current.shuffle,
      repeat: queueRef.current.repeat,
      startId,
      source,
      sourceLabel: source.kind === "library" ? "Library" : source.name,
    }), true, startId === undefined);
  });

  const toggle = useEvent(() => {
    if (!track) playList(tracks.filter((item) => !item.external).map((item) => item.id), {source: {kind: "library"}});
    else if (wanted.current) pause();
    else void start();
  });

  const next = useEvent(() => {
    const result = skipNext(queueRef.current);
    if (result.trackId) show(result.queue, undefined, true);
    else if (track) toast.info("This is the last song in the queue.");
  });

  const previous = useEvent(() => {
    const result = skipPrev(queueRef.current, audioRef.current?.currentTime ?? 0);
    show(result.queue, undefined, true);
  });

  const seekTo = useEvent((seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !track) return;
    const end = Number.isFinite(audio.duration) ? audio.duration : track.duration;
    const target = Math.max(0, Math.min(end, seconds));
    if (audio.readyState < 1) pendingResume.current = {trackId: track.id, position: target};
    else audio.currentTime = target;
    timeStore.set(target);
  });

  /** Position of what is audible now; wireless headphones play about 0.2 s behind the element. */
  const audiblePosition = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return 0;
    const context = graph.current?.context;
    const latency = audio.paused || !context ? 0 : (context.outputLatency || 0) + (context.baseLatency || 0);
    return Math.max(0, audio.currentTime - Math.min(0.6, latency) * audio.playbackRate);
  }, []);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    const session = navigator.mediaSession;
    const handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ["play", () => {
        if (!wanted.current) toggle();
      }],
      ["pause", pause],
      ["previoustrack", previous],
      ["nexttrack", next],
      ["seekto", (details) => {
        if (typeof details.seekTime === "number") seekTo(details.seekTime);
      }],
      ["seekbackward", (details) => seekTo(timeStore.get() - (details.seekOffset || 10))],
      ["seekforward", (details) => seekTo(timeStore.get() + (details.seekOffset || 10))],
    ];
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // The action is optional and unknown to this browser.
      }
    };
    for (const [action, handler] of handlers) set(action, handler);
    return () => {
      for (const [action] of handlers) set(action, null);
    };
  }, [next, pause, previous, seekTo, toggle]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = track
      ? new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album,
        artwork: isRealCover(track.coverUrl) ? [{src: track.coverUrl}] : undefined,
      })
      : null;
  }, [track]);

  // The system only needs the position when something changes, not on every tick.
  useEffect(() => {
    const audio = audioRef.current;
    if (!("mediaSession" in navigator) || !audio || !track) return;
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
    const publish = () => {
      const duration = Number.isFinite(audio.duration) ? audio.duration : track.duration;
      if (duration > 0) {
        navigator.mediaSession.setPositionState({
          duration, playbackRate: rate, position: Math.min(duration, audio.currentTime),
        });
      }
    };
    publish();
    audio.addEventListener("seeked", publish);
    audio.addEventListener("loadedmetadata", publish);
    return () => {
      audio.removeEventListener("seeked", publish);
      audio.removeEventListener("loadedmetadata", publish);
    };
  }, [track, playing, rate]);

  return {
    audioRef,
    queue,
    track,
    playing,
    busy,
    analyser,
    device,
    comparing,
    setComparing,
    sleep,
    reference: libraryReference,
    restore,
    show,
    edit,
    playList,
    toggle,
    pause,
    next,
    previous,
    seekTo,
    audiblePosition,
  };
}

export type PlayerApi = ReturnType<typeof usePlayer>;
