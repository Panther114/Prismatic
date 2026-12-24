//! Library scan with a persistent index.
//!
//! The index remembers, per file, the parsed tags and the track id. Unchanged
//! files are not parsed again, and a file that was renamed or moved is
//! recognised by its audio content and keeps its id, so playlists, favourites,
//! edits and artwork stay attached to it.

use super::*;
use lofty::tag::ItemKey;
use std::io::{Seek, SeekFrom};

/// Bump when the stored metadata changes shape; ids are kept, tags re-read.
const META_VERSION: u32 = 1;
const FINGERPRINT_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
struct Meta {
    version: u32,
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    duration: f64,
    bitrate: Option<u32>,
    format: String,
    /// File name inside `.prismatic/covers`.
    cover: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
struct Record {
    id: String,
    size: u64,
    /// Milliseconds since the epoch.
    modified: u64,
    fingerprint: String,
    /// When the file first appeared in the library, in milliseconds.
    added: u64,
    meta: Meta,
}

/// `source:relative/path` in lower case → record.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Index {
    files: HashMap<String, Record>,
}

static INDEX: Mutex<Option<HashMap<PathBuf, Index>>> = Mutex::new(None);

fn index_path(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("index.json")
}

fn key_for(source: &str, relative: &str) -> String {
    format!("{source}:{}", relative.replace('\\', "/").to_lowercase())
}

struct Found {
    key: String,
    source: String,
    label: String,
    path: PathBuf,
    relative: String,
    size: u64,
    modified: u64,
    created: u64,
}

fn millis(time: std::io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_millis() as u64)
        .unwrap_or_default()
}

fn read_at(file: &mut File, offset: u64, length: usize) -> std::io::Result<Vec<u8>> {
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::with_capacity(length);
    file.take(length as u64).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// Hash of a stretch of encoded audio, chosen so that editing tags or artwork
/// does not change it.
pub fn fingerprint(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let extension = path.extension()?.to_str()?.to_lowercase();
    let start = match extension.as_str() {
        "mp3" | "aac" => {
            let head = read_at(&mut file, 0, 10).ok()?;
            let mut offset = 0u64;
            if head.len() == 10 && head.starts_with(b"ID3") {
                offset = head[6..10]
                    .iter()
                    .fold(0u64, |total, byte| (total << 7) | (byte & 0x7F) as u64)
                    + 10;
            }
            // Skip padding between the tag and the first frame.
            loop {
                let block = read_at(&mut file, offset, 4096).ok()?;
                if block.is_empty() {
                    break offset;
                }
                match block.iter().position(|byte| *byte != 0) {
                    Some(position) => break offset + position as u64,
                    None => offset += block.len() as u64,
                }
            }
        }
        "m4a" => {
            let mut offset = 0u64;
            loop {
                let head = read_at(&mut file, offset, 16).ok()?;
                if head.len() < 8 {
                    break size.saturating_sub(FINGERPRINT_BYTES as u64);
                }
                let mut length = u32::from_be_bytes(head[0..4].try_into().ok()?) as u64;
                let mut header = 8;
                if length == 1 && head.len() == 16 {
                    length = u64::from_be_bytes(head[8..16].try_into().ok()?);
                    header = 16;
                }
                if &head[4..8] == b"mdat" {
                    break offset + header;
                }
                if length < 8 {
                    break size.saturating_sub(FINGERPRINT_BYTES as u64);
                }
                offset += length;
            }
        }
        _ => size.saturating_sub(FINGERPRINT_BYTES as u64),
    };
    let bytes = read_at(&mut file, start, FINGERPRINT_BYTES).ok()?;
    // Too little audio to tell files apart.
    if bytes.len() < 1024 {
        return None;
    }
    Some(sha1_bytes(&bytes)[..20].to_owned())
}

fn joined(tag: &lofty::tag::Tag, key: ItemKey) -> Option<String> {
    let mut values: Vec<String> = Vec::new();
    for value in tag.get_strings(&key).flat_map(|value| value.split('\0')) {
        let value = value.trim();
        if !value.is_empty() && !values.iter().any(|known| known == value) {
            values.push(value.to_owned());
        }
    }
    (!values.is_empty()).then(|| values.join(", "))
}

fn read_meta(paths: &LibraryPaths, id: &str, path: &Path) -> Meta {
    let mut meta = Meta {
        version: META_VERSION,
        format: path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("audio")
            .to_uppercase(),
        ..Default::default()
    };
    let Ok(tagged) = Probe::open(path).and_then(|probe| probe.read()) else {
        return meta;
    };
    let properties = tagged.properties();
    meta.duration = properties.duration().as_secs_f64();
    meta.bitrate = properties.audio_bitrate();
    meta.format = format!("{:?}", tagged.file_type());
    if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
        meta.title = joined(tag, ItemKey::TrackTitle);
        meta.artist = joined(tag, ItemKey::TrackArtist);
        meta.album = joined(tag, ItemKey::AlbumTitle);
        meta.cover = tag
            .pictures()
            .first()
            .and_then(|picture| cached_cover(paths, id, picture.data()))
            .and_then(|file| {
                Path::new(&file)
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
            });
    }
    meta
}

fn walk(paths: &LibraryPaths, config: &Settings) -> (Vec<Found>, HashSet<String>) {
    let mut found = Vec::new();
    let mut available = HashSet::new();
    for (source, root, label) in sources(paths, config) {
        if !root.is_dir() {
            continue;
        }
        available.insert(source.clone());
        for entry in WalkDir::new(&root)
            .follow_links(false)
            .into_iter()
            .filter_entry(include_entry)
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_file() && is_audio(entry.path()))
        {
            let Ok(info) = entry.metadata() else { continue };
            let path = entry.into_path();
            let relative = path
                .strip_prefix(&root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            found.push(Found {
                key: key_for(&source, &relative),
                source: source.clone(),
                label: label.clone(),
                relative,
                size: info.len(),
                modified: millis(info.modified()),
                created: millis(info.created()),
                path,
            });
        }
    }
    (found, available)
}

/// Run `work` over the items on a few threads, keeping their order.
fn parallel<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let threads = std::thread::available_parallelism()
        .map(|count| count.get().min(8))
        .unwrap_or(4);
    if items.len() < 16 || threads < 2 {
        return items.iter().map(work).collect();
    }
    let chunk = items.len().div_ceil(threads);
    std::thread::scope(|scope| {
        let handles: Vec<_> = items
            .chunks(chunk)
            .map(|part| scope.spawn(|| part.iter().map(&work).collect::<Vec<R>>()))
            .collect();
        handles
            .into_iter()
            .flat_map(|handle| handle.join().expect("scan worker panicked"))
            .collect()
    })
}

/// Bring the index in line with the files on disk. Returns true when it changed.
fn reconcile(
    paths: &LibraryPaths,
    index: &mut Index,
    found: &[Found],
    available: &HashSet<String>,
) -> bool {
    let live: HashSet<&str> = found.iter().map(|file| file.key.as_str()).collect();
    let mut taken: HashSet<String> = index
        .files
        .iter()
        .filter(|(key, _)| live.contains(key.as_str()))
        .map(|(_, record)| record.id.clone())
        .collect();
    let covers = paths.state_directory.join("covers");
    let stale: Vec<&Found> = found
        .iter()
        .filter(|file| {
            index.files.get(&file.key).is_none_or(|record| {
                record.size != file.size
                    || record.modified != file.modified
                    || record.meta.version != META_VERSION
                    || record
                        .meta
                        .cover
                        .as_ref()
                        .is_some_and(|name| !covers.join(name).is_file())
            })
        })
        .collect();
    if stale.is_empty() {
        return false;
    }
    let prints = parallel(&stale, |file| fingerprint(&file.path).unwrap_or_default());

    // Files that vanished from a folder that is still there may have moved.
    let mut orphans: HashMap<String, Vec<String>> = HashMap::new();
    for (key, record) in &index.files {
        let source = key.split(':').next().unwrap_or_default();
        if !live.contains(key.as_str())
            && available.contains(source)
            && !record.fingerprint.is_empty()
        {
            orphans
                .entry(record.fingerprint.clone())
                .or_default()
                .push(key.clone());
        }
    }

    let mut ids = Vec::with_capacity(stale.len());
    for (file, print) in stale.iter().zip(&prints) {
        let previous = match index.files.get(&file.key) {
            Some(record) => Some((record.id.clone(), record.added)),
            None => orphans
                .get_mut(print)
                .and_then(Vec::pop)
                .and_then(|key| index.files.remove(&key))
                .map(|record| (record.id, record.added)),
        };
        let (id, added) = previous.unwrap_or_else(|| {
            let mut id = track_id(&file.source, &file.relative);
            // The id belongs to a song that has since been renamed.
            let mut salt = 0;
            while taken.contains(&id) {
                salt += 1;
                id = track_id(&file.source, &format!("{}#{salt}", file.relative));
            }
            (id, if file.created > 0 { file.created } else { file.modified })
        });
        taken.insert(id.clone());
        ids.push((id, added));
    }

    let jobs: Vec<(&Found, &String)> = stale
        .iter()
        .copied()
        .zip(ids.iter().map(|(id, _)| id))
        .collect();
    let metas = parallel(&jobs, |(file, id)| read_meta(paths, id, &file.path));
    for (((file, print), (id, added)), meta) in stale.iter().zip(prints).zip(ids.clone()).zip(metas) {
        index.files.insert(
            file.key.clone(),
            Record {
                id,
                size: file.size,
                modified: file.modified,
                fingerprint: print,
                added,
                meta,
            },
        );
    }
    true
}

fn with_index<R>(paths: &LibraryPaths, work: impl FnOnce(&mut Index) -> R) -> R {
    let mut guard = INDEX.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let index = guard
        .get_or_insert_with(HashMap::new)
        .entry(paths.state_directory.clone())
        .or_insert_with(|| state::load(&index_path(paths)).unwrap_or_default());
    work(index)
}

/// Drop files the listener removed, so a later import starts afresh.
pub fn forget(paths: &LibraryPaths, ids: &HashSet<String>) {
    with_index(paths, |index| {
        let before = index.files.len();
        index.files.retain(|_, record| !ids.contains(&record.id));
        if index.files.len() != before {
            let _ = state::save(&index_path(paths), index);
        }
    });
}

/// Every id the index knows, including files that are currently missing.
pub fn known_ids(paths: &LibraryPaths) -> HashSet<String> {
    with_index(paths, |index| {
        index.files.values().map(|record| record.id.clone()).collect()
    })
}

/// The first of the values, in order of precedence, that is not empty.
fn chosen(change: Option<&String>, tag: Option<&String>, found: Option<&String>) -> Option<String> {
    change
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| tag.or(found).cloned())
}

/// All tracks, optionally including the ones hidden from the library.
fn collect(paths: &LibraryPaths, include_hidden: bool) -> Result<Vec<DesktopTrack>, String> {
    let config = settings(paths);
    let (found, available) = walk(paths, &config);
    let records: Vec<Option<Record>> = with_index(paths, |index| {
        if reconcile(paths, index, &found, &available) {
            let _ = state::save(&index_path(paths), index);
        }
        found
            .iter()
            .map(|file| index.files.get(&file.key).cloned())
            .collect()
    });

    let hidden: HashSet<&str> = config.hidden.iter().map(String::as_str).collect();
    let overrides: HashMap<String, Override> =
        state::load(&overrides_path(paths)).unwrap_or_default();
    let details = details::load(paths);
    let custom_covers = covers::custom_covers(paths);
    let cover_directory = paths.state_directory.join("covers");
    let mut tracks = Vec::with_capacity(found.len());
    for (file, record) in found.into_iter().zip(records) {
        let Some(Record { id, meta, added, .. }) = record else { continue };
        if !include_hidden && hidden.contains(id.as_str()) {
            continue;
        }
        let name = |value: Option<&std::ffi::OsStr>| {
            value.and_then(|value| value.to_str()).unwrap_or("Untitled").to_owned()
        };
        let change = overrides.get(&id);
        let custom = custom_covers.get(&id);
        let folder = Path::new(&file.relative)
            .parent()
            .filter(|value| !value.as_os_str().is_empty())
            .map(|value| format!("{}/{}", file.label, value.to_string_lossy().replace('\\', "/")))
            .unwrap_or_else(|| file.label.clone());
        let quality = analysis::cached(paths, &id, &file.path);
        let found = details.get(&id);
        let title = meta.title.clone().unwrap_or_else(|| name(file.path.file_stem()));
        let corrected = found.and_then(|found| found.title_for(&title));
        let edited = change.and_then(|c| c.title.as_ref());
        let artist = chosen(change.and_then(|c| c.artist.as_ref()), meta.artist.as_ref(), found.and_then(|f| f.artist.as_ref()));
        let album = chosen(change.and_then(|c| c.album.as_ref()), meta.album.as_ref(), found.and_then(|f| f.album.as_ref()));
        let lookup = details::Lookup {
            name: title.clone(),
            tagged: meta.title.is_some(),
            corrected: edited.is_some() || corrected.is_some(),
            artist_missing: artist.is_none(),
            album_missing: album.is_none(),
            cover_missing: custom.is_none() && meta.cover.is_none(),
            // A new title in the file is a reason to look again.
            retry_at: found.filter(|found| found.name == title).map_or(0, |found| found.retry_at),
        };
        tracks.push(DesktopTrack {
            unmeasurable: quality.is_none() && analysis::failed(paths, &id, &file.path),
            // Unlike the other fields, a correction replaces the title in the file.
            title: chosen(edited, corrected, None).unwrap_or(title),
            artist: artist.unwrap_or_else(|| "Unknown artist".into()),
            album: album.unwrap_or_default(),
            lookup: Some(lookup),
            cover_path: custom
                .cloned()
                .or_else(|| meta.cover.as_ref().map(|name| cover_directory.join(name)))
                .map(|path| path.to_string_lossy().into_owned()),
            custom_cover: custom.is_some(),
            file_name: name(file.path.file_name()),
            media_path: file.path.to_string_lossy().into_owned(),
            source_id: file.source,
            relative_path: file.relative,
            folder,
            duration: meta.duration,
            bitrate: meta.bitrate,
            format: meta.format,
            added_at: added,
            external: false,
            quality,
            id,
        });
    }
    tracks.sort_by_cached_key(|track| (track.title.to_lowercase(), track.artist.to_lowercase()));
    Ok(tracks)
}

/// A track for a file outside the library; nothing about it is stored.
pub fn external_track(paths: &LibraryPaths, path: &Path) -> DesktopTrack {
    let text = path.to_string_lossy().into_owned();
    let id = track_id("external", &text);
    let meta = read_meta(paths, &id, path);
    let name = |value: Option<&std::ffi::OsStr>| {
        value.and_then(|value| value.to_str()).unwrap_or("Untitled").to_owned()
    };
    let cover = meta.cover.map(|name| {
        let file = paths.state_directory.join("covers").join(name);
        file.to_string_lossy().into_owned()
    });
    DesktopTrack {
        source_id: "external".into(),
        file_name: name(path.file_name()),
        relative_path: name(path.file_name()),
        folder: path.parent().map(|value| value.to_string_lossy().into_owned()).unwrap_or_default(),
        cover_path: cover,
        title: meta.title.unwrap_or_else(|| name(path.file_stem())),
        artist: meta.artist.unwrap_or_else(|| "Unknown artist".into()),
        album: meta.album.unwrap_or_default(),
        duration: meta.duration,
        bitrate: meta.bitrate,
        format: meta.format,
        quality: None,
        custom_cover: false,
        unmeasurable: false,
        added_at: 0,
        external: true,
        lookup: None,
        media_path: text,
        id,
    }
}

pub fn scan_tracks(paths: &LibraryPaths) -> Result<Vec<DesktopTrack>, String> {
    collect(paths, false)
}

/// Ids of files at the given absolute paths, in the order given and without
/// repeats. Hidden tracks at those paths become visible again.
pub fn adopt(paths: &LibraryPaths, files: &[PathBuf]) -> Result<Vec<String>, String> {
    let mut ids: Vec<String> = Vec::new();
    for id in adopt_each(paths, files)?.into_iter().flatten() {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    Ok(ids)
}

/// Like `adopt`, with one entry per file.
pub fn adopt_each(paths: &LibraryPaths, files: &[PathBuf]) -> Result<Vec<Option<String>>, String> {
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let lower = |path: &Path| path.to_string_lossy().to_lowercase();
    let by_path: HashMap<String, String> = collect(paths, true)?
        .into_iter()
        .map(|track| (lower(Path::new(&track.media_path)), track.id))
        .collect();
    let ids: Vec<Option<String>> = files
        .iter()
        .map(|file| by_path.get(&lower(file)).cloned())
        .collect();
    let shown: HashSet<&String> = ids.iter().flatten().collect();
    state::update(&settings_path(paths), |config: &mut Settings| {
        config.hidden.retain(|id| !shown.contains(id));
        Ok(())
    })?;
    Ok(ids)
}

/// Remove leftovers of tracks that are gone: hidden entries that match no file,
/// the retired waveform cache and extracted artwork. Custom artwork is kept as long as the
/// index still knows the track (its drive may only be unplugged).
pub fn clean_up(paths: &LibraryPaths) {
    let Ok(all) = collect(paths, true) else { return };
    let config = settings(paths);
    let complete = config
        .watch_folders
        .iter()
        .filter(|folder| folder.enabled)
        .all(|folder| Path::new(&folder.path).is_dir())
        && paths.music_directory.is_dir();
    if !complete {
        return;
    }
    let live: HashSet<&str> = all.iter().map(|track| track.id.as_str()).collect();
    let _ = state::update(&settings_path(paths), |config: &mut Settings| {
        config.hidden.retain(|id| live.contains(id.as_str()));
        Ok(())
    });
    // Waveform caches belong to versions before 2.4.
    let _ = fs::remove_dir_all(paths.state_directory.join("waveforms"));
    remove_files(&paths.state_directory.join("covers"), |name| {
        !live.contains(name.split('.').next().unwrap_or_default())
    });
    let known = known_ids(paths);
    remove_files(&paths.state_directory.join("covers").join("custom"), |name| {
        !known.contains(name.split('-').next().unwrap_or_default())
    });
    remove_files(&paths.state_directory.join("lyrics"), |name| {
        !known.contains(name.split('.').next().unwrap_or_default())
    });
}

fn remove_files(directory: &Path, unwanted: impl Fn(&str) -> bool) {
    for entry in fs::read_dir(directory).into_iter().flatten().flatten() {
        if entry.path().is_file() && unwanted(&entry.file_name().to_string_lossy()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library(tag: &str) -> LibraryPaths {
        let root = std::env::temp_dir().join(format!(
            "prismatic-scan-{tag}-{}-{}",
            std::process::id(),
            TEST_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        let paths = LibraryPaths {
            state_directory: root.join(".prismatic"),
            output_directory: root.join("output"),
            music_directory: root.clone(),
            data_root: root,
        };
        fs::create_dir_all(&paths.state_directory).unwrap();
        paths
    }
    static TEST_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    fn audio(seed: u8) -> Vec<u8> {
        (0..200_000u32).map(|i| (i as u8).wrapping_mul(seed) ^ (i >> 8) as u8 | 1).collect()
    }

    fn id_of(paths: &LibraryPaths, name: &str) -> String {
        scan_tracks(paths)
            .unwrap()
            .into_iter()
            .find(|track| track.file_name == name)
            .unwrap_or_else(|| panic!("{name} not found"))
            .id
    }

    #[test]
    fn first_scan_keeps_the_path_derived_ids() {
        let paths = library("legacy");
        fs::write(paths.music_directory.join("Song.mp3"), audio(3)).unwrap();
        assert_eq!(id_of(&paths, "Song.mp3"), track_id("music", "song.mp3"));
        fs::remove_dir_all(&paths.data_root).unwrap();
    }

    #[test]
    fn renamed_and_retagged_files_keep_their_id() {
        let paths = library("rename");
        let root = &paths.music_directory;
        fs::write(root.join("old.mp3"), audio(3)).unwrap();
        let id = id_of(&paths, "old.mp3");
        fs::create_dir_all(root.join("Album")).unwrap();
        fs::remove_file(root.join("old.mp3")).unwrap();
        // Same audio behind a new ID3v2 header of 300 bytes with padding.
        let mut tagged = b"ID3\x04\x00\x00\x00\x00\x02\x2c".to_vec();
        tagged.extend(vec![0u8; 300]);
        tagged.extend(audio(3));
        fs::write(root.join("Album").join("new.mp3"), tagged).unwrap();
        assert_eq!(id_of(&paths, "new.mp3"), id);
        // A different song under the old name must not take over the identity.
        fs::write(root.join("old.mp3"), audio(7)).unwrap();
        assert_ne!(id_of(&paths, "old.mp3"), id);
        assert_eq!(id_of(&paths, "new.mp3"), id);
        fs::remove_dir_all(&paths.data_root).unwrap();
    }

    #[test]
    fn a_copy_is_a_separate_track_and_replacing_audio_keeps_the_id() {
        let paths = library("copy");
        let root = &paths.music_directory;
        fs::write(root.join("a.mp3"), audio(3)).unwrap();
        let id = id_of(&paths, "a.mp3");
        fs::write(root.join("b.mp3"), audio(3)).unwrap();
        assert_ne!(id_of(&paths, "b.mp3"), id);
        let mut better = audio(9);
        better.push(1);
        fs::write(root.join("a.mp3"), better).unwrap();
        assert_eq!(id_of(&paths, "a.mp3"), id);
        fs::remove_dir_all(&paths.data_root).unwrap();
    }

    #[test]
    fn clean_up_drops_hidden_entries_and_caches_without_a_file() {
        let paths = library("cleanup");
        fs::write(paths.music_directory.join("a.mp3"), audio(3)).unwrap();
        let id = id_of(&paths, "a.mp3");
        state::save(
            &settings_path(&paths),
            &Settings { hidden: vec!["gone".into(), id.clone()], ..Default::default() },
        )
        .unwrap();
        for folder in ["waveforms", "covers", "covers/custom"] {
            fs::create_dir_all(paths.state_directory.join(folder)).unwrap();
        }
        let covers = paths.state_directory.join("covers");
        for name in ["gone.jpg".to_owned(), format!("{id}.jpg")] {
            fs::write(covers.join(name), b"x").unwrap();
        }
        fs::write(covers.join("custom").join(format!("{id}-aa.jpg")), b"x").unwrap();
        fs::write(paths.state_directory.join("waveforms").join("gone-1-1.json"), b"[]").unwrap();
        clean_up(&paths);
        assert_eq!(settings(&paths).hidden, vec![id.clone()]);
        assert!(!covers.join("gone.jpg").exists());
        assert!(covers.join(format!("{id}.jpg")).exists());
        assert!(covers.join("custom").join(format!("{id}-aa.jpg")).exists());
        assert!(!paths.state_directory.join("waveforms").exists());
        fs::remove_dir_all(&paths.data_root).unwrap();
    }
}
