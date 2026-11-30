use crate::{Sessions, WorkspaceDto, storage_error, validate_directory};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::Read,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use termhub_core::normalize_identifier;
use termhub_storage::{StorageError, Workspace, WorkspaceRepository};
use uuid::Uuid;

use crate::terminal::{ShellKind, Terminal};

const USAGE: &str = "Usage: termhub workspace start <slug>";
const MAX_REQUEST_AGE: Duration = Duration::from_secs(120);

pub struct Launcher {
    inbox: PathBuf,
    _instance_lock: File,
    running: Mutex<std::collections::HashMap<String, Vec<Uuid>>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Profile {
    pub(crate) terminals: Vec<Task>,
    #[serde(default)]
    pub(crate) ports: Vec<u16>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Task {
    pub(crate) label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) script: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) command: Option<String>,
    #[serde(default)]
    pub(crate) directory: PathBuf,
    #[serde(default = "default_shell")]
    pub(crate) shell: ShellKind,
    #[serde(default)]
    pub(crate) args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) generated: Option<Detection>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Detection {
    Run,
    Build,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    workspace: WorkspaceDto,
    panels: Vec<Panel>,
}

#[derive(Serialize)]
struct Panel {
    id: String,
    label: String,
    shell: ShellKind,
}

fn default_shell() -> ShellKind {
    ShellKind::GitBash
}

fn relative_path(path: &Path) -> bool {
    path.components().all(|part| {
        matches!(
            part,
            std::path::Component::Normal(_) | std::path::Component::CurDir
        )
    })
}

pub(crate) const PROFILE_NAME: &str = "termhub.workspace.json";
const PROFILE_LIMIT: u64 = 65_536;

pub(crate) fn read_profile(directory: &Path) -> Result<Option<String>, String> {
    let path = directory.join(PROFILE_NAME);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err(format!("{PROFILE_NAME} must be a regular file.")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("{PROFILE_NAME}: {error}")),
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| file.take(PROFILE_LIMIT + 1).read_to_end(&mut bytes))
        .map_err(|error| format!("{PROFILE_NAME}: {error}"))?;
    if bytes.len() as u64 > PROFILE_LIMIT {
        return Err("Workspace profile exceeds 64 KiB.".into());
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|error| error.to_string())
}

pub(crate) fn parse_profile(directory: &Path, source: &str) -> Result<Profile, String> {
    if source.len() as u64 > PROFILE_LIMIT {
        return Err("Workspace profile exceeds 64 KiB.".into());
    }
    let profile: Profile = serde_json::from_str(source.trim_start_matches('\u{feff}'))
        .map_err(|error| format!("Invalid {PROFILE_NAME}: {error}"))?;
    if profile.terminals.len() > 16 {
        return Err("The workspace profile supports up to 16 terminals.".into());
    }
    if profile.ports.len() > 64 || profile.ports.contains(&0) {
        return Err("Specify up to 64 nonzero TCP ports.".into());
    }
    let root = directory
        .canonicalize()
        .map_err(|error| error.to_string())?;
    for task in &profile.terminals {
        let working_directory = directory.join(&task.directory);
        let scoped_path = |path: &Path| {
            path.canonicalize()
                .is_ok_and(|path| path.starts_with(&root))
        };
        if matches!(task.shell, ShellKind::Cmd) {
            return Err("Workspace tasks support Git Bash or PowerShell.".into());
        }
        if task.label.trim().is_empty()
            || task.label.chars().count() > 128
            || task.label.chars().any(char::is_control)
            || !relative_path(&task.directory)
            || !working_directory.is_dir()
            || !scoped_path(&working_directory)
            || task.args.iter().any(|arg| arg.contains('\0'))
            || task.args.iter().map(String::len).sum::<usize>() + task.args.len() > 8_192
        {
            return Err(format!("Invalid terminal entry: {}", task.label));
        }
        match (&task.script, &task.command) {
            (Some(script), None) => {
                let path = Path::new(script);
                let full_path = working_directory.join(path);
                if script.chars().any(char::is_control)
                    || !relative_path(path)
                    || !full_path.is_file()
                    || !scoped_path(&full_path)
                {
                    return Err(format!("Invalid or missing script: {script}"));
                }
            }
            (None, Some(command))
                if !command.trim().is_empty()
                    && command.len() <= 8192
                    && !command.contains('\0')
                    && task.args.is_empty() => {}
            _ => return Err(format!("Specify one script or command for: {}", task.label)),
        }
    }
    Ok(profile)
}

fn profile(directory: &Path) -> Result<Profile, String> {
    let source =
        read_profile(directory)?.ok_or_else(|| format!("{PROFILE_NAME} was not found."))?;
    let profile = parse_profile(directory, &source)?;
    if profile.terminals.is_empty() {
        return Err("Add at least one terminal task to the workspace profile.".into());
    }
    Ok(profile)
}

fn resolve_workspace(data: &Path, slug: &str) -> Result<Workspace, String> {
    let repo = WorkspaceRepository::open(&data.join("termhub.db")).map_err(storage_error)?;
    let existing = repo
        .list()
        .map_err(storage_error)?
        .into_iter()
        .find(|row| row.slug == slug);
    if let Some(workspace) = existing.as_ref()
        && !workspace.directory.is_empty()
    {
        let directory = validate_directory(&workspace.directory)?;
        profile(Path::new(directory))?;
        return Ok(Workspace {
            id: workspace.id.clone(),
            slug: workspace.slug.clone(),
            label: workspace.label.clone(),
            directory: directory.into(),
        });
    }

    let cwd = std::env::current_dir().map_err(|error| error.to_string())?;
    let directory = cwd.to_str().ok_or("invalid_directory")?;
    validate_directory(directory)?;
    profile(&cwd).map_err(|error| {
        format!("Run this command from the project folder or set the workspace directory. {error}")
    })?;
    if let Some(mut workspace) = existing {
        if !repo
            .update_directory(&workspace.id, directory)
            .map_err(storage_error)?
        {
            return Err("workspace_storage".into());
        }
        workspace.directory = directory.into();
        return Ok(workspace);
    }
    match repo.create(slug, slug, directory) {
        Ok(workspace) => Ok(workspace),
        Err(StorageError::DuplicateSlug) => resolve_workspace(data, slug),
        Err(error) => Err(storage_error(error).into()),
    }
}

pub fn startup(identifier: &str) -> Result<Option<(PathBuf, Launcher)>, String> {
    let mut args = std::env::args_os();
    args.next();
    let args: Vec<_> = args.collect();
    let slug = match args.as_slice() {
        [] => None,
        [help] if help == "--help" || help == "-h" => {
            console_message(USAGE, false);
            return Ok(None);
        }
        [workspace, start, slug] if workspace == "workspace" && start == "start" => {
            Some(normalize_identifier(slug.to_str().ok_or(USAGE)?).map_err(|_| USAGE)?)
        }
        _ => return Err(USAGE.into()),
    };

    let data = dirs::data_local_dir()
        .ok_or("TermHub application data directory is unavailable.")?
        .join(identifier);
    let inbox = data.join("workspace-launches");
    fs::create_dir_all(&inbox).map_err(|error| error.to_string())?;
    if let Some(slug) = slug {
        resolve_workspace(&data, &slug)?;
        let id = Uuid::new_v4().to_string();
        let temporary = inbox.join(format!("{id}.tmp"));
        let write = fs::write(&temporary, slug.as_bytes())
            .and_then(|()| fs::rename(&temporary, inbox.join(format!("{id}.start"))));
        if let Err(error) = write {
            let _ = fs::remove_file(&temporary);
            return Err(error.to_string());
        }
    }
    let lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(data.join("desktop.lock"))
        .map_err(|error| error.to_string())?;
    match lock.try_lock() {
        Ok(()) => Ok(Some((
            data,
            Launcher {
                inbox,
                _instance_lock: lock,
                running: Mutex::default(),
            },
        ))),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

pub fn console_message(message: &str, error: bool) {
    use windows_sys::Win32::System::Console::{ATTACH_PARENT_PROCESS, AttachConsole};

    // SAFETY: The constant selects the current process's parent console.
    unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
    if error {
        eprintln!("{message}");
    } else {
        println!("{message}");
    }
}

impl Launcher {
    fn next(&self) -> Result<Option<String>, String> {
        let entries = fs::read_dir(&self.inbox).map_err(|error| error.to_string())?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|ext| ext != "start") {
                continue;
            }
            let fresh = entry.metadata().ok().is_some_and(|metadata| {
                metadata.len() <= 64
                    && metadata
                        .modified()
                        .ok()
                        .and_then(|time| time.elapsed().ok())
                        .is_some_and(|age| age < MAX_REQUEST_AGE)
            });
            let request = fresh.then(|| fs::read_to_string(&path).ok()).flatten();
            if fs::remove_file(path).is_ok()
                && let Some(slug) = request.and_then(|value| normalize_identifier(&value).ok())
            {
                return Ok(Some(slug));
            }
        }
        Ok(None)
    }

    pub fn launch_next(
        &self,
        database: &Path,
        sessions: &Sessions,
    ) -> Result<Option<Launch>, String> {
        let Some(slug) = self.next()? else {
            return Ok(None);
        };
        let workspace = WorkspaceRepository::open(database)
            .and_then(|repo| repo.list())
            .map_err(storage_error)?
            .into_iter()
            .find(|row| row.slug == slug)
            .ok_or("workspace_storage")?;
        let directory = validate_directory(&workspace.directory)?;
        if directory.is_empty() {
            return Err("invalid_directory".into());
        }
        let directory = Path::new(directory);
        let mut sessions = sessions.lock().map_err(|_| "terminal_unavailable")?;
        let mut running = self.running.lock().map_err(|_| "terminal_unavailable")?;
        running.retain(|_, ids| ids.iter().any(|id| sessions.contains_key(id)));
        if running.contains_key(&workspace.id) {
            return Ok(Some(Launch {
                workspace: workspace.into(),
                panels: Vec::new(),
            }));
        }
        let profile = profile(directory)?;
        if sessions.len() + profile.terminals.len() > 16 {
            return Err("session_limit".into());
        }
        for port in profile.ports {
            TcpListener::bind((Ipv4Addr::LOCALHOST, port))
                .map_err(|_| format!("{}: TCP port {port} is unavailable.", workspace.label))?;
        }

        let mut started = Vec::new();
        for task in profile.terminals {
            let working_directory = directory.join(&task.directory);
            let mut args = if let Some(command) = task.command {
                match task.shell {
                    ShellKind::GitBash => vec!["--login".into(), "-c".into(), command],
                    ShellKind::PowerShell => vec![
                        "-NoLogo".into(),
                        "-NoProfile".into(),
                        "-Command".into(),
                        command,
                    ],
                    ShellKind::Cmd => return Err("Unsupported workspace shell.".into()),
                }
            } else {
                let script = task.script.ok_or("Missing workspace script.")?;
                match task.shell {
                    ShellKind::GitBash => vec![
                        "--login".into(),
                        "--".into(),
                        format!("./{}", script.replace('\\', "/")),
                    ],
                    ShellKind::PowerShell => vec![
                        "-NoLogo".into(),
                        "-NoProfile".into(),
                        "-File".into(),
                        format!(".\\{script}"),
                    ],
                    ShellKind::Cmd => {
                        return Err("Workspace scripts support Git Bash or PowerShell.".into());
                    }
                }
            };
            args.extend(task.args);
            let terminal = Terminal::start_with_args(
                task.shell,
                Some(&working_directory),
                100,
                30,
                Some(&args),
            )
            .map_err(|error| format!("{}: {error}", task.label))?;
            started.push((Uuid::new_v4(), task.label, task.shell, terminal));
        }
        let ids = started.iter().map(|(id, _, _, _)| *id).collect();
        let panels = started
            .into_iter()
            .map(|(id, label, shell, terminal)| {
                sessions.insert(id, terminal);
                Panel {
                    id: id.to_string(),
                    label,
                    shell,
                }
            })
            .collect();
        running.insert(workspace.id.clone(), ids);
        Ok(Some(Launch {
            workspace: workspace.into(),
            panels,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_loads_scripts_from_multiple_directories() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        fs::create_dir(root.join("api")).unwrap();
        fs::write(root.join("api/start.ps1"), "").unwrap();
        fs::write(root.join("start.sh"), "").unwrap();
        fs::write(
            root.join("termhub.workspace.json"),
            r#"{"ports":[5080],"terminals":[
                {"label":"API","directory":"api","shell":"power_shell","script":"start.ps1"},
                {"label":"Web","script":"start.sh","args":["--dev"]}
            ]}"#,
        )
        .unwrap();

        let profile = profile(root).unwrap();
        assert_eq!(profile.ports, [5080]);
        assert_eq!(profile.terminals.len(), 2);
        assert_eq!(profile.terminals[0].directory, Path::new("api"));
        assert!(matches!(profile.terminals[0].shell, ShellKind::PowerShell));
        assert!(matches!(profile.terminals[1].shell, ShellKind::GitBash));
        assert_eq!(profile.terminals[1].args, ["--dev"]);
    }

    #[test]
    fn launch_queue_only_consumes_published_requests_once() {
        let directory = tempfile::tempdir().unwrap();
        let inbox = directory.path().to_path_buf();
        let lock = File::create(inbox.join("desktop.lock")).unwrap();
        let launcher = Launcher {
            inbox,
            _instance_lock: lock,
            running: Mutex::default(),
        };

        let temporary = directory.path().join("request.tmp");
        fs::write(&temporary, "mealpay").unwrap();
        assert!(launcher.next().unwrap().is_none());
        fs::rename(temporary, directory.path().join("request.start")).unwrap();
        assert_eq!(launcher.next().unwrap().as_deref(), Some("mealpay"));
        assert!(launcher.next().unwrap().is_none());
    }
}
