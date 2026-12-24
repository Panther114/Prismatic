import {CloudUpload, FilePlus2, FolderOpen, FolderPlus, LoaderCircle, MicVocal, Tags, Play, Trash2} from "lucide-react";
import {memo, useState} from "react";
import {isTauri, removalDestination} from "../api";
import type {LibraryApi} from "../hooks/useLibrary";
import {DEFAULT_LYRICS} from "../lib/playerPrefs";
import type {PlayerPrefs, WatchFolder} from "../types";
import {BackupCard} from "./BackupCard";
import {SettingToggle} from "./SettingToggle";
import {UpdateSettingsCard} from "./UpdateSettingsCard";

type Props = {
  prefs: PlayerPrefs;
  onPrefs: (change: Partial<PlayerPrefs>) => void;
  cloudMode: boolean;
  musicDirectory: string;
  watchFolders: WatchFolder[];
  watchBusy: boolean;
  importing: boolean;
  songCount: number;
  folderDepth: number;
  onFolderDepth: (depth: number) => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onImportPath: LibraryApi["importFolder"];
  onAddWatchFolder: LibraryApi["addWatchFolder"];
  onBrowse: LibraryApi["browseFolder"];
  onRemoveWatchFolder: (folder: WatchFolder) => void;
  onClear: () => void;
  onRestored: () => Promise<void>;
  onError: (message: string) => void;
  onOpenUpdate: () => void;
};

export const SettingsView = memo(function SettingsView(props: Props) {
  const {prefs, cloudMode, importing, watchBusy, folderDepth} = props;
  const [importPath, setImportPath] = useState("");
  const [watchPath, setWatchPath] = useState("");

  const runImport = async () => {
    if (!importPath.trim() || importing) return;
    if (await props.onImportPath(importPath.trim(), folderDepth)) setImportPath("");
  };
  const watch = async (path: string | null) => {
    if (path?.trim() && await props.onAddWatchFolder(path.trim())) setWatchPath("");
  };

  return (
    <div className="utility-view import-view settings-view custom-scroll">
      <div className="utility-heading">
        <h1>Settings</h1>
        <p>{cloudMode
          ? "This page has no local library: songs are kept in this browser only."
          : "Playback, library folders, backup and updates."}</p>
      </div>

      <div className="settings-cards">
      <section className="watch-panel settings-card" aria-label="Playback">
        <div className="watch-panel-head">
          <Play size={16} />
          <div><strong>Playback</strong><span>The ? key lists all keyboard shortcuts.</span></div>
        </div>
        <SettingToggle
          label="Resume position"
          description="After a restart, the last song continues where it stopped."
          checked={prefs.resumeBehavior !== "track"}
          onChange={(checked) => props.onPrefs({resumeBehavior: checked ? "position" : "track"})}
        />
        <SettingToggle
          label="Full-quality visuals"
          description="Draws the live spectrum at the full frame rate and resolution of the screen. Off saves battery."
          checked={prefs.visualizerQuality !== "low"}
          onChange={(checked) => props.onPrefs({visualizerQuality: checked ? "high" : "low"})}
        />
      </section>

      <section className="watch-panel settings-card" aria-label="Lyrics">
        <div className="watch-panel-head">
          <MicVocal size={16} />
          <div>
            <strong>Lyrics</strong>
            <span>Lyrics stored in the audio file or in an LRC file beside it come first.</span>
          </div>
        </div>
        <SettingToggle
          label="Automatic lyrics"
          description={`Looks up missing lyrics when a song starts. Its title and first artist are sent to LRCLIB${isTauri ? " and NetEase Cloud Music" : ""}; the result is stored on this device.`}
          checked={(prefs.lyrics ?? DEFAULT_LYRICS).auto}
          onChange={(auto) => props.onPrefs({lyrics: {...DEFAULT_LYRICS, ...prefs.lyrics, auto}})}
        />
      </section>

      {isTauri ? (
        <section className="watch-panel settings-card" aria-label="Song details">
          <div className="watch-panel-head">
            <Tags size={16} />
            <div>
              <strong>Song details</strong>
              <span>Details stored in the audio file and edited details are kept. Audio files are not changed.</span>
            </div>
          </div>
          <SettingToggle
            label="Automatic song details"
            description="Looks up a missing artist, album or cover and corrects titles taken from file names or video sites. The title and artist are sent to Apple Music and NetEase Cloud Music."
            checked={prefs.autoDetails !== false}
            onChange={(autoDetails) => props.onPrefs({autoDetails})}
          />
        </section>
      ) : null}

      <section className="watch-panel settings-card import-panel" aria-label="Import">
        <div className="watch-panel-head">
          <CloudUpload size={16} />
          <div>
            <strong>Import</strong>
            <span>Copies audio files into the library: MP3, WAV, FLAC, M4A, AAC, OGG and Opus. Files can also be dropped anywhere in the window.</span>
          </div>
        </div>
        <div className="import-actions">
          <button type="button" className="secondary-button" disabled={importing} onClick={props.onImportFiles}>
            {importing ? <LoaderCircle className="spin" size={14} /> : <FilePlus2 size={14} />}{importing ? "Importing…" : "Add files…"}
          </button>
          <button type="button" className="secondary-button" disabled={importing} onClick={props.onImportFolder}><FolderPlus size={14} />Add folder…</button>
          <label className="import-depth" title="0 reads only the folder itself; each level adds one layer of subfolders.">
            Subfolder levels
            <input
              type="number"
              min={0}
              max={16}
              value={folderDepth}
              onChange={(event) => props.onFolderDepth(Math.max(0, Math.min(16, Math.round(Number(event.target.value)) || 0)))}
            />
          </label>
        </div>
        {!cloudMode ? (
          <div className="watch-add-row import-path-row">
            <input
              value={importPath}
              onChange={(event) => setImportPath(event.target.value)}
              placeholder="Folder path, for example D:\Music\Albums"
              aria-label="Folder path to import"
              onKeyDown={(event) => {
                if (event.key === "Enter") void runImport();
              }}
            />
            <button type="button" className="secondary-button" disabled={importing || !importPath.trim()} onClick={() => void runImport()}>Import path</button>
          </div>
        ) : null}
        {props.musicDirectory ? <p className="save-hint mono import-destination">Library folder: {props.musicDirectory}</p> : null}
      </section>

      {!cloudMode ? (
        <section className="watch-panel settings-card" aria-label="Watched folders">
          <div className="watch-panel-head">
            <FolderPlus size={16} />
            <div>
              <strong>Watched folders</strong>
              <span>New files in these folders and their subfolders appear in the library without being copied.</span>
            </div>
          </div>
          <div className="watch-add-row">
            <input
              value={watchPath}
              onChange={(event) => setWatchPath(event.target.value)}
              placeholder="Folder path, for example D:\Music\Collection"
              aria-label="Folder path to watch"
              onKeyDown={(event) => {
                if (event.key === "Enter") void watch(watchPath);
              }}
            />
            <button type="button" className="secondary-button" disabled={watchBusy || !watchPath.trim()} onClick={() => void watch(watchPath)}>Add</button>
            <button type="button" className="secondary-button" disabled={watchBusy} onClick={() => void props.onBrowse().then(watch)}>Browse…</button>
          </div>
          {props.watchFolders.length ? (
            <ul className="watch-list">
              {props.watchFolders.map((folder) => (
                <li className="watch-item" key={folder.id}>
                  <FolderOpen size={15} />
                  <span className="track-copy"><strong>{folder.label}</strong><small>{folder.path}</small></span>
                  <button type="button" className="track-remove" title="Stop watching…" aria-label={`Stop watching ${folder.label}`} disabled={watchBusy} onClick={() => props.onRemoveWatchFolder(folder)}>
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {isTauri ? <BackupCard onRestored={props.onRestored} onError={props.onError} /> : null}
      <UpdateSettingsCard onOpenDialog={props.onOpenUpdate} />

      <section className="watch-panel settings-card danger-card" aria-label="Clear library">
        <div className="watch-panel-head">
          <Trash2 size={16} />
          <div>
            <strong>Clear library</strong>
            <span>{cloudMode
              ? "Removes every song and playlist from this browser."
              : `Removes every song, playlist and watched folder. Copied files go to ${removalDestination}; watched folders keep their files.`}</span>
          </div>
        </div>
        <button type="button" className="secondary-button danger" disabled={!props.songCount} onClick={props.onClear}>Clear library…</button>
      </section>
      </div>
    </div>
  );
});
