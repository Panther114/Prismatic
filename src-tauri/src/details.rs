//! Song details found on the internet: title, artist, album and cover.
//!
//! Reading file names and choosing a match happens in the window
//! (`src/lib/songDetails.ts`). This module queries the catalogues and keeps the
//! result in `.prismatic/details.json`, apart from the listener's own edits,
//! which always win. Audio files are never modified.

use super::*;

pub type Store = HashMap<String, Details>;

/// Date value that lies beyond every clock but is still a valid JavaScript date.
const NEVER: u64 = 8_640_000_000_000_000;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Details {
    /// The title in the file (or its name) that `title` replaces. After the
    /// file was tagged or renamed, the correction no longer applies.
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artist: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    /// File name of the custom cover that was added with the details.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    /// Milliseconds since the epoch; no lookup before.
    pub retry_at: u64,
}

impl Details {
    pub fn title_for(&self, name: &str) -> Option<&String> {
        self.title.as_ref().filter(|_| self.name == name)
    }
}

/// What the window needs to decide whether a song should be looked up.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    /// Title in the file, or the file name without a title tag.
    pub name: String,
    pub tagged: bool,
    /// The shown title was edited or already corrected.
    pub corrected: bool,
    pub artist_missing: bool,
    pub album_missing: bool,
    pub cover_missing: bool,
    pub retry_at: u64,
}

pub fn path(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("details.json")
}

pub fn load(paths: &LibraryPaths) -> Store {
    state::load(&path(paths)).unwrap_or_default()
}

pub fn forget(paths: &LibraryPaths, ids: &HashSet<String>) -> Result<(), String> {
    state::update(&path(paths), |all: &mut Store| {
        all.retain(|id, _| !ids.contains(id));
        Ok(())
    })
}

#[derive(Serialize)]
pub struct SongSearch {
    hits: Vec<covers::Hit>,
    /// Every service answered, so a missing song is really missing.
    complete: bool,
}

/// Ask both catalogues. Only the given title and artist are sent.
#[tauri::command]
pub async fn search_songs(title: String, artist: String) -> Result<SongSearch, String> {
    blocking(move || {
        let term = format!("{title} {artist}");
        let term = term.trim();
        if term.is_empty() {
            return Err("Enter a title to search for".into());
        }
        let agent = covers::agent();
        let (itunes, netease) = std::thread::scope(|scope| {
            let a = scope.spawn(|| covers::search_itunes(&agent, term, 20));
            let b = scope.spawn(|| {
                covers::search_netease(&agent, term, 20).or_else(|_| {
                    std::thread::sleep(std::time::Duration::from_millis(700));
                    covers::search_netease(&agent, term, 20)
                })
            });
            let failed = || Err("The search failed".to_string());
            (a.join().unwrap_or_else(|_| failed()), b.join().unwrap_or_else(|_| failed()))
        });
        if itunes.is_err() && netease.is_err() {
            return Err("The music catalogues could not be reached.".into());
        }
        let complete = itunes.is_ok() && netease.is_ok();
        let mut hits = netease.unwrap_or_default();
        hits.extend(itunes.unwrap_or_default());
        Ok(SongSearch { hits, complete })
    })
    .await
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Found {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    cover_url: Option<String>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Store a result; fields that were not found keep what is known. `cover` is
/// the downloaded image, used only while the song has none.
fn store(
    paths: &LibraryPaths,
    id: &str,
    name: String,
    found: Found,
    cover: Option<Vec<u8>>,
    retry_at: u64,
) -> Result<DesktopTrack, String> {
    let track = find_track(paths, id)?;
    if track.external {
        return Err("The song is not in the library".into());
    }
    let cover = match cover.filter(|_| track.cover_path.is_none()) {
        Some(bytes) => covers::write_custom(paths, id, &bytes)?
            .file_name()
            .map(|file| file.to_string_lossy().into_owned()),
        None => None,
    };
    let clean = |value: Option<String>| {
        value.map(|text| text.trim().to_owned()).filter(|text| !text.is_empty())
    };
    state::update(&path(paths), |all: &mut Store| {
        let entry = all.entry(id.to_owned()).or_default();
        if entry.name != name {
            entry.title = None;
            entry.name = name;
        }
        entry.title = clean(found.title).or(entry.title.take());
        entry.artist = clean(found.artist).or(entry.artist.take());
        entry.album = clean(found.album).or(entry.album.take());
        entry.cover = cover.or(entry.cover.take());
        entry.retry_at = retry_at;
        Ok(())
    })?;
    GENERATION.fetch_add(1, Ordering::Relaxed);
    find_track(paths, id)
}

#[tauri::command]
pub async fn save_details(
    paths: State<'_, LibraryPaths>,
    id: String,
    name: String,
    found: Found,
    retry_at: u64,
) -> Result<DesktopTrack, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        let (mut cover, mut retry_at) = (None, retry_at);
        if let Some(url) = &found.cover_url {
            match covers::download(&covers::agent(), url) {
                Ok(bytes) => cover = Some(bytes),
                // The names are kept; the cover is tried again in an hour.
                Err(_) => retry_at = retry_at.min(now() + 3_600_000),
            }
        }
        store(&paths, &id, name, found, cover, retry_at)
    })
    .await
}

fn discard(paths: &LibraryPaths, ids: &[String]) -> Result<Vec<DesktopTrack>, String> {
    let covers = state::update(&path(paths), |all: &mut Store| {
        let mut covers = Vec::new();
        for id in ids {
            if let Some(entry) = all.get_mut(id) {
                covers.extend(entry.cover.take().map(|file| (id.clone(), file)));
                *entry = Details { name: entry.name.clone(), retry_at: NEVER, ..Default::default() };
            }
        }
        Ok(covers)
    })?;
    let current = covers::custom_covers(paths);
    for (id, file) in covers {
        // A cover chosen since then belongs to the listener.
        if current.get(&id).and_then(|path| path.file_name()).is_some_and(|name| *name == *file) {
            covers::remove_custom(paths, &id);
        }
    }
    GENERATION.fetch_add(1, Ordering::Relaxed);
    let wanted: HashSet<&String> = ids.iter().collect();
    Ok(scan_tracks(paths)?.into_iter().filter(|track| wanted.contains(&track.id)).collect())
}

/// Undo: show the songs as they are in their files and do not look them up again.
#[tauri::command]
pub async fn discard_details(
    paths: State<'_, LibraryPaths>,
    ids: Vec<String>,
) -> Result<Vec<DesktopTrack>, String> {
    let paths = paths.inner().clone();
    blocking(move || discard(&paths, &ids)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const JPEG: [u8; 7] = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];

    fn library(tag: &str) -> (LibraryPaths, String) {
        let root = std::env::temp_dir().join(format!("prismatic-details-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let paths = LibraryPaths {
            state_directory: root.join(".prismatic"),
            output_directory: root.join("output"),
            music_directory: root.clone(),
            data_root: root,
        };
        fs::create_dir_all(&paths.state_directory).unwrap();
        fs::write(paths.music_directory.join("Messy Name.mp3"), []).unwrap();
        (paths, track_id("music", "messy name.mp3"))
    }

    fn found() -> Found {
        Found {
            title: Some("Song".into()),
            artist: Some("Band".into()),
            album: Some("Record".into()),
            cover_url: None,
        }
    }

    #[test]
    fn found_details_fill_gaps_and_edits_win() {
        let (paths, id) = library("fill");
        let before = find_track(&paths, &id).unwrap().lookup.unwrap();
        assert!(!before.tagged && !before.corrected && before.artist_missing && before.cover_missing);
        let track = store(&paths, &id, "Messy Name".into(), found(), Some(JPEG.to_vec()), 5).unwrap();
        assert_eq!((&*track.title, &*track.artist, &*track.album), ("Song", "Band", "Record"));
        assert!(track.cover_path.is_some());
        let lookup = track.lookup.unwrap();
        assert_eq!(lookup.name, "Messy Name");
        assert!(lookup.corrected && !lookup.artist_missing && !lookup.cover_missing);
        assert_eq!(lookup.retry_at, 5);

        let edit = tags::TagEdit { artist: Some("Mine".into()), ..Default::default() };
        let edited = update_tracks_inner(&paths, &[id.clone()], edit, false).unwrap().tracks;
        assert_eq!((&*edited[0].title, &*edited[0].artist), ("Song", "Mine"));
        // A later search without a result keeps what is known.
        let kept = store(&paths, &id, "Messy Name".into(), Found::default(), None, 9).unwrap();
        assert_eq!((&*kept.title, &*kept.album), ("Song", "Record"));
        fs::remove_dir_all(&paths.data_root).unwrap();
    }

    #[test]
    fn a_correction_ends_when_the_file_title_changes() {
        let details = Details { name: "Old".into(), title: Some("New".into()), ..Default::default() };
        assert_eq!(details.title_for("Old").unwrap(), "New");
        assert!(details.title_for("Other").is_none());
    }

    #[test]
    fn undo_restores_the_file_details_but_not_over_a_chosen_cover() {
        let (paths, id) = library("undo");
        store(&paths, &id, "Messy Name".into(), found(), Some(JPEG.to_vec()), 5).unwrap();
        let track = discard(&paths, &[id.clone()]).unwrap().remove(0);
        assert_eq!((&*track.title, &*track.artist), ("Messy Name", "Unknown artist"));
        assert!(track.cover_path.is_none());
        assert_eq!(track.lookup.unwrap().retry_at, NEVER);

        store(&paths, &id, "Messy Name".into(), found(), Some(JPEG.to_vec()), 5).unwrap();
        covers::write_custom(&paths, &id, b"\x89PNG chosen").unwrap();
        assert!(discard(&paths, &[id]).unwrap()[0].cover_path.is_some());
        fs::remove_dir_all(&paths.data_root).unwrap();
    }
}
