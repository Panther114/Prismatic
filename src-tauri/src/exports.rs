//! Saving finished video exports into the output folder.

use super::*;
use std::io::{Seek as _, SeekFrom, Write as _};
use tauri::ipc::{InvokeBody, Request};

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let escaped = (bytes[i] == b'%')
            .then(|| text.get(i + 1..i + 3).and_then(|hex| u8::from_str_radix(hex, 16).ok()))
            .flatten();
        match escaped {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A plain file name that is valid on Windows.
fn safe_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '-' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').trim();
    if cleaned.is_empty() { "export.webm".into() } else { cleaned.to_owned() }
}

/// First free path of the form `name.webm`, `name (2).webm`, …
fn free_path(directory: &Path, name: &str) -> PathBuf {
    let wanted = directory.join(name);
    if !wanted.exists() {
        return wanted;
    }
    let stem = Path::new(name).file_stem().and_then(|v| v.to_str()).unwrap_or("export");
    let extension = Path::new(name).extension().and_then(|v| v.to_str()).unwrap_or("webm");
    (2..)
        .map(|n| directory.join(format!("{stem} ({n}).{extension}")))
        .find(|path| !path.exists())
        .expect("an unused number exists")
}

fn append(paths: &LibraryPaths, session: &str, first: bool, bytes: &[u8]) -> Result<PathBuf, String> {
    if session.is_empty() || !session.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Invalid export session".into());
    }
    fs::create_dir_all(&paths.output_directory).map_err(display_err)?;
    let partial = paths.output_directory.join(format!(".export-{session}.partial"));
    let mut file = fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(!first)
        .truncate(first)
        .open(&partial)
        .map_err(display_err)?;
    file.write_all(bytes).map_err(display_err)?;
    Ok(partial)
}

/// Overwrite bytes written earlier; the container header is completed this way.
fn patch(paths: &LibraryPaths, session: &str, offset: u64, bytes: &[u8]) -> Result<(), String> {
    let partial = append(paths, session, false, &[])?;
    let mut file = fs::OpenOptions::new().write(true).open(partial).map_err(display_err)?;
    file.seek(SeekFrom::Start(offset)).map_err(display_err)?;
    file.write_all(bytes).map_err(display_err)
}

fn finish(paths: &LibraryPaths, session: &str, name: &str) -> Result<String, String> {
    let partial = append(paths, session, false, &[])?;
    let target = free_path(&paths.output_directory, &safe_name(name));
    fs::rename(&partial, &target).map_err(display_err)?;
    Ok(target.to_string_lossy().into_owned())
}

/// Append one block of the video, or overwrite earlier bytes when `x-offset` is
/// present. Other headers: `x-session`, `x-first`.
#[tauri::command]
pub async fn write_export_chunk(
    paths: State<'_, LibraryPaths>,
    request: Request<'_>,
) -> Result<(), String> {
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(percent_decode)
            .unwrap_or_default()
    };
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary data".into());
    };
    if let Ok(offset) = header("x-offset").parse::<u64>() {
        return patch(&paths, &header("x-session"), offset, bytes);
    }
    append(&paths, &header("x-session"), header("x-first") == "1", bytes).map(|_| ())
}

/// Give the assembled video its final name; returns the full path.
#[tauri::command]
pub async fn finish_export(
    paths: State<'_, LibraryPaths>,
    session: String,
    file_name: String,
) -> Result<String, String> {
    finish(&paths, &session, &file_name)
}

/// Delete the partial file of a cancelled or failed export.
#[tauri::command]
pub async fn discard_export(paths: State<'_, LibraryPaths>, session: String) -> Result<(), String> {
    let partial = append(&paths, &session, false, &[])?;
    fs::remove_file(partial).map_err(display_err)
}

/// Delete partial exports left by an interrupted run.
pub fn clean_up(paths: &LibraryPaths) {
    for entry in fs::read_dir(&paths.output_directory).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".export-") && name.ends_with(".partial") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_are_joined_and_names_never_overwrite() {
        let root = std::env::temp_dir().join(format!("prismatic-export-{}", std::process::id()));
        let paths = LibraryPaths {
            state_directory: root.join(".prismatic"),
            output_directory: root.join("output"),
            music_directory: root.clone(),
            data_root: root.clone(),
        };
        for expected in ["A- B.webm", "A- B (2).webm"] {
            append(&paths, "s1", true, b"one").unwrap();
            append(&paths, "s1", false, b"twx").unwrap();
            patch(&paths, "s1", 5, b"o").unwrap();
            let path = PathBuf::from(finish(&paths, "s1", "A: B.webm").unwrap());
            assert_eq!(path.file_name().unwrap(), expected);
            assert_eq!(fs::read(path).unwrap(), b"onetwo");
        }
        assert!(append(&paths, "../x", true, b"").is_err());
        assert_eq!(percent_decode("%E7%A5%9E-a%2"), "神-a%2");
        fs::remove_dir_all(root).unwrap();
    }
}
