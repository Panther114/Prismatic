import {useEffect, useMemo, useRef, useState} from "react";
import {Menu} from "lucide-react";
import {api, isTauri, removalDestination} from "./api";
import type {LyricsPrefs, View, Playlist, Track} from "./types";
import {Sidebar} from "./components/Sidebar";
import {LibraryView} from "./components/LibraryView";
import {PlaylistView} from "./components/PlaylistView";
import {PersistentPlayer} from "./components/PersistentPlayer";
import {QueueDrawer} from "./components/QueueDrawer";
import {CoverMenu} from "./components/CoverMenu";
import {CoverDialog} from "./components/CoverDialog";
import {TrackContextMenu} from "./components/TrackContextMenu";
import {EditTracksDialog} from "./components/EditTracksDialog";
import {NowPlayingView} from "./components/NowPlayingView";
import {SettingsView} from "./components/SettingsView";
import {SoundView} from "./components/SoundView";
import {StudioView} from "./components/StudioView";
import {DropOverlay} from "./components/DropOverlay";
import {ShortcutsDialog} from "./components/ShortcutsDialog";
import {LyricsDialog} from "./components/LyricsDialog";
import {UpdateDialog} from "./components/UpdateDialog";
import {ToastHost} from "./components/ToastHost";
import {ConfirmDialog, type Confirmation} from "./components/Dialog";
import type {Collection} from "./components/LibraryView";
import type {CoverMenuState} from "./components/CoverMenu";
import type {ContextMenuState} from "./components/TrackContextMenu";
import {usePrefs} from "./hooks/usePrefs";
import {useLibrary} from "./hooks/useLibrary";
import {usePlayer} from "./hooks/usePlayer";
import {useEvent} from "./hooks/useEvent";
import {useLyrics} from "./hooks/useLyrics";
import {useSongDetails} from "./hooks/useSongDetails";
import {useExports} from "./hooks/useExports";
import {useExternalFiles} from "./hooks/useExternalFiles";
import {TrackActionsContext, type TrackActions} from "./lib/trackActions";
import {DEFAULT_ENHANCER} from "./lib/enhancerSettings";
import {setCompactPlayer} from "./lib/compactPlayer";
import {playlistStore} from "./lib/playlists";
import {importPlaylistZip, exportPlaylistZip} from "./lib/playlistZip";
import {loadRecent, pushRecent, saveRecent} from "./lib/history";
import {toast} from "./lib/toast";
import {errorText, plural} from "./lib/errors";
import {resolveShortcut, digitSeekRatio} from "./lib/shortcuts";
import {DEFAULT_LYRICS, normalizeRate} from "./lib/playerPrefs";
import {timeStore} from "./lib/timeStore";
import {
  clearUpcoming,
  createQueue,
  cycleRepeat,
  enqueueLast,
  enqueueNext,
  jumpToIndex,
  removeFromQueue,
  reorderQueue,
  setRepeat,
  setShuffle,
} from "./lib/playbackQueue";

const report = (cause: unknown) => {
  toast.error(errorText(cause));
};
export default function App() {
  const {prefs, patch, load} = usePrefs();
  const library = useLibrary({loadPrefs: load});
  const {libraryTracks: tracks, tracksById, playlists, favoriteIds, importing, ready, cloudMode} = library;
  const [view, setView] = useState<View>("library");
  const player = usePlayer({
    ...library,
    prefs,
    visualizing: view === "play",
    onQuality: library.setQuality,
    onMaterialized: (t) => library.mergeTracks([t]),
  });
  const {queue, track, playing} = player;
  const exports = useExports();
  const lyricsPrefs = prefs.lyrics ?? DEFAULT_LYRICS;
  const patchLyrics = useEvent((change: Partial<LyricsPrefs>) => patch({lyrics: {...lyricsPrefs, ...change}}));
  const lyrics = useLyrics({
    track,
    next: tracksById.get(queue.order[queue.index + 1] ?? ""),
    playing,
    online: ready && lyricsPrefs.auto,
  });
  useSongDetails({
    tracks,
    ready,
    enabled: prefs.autoDetails !== false,
    lyrics: lyricsPrefs.auto,
    onTracks: library.mergeTracks,
  });
  const [choosingLyrics, setChoosingLyrics] = useState(false);
  const enhancer = prefs.enhancer ?? DEFAULT_ENHANCER;
  const [recent, setRecent] = useState(loadRecent);
  const [query, setQuery] = useState("");
  const [collection, setCollection] = useState<Collection | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [createRequest, setCreateRequest] = useState(0);
  const [sidebar, setSidebar] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [update, setUpdate] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [depth, setDepth] = useState(0);
  const [confirmation, confirm] = useState<Confirmation | null>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [cover, setCover] = useState<CoverMenuState | null>(null);
  const [editing, setEditing] = useState<string[]>([]);
  const [art, setArt] = useState<{track: Track; mode: "search" | "crop"; image?: string} | null>(null);
  const [zipBusy, setZipBusy] = useState(false);
  const [zipStatus, setZipStatus] = useState("");
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const refresh = useEvent(async () => {
    const result = await library.refresh();
    player.restore(result.prefs, result.tracks);
  });
  const started = useRef(false);
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      void refresh().catch(report);
    }
  }, [refresh]);
  useEffect(() => {
    if (!ready || document.documentElement.classList.contains("compact-player-mode") === !!prefs.compactPlayer) return;
    void setCompactPlayer(!!prefs.compactPlayer).catch(report);
  }, [ready, prefs.compactPlayer]);
  useEffect(() => {
    if (playing && track && !track.external) setRecent((ids) => pushRecent(ids, track.id));
  }, [playing, track?.id]);
  useEffect(() => saveRecent(recent), [recent]);
  const navigate = useEvent((next: View) => {
    setView(next);
    setSidebar(false);
    setQueueOpen(false);
    if (next !== "playlists") setCreateRequest(0);
    if (prefs.compactPlayer) patch({compactPlayer: false});
  });
  const actions = useMemo<TrackActions>(
    () => ({
      openTrackMenu(ids, e, options) {
        e.preventDefault();
        e.stopPropagation();
        setCover(null);
        setMenu({ids, x: e.clientX, y: e.clientY, ...options});
      },
      openCoverMenu(track, e) {
        e.preventDefault();
        e.stopPropagation();
        setMenu(null);
        setCover({track, x: e.clientX, y: e.clientY});
      },
      editDetails: setEditing,
      editCover(track, mode = "search") {
        setArt({track, mode});
      },
      canEditCovers: !!api.artwork,
      openCollection(kind, name) {
        setQuery("");
        setCollection({kind, name});
        patch({libraryMode: kind === "artist" ? "artists" : "albums"});
        navigate("library");
      },
    }),
    [navigate, patch],
  );
  const importFiles = useEvent(() => {
    if (isTauri) void library.importFiles();
    else files.current?.click();
  });
  const importFolder = useEvent(async () => {
    if (!isTauri) {
      folder.current?.click();
      return;
    }
    const path = await library.browseFolder();
    if (path) await library.importFolder(path, depth);
  });
  useExternalFiles({
    ready,
    onDragging: setDragging,
    onDropFiles: library.importFiles,
    onDropPaths: (paths) => library.importPaths(paths, depth),
    onOpen: async (paths) => {
      const opened = await library.openExternal(paths);
      if (opened.length)
        player.show(
          createQueue(
            opened.map((t) => t.id),
            {source: {kind: "list", name: "Opened files"}, repeat: queue.repeat},
          ),
          true,
          true,
        );
    },
  });
  const remove = useEvent((ids: string[]) =>
    confirm({
      title: "Song removal",
      body:
        plural(ids.length, "song") +
        " will be removed from the library and playlists. " +
        (cloudMode
          ? "Browser copies will be deleted permanently."
          : isTauri
            ? `Library files will move to ${removalDestination}. Watched files will stay on disk.`
            : "Managed files will move to the removed folder."),
      danger: true,
      confirmLabel: "Remove",
      onConfirm: () => library.removeTracks(ids),
    }),
  );
  const playNext = useEvent((ids: string[]) => {
    player.edit((q) => enqueueNext(q, ids));
    toast.info("Queued next · " + plural(ids.length, "song"));
  });
  const addQueue = useEvent((ids: string[]) => {
    player.edit((q) => enqueueLast(q, ids));
    toast.info("Added to queue · " + plural(ids.length, "song"));
  });
  const playPlaylist = useEvent((list: Playlist, ids: string[], options: {startId?: string; shuffle?: boolean}) => {
    const original = list.trackIds.filter((id) => tracksById.has(id));
    const same = original.length === ids.length && original.every((id, i) => ids[i] === id);
    player.playList(ids, {
      source: same ? {kind: "playlist", name: list.name, playlistId: list.id} : {kind: "list", name: list.name},
      ...options,
    });
  });
  const zip = async (list?: Playlist) => {
    setZipBusy(true);
    try {
      if (list) {
        const result = await exportPlaylistZip(list, tracks, setZipStatus);
        setZipStatus("Saved " + result.path);
      } else {
        const result = await importPlaylistZip({
          onProgress: setZipStatus,
          refreshTracks: async () => {
            const songs = await api.tracks();
            library.mergeTracks(songs);
            return songs;
          },
        });
        await library.editPlaylists(async () => playlistStore.list());
        setOpenId(result.playlist.id);
        setZipStatus("Imported " + plural(result.imported, "song") + " · " + result.skipped + " skipped");
      }
    } catch (e) {
      setZipStatus("");
      if (!/cancel/i.test(errorText(e))) report(e);
    } finally {
      setZipBusy(false);
    }
  };
  const shuffle = () => {
    const value = !queue.shuffle;
    player.edit((q) => setShuffle(q, value));
    patch({shuffle: value});
  };
  const repeat = () => {
    const value = cycleRepeat(queue.repeat);
    player.edit((q) => setRepeat(q, value));
    patch({repeat: value});
  };
  const mute = () => patch({muted: !prefs.muted});
  const volume = (value: number) => patch({volume: Math.min(1, Math.max(0, value)), muted: false});
  const rate = (value: number) => patch({playbackRate: normalizeRate(value)});
  const toggleLyrics = () => {
    if (view === "play") patchLyrics({shown: !lyricsPrefs.shown});
    else {
      patchLyrics({shown: true});
      navigate("play");
    }
  };
  const toggleQueue = () => setQueueOpen((v) => !v);
  const keydown = useEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || document.querySelector('[role="dialog"],[role="menu"]')) return;
    const target = e.target as HTMLElement;
    if (target.isContentEditable || target.closest("input:not([type=range],[type=checkbox]),textarea,select")) return;
    // Focused controls keep only the keys they use themselves.
    if (target.matches("input[type=range]") && /^(Arrow|Home|End|Page)/.test(e.key)) return;
    if (target.matches("input[type=checkbox]") && e.code === "Space") return;
    const digit = digitSeekRatio(e);
    if (digit !== null && track) {
      e.preventDefault();
      player.seekTo(track.duration * digit);
      return;
    }
    const action = resolveShortcut(e);
    if (!action) return;
    e.preventDefault();
    if (e.repeat && !/^(seek|volume|speed)/.test(action)) return;
    switch (action) {
      case "playPause":
        player.toggle();
        break;
      case "next":
        player.next();
        break;
      case "prev":
        player.previous();
        break;
      case "seekForward":
      case "seekBack":
      case "seekForwardLong":
      case "seekBackLong":
        player.seekTo(timeStore.get() + (action.includes("Back") ? -1 : 1) * (action.endsWith("Long") ? 30 : 5));
        break;
      case "volumeUp":
      case "volumeDown":
        volume(prefs.volume + (action === "volumeUp" ? 0.03 : -0.03));
        break;
      case "speedUp":
      case "speedDown":
        rate((prefs.playbackRate ?? 1) + (action === "speedUp" ? 0.05 : -0.05));
        break;
      case "mute":
        mute();
        break;
      case "shuffle":
        shuffle();
        break;
      case "repeat":
        repeat();
        break;
      case "enhancer":
        patch({enhancer: {...enhancer, enabled: !enhancer.enabled}});
        break;
      case "compare":
        player.setComparing(true);
        break;
      case "queue":
        toggleQueue();
        break;
      case "lyrics":
        if (track) toggleLyrics();
        break;
      case "search":
        navigate("library");
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".library-search-v2 input")?.focus());
        break;
      case "import":
        importFiles();
        break;
      case "help":
        setHelp(true);
        break;
      case "nowPlaying":
        navigate("play");
        break;
      default:
        navigate(action);
    }
  });
  useEffect(() => {
    const release = () => player.setComparing(false);
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "c") release();
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, [keydown, player.setComparing]);
  const selected = (ids: string[]) => ids.flatMap((id) => tracksById.get(id) ?? []);
  const queueActions = {
    onPlayNext: playNext,
    onAddToQueue: addQueue,
    onRemove: remove,
    onToggleFavorite: library.toggleFavorites,
  };
  return (
    <TrackActionsContext.Provider value={actions}>
      <main className={"app-shell player-visible" + (collapsed ? " sidebar-hidden" : "")}>
        <audio ref={player.audioRef} crossOrigin="anonymous" preload="metadata" />
        <input
          hidden
          type="file"
          multiple
          accept="audio/*,.flac,.m4a,.opus"
          ref={files}
          onChange={(e) => {
            void library.importFiles(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        <input
          hidden
          type="file"
          multiple
          ref={(el) => {
            folder.current = el;
            el?.setAttribute("webkitdirectory", "");
          }}
          onChange={(e) => {
            void library.importFiles(
              Array.from(e.target.files ?? []).filter((f) => f.webkitRelativePath.split("/").length <= depth + 2),
            );
            e.target.value = "";
          }}
        />
        <Sidebar
          view={view}
          open={sidebar}
          playlists={playlists}
          tracksById={tracksById}
          openPlaylistId={openId}
          loading={!ready}
          onView={navigate}
          onClose={() => setSidebar(false)}
          onCollapse={() => setCollapsed(true)}
          onOpenPlaylist={(id) => {
            setOpenId(id);
            navigate("playlists");
          }}
          onPlayPlaylist={(pl, shuffle) => playPlaylist(pl, pl.trackIds.filter((id) => tracksById.has(id)), {shuffle})}
          onCreatePlaylist={() => {
            navigate("playlists");
            setCreateRequest((v) => v + 1);
          }}
        />
        <section className="workspace">
          {collapsed && (
            <button className="sidebar-restore" onClick={() => setCollapsed(false)} aria-label="Show navigation">
              <Menu size={17} />
            </button>
          )}
          <header className="mobile-header">
            <button onClick={() => setSidebar(true)} aria-label="Open navigation">
              <Menu />
            </button>
            <span>PRISMATIC</span>
          </header>
          {view === "library" && (
            <LibraryView
              tracks={tracks}
              selectedId={track?.id ?? ""}
              loading={!ready}
              importing={importing}
              query={query}
              mode={prefs.libraryMode ?? "songs"}
              sort={prefs.librarySort ?? "title"}
              direction={prefs.librarySortDirection ?? "asc"}
              collection={collection}
              favoriteIds={favoriteIds}
              recentIds={recent}
              onQuery={setQuery}
              onMode={(mode) => {
                setCollection(null);
                patch({libraryMode: mode});
              }}
              onSort={(librarySort, librarySortDirection) => patch({librarySort, librarySortDirection})}
              onCollection={setCollection}
              onPlay={(ids, startId, source) => player.playList(ids, {startId, source})}
              onImportFiles={importFiles}
              onImportFolder={importFolder}
              {...queueActions}
            />
          )}

          {view === "playlists" && (
            <PlaylistView
              playlists={playlists}
              tracks={tracks}
              tracksById={tracksById}
              openId={openId}
              onOpen={setOpenId}
              onCreate={async (name, ids) => {
                const created = await library.editPlaylists(() => playlistStore.create(name, ids));
                if (!created) throw new Error("The playlist could not be created.");
                setOpenId(created.id);
              }}
              onSave={async (id, name, trackIds) => {
                if (!(await library.editPlaylists(() => playlistStore.update(id, {name, trackIds}))))
                  throw new Error("The playlist could not be saved.");
              }}
              onEditTracks={(id, change) => library.editPlaylists(() => playlistStore.editTracks(id, change))}
              onDelete={(pl) =>
                confirm({
                  title: "Playlist removal",
                  body: "“" + pl.name + "” will be deleted. Its songs will remain in the library.",
                  confirmLabel: "Delete",
                  danger: true,
                  onConfirm: () => library.editPlaylists(() => playlistStore.remove(pl.id)),
                })
              }
              onPlay={playPlaylist}
              onExport={(pl) => {
                navigate("studio");
                void exports.start(pl.name, selected(pl.trackIds), true);
              }}
              onExportZip={isTauri ? zip : undefined}
              onImportZip={isTauri ? () => zip() : undefined}
              zipBusy={zipBusy}
              zipStatus={zipStatus}
              exporting={!!exports.running}
              createRequest={createRequest}
              currentTrackId={track?.id}
              playing={playing}
            />
          )}
          {view === "play" && (
            <NowPlayingView
              track={track}
              playing={playing}
              analyser={player.analyser}
              quality={prefs.visualizerQuality ?? "high"}
              lyrics={lyrics}
              lyricsPrefs={lyricsPrefs}
              onLyricsPrefs={patchLyrics}
              onChooseLyrics={() => setChoosingLyrics(true)}
              position={player.audiblePosition}
              onSeek={player.seekTo}
            />
          )}
          {view === "studio" && <StudioView track={track} exports={exports} cloudMode={cloudMode} />}
          {view === "sound" && (
            <SoundView
              settings={enhancer}
              onChange={(change) => patch({enhancer: {...enhancer, ...change}})}
              track={track}
              volume={prefs.volume}
              device={player.device}
              reference={player.reference}
              measured={tracks.filter((t) => t.quality).length}
              total={tracks.length}
              canMeasure={isTauri}
              comparing={player.comparing}
              onCompare={player.setComparing}
            />
          )}
          {view === "settings" && (
            <SettingsView
              prefs={prefs}
              onPrefs={patch}
              cloudMode={cloudMode}
              musicDirectory={library.musicDirectory}
              watchFolders={library.watchFolders}
              watchBusy={library.watchBusy}
              importing={importing}
              songCount={tracks.length}
              folderDepth={depth}
              onFolderDepth={setDepth}
              onImportFiles={importFiles}
              onImportFolder={importFolder}
              onImportPath={library.importFolder}
              onAddWatchFolder={library.addWatchFolder}
              onBrowse={library.browseFolder}
              onRemoveWatchFolder={(f) =>
                confirm({
                  title: "Watched folder removal",
                  body: f.path + " will no longer be monitored. The original files will remain on disk.",
                  confirmLabel: "Remove",
                  onConfirm: () => library.removeWatchFolder(f.id),
                })
              }
              onClear={() =>
                confirm({
                  title: "Library removal",
                  danger: true,
                  body:
                    "All songs, playlists and watched folders will be removed. " +
                    (cloudMode
                      ? "Browser copies will be permanently deleted."
                      : isTauri
                        ? `Managed files will move to ${removalDestination}. Watched files will remain on disk.`
                        : "Managed files will be removed from the library folder."),
                  confirmLabel: "Clear library",
                  onConfirm: async () => {
                    player.pause();
                    await library.clear();
                    setRecent([]);
                    setCollection(null);
                    setOpenId(null);
                  },
                })
              }
              onRestored={refresh}
              onError={report}
              onOpenUpdate={() => setUpdate(true)}
            />
          )}
        </section>
        {queueOpen && (
          <QueueDrawer
            queue={queue}
            tracksById={tracksById}
            onClose={() => setQueueOpen(false)}
            onPlay={(i) => player.show(jumpToIndex(queue, i), true, true)}
            onRemove={(i) => player.edit((q) => removeFromQueue(q, i))}
            onMove={(a, b) => player.edit((q) => reorderQueue(q, a, b))}
            onClearUpcoming={() => player.edit(clearUpcoming)}
          />
        )}
        <PersistentPlayer
          track={track}
          playing={playing}
          busy={player.busy}
          favorite={!!track && favoriteIds.has(track.id)}
          enhanced={enhancer.enabled}
          queueOpen={queueOpen}
          volume={prefs.volume}
          muted={prefs.muted}
          shuffle={queue.shuffle}
          repeat={queue.repeat}
          compact={!!prefs.compactPlayer}
          rate={prefs.playbackRate ?? 1}
          sleep={player.sleep.mode}
          onRate={rate}
          onSleep={player.sleep.setMode}
          onTogglePlay={player.toggle}
          onPrev={player.previous}
          onNext={player.next}
          onSeek={player.seekTo}
          onVolume={volume}
          onToggleMute={mute}
          onToggleShuffle={shuffle}
          onCycleRepeat={repeat}
          onOpenNowPlaying={() => navigate("play")}
          onToggleFavorite={() => track && library.toggleFavorites([track.id])}
          onOpenSound={() => navigate("sound")}
          onToggleQueue={toggleQueue}
          lyricsOpen={view === "play" && lyricsPrefs.shown}
          onToggleLyrics={toggleLyrics}
          onToggleCompact={() => patch({compactPlayer: !prefs.compactPlayer})}
        />
        <DropOverlay visible={dragging} />
        <ToastHost />
        {choosingLyrics && track && <LyricsDialog key={track.id} track={track} lyrics={lyrics} onClose={() => setChoosingLyrics(false)} />}
        {help && <ShortcutsDialog onClose={() => setHelp(false)} />}
        <UpdateDialog forceOpen={update} onClose={() => setUpdate(false)} />
        {confirmation && <ConfirmDialog {...confirmation} onClose={() => confirm(null)} />}
        {menu && (
          <TrackContextMenu
            menu={menu}
            tracksById={tracksById}
            playlists={playlists}
            favoriteIds={favoriteIds}
            canReveal={!!api.reveal}
            onClose={() => setMenu(null)}
            onPlay={(id) => player.playList([id], {source: {kind: "list", name: "Selection"}, startId: id})}
            {...queueActions}
            onAddToPlaylist={library.addToPlaylist}
            onReveal={(t) => t.mediaPath && api.reveal?.(t.mediaPath).catch(report)}
          />
        )}
        {cover && (
          <CoverMenu
            menu={cover}
            onClose={() => setCover(null)}
            onSearch={(t) => actions.editCover(t)}
            onCrop={(t) => actions.editCover(t, "crop")}
            onChooseFile={(t) =>
              api.artwork
                ?.pickImageFile()
                .then((image) => {
                  if (image) setArt({track: t, mode: "crop", image});
                })
                .catch(report)
            }
            onRestore={(t) =>
              api.artwork
                ?.resetTrackCover(t.id)
                .then((updated) => library.mergeTracks([updated]))
                .catch(report)
            }
          />
        )}
        {art && (
          <CoverDialog
            track={art.track}
            initialMode={art.mode}
            initialImage={art.image}
            onClose={() => setArt(null)}
            onSaved={(t) => {
              library.mergeTracks([t]);
              setArt(null);
            }}
          />
        )}
        {editing.length > 0 && (
          <EditTracksDialog tracks={selected(editing)} onClose={() => setEditing([])} onSave={library.updateTracks} />
        )}
      </main>
    </TrackActionsContext.Provider>
  );
}
