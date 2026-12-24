//! Lyrics: online lookup, text stored in or beside the audio file, and the
//! copy kept in `.prismatic/lyrics/{id}.json`. Matching and parsing happen in
//! the window (`src/lib/lyrics.ts`); this module only moves data.

use super::*;
use lofty::tag::ItemKey;
use serde_json::Value;

/// Far above any real lyrics; keeps a broken answer from filling memory.
const MAX_TEXT_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredLyrics {
    /// What `save_lyrics` last wrote for this song.
    saved: Option<Value>,
    /// `Song.lrc` beside `Song.mp3`.
    file: Option<String>,
    /// Lyrics field of the audio file's tag.
    embedded: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct LyricsSearch {
    lrclib: Value,
    netease: Value,
    /// Every request was answered, so a missing song is really missing.
    complete: bool,
}

fn directory(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("lyrics")
}

/// Track ids are short hex strings; anything else must not become a file name.
fn file_for(paths: &LibraryPaths, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid song id".into());
    }
    Ok(directory(paths).join(format!("{id}.json")))
}

pub fn read(paths: &LibraryPaths, id: &str) -> Option<Vec<u8>> {
    fs::read(file_for(paths, id).ok()?).ok()
}

pub fn write(paths: &LibraryPaths, id: &str, bytes: &[u8]) -> Result<(), String> {
    let file = file_for(paths, id)?;
    fs::create_dir_all(directory(paths)).map_err(display_err)?;
    state::write_atomic(&file, bytes)
}

pub fn remove(paths: &LibraryPaths, id: &str) {
    if let Ok(file) = file_for(paths, id) {
        let _ = fs::remove_file(file);
    }
}

/// Lyric files come in UTF-8 or UTF-16; other encodings are read loosely.
fn decode(bytes: &[u8]) -> String {
    let wide = |pair: fn([u8; 2]) -> u16| {
        String::from_utf16_lossy(&bytes[2..].chunks_exact(2).map(|c| pair([c[0], c[1]])).collect::<Vec<_>>())
    };
    match bytes {
        [0xFF, 0xFE, ..] => wide(u16::from_le_bytes),
        [0xFE, 0xFF, ..] => wide(u16::from_be_bytes),
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

fn beside(media: &Path) -> Option<String> {
    let file = media.with_extension("lrc");
    if fs::metadata(&file).ok()?.len() > MAX_TEXT_BYTES {
        return None;
    }
    let text = decode(&fs::read(file).ok()?);
    (!text.trim().is_empty()).then_some(text)
}

fn embedded(media: &Path) -> Option<String> {
    let tagged = Probe::open(media).ok()?.guess_file_type().ok()?.read().ok()?;
    tagged
        .tags()
        .iter()
        .filter_map(|tag| tag.get_string(&ItemKey::Lyrics))
        .find(|text| !text.trim().is_empty())
        .map(str::to_owned)
}

#[tauri::command]
pub async fn track_lyrics(
    paths: State<'_, LibraryPaths>,
    id: String,
) -> Result<StoredLyrics, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        let saved = read(&paths, &id).and_then(|bytes| serde_json::from_slice(&bytes).ok());
        // Songs opened from outside the library have no entry here.
        let media = find_track(&paths, &id).ok().map(|track| PathBuf::from(track.media_path));
        Ok(StoredLyrics {
            saved,
            file: media.as_deref().and_then(beside),
            embedded: media.as_deref().and_then(embedded),
        })
    })
    .await
}

/// Store the lyrics of a song, or forget them when `lyrics` is null.
#[tauri::command]
pub async fn save_lyrics(
    paths: State<'_, LibraryPaths>,
    id: String,
    lyrics: Option<Value>,
) -> Result<(), String> {
    let paths = paths.inner().clone();
    blocking(move || match lyrics {
        Some(value) => write(&paths, &id, &serde_json::to_vec(&value).map_err(display_err)?),
        None => {
            remove(&paths, &id);
            Ok(())
        }
    })
    .await
}

fn json(response: ureq::Response) -> Result<Value, String> {
    let mut text = String::new();
    response
        .into_reader()
        .take(MAX_TEXT_BYTES)
        .read_to_string(&mut text)
        .map_err(display_err)?;
    serde_json::from_str(&text).map_err(display_err)
}

fn lrclib(agent: &ureq::Agent, params: &[(&str, &str)]) -> Result<Vec<Value>, String> {
    let mut request = agent.get("https://lrclib.net/api/search");
    for (name, value) in params {
        request = request.query(name, value);
    }
    match json(request.call().map_err(display_err)?)? {
        Value::Array(items) => Ok(items),
        _ => Ok(Vec::new()),
    }
}

fn netease(agent: &ureq::Agent, term: &str) -> Result<Vec<Value>, String> {
    let response = agent
        .post("https://music.163.com/api/cloudsearch/pc")
        .set("Referer", "https://music.163.com/")
        .send_form(&[("s", term), ("type", "1"), ("limit", "20"), ("offset", "0")])
        .map_err(display_err)?;
    Ok(json(response)?["result"]["songs"].as_array().cloned().unwrap_or_default())
}

/// Both services answer slowly or not at all now and then; one more try usually helps.
fn patient(request: impl Fn() -> Result<Vec<Value>, String>) -> Result<Vec<Value>, String> {
    request().or_else(|_| {
        std::thread::sleep(std::time::Duration::from_millis(700));
        request()
    })
}

/// Two answers for the same service as one list without repeated entries.
fn merge(results: [Result<Vec<Value>, String>; 2]) -> Result<Value, String> {
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    let mut failure = None;
    for result in results {
        match result {
            Ok(list) => items.extend(list.into_iter().filter(|item| seen.insert(item["id"].to_string()))),
            Err(error) => failure = Some(error),
        }
    }
    match failure {
        Some(error) if items.is_empty() => Err(error),
        _ => Ok(Value::Array(items)),
    }
}

/// Ask both services. Only the title and the artist, or the typed text, are sent.
#[tauri::command]
pub async fn search_lyrics(
    title: String,
    artist: String,
    query: Option<String>,
) -> Result<LyricsSearch, String> {
    blocking(move || {
        let agent = covers::agent();
        let combined = format!("{title} {artist}").trim().to_owned();
        let typed = query.filter(|text| !text.trim().is_empty());
        let first = typed.clone().unwrap_or(combined);
        let first = first.trim();
        if first.is_empty() {
            return Err("Enter a title to search for".into());
        }
        let fallback = typed.is_none() && !artist.is_empty() && !title.is_empty();
        let (a, b, c, d) = std::thread::scope(|scope| {
            let a = scope.spawn(|| {
                if typed.is_none() && !title.is_empty() {
                    patient(|| lrclib(&agent, &[("track_name", &title), ("artist_name", &artist)]))
                } else {
                    patient(|| lrclib(&agent, &[("q", first)]))
                }
            });
            let b = scope.spawn(|| if fallback { lrclib(&agent, &[("track_name", &title)]) } else { Ok(Vec::new()) });
            let c = scope.spawn(|| patient(|| netease(&agent, first)));
            let d = scope.spawn(|| if fallback { netease(&agent, &title) } else { Ok(Vec::new()) });
            let failed = || Err("The search failed".to_string());
            (
                a.join().unwrap_or_else(|_| failed()),
                b.join().unwrap_or_else(|_| failed()),
                c.join().unwrap_or_else(|_| failed()),
                d.join().unwrap_or_else(|_| failed()),
            )
        });
        let complete = a.is_ok() && b.is_ok() && c.is_ok() && d.is_ok();
        match (merge([a, b]), merge([c, d])) {
            (Err(_), Err(_)) => Err("The lyrics services could not be reached.".into()),
            (lrclib, netease) => Ok(LyricsSearch {
                lrclib: lrclib.unwrap_or(Value::Null),
                netease: netease.unwrap_or(Value::Null),
                complete,
            }),
        }
    })
    .await
}

/// Text, word timing, translation and romanization of one NetEase song.
#[tauri::command]
pub async fn fetch_lyrics(id: u64) -> Result<Value, String> {
    blocking(move || {
        let response = covers::agent()
            .get("https://music.163.com/api/song/lyric")
            .set("Referer", "https://music.163.com/")
            .query("id", &id.to_string())
            .query("lv", "1")
            .query("kv", "1")
            .query("tv", "-1")
            .query("rv", "-1")
            .query("yv", "-1")
            .call()
            .map_err(display_err)?;
        json(response)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(name: &str) -> LibraryPaths {
        let root = std::env::temp_dir().join(format!("prismatic-lyrics-{name}-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        LibraryPaths {
            data_root: root.clone(),
            music_directory: root.clone(),
            state_directory: root.join(".prismatic"),
            output_directory: root.join("output"),
        }
    }

    #[test]
    fn stored_lyrics_round_trip_and_reject_unsafe_ids() {
        let paths = paths("store");
        write(&paths, "abc123", b"{\"status\":\"none\"}").unwrap();
        assert_eq!(read(&paths, "abc123").unwrap(), b"{\"status\":\"none\"}");
        remove(&paths, "abc123");
        assert!(read(&paths, "abc123").is_none());
        assert!(write(&paths, "../player", b"{}").is_err());
        fs::remove_dir_all(&paths.data_root).unwrap();
    }

    #[test]
    fn a_lyric_file_beside_the_song_is_read_in_common_encodings() {
        let paths = paths("beside");
        let song = paths.data_root.join("Song.mp3");
        assert!(beside(&song).is_none());
        fs::write(song.with_extension("lrc"), "\u{feff}[00:01.00]星").unwrap();
        assert_eq!(beside(&song).unwrap(), "[00:01.00]星");
        let mut wide = vec![0xFF, 0xFE];
        wide.extend("[00:01.00]星".encode_utf16().flat_map(u16::to_le_bytes));
        fs::write(song.with_extension("lrc"), wide).unwrap();
        assert_eq!(beside(&song).unwrap(), "[00:01.00]星");
        fs::remove_dir_all(&paths.data_root).unwrap();
    }

    #[test]
    fn one_failed_request_does_not_hide_the_other_answer() {
        let song = serde_json::json!({"id": 7});
        let merged = merge([Err("offline".into()), Ok(vec![song.clone(), song])]).unwrap();
        assert_eq!(merged.as_array().unwrap().len(), 1);
        assert!(merge([Err("offline".into()), Ok(Vec::new())]).is_err());
    }
}
