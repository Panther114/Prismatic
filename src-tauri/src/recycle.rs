//! Removing audio files recoverably.

use super::*;

/// Move files to the Recycle Bin. Files that could not be moved stay in place
/// and are returned with the reason.
#[cfg(windows)]
pub fn recycle(files: &[PathBuf]) -> Vec<(PathBuf, String)> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
        FOF_WANTNUKEWARNING, FO_DELETE, SHFILEOPSTRUCTW,
    };
    let mut failed = Vec::new();
    for file in files {
        // The shell does not accept verbatim (`\\?\`) paths.
        let plain = file.to_string_lossy();
        let plain = match plain.strip_prefix(r"\\?\UNC\") {
            Some(rest) => format!(r"\\{rest}"),
            None => plain.strip_prefix(r"\\?\").unwrap_or(&plain).to_owned(),
        };
        // A double NUL ends the list of paths.
        let from: Vec<u16> = std::ffi::OsStr::new(&plain)
            .encode_wide()
            .chain([0, 0])
            .collect();
        let mut operation: SHFILEOPSTRUCTW = unsafe { std::mem::zeroed() };
        operation.wFunc = FO_DELETE;
        operation.pFrom = from.as_ptr();
        // NUKEWARNING: ask instead of deleting for good where no bin exists.
        operation.fFlags = (FOF_ALLOWUNDO
            | FOF_NOCONFIRMATION
            | FOF_NOERRORUI
            | FOF_SILENT
            | FOF_WANTNUKEWARNING) as _;
        // SAFETY: `from` is double-NUL terminated and outlives the call; every
        // other pointer in the structure is null, which the API allows.
        let code = unsafe { SHFileOperationW(&mut operation) };
        if file.exists() {
            let reason = if operation.fAnyOperationsAborted != 0 {
                "the deletion was cancelled".to_owned()
            } else {
                format!("Windows could not move it to the Recycle Bin (code {code})")
            };
            failed.push((file.clone(), reason));
        }
    }
    failed
}

/// Elsewhere, reserve a unique recovery folder beside the original file.
#[cfg(not(windows))]
pub fn recycle(files: &[PathBuf]) -> Vec<(PathBuf, String)> {
    files
        .iter()
        .filter_map(|file| {
            let result = (|| {
                let trash = file.parent().ok_or("no parent folder")?.join(".prismatic-trash");
                fs::create_dir_all(&trash).map_err(display_err)?;
                let name = file.file_name().ok_or("no file name")?;
                let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(display_err)?.as_nanos();
                let slot = trash.join(format!("{stamp}-{}", std::process::id()));
                // Reserve the destination before rename, which can replace an existing file on Unix.
                fs::create_dir(&slot).map_err(display_err)?;
                fs::rename(file, slot.join(name)).map_err(display_err)
            })();
            result.err().map(|error: String| (file.clone(), error))
        })
        .collect()
}

#[cfg(all(test, not(windows)))]
#[test]
fn repeated_removals_preserve_both_files() {
    let root = std::env::temp_dir().join(format!("prismatic-recycle-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    let path = root.join("song.mp3");
    for content in ["first", "second"] {
        fs::write(&path, content).unwrap();
        assert!(recycle(std::slice::from_ref(&path)).is_empty());
    }
    let mut copies: Vec<_> = fs::read_dir(root.join(".prismatic-trash")).unwrap()
        .map(|item| fs::read_to_string(item.unwrap().path().join("song.mp3")).unwrap())
        .collect();
    copies.sort();
    assert_eq!(copies, ["first", "second"]);
    fs::remove_dir_all(root).unwrap();
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn recycled_file_leaves_its_folder() {
        let file = std::env::temp_dir().join(format!("prismatic recycle ü {}.txt", std::process::id()));
        fs::write(&file, b"test").unwrap();
        assert!(recycle(&[file.clone()]).is_empty());
        assert!(!file.exists());
    }
}
