//! Durable JSON state (settings, playlists, metadata edits, preferences).
//!
//! These files hold data the listener cannot recreate, so an unreadable file is
//! never treated as an empty one: it is set aside, the last good copy is
//! restored when there is one, and the window is told what happened.

use super::*;
use std::io::Write as _;

/// Serializes every read-modify-write cycle; commands run on several threads.
static LOCK: Mutex<()> = Mutex::new(());
static NOTICES: Mutex<Vec<String>> = Mutex::new(Vec::new());
static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn label(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn notify_user(message: String) {
    if let Ok(mut list) = NOTICES.lock() {
        list.push(message);
    }
}

/// Messages for the window, handed over once.
pub fn take_notices() -> Vec<String> {
    NOTICES
        .lock()
        .map(|mut list| std::mem::take(&mut *list))
        .unwrap_or_default()
}

fn parse<T: for<'a> Deserialize<'a>>(bytes: &[u8]) -> Option<T> {
    serde_json::from_slice(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes)).ok()
}

/// Write through a temporary file so a crash never leaves a half-written file.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(display_err)?;
    }
    let tmp = sibling(
        path,
        &format!(".{}.tmp", TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)),
    );
    let result = (|| {
        let mut file = File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    result.map_err(|error| {
        let _ = fs::remove_file(&tmp);
        display_err(error)
    })
}

/// Read a state file. A missing file is empty; an unreadable one is an error;
/// a corrupt one is set aside and replaced by the last good copy.
pub fn load<T: for<'a> Deserialize<'a> + Default>(path: &Path) -> Result<T, String> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(T::default()),
        Err(error) => return Err(format!("{} could not be read: {error}", label(path))),
    };
    if let Some(value) = parse(&bytes) {
        return Ok(value);
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let aside = sibling(path, &format!(".corrupt-{stamp}"));
    fs::rename(path, &aside).map_err(|error| {
        format!("{} is damaged and could not be set aside: {error}", label(path))
    })?;
    if let Ok(backup) = fs::read(sibling(path, ".bak")) {
        if let Some(value) = parse(&backup) {
            write_atomic(path, &backup)?;
            notify_user(format!(
                "{} was damaged. The last good copy was restored; the damaged file was kept as {}.",
                label(path),
                label(&aside)
            ));
            return Ok(value);
        }
    }
    notify_user(format!(
        "{} was damaged and no earlier copy exists. The damaged file was kept as {}.",
        label(path),
        label(&aside)
    ));
    Ok(T::default())
}

/// Replace a state file, keeping the previous valid version as `<name>.bak`.
pub fn save<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(display_err)?;
    if let Ok(previous) = fs::read(path) {
        if parse::<serde_json::Value>(&previous).is_some() {
            write_atomic(&sibling(path, ".bak"), &previous)?;
        }
    }
    write_atomic(path, format!("{text}\n").as_bytes())
}

/// Load, change and save one state file as a single step.
pub fn update<T, R>(path: &Path, change: impl FnOnce(&mut T) -> Result<R, String>) -> Result<R, String>
where
    T: for<'a> Deserialize<'a> + Default + Serialize,
{
    let _guard = LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut value: T = load(path)?;
    let before = serde_json::to_value(&value).map_err(display_err)?;
    let result = change(&mut value)?;
    if serde_json::to_value(&value).map_err(display_err)? != before || !path.exists() {
        save(path, &value)?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("prismatic-state-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join("playlists.json")
    }

    #[test]
    fn corrupt_state_is_kept_and_the_last_good_copy_restored() {
        let path = file("restore");
        save(&path, &vec!["one"]).unwrap();
        save(&path, &vec!["one", "two"]).unwrap();
        fs::write(&path, b"[\"one\", \"tw").unwrap();
        let value: Vec<String> = load(&path).unwrap();
        assert_eq!(value, vec!["one"]);
        let aside = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .flatten()
            .find(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"))
            .unwrap();
        assert_eq!(fs::read(aside.path()).unwrap(), b"[\"one\", \"tw");
        // The next change builds on the restored data.
        update(&path, |list: &mut Vec<String>| {
            list.push("three".into());
            Ok(())
        })
        .unwrap();
        assert_eq!(load::<Vec<String>>(&path).unwrap(), vec!["one", "three"]);
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }

    #[test]
    fn unreadable_state_is_an_error_and_missing_state_is_empty() {
        let path = file("unreadable");
        assert!(load::<Vec<String>>(&path).unwrap().is_empty());
        // A directory in place of the file cannot be read as a file.
        fs::create_dir_all(&path).unwrap();
        assert!(update(&path, |list: &mut Vec<String>| {
            list.push("lost".into());
            Ok(())
        })
        .is_err());
        assert!(path.is_dir());
        fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
