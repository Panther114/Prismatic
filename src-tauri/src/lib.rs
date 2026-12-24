use lofty::{
    file::{AudioFile, TaggedFileExt},
    prelude::Accessor,
    probe::Probe,
};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use walkdir::{DirEntry, WalkDir};

mod analysis;
mod backup;
mod covers;
mod details;
mod device;
mod exports;
mod lyrics;
mod recycle;
mod scan;
mod state;
mod tags;

use scan::scan_tracks;

static GENERATION: AtomicU64 = AtomicU64::new(1);
const AUDIO_EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus"];

#[derive(Debug, Clone)]
struct LibraryPaths {
    data_root: PathBuf,
    music_directory: PathBuf,
    state_directory: PathBuf,
    output_directory: PathBuf,
}

struct WatcherState(Mutex<RecommendedWatcher>);

impl LibraryPaths {
    fn resolve() -> Result<Self, String> {
        let home = dirs::home_dir().ok_or("Could not resolve your home directory")?;
        let data_root = std::env::var_os("PRISMATIC_DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("Music").join("Prismatic"));
        let music_directory = std::env::var_os("PRISMATIC_MUSIC_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| data_root.clone());
        let paths = Self {
            state_directory: data_root.join(".prismatic"),
            output_directory: data_root.join("output"),
            data_root,
            music_directory,
        };
        fs::create_dir_all(&paths.music_directory).map_err(display_err)?;
        fs::create_dir_all(&paths.state_directory).map_err(display_err)?;
        fs::create_dir_all(&paths.output_directory).map_err(display_err)?;
        Ok(paths)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WatchFolder {
    id: String,
    path: String,
    label: String,
    enabled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Settings {
    watch_folders: Vec<WatchFolder>,
    hidden: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Override {
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    album: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopTrack {
    id: String,
    source_id: String,
    file_name: String,
    relative_path: String,
    folder: String,
    media_path: String,
    cover_path: Option<String>,
    title: String,
    artist: String,
    album: String,
    duration: f64,
    bitrate: Option<u32>,
    format: String,
    /// Measured quality and loudness; None until the background analyzer reaches the track.
    quality: Option<analysis::TrackAnalysis>,
    /// True when the artwork was set in Prismatic rather than embedded in the file.
    custom_cover: bool,
    /// The analyzer cannot decode this file.
    unmeasurable: bool,
    /// When the file joined the library, in milliseconds since the epoch.
    added_at: u64,
    /// Opened from elsewhere without being copied into the library.
    external: bool,
    /// Which details the file lacks; None for songs outside the library.
    lookup: Option<details::Lookup>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct HealthInfo {
    ok: bool,
    name: &'static str,
    mode: &'static str,
    client_export: bool,
    desktop: bool,
    version: &'static str,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryMeta {
    generation: u64,
    /// Problems found and repaired in the background, reported once.
    notices: Vec<String>,
    watch_folders: Vec<WatchFolder>,
    music_directory: String,
    data_root: String,
    mode: &'static str,
    client_export: bool,
    shared_library: bool,
    offline_only: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryClearResult {
    tracks: Vec<DesktopTrack>,
    playlists: Vec<Playlist>,
    watch_folders: Vec<WatchFolder>,
    deleted_managed_files: usize,
    preserved_external_files: usize,
    failed_managed_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Playlist {
    id: String,
    name: String,
    track_ids: Vec<String>,
    /// "favorites" marks the built-in favourites list; its name is only a label.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    created_at: String,
    updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PlayerPrefs {
    schema_version: u8,
    shuffle: bool,
    repeat: String,
    volume: f64,
    muted: bool,
    playback_rate: f64,
    visualizer_quality: String,
    resume_behavior: String,
    library_mode: String,
    library_sort: String,
    compact_player: bool,
    /// Everything else, including the sound settings, belongs to the window.
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}

impl Default for PlayerPrefs {
    fn default() -> Self {
        Self {
            schema_version: 4,
            shuffle: false,
            repeat: "off".into(),
            volume: 0.86,
            muted: false,
            playback_rate: 1.0,
            visualizer_quality: "high".into(),
            resume_behavior: "position".into(),
            library_mode: "songs".into(),
            library_sort: "title".into(),
            compact_player: false,
            extra: Default::default(),
        }
    }
}

fn display_err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn ensure_managed_path<'a>(managed_root: &Path, target: &'a Path) -> Result<&'a Path, String> {
    target
        .strip_prefix(managed_root)
        .map_err(|_| "Refusing to delete a file outside Prismatic's managed library".to_string())
}

fn sha1_hex(input: &str) -> String {
    format!("{:x}", Sha1::digest(input.as_bytes()))
}

fn sha1_bytes(input: &[u8]) -> String {
    format!("{:x}", Sha1::digest(input))
}

fn sha1_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(display_err)?;
    let mut hasher = Sha1::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(display_err)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn source_id(path: &Path) -> String {
    sha1_hex(&path.to_string_lossy().to_lowercase())[..10].to_owned()
}

fn track_id(source: &str, relative: &str) -> String {
    let normalized = relative.replace('\\', "/").to_lowercase();
    sha1_hex(&format!("{source}:{normalized}"))[..14].to_owned()
}

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| AUDIO_EXTENSIONS.contains(&value.to_lowercase().as_str()))
        .unwrap_or(false)
}

fn include_entry(entry: &DirEntry) -> bool {
    let name = entry.file_name().to_string_lossy();
    if entry.depth() == 0 {
        return true;
    }
    if name.starts_with('.') {
        return false;
    }
    !matches!(
        name.to_lowercase().as_str(),
        "output" | "node_modules" | "dist" | "release" | "release-build"
    )
}

/// Read a cache file; anything unusable counts as absent.
fn read_cache<T: for<'a> Deserialize<'a> + Default>(path: &Path) -> T {
    fs::read(path)
        .ok()
        .and_then(|value| serde_json::from_slice(&value).ok())
        .unwrap_or_default()
}

/// Run file work on a worker thread so the window never waits for it.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(display_err)?
}

fn image_extension(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"\x89PNG") {
        "png"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "webp"
    } else if bytes.starts_with(b"GIF8") {
        "gif"
    } else {
        "jpg"
    }
}

fn cached_cover(paths: &LibraryPaths, id: &str, bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return None;
    }
    let directory = paths.state_directory.join("covers");
    fs::create_dir_all(&directory).ok()?;
    let ext = image_extension(bytes);
    let file = directory.join(format!("{id}.{ext}"));
    // Refresh when missing or when embedded art changed (size mismatch is a cheap proxy).
    let needs_write = match fs::metadata(&file) {
        Ok(meta) => meta.len() as usize != bytes.len(),
        Err(_) => true,
    };
    if needs_write {
        // Drop stale covers for this track that used a different extension.
        if let Ok(entries) = fs::read_dir(&directory) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with(&format!("{id}.")) && name != format!("{id}.{ext}") {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        fs::write(&file, bytes).ok()?;
    }
    Some(file.to_string_lossy().into_owned())
}

fn settings_path(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("settings.json")
}

fn overrides_path(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("library.json")
}

fn prefs_path(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("player.json")
}

fn settings(paths: &LibraryPaths) -> Settings {
    state::load(&settings_path(paths)).unwrap_or_default()
}

fn sources(paths: &LibraryPaths, config: &Settings) -> Vec<(String, PathBuf, String)> {
    let mut result = vec![(
        "music".into(),
        paths.music_directory.clone(),
        "Shared library".into(),
    )];
    let default = paths.music_directory.to_string_lossy().to_lowercase();
    for folder in config.watch_folders.iter().filter(|folder| folder.enabled) {
        let path = PathBuf::from(&folder.path);
        if path.to_string_lossy().to_lowercase() != default {
            result.push((folder.id.clone(), path, folder.label.clone()));
        }
    }
    result
}

/// Files opened from outside the library, playable until the app closes.
static EXTERNAL: Mutex<Vec<DesktopTrack>> = Mutex::new(Vec::new());

fn find_track(paths: &LibraryPaths, id: &str) -> Result<DesktopTrack, String> {
    let external = EXTERNAL
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|track| track.id == id).cloned());
    if let Some(track) = external {
        return Ok(track);
    }
    scan_tracks(paths)?
        .into_iter()
        .find(|track| track.id == id)
        .ok_or_else(|| "Track not found".into())
}

fn allow_library_scope(app: &AppHandle, paths: &LibraryPaths) -> Result<(), String> {
    let scope = app.asset_protocol_scope();
    scope
        .allow_directory(&paths.music_directory, true)
        .map_err(display_err)?;
    scope
        .allow_directory(&paths.state_directory, true)
        .map_err(display_err)?;
    for folder in settings(paths).watch_folders {
        if folder.enabled {
            scope
                .allow_directory(PathBuf::from(folder.path), true)
                .map_err(display_err)?;
        }
    }
    Ok(())
}

fn start_watcher(paths: &LibraryPaths) -> Result<WatcherState, String> {
    // Prismatic's own state (analysis cache, covers, prefs) lives inside the
    // default library folder. Commands that change it bump the generation
    // themselves, so its file events must not trigger library rescans.
    let state_prefix = paths.state_directory.to_string_lossy().to_lowercase();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event {
            let own_state = !event.paths.is_empty()
                && event
                    .paths
                    .iter()
                    .all(|path| path.to_string_lossy().to_lowercase().starts_with(&state_prefix));
            if !own_state {
                GENERATION.fetch_add(1, Ordering::Relaxed);
            }
        }
    })
    .map_err(display_err)?;
    for (_, directory, _) in sources(paths, &settings(paths)) {
        if directory.is_dir() {
            watcher
                .watch(&directory, RecursiveMode::Recursive)
                .map_err(display_err)?;
        }
    }
    Ok(WatcherState(Mutex::new(watcher)))
}

#[tauri::command]
fn health() -> HealthInfo {
    HealthInfo {
        ok: true,
        name: "Prismatic",
        mode: "local",
        client_export: true,
        desktop: true,
        version: env!("CARGO_PKG_VERSION"),
    }
}

#[tauri::command]
async fn tracks(paths: State<'_, LibraryPaths>) -> Result<Vec<DesktopTrack>, String> {
    let paths = paths.inner().clone();
    blocking(move || scan_tracks(&paths)).await
}

#[tauri::command]
async fn library_meta(paths: State<'_, LibraryPaths>) -> Result<LibraryMeta, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        Ok(LibraryMeta {
            generation: GENERATION.load(Ordering::Relaxed),
            watch_folders: settings(&paths).watch_folders,
            music_directory: paths.music_directory.to_string_lossy().into_owned(),
            data_root: paths.data_root.to_string_lossy().into_owned(),
            mode: "local",
            client_export: true,
            shared_library: true,
            offline_only: true,
            notices: state::take_notices(),
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateResult {
    tracks: Vec<DesktopTrack>,
    /// Songs whose file could not be written, with the reason.
    failed: Vec<String>,
}

/// Change title, artist or album of one or more tracks. Without `write_files`
/// the change is stored in Prismatic only.
fn update_tracks_inner(
    paths: &LibraryPaths,
    ids: &[String],
    edit: tags::TagEdit,
    write_files: bool,
) -> Result<UpdateResult, String> {
    let clean = |value: Option<String>| value.map(|text| text.trim().to_owned());
    let edit = tags::TagEdit {
        title: clean(edit.title).filter(|value| !value.is_empty()),
        artist: clean(edit.artist).filter(|value| !value.is_empty()),
        album: clean(edit.album),
    };
    let mut failed = Vec::new();
    let mut written = HashSet::new();
    if write_files {
        let wanted: HashSet<&String> = ids.iter().collect();
        for track in scan_tracks(paths)?.iter().filter(|track| wanted.contains(&track.id)) {
            let path = Path::new(&track.media_path);
            match tags::write_tags(path, &edit) {
                Ok(()) => {
                    // The audio is unchanged, so its measurement stays valid.
                    analysis::restamp(paths, &track.id, path);
                    written.insert(track.id.clone());
                }
                Err(error) => failed.push(format!("{}: {error}", track.title)),
            }
        }
    }
    state::update(&overrides_path(paths), |overrides: &mut HashMap<String, Override>| {
        for id in ids {
            let entry = overrides.entry(id.clone()).or_default();
            let in_file = written.contains(id);
            for (slot, value) in [
                (&mut entry.title, &edit.title),
                (&mut entry.artist, &edit.artist),
                (&mut entry.album, &edit.album),
            ] {
                if value.is_some() {
                    *slot = if in_file { None } else { value.clone() };
                }
            }
        }
        overrides.retain(|_, change| {
            change.title.is_some() || change.artist.is_some() || change.album.is_some()
        });
        Ok(())
    })?;
    GENERATION.fetch_add(1, Ordering::Relaxed);
    let wanted: HashSet<&String> = ids.iter().collect();
    Ok(UpdateResult {
        tracks: scan_tracks(paths)?
            .into_iter()
            .filter(|track| wanted.contains(&track.id))
            .collect(),
        failed,
    })
}

#[tauri::command]
async fn update_tracks(
    paths: State<'_, LibraryPaths>,
    ids: Vec<String>,
    edit: tags::TagEdit,
    write_files: bool,
) -> Result<UpdateResult, String> {
    let paths = paths.inner().clone();
    blocking(move || update_tracks_inner(&paths, &ids, edit, write_files)).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoveResult {
    tracks: Vec<DesktopTrack>,
    removed: Vec<String>,
    failed: Vec<String>,
}

/// Files in the library folder go to the Recycle Bin; files in watched folders
/// belong to the listener and are only hidden.
fn remove_tracks_inner(paths: &LibraryPaths, ids: &[String]) -> Result<RemoveResult, String> {
    let wanted: HashSet<&String> = ids.iter().collect();
    let targets: Vec<DesktopTrack> = scan_tracks(paths)?
        .into_iter()
        .filter(|track| wanted.contains(&track.id))
        .collect();
    let (managed, watched): (Vec<_>, Vec<_>) =
        targets.into_iter().partition(|track| track.source_id == "music");
    let mut failed = Vec::new();
    let mut removed = HashSet::new();
    let mut files = Vec::new();
    for track in &managed {
        let path = PathBuf::from(&track.media_path);
        match ensure_managed_path(&paths.music_directory, &path) {
            Ok(_) => files.push((track, path)),
            Err(error) => failed.push(format!("{}: {error}", track.title)),
        }
    }
    let kept: HashMap<PathBuf, String> =
        recycle::recycle(&files.iter().map(|(_, path)| path.clone()).collect::<Vec<_>>())
            .into_iter()
            .collect();
    for (track, path) in &files {
        match kept.get(path) {
            Some(error) => failed.push(format!("{}: {error}", track.title)),
            None => {
                removed.insert(track.id.clone());
            }
        }
    }
    scan::forget(paths, &removed);
    // Watched songs can be brought back, so their details, cover and lyrics stay.
    let deleted = removed.clone();
    if !watched.is_empty() {
        state::update(&settings_path(paths), |config: &mut Settings| {
            for track in &watched {
                if !config.hidden.contains(&track.id) {
                    config.hidden.push(track.id.clone());
                }
            }
            Ok(())
        })?;
        removed.extend(watched.iter().map(|track| track.id.clone()));
    }
    state::update(&overrides_path(paths), |overrides: &mut HashMap<String, Override>| {
        overrides.retain(|id, _| !deleted.contains(id));
        Ok(())
    })?;
    details::forget(paths, &deleted)?;
    for id in &deleted {
        covers::remove_custom(paths, id);
        lyrics::remove(paths, id);
    }
    GENERATION.fetch_add(1, Ordering::Relaxed);
    Ok(RemoveResult {
        tracks: scan_tracks(paths)?,
        removed: removed.into_iter().collect(),
        failed,
    })
}

#[tauri::command]
async fn remove_tracks(
    paths: State<'_, LibraryPaths>,
    ids: Vec<String>,
) -> Result<RemoveResult, String> {
    let paths = paths.inner().clone();
    blocking(move || remove_tracks_inner(&paths, &ids)).await
}

/// Undo for `remove_tracks` on watched files, which are only hidden.
#[tauri::command]
async fn restore_hidden(
    paths: State<'_, LibraryPaths>,
    ids: Vec<String>,
) -> Result<Vec<DesktopTrack>, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        state::update(&settings_path(&paths), |config: &mut Settings| {
            config.hidden.retain(|id| !ids.contains(id));
            Ok(())
        })?;
        GENERATION.fetch_add(1, Ordering::Relaxed);
        scan_tracks(&paths)
    })
    .await
}

#[tauri::command]
async fn clear_library(app: AppHandle) -> Result<LibraryClearResult, String> {
    blocking(move || {
        let paths = app.state::<LibraryPaths>().inner().clone();
        let tracks = scan_tracks(&paths)?;
        let total = tracks.len();
        let managed: Vec<PathBuf> = tracks
            .iter()
            .filter(|track| track.source_id == "music")
            .map(|track| PathBuf::from(&track.media_path))
            .collect();
        for path in &managed {
            ensure_managed_path(&paths.music_directory, path)?;
        }
        let failed_managed_files: Vec<String> = recycle::recycle(&managed)
            .into_iter()
            .map(|(path, error)| {
                format!("{}: {error}", path.file_name().unwrap_or_default().to_string_lossy())
            })
            .collect();

        let previous = settings(&paths);
        {
            let watcher = app.state::<WatcherState>();
            let mut active_watcher = watcher.0.lock().map_err(display_err)?;
            for folder in previous.watch_folders {
                let _ = active_watcher.unwatch(Path::new(&folder.path));
            }
        }
        state::update(&settings_path(&paths), |config: &mut Settings| {
            *config = Settings::default();
            Ok(())
        })?;
        state::update(&overrides_path(&paths), |all: &mut HashMap<String, Override>| {
            all.clear();
            Ok(())
        })?;
        state::update(&details::path(&paths), |all: &mut details::Store| {
            all.clear();
            Ok(())
        })?;
        state::update(&playlists_path(&paths), |all: &mut Vec<Playlist>| {
            all.clear();
            Ok(())
        })?;
        scan::forget(&paths, &scan::known_ids(&paths));
        let _ = fs::remove_dir_all(paths.state_directory.join("covers"));
        let _ = fs::remove_dir_all(paths.state_directory.join("waveforms"));
        GENERATION.fetch_add(1, Ordering::Relaxed);

        Ok(LibraryClearResult {
            tracks: scan_tracks(&paths)?,
            playlists: Vec::new(),
            watch_folders: Vec::new(),
            deleted_managed_files: managed.len() - failed_managed_files.len(),
            preserved_external_files: total - managed.len(),
            failed_managed_files,
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportResult {
    tracks: Vec<DesktopTrack>,
    /// Ids of all imported files, including those that were already present.
    ids: Vec<String>,
    added: usize,
    duplicates: usize,
    /// Files that could not be copied, with the reason.
    failed: Vec<String>,
}

fn unused_destination(directory: &Path, name: &str) -> PathBuf {
    let wanted = directory.join(name);
    if !wanted.exists() {
        return wanted;
    }
    let part = |value: Option<&std::ffi::OsStr>, fallback: &str| {
        value.and_then(|value| value.to_str()).unwrap_or(fallback).to_owned()
    };
    let stem = part(Path::new(name).file_stem(), "audio");
    let extension = part(Path::new(name).extension(), "mp3");
    (2..)
        .map(|n| directory.join(format!("{stem} ({n}).{extension}")))
        .find(|path| !path.exists())
        .expect("an unused number exists")
}

/// Copy files into the library. One unreadable file never stops the others.
fn import_files(paths: &LibraryPaths, files: &[PathBuf]) -> Result<ImportResult, String> {
    let mut by_size = backup::root_files_by_size(paths);
    let mut present = Vec::new();
    let (mut added, mut duplicates) = (0, 0);
    let mut failed = Vec::new();
    for source in files {
        let copy = || -> Result<(PathBuf, bool), String> {
            // Already part of the library folder.
            if source.starts_with(&paths.music_directory) {
                return Ok((source.clone(), false));
            }
            let name = source
                .file_name()
                .and_then(|value| value.to_str())
                .ok_or("Invalid file name")?;
            let size = fs::metadata(source).map_err(display_err)?.len();
            if let Some(candidates) = by_size.get(&size) {
                let digest = sha1_file(source)?;
                if let Some(same) = candidates
                    .iter()
                    .find(|path| sha1_file(path).is_ok_and(|other| other == digest))
                {
                    return Ok((same.clone(), false));
                }
            }
            // Copy under a hidden name so a half-copied file is never scanned.
            let partial = paths.music_directory.join(format!(".import-{name}.partial"));
            let destination = unused_destination(&paths.music_directory, name);
            fs::copy(source, &partial)
                .and_then(|_| fs::rename(&partial, &destination))
                .map_err(|error| {
                    let _ = fs::remove_file(&partial);
                    display_err(error)
                })?;
            Ok((destination, true))
        };
        match copy() {
            Ok((path, true)) => {
                added += 1;
                if let Ok(info) = fs::metadata(&path) {
                    by_size.entry(info.len()).or_default().push(path.clone());
                }
                present.push(path);
            }
            Ok((path, false)) => {
                duplicates += 1;
                present.push(path);
            }
            Err(error) => failed.push(format!(
                "{}: {error}",
                source.file_name().unwrap_or_default().to_string_lossy()
            )),
        }
    }
    let ids = scan::adopt(paths, &present)?;
    GENERATION.fetch_add(1, Ordering::Relaxed);
    Ok(ImportResult {
        tracks: scan_tracks(paths)?,
        ids,
        added,
        duplicates,
        failed,
    })
}

/// Files and folders (from the file picker, drag-and-drop or the command line)
/// reduced to the audio files inside them. `depth` counts subfolder levels.
fn expand_audio_paths(inputs: &[String], depth: usize) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for input in inputs {
        let path = PathBuf::from(input);
        if path.is_dir() {
            let mut found: Vec<PathBuf> = WalkDir::new(&path)
                .max_depth(depth.saturating_add(1))
                .follow_links(false)
                .into_iter()
                .filter_entry(include_entry)
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_file() && is_audio(entry.path()))
                .map(DirEntry::into_path)
                .collect();
            found.sort();
            out.extend(found);
        } else if is_audio(&path) {
            // A missing file is reported by the import instead of being skipped.
            out.push(path);
        }
    }
    out
}

#[tauri::command]
async fn import_paths(
    paths: State<'_, LibraryPaths>,
    files: Vec<String>,
    depth: Option<usize>,
) -> Result<ImportResult, String> {
    let paths = paths.inner().clone();
    blocking(move || import_files(&paths, &expand_audio_paths(&files, depth.unwrap_or(3)))).await
}

/// Make files from elsewhere playable without copying them. Files that are
/// already in the library resolve to their library entry.
fn open_external_inner(paths: &LibraryPaths, files: &[PathBuf]) -> Result<Vec<DesktopTrack>, String> {
    let lower = |path: &str| path.to_lowercase();
    let library: HashMap<String, DesktopTrack> = scan_tracks(paths)?
        .into_iter()
        .map(|track| (lower(&track.media_path), track))
        .collect();
    let mut external = EXTERNAL.lock().map_err(display_err)?;
    let mut opened = Vec::new();
    for path in files {
        let text = path.to_string_lossy().into_owned();
        if let Some(track) = library.get(&lower(&text)) {
            opened.push(track.clone());
            continue;
        }
        let track = scan::external_track(paths, path);
        external.retain(|known| known.id != track.id);
        external.push(track.clone());
        opened.push(track);
    }
    Ok(opened)
}

#[tauri::command]
async fn open_external(app: AppHandle, files: Vec<String>) -> Result<Vec<DesktopTrack>, String> {
    blocking(move || {
        let files: Vec<PathBuf> = expand_audio_paths(&files, 3)
            .into_iter()
            .filter(|path| path.is_file())
            .collect();
        let opened = open_external_inner(&app.state::<LibraryPaths>(), &files)?;
        let scope = app.asset_protocol_scope();
        for track in opened.iter().filter(|track| track.external) {
            scope.allow_file(&track.media_path).map_err(display_err)?;
        }
        Ok(opened)
    })
    .await
}

/// Paths the app was launched with, kept until the frontend is ready for them.
struct PendingOpen(Mutex<Vec<String>>);

#[tauri::command]
fn take_pending_open(pending: State<PendingOpen>) -> Vec<String> {
    pending
        .0
        .lock()
        .map(|mut list| std::mem::take(&mut *list))
        .unwrap_or_default()
}

/// Command-line arguments that name an existing audio file or folder.
fn launch_paths(args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter()
        .filter(|arg| {
            let path = Path::new(arg);
            path.is_dir() || (path.is_file() && is_audio(path))
        })
        .collect()
}

#[tauri::command]
async fn add_watch_folder(app: AppHandle, folder_path: String) -> Result<Vec<WatchFolder>, String> {
    blocking(move || {
        let paths = app.state::<LibraryPaths>().inner().clone();
        let path = PathBuf::from(folder_path);
        if !path.is_dir() {
            return Err("Path is not a folder".into());
        }
        let canonical = path.canonicalize().map_err(display_err)?;
        let id = source_id(&canonical);
        if settings(&paths).watch_folders.iter().any(|folder| folder.id == id) {
            return Ok(settings(&paths).watch_folders);
        }
        app.state::<WatcherState>()
            .0
            .lock()
            .map_err(display_err)?
            .watch(&canonical, RecursiveMode::Recursive)
            .map_err(display_err)?;
        let folders = state::update(&settings_path(&paths), |config: &mut Settings| {
            let label = canonical
                .file_name()
                .and_then(|value| value.to_str())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| canonical.to_string_lossy().into_owned());
            config.watch_folders.push(WatchFolder {
                id,
                path: canonical.to_string_lossy().into_owned(),
                label,
                enabled: true,
            });
            Ok(config.watch_folders.clone())
        })?;
        allow_library_scope(&app, &paths)?;
        GENERATION.fetch_add(1, Ordering::Relaxed);
        Ok(folders)
    })
    .await
}

#[tauri::command]
async fn remove_watch_folder(app: AppHandle, id: String) -> Result<Vec<WatchFolder>, String> {
    blocking(move || {
        let paths = app.state::<LibraryPaths>().inner().clone();
        let removed = settings(&paths)
            .watch_folders
            .into_iter()
            .find(|folder| folder.id == id);
        let folders = state::update(&settings_path(&paths), |config: &mut Settings| {
            config.watch_folders.retain(|folder| folder.id != id);
            Ok(config.watch_folders.clone())
        })?;
        if let Some(folder) = removed {
            let _ = app
                .state::<WatcherState>()
                .0
                .lock()
                .map_err(display_err)?
                .unwatch(Path::new(&folder.path));
        }
        GENERATION.fetch_add(1, Ordering::Relaxed);
        Ok(folders)
    })
    .await
}

fn now_iso() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| "1970-01-01T00:00:00Z".into())
}

fn playlists_path(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("playlists.json")
}

#[tauri::command]
async fn playlists(paths: State<'_, LibraryPaths>) -> Result<Vec<Playlist>, String> {
    let paths = paths.inner().clone();
    blocking(move || state::load(&playlists_path(&paths))).await
}

#[tauri::command]
async fn create_playlist(
    paths: State<'_, LibraryPaths>,
    name: String,
    track_ids: Vec<String>,
    kind: Option<String>,
) -> Result<Playlist, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        state::update(&playlists_path(&paths), |list: &mut Vec<Playlist>| {
            let now = now_iso();
            let id_seed = format!("{}:{}:{}", name, now, list.len());
            let playlist = Playlist {
                id: format!("pl-{}", &sha1_hex(&id_seed)[..12]),
                name: if name.trim().is_empty() {
                    "New playlist".into()
                } else {
                    name.trim().into()
                },
                track_ids,
                kind,
                created_at: now.clone(),
                updated_at: now,
            };
            list.push(playlist.clone());
            Ok(playlist)
        })
    })
    .await
}

#[tauri::command]
async fn update_playlist(
    paths: State<'_, LibraryPaths>,
    id: String,
    name: Option<String>,
    track_ids: Option<Vec<String>>,
    kind: Option<String>,
) -> Result<Playlist, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        state::update(&playlists_path(&paths), |list: &mut Vec<Playlist>| {
            let playlist = list
                .iter_mut()
                .find(|playlist| playlist.id == id)
                .ok_or("Playlist not found")?;
            if let Some(value) = name.filter(|value| !value.trim().is_empty()) {
                playlist.name = value.trim().into();
            }
            if let Some(value) = track_ids {
                playlist.track_ids = value;
            }
            if kind.is_some() {
                playlist.kind = kind;
            }
            playlist.updated_at = now_iso();
            Ok(playlist.clone())
        })
    })
    .await
}

#[tauri::command]
async fn delete_playlist(
    paths: State<'_, LibraryPaths>,
    id: String,
) -> Result<Vec<Playlist>, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        state::update(&playlists_path(&paths), |list: &mut Vec<Playlist>| {
            list.retain(|playlist| playlist.id != id);
            Ok(list.clone())
        })
    })
    .await
}

#[tauri::command]
async fn player_prefs(paths: State<'_, LibraryPaths>) -> Result<PlayerPrefs, String> {
    let paths = paths.inner().clone();
    blocking(move || state::load(&prefs_path(&paths))).await
}

#[tauri::command]
async fn save_player_prefs(
    paths: State<'_, LibraryPaths>,
    prefs: PlayerPrefs,
) -> Result<PlayerPrefs, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        state::update(&prefs_path(&paths), |current: &mut PlayerPrefs| {
            *current = prefs.clone();
            Ok(prefs)
        })
    })
    .await
}

fn emit_zip_progress(app: Option<&AppHandle>, message: &str, progress: Option<f64>) {
    if let Some(app) = app {
        let mut payload = serde_json::json!({ "message": message });
        if let Some(p) = progress {
            payload["progress"] = serde_json::json!(p.clamp(0.0, 1.0));
        }
        let _ = app.emit("zip-progress", payload);
    }
}

fn safe_zip_entry_name(file_name: &str, index: usize) -> String {
    let base = Path::new(file_name)
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("track");
    let cleaned = base.replace(['/', '\\', ':'], "-");
    if cleaned.is_empty() {
        format!("track-{:02}.mp3", index + 1)
    } else {
        cleaned
    }
}

fn playlist_zip_inner(
    app: Option<&AppHandle>,
    paths: &LibraryPaths,
    track_ids: Vec<String>,
    dest_path: String,
) -> Result<String, String> {
    if track_ids.is_empty() {
        return Err("Playlist is empty.".into());
    }
    emit_zip_progress(app, "Collecting tracks…", Some(0.02));
    let mut tracks = Vec::with_capacity(track_ids.len());
    let library: HashMap<String, DesktopTrack> = scan_tracks(paths)?
        .into_iter()
        .map(|track| (track.id.clone(), track))
        .collect();
    for id in &track_ids {
        let track = library.get(id).cloned().ok_or("Track not found")?;
        if !Path::new(&track.media_path).is_file() {
            return Err(format!("Audio file missing: {}", track.file_name));
        }
        tracks.push(track);
    }

    let dest = PathBuf::from(&dest_path);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(display_err)?;
    }
    let file = File::create(&dest).map_err(display_err)?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    let mut used_names = HashSet::new();
    for (index, track) in tracks.iter().enumerate() {
        emit_zip_progress(
            app,
            &format!("Zipping {}/{}: {}", index + 1, tracks.len(), track.title),
            Some(0.05 + (index as f64 / tracks.len().max(1) as f64) * 0.9),
        );
        let mut entry = safe_zip_entry_name(&track.file_name, index);
        if used_names.contains(&entry) {
            let stem = Path::new(&entry)
                .file_stem()
                .and_then(|v| v.to_str())
                .unwrap_or("track");
            let ext = Path::new(&entry)
                .extension()
                .and_then(|v| v.to_str())
                .unwrap_or("mp3");
            entry = format!("{}-{}.{}", stem, index + 1, ext);
        }
        used_names.insert(entry.clone());
        zip.start_file(&entry, options).map_err(display_err)?;
        let mut src = File::open(&track.media_path).map_err(display_err)?;
        std::io::copy(&mut src, &mut zip).map_err(display_err)?;
    }
    zip.finish().map_err(display_err)?;
    emit_zip_progress(app, "Zip complete.", Some(1.0));
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
async fn export_playlist_zip(
    app: AppHandle,
    paths: State<'_, LibraryPaths>,
    track_ids: Vec<String>,
    dest_path: String,
) -> Result<String, String> {
    let paths = paths.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        playlist_zip_inner(Some(&app), &paths, track_ids, dest_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportZipResult {
    name: String,
    track_ids: Vec<String>,
    imported: u32,
    skipped: u32,
}

fn import_playlist_zip_inner(
    app: Option<&AppHandle>,
    paths: &LibraryPaths,
    zip_path: String,
) -> Result<ImportZipResult, String> {
    let zip_path = PathBuf::from(zip_path);
    if !zip_path.is_file() {
        return Err("Zip file not found.".into());
    }
    let mut name = zip_path
        .file_stem()
        .and_then(|v| v.to_str())
        .unwrap_or("Imported playlist")
        .trim()
        .to_owned();
    if name.is_empty() {
        name = "Imported playlist".to_owned();
    }

    emit_zip_progress(app, "Reading zip…", Some(0.05));
    let file = File::open(&zip_path).map_err(display_err)?;
    let mut archive = zip::ZipArchive::new(file).map_err(display_err)?;
    let mut imported_names = Vec::new();
    let mut imported = 0u32;
    let mut skipped = 0u32;
    let total = archive.len().max(1);

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(display_err)?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry.name().to_string();
        let base = Path::new(&raw_name)
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or("");
        if base.is_empty() || base.starts_with('.') {
            continue;
        }
        if !is_audio(Path::new(base)) {
            skipped += 1;
            continue;
        }
        emit_zip_progress(
            app,
            &format!("Importing {}/{}: {}", i + 1, total, base),
            Some(0.1 + (i as f64 / total as f64) * 0.75),
        );

        let mut destination = paths.music_directory.join(base);
        if destination.exists() {
            let mut buf = Vec::new();
            std::io::copy(&mut entry, &mut buf).map_err(display_err)?;
            let existing = fs::metadata(&destination).map_err(display_err)?.len();
            let same_content = existing == buf.len() as u64
                && sha1_file(&destination)? == sha1_bytes(&buf);
            if same_content {
                imported_names.push(base.to_owned());
                skipped += 1;
                continue;
            }
            let stem = Path::new(base)
                .file_stem()
                .and_then(|v| v.to_str())
                .unwrap_or("audio");
            let extension = Path::new(base)
                .extension()
                .and_then(|v| v.to_str())
                .unwrap_or("mp3");
            let suffix = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            destination = paths
                .music_directory
                .join(format!("{stem}-{suffix:x}.{extension}"));
            fs::write(&destination, &buf).map_err(display_err)?;
        } else {
            let mut out = File::create(&destination).map_err(display_err)?;
            std::io::copy(&mut entry, &mut out).map_err(display_err)?;
        }
        if let Some(written) = destination
            .file_name()
            .and_then(|v| v.to_str())
            .map(ToOwned::to_owned)
        {
            imported_names.push(written);
            imported += 1;
        }
    }

    emit_zip_progress(app, "Scanning library…", Some(0.92));
    let files: Vec<PathBuf> = imported_names
        .iter()
        .map(|name| paths.music_directory.join(name))
        .collect();
    let track_ids = scan::adopt(paths, &files)?;
    GENERATION.fetch_add(1, Ordering::Relaxed);
    if track_ids.is_empty() {
        return Err("No supported audio files found in the zip.".into());
    }
    emit_zip_progress(app, "Import complete.", Some(1.0));
    Ok(ImportZipResult {
        name,
        track_ids,
        imported,
        skipped,
    })
}

#[tauri::command]
async fn import_playlist_zip(
    app: AppHandle,
    paths: State<'_, LibraryPaths>,
    zip_path: String,
) -> Result<ImportZipResult, String> {
    let paths = paths.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        import_playlist_zip_inner(Some(&app), &paths, zip_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Measured quality and loudness for one track, analyzing it now when needed.
#[tauri::command]
async fn track_analysis(
    paths: State<'_, LibraryPaths>,
    id: String,
) -> Result<analysis::TrackAnalysis, String> {
    let paths = paths.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let track = find_track(&paths, &id)?;
        analysis::analyze_and_store(&paths, &id, Path::new(&track.media_path))
    })
    .await
    .map_err(display_err)?
}

/// Name of the default Windows playback device, for matching headphone corrections.
#[tauri::command]
async fn output_device() -> Result<Option<String>, String> {
    blocking(|| Ok(device::default_output_name())).await
}

#[tauri::command]
async fn output_directory(paths: State<'_, LibraryPaths>) -> Result<String, String> {
    fs::create_dir_all(&paths.output_directory).map_err(display_err)?;
    Ok(paths.output_directory.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = LibraryPaths::resolve().expect("failed to initialize Prismatic library");
    let watcher = start_watcher(&paths).expect("failed to watch Prismatic library");
    let builder = tauri::Builder::default();
    // Must be the first plugin: a second launch (for example "Open with") hands
    // its files to the running window and exits instead of starting a new app.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        let files = launch_paths(args.into_iter().skip(1));
        if !files.is_empty() {
            let _ = app.emit("open-files", files);
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .manage(paths.clone())
        .manage(watcher)
        .manage(PendingOpen(Mutex::new(launch_paths(std::env::args().skip(1)))))
        .setup(move |app| {
            #[cfg(desktop)]
            {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            allow_library_scope(app.handle(), &paths)?;
            analysis::spawn_worker(app.handle().clone(), paths.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            health,
            tracks,
            library_meta,
            update_tracks,
            remove_tracks,
            clear_library,
            import_paths,
            open_external,
            take_pending_open,
            add_watch_folder,
            remove_watch_folder,
            playlists,
            create_playlist,
            update_playlist,
            delete_playlist,
            player_prefs,
            save_player_prefs,
            output_device,
            restore_hidden,
            track_analysis,
            covers::search_covers,
            covers::fetch_cover_image,
            covers::current_cover,
            covers::read_image_file,
            covers::set_track_cover,
            covers::reset_track_cover,
            details::search_songs,
            details::save_details,
            details::discard_details,
            lyrics::track_lyrics,
            lyrics::save_lyrics,
            lyrics::search_lyrics,
            lyrics::fetch_lyrics,
            export_playlist_zip,
            import_playlist_zip,
            backup::export_library_backup,
            backup::import_library_backup,
            backup::cancel_library_backup,
            backup::export_library_list,
            output_directory,
            exports::write_export_chunk,
            exports::finish_export,
            exports::discard_export,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Prismatic");
}
#[cfg(test)]
mod deletion_tests {
    use super::ensure_managed_path;
    use std::path::Path;

    #[test]
    fn managed_path_guard_accepts_children() {
        // Use relative components so tests pass on Windows and Unix CI runners.
        let root = Path::new("Users").join("Example").join("Music").join("Prismatic");
        let track = root.join("song.mp3");
        assert!(ensure_managed_path(&root, &track).is_ok());
    }

    #[test]
    fn managed_path_guard_rejects_external_sources() {
        let root = Path::new("Users").join("Example").join("Music").join("Prismatic");
        let track = Path::new("Imported Music").join("song.mp3");
        assert!(ensure_managed_path(&root, &track).is_err());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn track_ids_match_the_legacy_typescript_algorithm() {
        assert_eq!(track_id("music", "Album\\Song.MP3"), "6e673eaf02e711");
        assert_eq!(
            track_id("music", "Album\\Song.MP3"),
            track_id("music", "album/song.mp3")
        );
    }

    #[test]
    fn reimport_track_id_matches_managed_basename() {
        // Soft-hidden ids use the same derivation as music-root basenames after import.
        assert_eq!(track_id("music", "Song.mp3"), track_id("music", "song.mp3"));
        assert_eq!(track_id("music", "Album/Track.flac").len(), 14);
    }

    #[test]
    fn only_supported_audio_extensions_are_scanned() {
        for name in [
            "track.mp3",
            "track.WAV",
            "track.flac",
            "track.m4a",
            "track.aac",
            "track.ogg",
            "track.opus",
        ] {
            assert!(is_audio(Path::new(name)), "{name}");
        }
        assert!(!is_audio(Path::new("cover.jpg")));
        assert!(!is_audio(Path::new("song.mp3.exe")));
    }

    #[test]
    fn expand_audio_paths_walks_folders_and_filters_files() {
        let root = std::env::temp_dir().join(format!(
            "prismatic-expand-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(root.join("album")).unwrap();
        fs::write(root.join("album").join("b.mp3"), b"x").unwrap();
        fs::write(root.join("album").join("a.flac"), b"x").unwrap();
        fs::write(root.join("album").join("cover.jpg"), b"x").unwrap();
        fs::write(root.join("loose.wav"), b"x").unwrap();
        let notes = root.join("notes.txt");
        fs::write(&notes, b"x").unwrap();

        let found = expand_audio_paths(&[
            root.join("album").to_string_lossy().into_owned(),
            root.join("loose.wav").to_string_lossy().into_owned(),
            notes.to_string_lossy().into_owned(),
        ], 3);
        let names: Vec<_> = found
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["a.flac", "b.mp3", "loose.wav"]);
    }

    #[test]
    fn launch_paths_keeps_only_existing_audio_or_folders() {
        let dir = std::env::temp_dir();
        let args = vec![
            "--flag".to_string(),
            dir.to_string_lossy().into_owned(),
            "definitely-missing.mp3".to_string(),
        ];
        assert_eq!(launch_paths(args), vec![dir.to_string_lossy().into_owned()]);
    }

    #[test]
    fn cover_extension_detection_is_bounded_to_known_signatures() {
        assert_eq!(image_extension(b"\x89PNG\r\n"), "png");
        assert_eq!(image_extension(b"GIF89a"), "gif");
        assert_eq!(image_extension(b"unknown"), "jpg");
    }
}
