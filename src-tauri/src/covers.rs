//! Album artwork: online search, download, and per-track custom covers.
//!
//! Custom covers live in `.prismatic/covers/custom/{id}-{hash}.{ext}` and take
//! precedence over embedded artwork. Audio files are never modified. The hash
//! in the file name changes with the image, so the webview never shows a
//! stale cached copy after a change.

use super::*;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use std::time::Duration;

const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;
const RESULT_LIMIT: usize = 12;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverCandidate {
    source: &'static str,
    title: String,
    artist: String,
    album: String,
    /// Download independently via fetch_cover_image.
    thumbnail_url: String,
    /// Full-resolution image URL; pass to `fetch_cover_image`.
    url: String,
    /// Nominal edge length of the full image in pixels.
    size: u32,
    /// 0–100 match against the requested title and artist.
    score: u8,
}

pub fn agent() -> ureq::Agent {
    static SHARED: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    SHARED
        .get_or_init(|| {
            ureq::AgentBuilder::new()
                .timeout_connect(Duration::from_secs(6))
                .timeout(Duration::from_secs(15))
                .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Prismatic")
                .build()
        })
        .clone()
}

fn custom_directory(paths: &LibraryPaths) -> PathBuf {
    paths.state_directory.join("covers").join("custom")
}

/// Map of track id → custom cover path, read once per library scan.
pub fn custom_covers(paths: &LibraryPaths) -> HashMap<String, PathBuf> {
    let mut map = HashMap::new();
    if let Ok(entries) = fs::read_dir(custom_directory(paths)) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if let Some((id, _)) = name.split_once('-') {
                map.insert(id.to_owned(), entry.path());
            }
        }
    }
    map
}

pub fn remove_custom(paths: &LibraryPaths, id: &str) {
    if let Ok(entries) = fs::read_dir(custom_directory(paths)) {
        for entry in entries.flatten() {
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with(&format!("{id}-"))
            {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

fn is_image(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(b"\x89PNG")
        || (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"))
}

fn mime(bytes: &[u8]) -> &'static str {
    match image_extension(bytes) {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/jpeg",
    }
}

fn data_url(bytes: &[u8]) -> String {
    format!("data:{};base64,{}", mime(bytes), B64.encode(bytes))
}

/// Store image bytes as the custom cover of a track.
pub fn write_custom(paths: &LibraryPaths, id: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if !is_image(bytes) {
        return Err("The image must be a JPEG, PNG or WebP file".into());
    }
    let directory = custom_directory(paths);
    fs::create_dir_all(&directory).map_err(display_err)?;
    let file = directory.join(format!(
        "{id}-{}.{}",
        &sha1_bytes(bytes)[..8],
        image_extension(bytes)
    ));
    fs::write(&file, bytes).map_err(display_err)?;
    // Keep the previous artwork intact if the new file cannot be written.
    for entry in fs::read_dir(&directory).map_err(display_err)?.flatten() {
        if entry.path() != file
            && entry
                .file_name()
                .to_string_lossy()
                .starts_with(&format!("{id}-"))
        {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(file)
}

fn read_limited(reader: impl Read) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(display_err)?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("Image is larger than 20 MB".into());
    }
    Ok(bytes)
}

/// Only the artwork CDNs of the search providers may be downloaded.
fn allowed_host(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest
        .split(['/', '?', ':'])
        .next()
        .unwrap_or_default()
        .to_lowercase();
    host.ends_with(".mzstatic.com") || host.ends_with(".music.126.net")
}

pub fn download(agent: &ureq::Agent, url: &str) -> Result<Vec<u8>, String> {
    if !allowed_host(url) {
        return Err("Refusing to download artwork from an unknown host".into());
    }
    let response = agent.get(url).call().map_err(display_err)?;
    let bytes = read_limited(response.into_reader())?;
    if !is_image(&bytes) {
        return Err("The download is not an image".into());
    }
    Ok(bytes)
}

// ------------------------------------------------------------------ matching

pub fn normalize(text: &str) -> String {
    text.chars()
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// Similarity in 0..=1 from the longest common subsequence of normalized text.
pub fn similarity(a: &str, b: &str) -> f32 {
    let (a, b): (Vec<char>, Vec<char>) = (
        normalize(a).chars().collect(),
        normalize(b).chars().collect(),
    );
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let mut row = vec![0usize; b.len() + 1];
    for ca in &a {
        let mut prev = 0;
        for (j, cb) in b.iter().enumerate() {
            let tmp = row[j + 1];
            row[j + 1] = if ca == cb {
                prev + 1
            } else {
                row[j + 1].max(row[j])
            };
            prev = tmp;
        }
    }
    2.0 * row[b.len()] as f32 / (a.len() + b.len()) as f32
}

fn match_score(title: &str, artist: &str, cand_title: &str, cand_artist: &str) -> u8 {
    let mut t = similarity(title, cand_title);
    let (nt, nc) = (normalize(title), normalize(cand_title));
    if !nt.is_empty() && nc.contains(&nt) {
        t = t.max(0.9);
    }
    let a = if artist.trim().is_empty() {
        0.5
    } else {
        let (na, nca) = (normalize(artist), normalize(cand_artist));
        let mut a = similarity(artist, cand_artist);
        if !na.is_empty() && (nca.contains(&na) || na.contains(&nca)) && !nca.is_empty() {
            a = a.max(0.9);
        }
        a
    };
    ((0.65 * t + 0.35 * a) * 100.0).round().clamp(0.0, 100.0) as u8
}

/// Search text with download-site noise removed ("(SPOTISAVER)", "【MV】", hash suffixes).
pub fn clean_query(text: &str) -> String {
    let mut out = String::new();
    let mut depth = 0i32;
    for c in text.chars() {
        match c {
            '【' | '[' => depth += 1,
            '】' | ']' => depth = (depth - 1).max(0),
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    let lower = out.to_lowercase();
    for noise in [
        "(spotisaver)",
        "(official audio)",
        "(official video)",
        "(mv)",
        "(lyrics)",
    ] {
        if let Some(pos) = lower.find(noise) {
            out.replace_range(pos..pos + noise.len(), "");
            break;
        }
    }
    out.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches([' ', '-'])
        .to_owned()
}

/// One song in a catalogue, with the artwork of its album.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    source: &'static str,
    title: String,
    /// Alternative and translated titles.
    aliases: Vec<String>,
    artist: String,
    album: String,
    /// Seconds; 0 when unknown.
    duration: f64,
    #[serde(skip)]
    thumb_url: String,
    url: String,
    size: u32,
}

/// Japanese releases are listed under their original names only in Japan.
fn storefront(term: &str) -> &'static str {
    let kana = |c| ('\u{3040}'..='\u{30ff}').contains(&c);
    if term.chars().any(kana) { "JP" } else { "US" }
}

pub fn search_itunes(agent: &ureq::Agent, term: &str, limit: u32) -> Result<Vec<Hit>, String> {
    let response = agent
        .get("https://itunes.apple.com/search")
        .query("term", term)
        .query("media", "music")
        .query("entity", "song")
        .query("country", storefront(term))
        .query("limit", &limit.to_string())
        .call()
        .map_err(display_err)?;
    let body = response.into_json::<serde_json::Value>().map_err(display_err)?;
    Ok(body["results"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let art = item["artworkUrl100"].as_str()?;
                    Some(Hit {
                        source: "Apple Music",
                        title: item["trackName"].as_str().unwrap_or_default().to_owned(),
                        aliases: Vec::new(),
                        duration: item["trackTimeMillis"].as_f64().unwrap_or_default() / 1000.0,
                        artist: item["artistName"].as_str().unwrap_or_default().to_owned(),
                        album: item["collectionName"]
                            .as_str()
                            .unwrap_or_default()
                            .to_owned(),
                        thumb_url: art.replace("100x100bb", "300x300bb"),
                        url: art.replace("100x100bb", "1400x1400bb"),
                        size: 1400,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn search_netease(agent: &ureq::Agent, term: &str, limit: u32) -> Result<Vec<Hit>, String> {
    let response = agent
        .post("https://music.163.com/api/cloudsearch/pc")
        .set("Referer", "https://music.163.com/")
        .send_form(&[("s", term), ("type", "1"), ("limit", &limit.to_string()), ("offset", "0")])
        .map_err(display_err)?;
    let body = response.into_json::<serde_json::Value>().map_err(display_err)?;
    // Refused requests are answered with status 200 and an error code.
    if body["code"].as_i64().is_some_and(|code| code != 200) {
        return Err("NetEase refused the search".into());
    }
    Ok(body["result"]["songs"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let pic = item["al"]["picUrl"]
                        .as_str()?
                        .replacen("http://", "https://", 1);
                    let artists = item["ar"]
                        .as_array()
                        .map(|list| {
                            list.iter()
                                .filter_map(|a| a["name"].as_str())
                                .collect::<Vec<_>>()
                                .join(", ")
                        })
                        .unwrap_or_default();
                    let aliases = ["tns", "alia"]
                        .iter()
                        .filter_map(|key| item[*key].as_array())
                        .flatten()
                        .filter_map(|name| name.as_str().map(str::to_owned))
                        .collect();
                    Some(Hit {
                        source: "NetEase",
                        title: item["name"].as_str().unwrap_or_default().to_owned(),
                        aliases,
                        duration: item["dt"].as_f64().unwrap_or_default() / 1000.0,
                        artist: artists,
                        album: item["al"]["name"].as_str().unwrap_or_default().to_owned(),
                        thumb_url: format!("{pic}?param=300y300"),
                        url: format!("{pic}?param=1200y1200"),
                        size: 1200,
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

pub fn search(
    title: &str,
    artist: &str,
    query: Option<&str>,
) -> Result<Vec<CoverCandidate>, String> {
    let agent = agent();
    let title = clean_query(title);
    let artist = if artist == "Unknown artist" {
        ""
    } else {
        artist
    };
    let primary = artist
        .split([',', '/', '&'])
        .next()
        .unwrap_or_default()
        .trim()
        .to_owned();
    let term = query
        .map(clean_query)
        .filter(|q| !q.is_empty())
        .unwrap_or_else(|| format!("{title} {primary}").trim().to_owned());
    if term.is_empty() {
        return Err("Enter a title to search for".into());
    }
    let (itunes, netease) = std::thread::scope(|scope| {
        let a = scope.spawn(|| search_itunes(&agent, &term, 10).unwrap_or_default());
        let b = scope.spawn(|| search_netease(&agent, &term, 10).unwrap_or_default());
        (a.join().unwrap_or_default(), b.join().unwrap_or_default())
    });
    let itunes = if itunes.is_empty()
        && netease.is_empty()
        && query.is_none()
        && term != title
        && !title.is_empty()
    {
        search_itunes(&agent, &title, 10).unwrap_or_default()
    } else {
        itunes
    };

    // Interleave sources so both appear near the top, then rank by match.
    let mut hits: Vec<(u8, usize, Hit)> = Vec::new();
    let mut seen = HashSet::new();
    let reference_title = if query.is_some() && title.is_empty() {
        term.clone()
    } else {
        title.clone()
    };
    for (index, hit) in itunes.into_iter().zip_longest_vec(netease) {
        // One candidate per distinct artwork (same album art appears for many songs).
        let key = format!("{}|{}", hit.source, normalize(&hit.album));
        if !seen.insert(key) {
            continue;
        }
        let score = match_score(&reference_title, &primary, &hit.title, &hit.artist);
        hits.push((score, index, hit));
    }
    hits.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    hits.truncate(RESULT_LIMIT);

    Ok(hits
        .into_iter()
        .map(|(score, _, hit)| CoverCandidate {
            source: hit.source,
            title: hit.title,
            artist: hit.artist,
            album: hit.album,
            thumbnail_url: hit.thumb_url,
            url: hit.url,
            size: hit.size,
            score,
        })
        .collect())
}

/// Interleave two result lists (a0, b0, a1, b1, …) keeping an index for stable ordering.
trait ZipLongest {
    fn zip_longest_vec(self, other: Vec<Hit>) -> Vec<(usize, Hit)>;
}

impl ZipLongest for std::vec::IntoIter<Hit> {
    fn zip_longest_vec(self, other: Vec<Hit>) -> Vec<(usize, Hit)> {
        let mut a = self;
        let mut b = other.into_iter();
        let mut out = Vec::new();
        loop {
            let (x, y) = (a.next(), b.next());
            if x.is_none() && y.is_none() {
                break;
            }
            for hit in [x, y].into_iter().flatten() {
                out.push((out.len(), hit));
            }
        }
        out
    }
}

// ------------------------------------------------------------------ commands

#[tauri::command]
pub async fn search_covers(
    title: String,
    artist: String,
    query: Option<String>,
) -> Result<Vec<CoverCandidate>, String> {
    tauri::async_runtime::spawn_blocking(move || search(&title, &artist, query.as_deref()))
        .await
        .map_err(display_err)?
}

#[tauri::command]
pub async fn fetch_cover_image(url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || download(&agent(), &url).map(|b| data_url(&b)))
        .await
        .map_err(display_err)?
}

/// Current artwork of a track as a data URL (for cropping), or None.
#[tauri::command]
pub async fn current_cover(
    paths: State<'_, LibraryPaths>,
    id: String,
) -> Result<Option<String>, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        let Some(path) = find_track(&paths, &id)?.cover_path else {
            return Ok(None);
        };
        let bytes = read_limited(File::open(path).map_err(display_err)?)?;
        Ok(Some(data_url(&bytes)))
    })
    .await
}

/// Image picked by the user from disk, as a data URL.
#[tauri::command]
pub async fn read_image_file(path: String) -> Result<String, String> {
    blocking(move || {
        let bytes = read_limited(File::open(&path).map_err(display_err)?)?;
        if !is_image(&bytes) {
            return Err("Choose a JPEG, PNG or WebP image".into());
        }
        Ok(data_url(&bytes))
    })
    .await
}

#[tauri::command]
pub async fn set_track_cover(
    paths: State<'_, LibraryPaths>,
    id: String,
    image: String,
) -> Result<DesktopTrack, String> {
    let paths = paths.inner().clone();
    tauri::async_runtime::spawn_blocking(move || save_cover(&paths, &id, &image))
        .await
        .map_err(display_err)?
}

fn save_cover(paths: &LibraryPaths, id: &str, image: &str) -> Result<DesktopTrack, String> {
    let mut track = find_track(paths, id)?;
    let encoded = image.split_once(',').map(|(_, data)| data).unwrap_or(image);
    let bytes = B64
        .decode(encoded.trim())
        .map_err(|_| "The image data is not valid")?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err("Image is larger than 20 MB".into());
    }
    let file = write_custom(paths, id, &bytes)?;
    track.cover_path = Some(file.to_string_lossy().into_owned());
    track.custom_cover = true;
    GENERATION.fetch_add(1, Ordering::Relaxed);
    Ok(track)
}

/// Remove the custom cover so the embedded artwork (if any) shows again.
#[tauri::command]
pub async fn reset_track_cover(
    paths: State<'_, LibraryPaths>,
    id: String,
) -> Result<DesktopTrack, String> {
    let paths = paths.inner().clone();
    blocking(move || {
        remove_custom(&paths, &id);
        GENERATION.fetch_add(1, Ordering::Relaxed);
        find_track(&paths, &id)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_cleanup_removes_download_noise() {
        assert_eq!(clean_query("Aimer - 茜さす (SPOTISAVER)"), "Aimer - 茜さす");
        assert_eq!(clean_query("【G2R2014】 Altale 【MV】"), "Altale");
    }

    #[test]
    fn matching_prefers_same_title_and_artist() {
        let good = match_score("LAST STARDUST", "Aimer", "Last Stardust", "Aimer");
        let wrong = match_score("LAST STARDUST", "Aimer", "Stardust", "Someone Else");
        assert!(good >= 95, "{good}");
        assert!(wrong < good);
    }

    #[test]
    fn only_artwork_hosts_are_downloadable() {
        assert!(allowed_host(
            "https://is1-ssl.mzstatic.com/image/thumb/x.jpg"
        ));
        assert!(allowed_host(
            "https://p2.music.126.net/abc/1.jpg?param=300y300"
        ));
        assert!(!allowed_host("http://is1-ssl.mzstatic.com/x.jpg"));
        assert!(!allowed_host("https://evil.example.com/mzstatic.com/x.jpg"));
        assert!(!allowed_host("https://mzstatic.com.evil.net/x.jpg"));
    }

    #[test]
    fn saved_crop_is_returned_immediately_and_survives_rescan() {
        let root = std::env::temp_dir().join(format!("prismatic-crop-{}", std::process::id()));
        let paths = LibraryPaths {
            data_root: root.clone(),
            music_directory: root.clone(),
            state_directory: root.join(".prismatic"),
            output_directory: root.join("output"),
        };
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("song.mp3"), []).unwrap();
        let id = track_id("music", "song.mp3");
        let jpeg = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
        let track = save_cover(&paths, &id, &data_url(&jpeg)).unwrap();
        assert!(track.custom_cover);
        assert_eq!(fs::read(track.cover_path.as_ref().unwrap()).unwrap(), jpeg);
        assert!(save_cover(&paths, &id, "data:,").is_err());
        let scanned = find_track(&paths, &id).unwrap();
        assert_eq!(scanned.cover_path, track.cover_path);
        assert!(scanned.custom_cover);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn custom_cover_replaces_previous_file() {
        let root =
            std::env::temp_dir().join(format!("prismatic-cover-test-{}", std::process::id()));
        let paths = LibraryPaths {
            data_root: root.clone(),
            music_directory: root.clone(),
            state_directory: root.join(".prismatic"),
            output_directory: root.join("output"),
        };
        let jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        let png = *b"\x89PNG\r\n\x1a\nxyz";
        let first = write_custom(&paths, "abc123", &jpeg).unwrap();
        let second = write_custom(&paths, "abc123", &png).unwrap();
        assert!(!first.exists());
        assert_eq!(custom_covers(&paths).get("abc123"), Some(&second));
        assert!(write_custom(&paths, "abc123", b"not an image").is_err());
        let _ = fs::remove_dir_all(root);
    }
}
