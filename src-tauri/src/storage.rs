// Local storage — everything under one data directory:
//   settings.json           app settings (shortcuts, sounds, …)
//   blobs/notes.json        note data
//   blobs/notes.json.bak    the notes as they were at the last launch
// No cloud, no accounts.
//
// No Tauri imports, so all of it is covered by `cargo test`.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::settings::{merge_settings, Settings, WindowFrame};

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub struct DataPaths {
    pub base_dir: PathBuf,
    pub blobs_dir: PathBuf,
    pub settings_file: PathBuf,
    pub state_file: PathBuf,
    /// pre-0.2 location, migrated on first load
    pub legacy_state_file: PathBuf,
}

/// Where things live. OXIDE_DATA_DIR overrides the location (dev runs, tests).
/// Same layout as the Electron builds, so an upgrade finds its notes.
pub fn resolve_data_paths(env: impl Fn(&str) -> Option<String>, home: &Path) -> DataPaths {
    let non_empty = |key: &str| env(key).filter(|v| !v.is_empty());
    let base_dir = match non_empty("OXIDE_DATA_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => non_empty("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local").join("share"))
            .join("oxidized"),
    };
    let blobs_dir = base_dir.join("blobs");
    let legacy_root = non_empty("APPDATA").map(PathBuf::from).unwrap_or_else(|| home.to_path_buf());
    DataPaths {
        settings_file: base_dir.join("settings.json"),
        state_file: blobs_dir.join("notes.json"),
        legacy_state_file: legacy_root.join("OxideNotes").join("notes.json"),
        base_dir,
        blobs_dir,
    }
}

/// The data directory, shortened for display in Settings.
pub fn describe_data_dir(paths: &DataPaths, env: impl Fn(&str) -> Option<String>, home: &Path) -> String {
    let set = |key: &str| env(key).is_some_and(|v| !v.is_empty());
    if !set("OXIDE_DATA_DIR") && set("LOCALAPPDATA") {
        return "%LOCALAPPDATA%\\oxidized".into();
    }
    match paths.base_dir.strip_prefix(home) {
        Ok(rest) if !home.as_os_str().is_empty() => format!("~/{}", rest.display()),
        _ => paths.base_dir.display().to_string(),
    }
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default()
}

pub fn system_env(key: &str) -> Option<String> {
    std::env::var(key).ok()
}

pub fn ensure_data_dirs(paths: &DataPaths) -> io::Result<()> {
    fs::create_dir_all(&paths.blobs_dir)
}

/// Screenshots were dropped in 1.1.1 — clear out what older builds left behind.
pub fn remove_leftover_shots(paths: &DataPaths) {
    let shots = paths.blobs_dir.join("shots");
    if shots.exists() {
        if let Err(err) = fs::remove_dir_all(&shots) {
            eprintln!("[oxide] failed to remove leftover shots: {err}");
        }
    }
}

// ---------------------------------------------------------------------------
// Atomic writes: write a sibling temp file, flush it, then rename it over the
// target, so a crash mid-write can never leave a truncated file behind.
// ---------------------------------------------------------------------------

const RENAME_ATTEMPTS: u32 = 5;

fn is_transient(err: &io::Error) -> bool {
    // Windows reports these while antivirus or the search indexer briefly
    // holds the target open; the rename usually succeeds a moment later.
    matches!(err.kind(), io::ErrorKind::PermissionDenied) || err.raw_os_error() == Some(32 /* ERROR_SHARING_VIOLATION */)
}

pub fn write_atomic(file: &Path, data: &str) -> io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut tmp_name = file.as_os_str().to_owned();
    tmp_name.push(".tmp");
    let tmp = PathBuf::from(tmp_name);
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(data.as_bytes())?;
        f.sync_all()?;
    }
    for attempt in 1..=RENAME_ATTEMPTS {
        match fs::rename(&tmp, file) {
            Ok(()) => return Ok(()),
            Err(err) if is_transient(&err) && attempt < RENAME_ATTEMPTS => {
                std::thread::sleep(std::time::Duration::from_millis(40 * attempt as u64));
            }
            Err(err) if is_transient(&err) => break,
            Err(err) => {
                let _ = fs::remove_file(&tmp);
                return Err(err);
            }
        }
    }
    // the target stayed locked against renames — a plain overwrite may still work
    fs::write(file, data)?;
    let _ = fs::remove_file(&tmp);
    Ok(())
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

/// The same test the view's parseAppState() uses to reject a file outright:
/// a JSON object with a `sections` array. (Repairs happen in the view.)
pub fn is_valid_state(text: &str) -> bool {
    matches!(
        serde_json::from_str::<Value>(text),
        Ok(Value::Object(map)) if map.get("sections").is_some_and(Value::is_array)
    )
}

enum ReadResult {
    Ok(String),
    Missing,
    Bad(String),
}

fn read_state_file(file: &Path) -> ReadResult {
    match fs::read_to_string(file) {
        Ok(text) if is_valid_state(&text) => ReadResult::Ok(text),
        Ok(_) => ReadResult::Bad("not a valid notes file".into()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => ReadResult::Missing,
        Err(err) => ReadResult::Bad(err.to_string()),
    }
}

#[derive(Default)]
struct StateInner {
    /// true once this session read the on-disk file successfully (or found
    /// none); until then it holds data we don't understand and must preserve
    verified: bool,
    /// the once-per-launch backup has been written
    backed_up: bool,
    /// sequence number of the newest payload handed to save()
    latest: u64,
}

/// The notes file. Loads fall back to the launch backup when the main file is
/// unreadable; saves are atomic and serialized, and a save that was overtaken
/// by a newer one while it waited is skipped. A file we couldn't make sense of
/// is copied aside before the first save overwrites it — notes are never
/// silently lost.
pub struct StateFile {
    file: PathBuf,
    legacy: Option<PathBuf>,
    inner: Mutex<StateInner>,
}

impl StateFile {
    pub fn new(file: PathBuf, legacy: Option<PathBuf>) -> Self {
        StateFile { file, legacy, inner: Mutex::new(StateInner::default()) }
    }

    pub fn backup_file(&self) -> PathBuf {
        let mut name = self.file.as_os_str().to_owned();
        name.push(".bak");
        PathBuf::from(name)
    }

    pub fn load(&self) -> Option<String> {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        self.migrate_legacy();
        match read_state_file(&self.file) {
            ReadResult::Missing => {
                inner.verified = true;
                // a vanished notes file (deleted, or lost to a crash mid-rename
                // on some filesystems) with a good launch backup: use the backup
                // rather than starting over and overwriting it next launch
                match read_state_file(&self.backup_file()) {
                    ReadResult::Ok(text) => {
                        eprintln!("[oxide] notes file missing; restored from {}", self.backup_file().display());
                        inner.backed_up = true;
                        Some(text)
                    }
                    _ => None,
                }
            }
            ReadResult::Ok(text) => {
                inner.verified = true;
                if !inner.backed_up {
                    inner.backed_up = true;
                    // written from the text just read (not copied from the
                    // file), so this session's edits never leak into it
                    if let Err(err) = write_atomic(&self.backup_file(), &text) {
                        eprintln!("[oxide] failed to back up notes: {err}");
                    }
                }
                Some(text)
            }
            ReadResult::Bad(reason) => {
                eprintln!("[oxide] notes file is unreadable: {reason}");
                match read_state_file(&self.backup_file()) {
                    ReadResult::Ok(text) => {
                        eprintln!("[oxide] restored notes from {}", self.backup_file().display());
                        Some(text)
                    }
                    _ => None,
                }
            }
        }
    }

    /// Write a payload. Returns true once it (or a newer one) is on disk.
    pub fn save(&self, json: &str) -> bool {
        let seq = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.latest += 1;
            inner.latest
        };
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if seq != inner.latest {
            return true; // a newer payload is queued behind us and will be written
        }
        if !inner.verified {
            self.quarantine();
            inner.verified = true;
        }
        match write_atomic(&self.file, json) {
            Ok(()) => true,
            Err(err) => {
                eprintln!("[oxide] failed to write state: {err}");
                false
            }
        }
    }

    fn migrate_legacy(&self) {
        let Some(legacy) = &self.legacy else { return };
        if self.file.exists() || !legacy.exists() {
            return;
        }
        let result = self
            .file
            .parent()
            .map_or(Ok(()), fs::create_dir_all)
            .and_then(|_| fs::copy(legacy, &self.file).map(|_| ()));
        match result {
            Ok(()) => eprintln!("[oxide] migrated notes from {}", legacy.display()),
            Err(err) => eprintln!("[oxide] failed to migrate legacy notes: {err}"),
        }
    }

    /// Copy a file we couldn't read aside, so overwriting it loses nothing.
    fn quarantine(&self) {
        if !self.file.exists() {
            return;
        }
        let dir = self.file.parent().unwrap_or(Path::new("."));
        let target = dir.join(format!("notes.corrupt-{}.json", timestamp()));
        match fs::copy(&self.file, &target) {
            Ok(_) => eprintln!("[oxide] kept the unreadable notes file as {}", target.display()),
            Err(err) => eprintln!("[oxide] failed to preserve the unreadable notes file: {err}"),
        }
    }
}

/// UTC timestamp usable in a file name: 2026-12-09T18-04-05-123Z.
pub fn timestamp() -> String {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    format_timestamp(ms)
}

fn format_timestamp(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let millis = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil-from-days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}-{:02}-{:02}-{millis:03}Z",
        rem / 3600,
        (rem / 60) % 60,
        rem % 60
    )
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/// In-memory settings backed by settings.json. Small and read at startup
/// before the window exists, so its I/O is synchronous.
pub struct SettingsStore {
    file: PathBuf,
    value: Mutex<Settings>,
}

impl SettingsStore {
    pub fn open(file: PathBuf) -> Self {
        let value = Self::read(&file);
        SettingsStore { file, value: Mutex::new(value) }
    }

    pub fn current(&self) -> Settings {
        self.value.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Replace the settings with a blob from the view. Window geometry is
    /// owned by the backend, so the stored frame is kept. Returns (previous, next).
    pub fn replace(&self, raw: &Value) -> (Settings, Settings) {
        let mut next = merge_settings(raw);
        let mut value = self.value.lock().unwrap_or_else(|e| e.into_inner());
        next.window = value.window;
        let previous = std::mem::replace(&mut *value, next.clone());
        Self::write(&self.file, &value);
        (previous, next)
    }

    pub fn set_window(&self, frame: WindowFrame) {
        let mut value = self.value.lock().unwrap_or_else(|e| e.into_inner());
        if value.window == frame {
            return;
        }
        value.window = frame;
        Self::write(&self.file, &value);
    }

    fn write(file: &Path, value: &Settings) -> bool {
        let json = match serde_json::to_string_pretty(value) {
            Ok(json) => json,
            Err(err) => {
                eprintln!("[oxide] failed to encode settings: {err}");
                return false;
            }
        };
        match write_atomic(file, &json) {
            Ok(()) => true,
            Err(err) => {
                eprintln!("[oxide] failed to write settings: {err}");
                false
            }
        }
    }

    fn read(file: &Path) -> Settings {
        match fs::read_to_string(file) {
            Ok(text) => match serde_json::from_str::<Value>(&text) {
                Ok(raw) => merge_settings(&raw),
                Err(err) => {
                    eprintln!("[oxide] failed to read settings, using defaults: {err}");
                    // the next write replaces the file: keep the user's copy
                    let dir = file.parent().unwrap_or(Path::new("."));
                    let target = dir.join(format!("settings.corrupt-{}.json", timestamp()));
                    match fs::write(&target, &text) {
                        Ok(()) => eprintln!("[oxide] kept the unreadable settings file as {}", target.display()),
                        Err(err) => eprintln!("[oxide] failed to preserve the unreadable settings file: {err}"),
                    }
                    Settings::default()
                }
            },
            Err(_) => Settings::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const GOOD: &str = r#"{"sections":[{"id":"a","title":"Notes","collapsed":false,"notes":[]}],"activeSectionId":"a"}"#;
    const GOOD2: &str = r#"{"sections":[],"activeSectionId":""}"#;

    fn env_of(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |key| pairs.iter().find(|(k, _)| *k == key).map(|(_, v)| v.to_string())
    }

    #[test]
    fn data_paths_follow_the_electron_layout() {
        let home = Path::new("/home/me");
        let p = resolve_data_paths(env_of(&[]), home);
        assert_eq!(p.base_dir, Path::new("/home/me/.local/share/oxidized"));
        assert_eq!(p.state_file, Path::new("/home/me/.local/share/oxidized/blobs/notes.json"));
        assert_eq!(p.settings_file, Path::new("/home/me/.local/share/oxidized/settings.json"));
        assert_eq!(p.legacy_state_file, Path::new("/home/me/OxideNotes/notes.json"));
        assert_eq!(describe_data_dir(&p, env_of(&[]), home), "~/.local/share/oxidized");

        let win = env_of(&[("LOCALAPPDATA", "C:/Users/me/AppData/Local"), ("APPDATA", "C:/Users/me/AppData/Roaming")]);
        let p = resolve_data_paths(&win, home);
        assert_eq!(p.base_dir, Path::new("C:/Users/me/AppData/Local/oxidized"));
        assert_eq!(p.legacy_state_file, Path::new("C:/Users/me/AppData/Roaming/OxideNotes/notes.json"));
        assert_eq!(describe_data_dir(&p, &win, home), "%LOCALAPPDATA%\\oxidized");

        let custom = env_of(&[("OXIDE_DATA_DIR", "/tmp/ox"), ("LOCALAPPDATA", "C:/x")]);
        let p = resolve_data_paths(&custom, home);
        assert_eq!(p.base_dir, Path::new("/tmp/ox"));
        assert_eq!(describe_data_dir(&p, &custom, home), "/tmp/ox");
    }

    #[test]
    fn validates_state_shape() {
        assert!(is_valid_state(GOOD));
        assert!(is_valid_state(GOOD2));
        assert!(!is_valid_state("{\"sections\":{}}"));
        assert!(!is_valid_state("[]"));
        assert!(!is_valid_state("{\"sect"));
    }

    #[test]
    fn missing_file_loads_as_none_then_saves() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("blobs/notes.json");
        let state = StateFile::new(file.clone(), None);
        assert_eq!(state.load(), None);
        assert!(state.save(GOOD));
        assert_eq!(fs::read_to_string(&file).unwrap(), GOOD);
        assert!(!dir.path().join("blobs/notes.json.tmp").exists());
    }

    #[test]
    fn load_writes_a_launch_backup_once() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.json");
        fs::write(&file, GOOD).unwrap();
        let state = StateFile::new(file.clone(), None);
        assert_eq!(state.load().as_deref(), Some(GOOD));
        assert_eq!(fs::read_to_string(state.backup_file()).unwrap(), GOOD);
        assert!(state.save(GOOD2));
        // a reload in the same session must not overwrite the backup
        assert_eq!(state.load().as_deref(), Some(GOOD2));
        assert_eq!(fs::read_to_string(state.backup_file()).unwrap(), GOOD);
    }

    #[test]
    fn a_missing_notes_file_is_restored_from_the_launch_backup() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.json");
        fs::write(dir.path().join("notes.json.bak"), GOOD).unwrap();
        let state = StateFile::new(file.clone(), None);
        assert_eq!(state.load().as_deref(), Some(GOOD));
        // the backup is left alone and the next save recreates notes.json
        assert!(state.save(GOOD2));
        assert_eq!(fs::read_to_string(&file).unwrap(), GOOD2);
        assert_eq!(fs::read_to_string(state.backup_file()).unwrap(), GOOD);
    }

    #[test]
    fn a_fresh_install_has_no_notes_and_no_backup() {
        let dir = tempfile::tempdir().unwrap();
        let state = StateFile::new(dir.path().join("notes.json"), None);
        assert_eq!(state.load(), None);
    }

    #[test]
    fn unreadable_file_falls_back_to_backup_and_is_quarantined_before_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.json");
        fs::write(&file, "{ broken").unwrap();
        fs::write(dir.path().join("notes.json.bak"), GOOD).unwrap();
        let state = StateFile::new(file.clone(), None);
        assert_eq!(state.load().as_deref(), Some(GOOD));
        assert!(state.save(GOOD2));
        let corrupt: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("notes.corrupt-"))
            .collect();
        assert_eq!(corrupt.len(), 1);
        assert_eq!(fs::read_to_string(corrupt[0].path()).unwrap(), "{ broken");
        assert_eq!(fs::read_to_string(&file).unwrap(), GOOD2);
    }

    #[test]
    fn unreadable_without_backup_loads_none() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("notes.json");
        fs::write(&file, "[]").unwrap();
        let state = StateFile::new(file, None);
        assert_eq!(state.load(), None);
    }

    #[test]
    fn migrates_the_legacy_file() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("OxideNotes/notes.json");
        fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        fs::write(&legacy, GOOD).unwrap();
        let file = dir.path().join("oxidized/blobs/notes.json");
        let state = StateFile::new(file.clone(), Some(legacy));
        assert_eq!(state.load().as_deref(), Some(GOOD));
        assert!(file.exists());
    }

    #[test]
    fn concurrent_saves_all_succeed_and_the_file_stays_valid() {
        let dir = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(StateFile::new(dir.path().join("notes.json"), None));
        assert_eq!(state.load(), None);
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let state = state.clone();
                std::thread::spawn(move || {
                    let json = format!(r#"{{"sections":[],"activeSectionId":"{i}"}}"#);
                    state.save(&json)
                })
            })
            .collect();
        for handle in handles {
            assert!(handle.join().unwrap());
        }
        assert!(is_valid_state(&fs::read_to_string(dir.path().join("notes.json")).unwrap()));
    }

    #[test]
    fn settings_store_keeps_the_window_frame_and_validates() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let store = SettingsStore::open(file.clone());
        assert_eq!(store.current(), Settings::default());
        store.set_window(WindowFrame { width: 400.0, height: 600.0, x: Some(5.0), y: Some(6.0) });
        let (prev, next) = store.replace(&json!({ "sounds": false, "window": { "width": 1, "height": 1 } }));
        assert!(prev.sounds);
        assert!(!next.sounds);
        assert_eq!(next.window.x, Some(5.0));
        let reopened = SettingsStore::open(file.clone());
        assert!(!reopened.current().sounds);
        assert_eq!(reopened.current().window.width, 400.0);

        fs::write(&file, "not json").unwrap();
        assert_eq!(SettingsStore::open(file).current(), Settings::default());
    }

    #[test]
    fn an_unreadable_settings_file_is_kept_aside_before_it_is_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("settings.json");
        let broken = r#"{"shortcuts":{"togglePanel":"Alt+Space"},"sounds":false"#; // truncated
        fs::write(&file, broken).unwrap();
        let store = SettingsStore::open(file.clone());
        assert_eq!(store.current(), Settings::default());
        // the first window move rewrites settings.json
        store.set_window(WindowFrame { width: 400.0, height: 600.0, x: Some(5.0), y: Some(6.0) });
        let kept: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("settings.corrupt-"))
            .collect();
        assert_eq!(kept.len(), 1, "the user's settings were overwritten without a copy");
        assert_eq!(fs::read_to_string(kept[0].path()).unwrap(), broken);
    }

    #[test]
    fn timestamps_are_file_name_safe() {
        assert_eq!(format_timestamp(0), "1970-01-01T00-00-00-000Z");
        assert_eq!(format_timestamp(1_765_303_445_123), "2025-12-09T18-04-05-123Z");
        assert!(!timestamp().contains(':'));
    }
}
