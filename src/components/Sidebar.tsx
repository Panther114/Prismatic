import {AudioLines, Clapperboard, Disc3, Library, ListMusic, Menu, Play, Plus, Settings, Shuffle, X} from "lucide-react";
import {memo} from "react";
import {plural} from "../lib/errors";
import type {Playlist, Track, View} from "../types";
import {PlaylistCover} from "./PlaylistCover";

const NAVIGATION = [
  {id: "library", label: "Library", icon: Library},
  {id: "playlists", label: "Playlists", icon: ListMusic},
  {id: "play", label: "Now playing", icon: Disc3},
  {id: "sound", label: "Sound", icon: AudioLines},
  {id: "studio", label: "Studio", icon: Clapperboard},
  {id: "settings", label: "Settings", icon: Settings},
] as const;

type Props = {
  view: View;
  /** Slide-in state on narrow windows. */
  open: boolean;
  playlists: Playlist[];
  tracksById: Map<string, Track>;
  openPlaylistId: string | null;
  loading: boolean;
  onView: (view: View) => void;
  onOpenPlaylist: (id: string) => void;
  onPlayPlaylist: (playlist: Playlist, shuffle: boolean) => void;
  onCreatePlaylist: () => void;
  onClose: () => void;
  onCollapse: () => void;
};

export const Sidebar = memo(function Sidebar(props: Props) {
  const {view, playlists, tracksById, openPlaylistId} = props;
  return (
    <aside className={`sidebar ${props.open ? "open" : ""}`}>
      <div className="brand-row">
        <button type="button" className="mobile-close" onClick={props.onClose} aria-label="Close navigation"><X size={18} /></button>
        <div className="brand">PRISMATIC<span className="brand-version">{__APP_VERSION__}</span></div>
        <button type="button" className="brand-menu" onClick={props.onCollapse} aria-label="Hide navigation" title="Hide navigation"><Menu size={17} /></button>
      </div>
      <nav className="primary-nav" aria-label="Primary navigation">
        {NAVIGATION.map(({id, label, icon: Icon}) => (
          <button type="button" key={id} className={view === id ? "active" : ""} aria-current={view === id ? "page" : undefined} onClick={() => props.onView(id)}>
            <Icon size={16} strokeWidth={1.7} />{label}
          </button>
        ))}
      </nav>
      <div className="library-heading">
        <span>Playlists</span>
        <button type="button" onClick={props.onCreatePlaylist} aria-label="Create playlist" title="Create playlist"><Plus size={16} /></button>
      </div>
      <div className="track-list sidebar-playlists custom-scroll">
        {playlists.map((playlist) => (
          <div className={`track-row playlist-side-row ${view === "playlists" && openPlaylistId === playlist.id ? "selected" : ""}`} key={playlist.id}>
            <button type="button" className="track-row-main" onClick={() => props.onOpenPlaylist(playlist.id)}>
              <PlaylistCover trackIds={playlist.trackIds} tracksById={tracksById} size={32} />
              <span className="track-copy"><strong>{playlist.name}</strong><small>{plural(playlist.trackIds.length, "song")}</small></span>
            </button>
            <div className="playlist-side-actions">
              <button type="button" className="icon-btn" disabled={!playlist.trackIds.length} onClick={() => props.onPlayPlaylist(playlist, false)} title="Play" aria-label={`Play ${playlist.name}`}>
                <Play size={14} fill="currentColor" />
              </button>
              <button type="button" className="icon-btn" disabled={!playlist.trackIds.length} onClick={() => props.onPlayPlaylist(playlist, true)} title="Shuffle" aria-label={`Shuffle ${playlist.name}`}>
                <Shuffle size={14} />
              </button>
            </div>
          </div>
        ))}
        {!props.loading && !playlists.length ? <p className="empty-library">No playlists</p> : null}
      </div>
    </aside>
  );
});
