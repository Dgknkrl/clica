use crate::{
    terminal::ShellKind,
    validate_directory,
    workspace_launch::{Detection, PROFILE_NAME, Profile, Task, parse_profile, read_profile},
};
use serde_json::Value;
use std::{
    collections::VecDeque,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;

static PROFILE_WRITE: Mutex<()> = Mutex::new(());

fn project_root(directory: &str) -> Result<PathBuf, String> {
    let directory = validate_directory(directory)?;
    if directory.is_empty() {
        return Err("Bir proje klasörü seçin.".into());
    }
    Path::new(directory)
        .canonicalize()
        .map_err(|error| error.to_string())
}

fn declared_manager(manifest: &Value) -> Option<&'static str> {
    match manifest["packageManager"]
        .as_str()
        .and_then(|value| value.split_once('@'))?
        .0
    {
        "pnpm" => Some("pnpm"),
        "yarn" => Some("yarn"),
        "bun" => Some("bun"),
        "npm" => Some("npm"),
        _ => None,
    }
}

fn package_manager(manifest: &Value, directory: &Path, root: &Path) -> &'static str {
    for folder in directory
        .ancestors()
        .take_while(|folder| folder.starts_with(root))
    {
        let declared = if folder == directory {
            declared_manager(manifest)
        } else {
            read_manifest(&folder.join("package.json"))
                .as_ref()
                .and_then(declared_manager)
        };
        if let Some(manager) = declared {
            return manager;
        }
        for (lock, manager) in [
            ("pnpm-lock.yaml", "pnpm"),
            ("yarn.lock", "yarn"),
            ("bun.lock", "bun"),
            ("bun.lockb", "bun"),
            ("package-lock.json", "npm"),
        ] {
            if folder.join(lock).is_file() {
                return manager;
            }
        }
    }
    "npm"
}

fn read_manifest(path: &Path) -> Option<Value> {
    if !fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let mut source = Vec::new();
    File::open(path)
        .ok()?
        .take(262_145)
        .read_to_end(&mut source)
        .ok()?;
    if source.len() > 262_144 {
        return None;
    }
    serde_json::from_slice(source.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&source)).ok()
}

fn script_task(root: &Path, path: &Path) -> Result<Task, String> {
    let path = path.canonicalize().map_err(|error| error.to_string())?;
    let relative = path
        .strip_prefix(root)
        .map_err(|_| "Proje klasörü içinden bir dosya seçin.")?;
    let script = relative
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Geçersiz dosya adı.")?;
    let shell = match relative
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("sh" | "bash") => ShellKind::GitBash,
        Some("ps1") => ShellKind::PowerShell,
        _ => return Err(".sh, .bash veya .ps1 dosyası seçin.".into()),
    };
    if !path.is_file() {
        return Err("Başlangıç dosyası bulunamadı.".into());
    }
    Ok(Task {
        label: script.into(),
        script: Some(script.into()),
        command: None,
        directory: relative.parent().unwrap_or(Path::new("")).into(),
        shell,
        args: Vec::new(),
        generated: None,
        service: None,
        manual: false,
    })
}

fn startup_script(root: &Path, folder: &Path) -> Option<Task> {
    [
        "start.sh",
        "start.bash",
        "start.ps1",
        "scripts/start.sh",
        "scripts/start.bash",
        "scripts/start.ps1",
    ]
    .into_iter()
    .find_map(|script| script_task(root, &folder.join(script)).ok())
    .map(|mut task| {
        task.generated = Some(Detection::Run);
        task
    })
}

fn package_task(root: &Path, folder: &Path, build: bool) -> Option<Task> {
    let manifest = read_manifest(&folder.join("package.json"))?;
    let candidates: &[_] = if build {
        &["build"]
    } else {
        &["dev", "start", "serve", "build"]
    };
    let script = candidates.iter().copied().find(|name| {
        manifest["scripts"][*name]
            .as_str()
            .is_some_and(|value| !value.trim().is_empty())
    })?;
    let manager = package_manager(&manifest, folder, root);
    let name = manifest["name"]
        .as_str()
        .filter(|name| !name.trim().is_empty())
        .or_else(|| folder.file_name().and_then(|name| name.to_str()))
        .unwrap_or("Node.js");
    Some(Task {
        label: format!("{name} · {script}")
            .chars()
            .filter(|ch| !ch.is_control())
            .take(128)
            .collect(),
        command: Some(format!("{manager} run {script}")),
        script: None,
        directory: folder.strip_prefix(root).ok()?.into(),
        shell: ShellKind::GitBash,
        args: Vec::new(),
        generated: Some(if build {
            Detection::Build
        } else {
            Detection::Run
        }),
        service: None,
        manual: build,
    })
}

fn discover(root: &Path, build: bool) -> Profile {
    if !build && let Some(task) = startup_script(root, root) {
        return Profile {
            terminals: vec![task],
            ports: Vec::new(),
        };
    }
    let mut terminals: Vec<Task> = Vec::new();
    let mut pending = VecDeque::from([(root.to_path_buf(), 0)]);
    for _ in 0..256 {
        let Some((folder, depth)) = pending.pop_front() else {
            break;
        };
        let task = if build {
            package_task(root, &folder, true)
        } else {
            startup_script(root, &folder).or_else(|| package_task(root, &folder, false))
        };
        // A directory named scripts can also be visited after its parent.
        if let Some(task) = task
            && (task.script.is_none()
                || !terminals
                    .iter()
                    .any(|other| other.script == task.script && other.directory == task.directory))
        {
            terminals.push(task);
        }
        if terminals.len() == 16 {
            break;
        }
        if depth < 3
            && let Ok(entries) = fs::read_dir(&folder)
        {
            let mut children: Vec<_> = entries
                .flatten()
                .filter_map(|entry| {
                    let name = entry.file_name();
                    let name = name.to_str()?;
                    if name.starts_with('.')
                        || [
                            "node_modules",
                            "dist",
                            "build",
                            "target",
                            "bin",
                            "obj",
                            "vendor",
                            "coverage",
                        ]
                        .contains(&name.to_ascii_lowercase().as_str())
                    {
                        return None;
                    }
                    let path = entry.path();
                    if entry.file_type().ok()?.is_dir()
                        && path.canonicalize().ok()?.parent() == Some(folder.as_path())
                    {
                        Some(path)
                    } else {
                        None
                    }
                })
                .collect();
            children.sort_unstable();
            pending.extend(
                children
                    .into_iter()
                    .take(256 - pending.len())
                    .map(|child| (child, depth + 1)),
            );
        }
    }
    Profile {
        terminals,
        ports: Vec::new(),
    }
}

fn write_profile(root: &Path, source: &str, create: bool) -> io::Result<()> {
    let mut temporary = tempfile::NamedTempFile::new_in(root)?;
    temporary.write_all(source.as_bytes())?;
    temporary.as_file().sync_all()?;
    let destination = root.join(PROFILE_NAME);
    if create {
        temporary
            .persist_noclobber(destination)
            .map_err(|error| error.error)?;
    } else {
        temporary
            .persist(destination)
            .map_err(|error| error.error)?;
    }
    Ok(())
}

fn open_profile(root: &Path) -> Result<String, String> {
    if let Some(source) = read_profile(root)? {
        return Ok(source);
    }
    let detected = discover(root, false);
    let source = serde_json::to_string_pretty(&detected).map_err(|error| error.to_string())? + "\n";
    parse_profile(root, &source)?;
    match write_profile(root, &source, true) {
        Ok(()) => Ok(source),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            read_profile(root)?.ok_or_else(|| "Profil değişti. Yeniden açın.".into())
        }
        Err(error) => Err(format!("{PROFILE_NAME}: {error}")),
    }
}

fn save_profile(root: &Path, original: &str, source: &str) -> Result<(), String> {
    parse_profile(root, source)?;
    let _guard = PROFILE_WRITE.lock().map_err(|error| error.to_string())?;
    if read_profile(root)?.as_deref() != Some(original) {
        return Err("Profil diskte değişti. Yeniden yükleyip düzenlemeyi tekrar uygulayın.".into());
    }
    write_profile(root, source, false).map_err(|error| format!("{PROFILE_NAME}: {error}"))
}

#[tauri::command]
pub async fn workspace_profile_open(directory: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || open_profile(&project_root(&directory)?))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workspace_profile_detect(directory: String, build: bool) -> Result<Profile, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(discover(&project_root(&directory)?, build)))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn workspace_profile_save(
    directory: String,
    original: String,
    source: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_profile(&project_root(&directory)?, &original, &source)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_nested_package_scripts_and_prefers_orchestrator_for_startup() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        fs::create_dir_all(root.join("apps/web")).unwrap();
        fs::create_dir_all(root.join("node_modules/ignored")).unwrap();
        fs::write(
            root.join("package.json"),
            r#"{"packageManager":"pnpm@10.15.0"}"#,
        )
        .unwrap();
        let package = r#"{"name":"web","scripts":{"dev":"vite","build":"vite build"}}"#;
        fs::write(root.join("apps/web/package.json"), package).unwrap();
        fs::write(root.join("node_modules/ignored/package.json"), package).unwrap();

        let run = discover(&root, false);
        assert_eq!(run.terminals.len(), 1);
        assert_eq!(run.terminals[0].command.as_deref(), Some("pnpm run dev"));
        assert_eq!(run.terminals[0].directory, Path::new("apps/web"));

        fs::create_dir_all(root.join("api/scripts")).unwrap();
        fs::write(root.join("api/scripts/start.ps1"), "").unwrap();
        let run = discover(&root, false);
        assert_eq!(run.terminals.len(), 2);
        assert_eq!(run.terminals[0].script.as_deref(), Some("start.ps1"));

        fs::create_dir(root.join("scripts")).unwrap();
        fs::write(root.join("scripts/start.sh"), "").unwrap();
        let run = discover(&root, false);
        assert_eq!(run.terminals[0].script.as_deref(), Some("start.sh"));
        assert_eq!(run.terminals[0].directory, Path::new("scripts"));
        let build = discover(&root, true);
        assert_eq!(
            build.terminals[0].command.as_deref(),
            Some("pnpm run build")
        );
    }

    #[test]
    fn creates_once_and_rejects_invalid_or_stale_edits() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let first = open_profile(&root).unwrap();
        assert!(parse_profile(&root, &first).unwrap().terminals.is_empty());
        let changed = r#"{"ports":[5173],"terminals":[{"label":"Web","command":"npm run dev"}]}"#;
        save_profile(&root, &first, changed).unwrap();
        assert!(save_profile(&root, &first, "{}").is_err());
        assert!(save_profile(&root, &first, &first).is_err());
        assert_eq!(open_profile(&root).unwrap(), changed);
        assert!(script_task(&root, &root.join(PROFILE_NAME)).is_err());
    }
}

#[tauri::command]
pub async fn workspace_profile_pick_script(
    window: WebviewWindow,
    directory: String,
) -> Result<Option<Task>, String> {
    let root = project_root(&directory)?;
    let selected = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_directory(&directory)
        .set_title("Başlangıç dosyasını seç")
        .add_filter("Başlangıç dosyası", &["sh", "bash", "ps1"])
        .blocking_pick_file();
    selected
        .map(|path| {
            let path = path.into_path().map_err(|error| error.to_string())?;
            script_task(&root, &path)
        })
        .transpose()
}
