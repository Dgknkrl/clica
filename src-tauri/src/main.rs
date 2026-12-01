#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod terminal;
mod workspace_launch;
mod workspace_profile;
mod workspace_services;

use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use termhub_storage::{StorageError, Workspace, WorkspaceRepository};
use terminal::{ShellKind, Terminal};
use uuid::Uuid;

type Sessions = Mutex<HashMap<Uuid, Terminal>>;
struct Database(PathBuf);

#[derive(Serialize)]
struct WorkspaceDto {
    id: String,
    slug: String,
    label: String,
    directory: String,
}

impl From<Workspace> for WorkspaceDto {
    fn from(value: Workspace) -> Self {
        Self {
            id: value.id,
            slug: value.slug,
            label: value.label,
            directory: value.directory,
        }
    }
}

fn storage_error(error: StorageError) -> &'static str {
    match error {
        StorageError::InvalidSlug(_) => "invalid_slug",
        StorageError::InvalidLabel => "invalid_label",
        StorageError::DuplicateSlug => "duplicate_slug",
        _ => "workspace_storage",
    }
}

#[tauri::command]
async fn workspace_list(database: State<'_, Database>) -> Result<Vec<WorkspaceDto>, &'static str> {
    let path = database.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        WorkspaceRepository::open(&path)
            .and_then(|store| store.list())
            .map(|rows| rows.into_iter().map(WorkspaceDto::from).collect())
            .map_err(storage_error)
    })
    .await
    .map_err(|_| "workspace_storage")?
}

#[tauri::command]
async fn workspace_create(
    database: State<'_, Database>,
    slug: String,
    label: String,
    directory: String,
) -> Result<WorkspaceDto, &'static str> {
    if slug.len() > 64 {
        return Err("invalid_slug");
    }
    if label.len() > 512 {
        return Err("invalid_label");
    }

    let path = database.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let directory = validate_directory(&directory)?;
        WorkspaceRepository::open(&path)
            .and_then(|store| store.create(&slug, &label, directory))
            .map(WorkspaceDto::from)
            .map_err(storage_error)
    })
    .await
    .map_err(|_| "workspace_storage")?
}

fn validate_directory(directory: &str) -> Result<&str, &'static str> {
    if directory.len() > 4096 || directory.contains('\0') {
        return Err("invalid_directory");
    }
    let directory = directory.trim();
    let path = Path::new(directory);
    if !directory.is_empty() && (!path.is_absolute() || !path.is_dir()) {
        return Err("invalid_directory");
    }
    Ok(directory)
}

#[tauri::command]
async fn choose_directory(
    window: WebviewWindow,
    current: String,
) -> Result<Option<String>, &'static str> {
    let mut dialog = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Başlangıç klasörünü seç");
    if let Ok(current) = validate_directory(&current)
        && !current.is_empty()
    {
        dialog = dialog.set_directory(current);
    }
    let selected = dialog.blocking_pick_folder();
    selected
        .map(|path| {
            path.into_path()
                .ok()
                .and_then(|path| path.into_os_string().into_string().ok())
                .ok_or("invalid_directory")
        })
        .transpose()
}

#[tauri::command]
async fn workspace_set_directory(
    database: State<'_, Database>,
    id: String,
    directory: String,
) -> Result<(), &'static str> {
    let id = Uuid::parse_str(&id).map_err(|_| "workspace_storage")?;
    let path = database.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let directory = validate_directory(&directory)?;
        let saved = WorkspaceRepository::open(&path)
            .and_then(|store| store.update_directory(&id.to_string(), directory))
            .map_err(storage_error)?;
        if saved {
            Ok(())
        } else {
            Err("workspace_storage")
        }
    })
    .await
    .map_err(|_| "workspace_storage")?
}

#[tauri::command]
async fn workspace_delete(database: State<'_, Database>, id: String) -> Result<(), &'static str> {
    let id = Uuid::parse_str(&id).map_err(|_| "workspace_storage")?;
    let path = database.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        WorkspaceRepository::open(&path)
            .and_then(|store| store.delete(&id.to_string()))
            .map_err(storage_error)
    })
    .await
    .map_err(|_| "workspace_storage")?
}

#[tauri::command]
async fn terminal_start(
    launcher: State<'_, std::sync::Arc<workspace_launch::Launcher>>,
    sessions: State<'_, Sessions>,
    directory: String,
    shell: ShellKind,
    cols: Option<u16>,
    rows: Option<u16>,
) -> Result<String, &'static str> {
    let directory = validate_directory(&directory)?;
    let directory = (!directory.is_empty()).then(|| Path::new(directory));
    let managed = launcher.managed.lock().map_err(|_| "terminal_unavailable")?;
    let mut sessions = sessions.lock().map_err(|_| "terminal_unavailable")?;
    if managed.len() + sessions.keys().filter(|id| !managed.contains_key(id)).count() >= 16 {
        return Err("session_limit");
    }
    let id = Uuid::new_v4();
    let terminal = Terminal::start(shell, directory, cols.unwrap_or(100), rows.unwrap_or(30))
        .map_err(|error| {
            eprintln!("Could not open {shell:?}: {error}");
            match (shell, error.kind()) {
                (ShellKind::GitBash, std::io::ErrorKind::NotFound) => "git_bash_not_found",
                _ => "terminal_unavailable",
            }
        })?;
    sessions.insert(id, terminal);
    Ok(id.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadResult {
    bytes: Vec<u8>,
    exit_code: Option<i32>,
}

fn session_id(value: &str) -> Result<Uuid, &'static str> {
    Uuid::parse_str(value).map_err(|_| "session_closed")
}

#[tauri::command]
fn terminal_read(sessions: State<'_, Sessions>, launcher: State<'_, std::sync::Arc<workspace_launch::Launcher>>, id: String) -> Result<ReadResult, &'static str> {
    let id = session_id(&id)?;
    let mut managed = launcher.managed.lock().map_err(|_| "terminal_unavailable")?;
    let mut sessions = sessions.lock().map_err(|_| "terminal_unavailable")?;
    let (bytes, exit_code) = sessions
        .get_mut(&id)
        .ok_or("session_closed")?
        .read()
        .map_err(|_| "terminal_unavailable")?;
    if let Some(code) = exit_code {
        sessions.remove(&id);
        if let Some(entry) = managed.get_mut(&id) {
            entry.exited(code);
        }
    }
    Ok(ReadResult { bytes, exit_code })
}

#[tauri::command]
fn terminal_input(
    sessions: State<'_, Sessions>,
    id: String,
    input: String,
) -> Result<(), &'static str> {
    if input.is_empty() || input.len() > 65536 || input.contains('\0') {
        return Err("invalid_input");
    }
    let id = session_id(&id)?;
    sessions
        .lock()
        .map_err(|_| "terminal_unavailable")?
        .get(&id)
        .ok_or("session_closed")?
        .input(input)
}

#[tauri::command]
fn terminal_resize(
    sessions: State<'_, Sessions>,
    id: String,
    cols: u16,
    rows: u16,
) -> Result<(), &'static str> {
    let id = session_id(&id)?;
    sessions
        .lock()
        .map_err(|_| "terminal_unavailable")?
        .get(&id)
        .ok_or("session_closed")?
        .resize(cols, rows)
}

#[tauri::command]
fn terminal_close(sessions: State<'_, Sessions>, launcher: State<'_, std::sync::Arc<workspace_launch::Launcher>>, id: String) -> Result<(), &'static str> {
    let id = session_id(&id)?;
    let mut managed = launcher.managed.lock().map_err(|_| "terminal_unavailable")?;
    let terminal = sessions
        .lock()
        .map_err(|_| "terminal_unavailable")?
        .remove(&id);
    drop(terminal);
    managed.remove(&id);
    Ok(())
}

#[tauri::command]
async fn workspace_launch_next(
    launcher: State<'_, std::sync::Arc<workspace_launch::Launcher>>,
    database: State<'_, Database>,
    window: WebviewWindow,
) -> Result<Option<workspace_launch::Launch>, String> {
    let launcher = launcher.inner().clone();
    let path = database.0.clone();
    let app = window.app_handle().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        launcher.launch_next(&path, &app.state::<Sessions>())
    })
    .await
    .map_err(|_| "terminal_unavailable")?;
    if !matches!(result, Ok(None)) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    result
}

fn main() {
    let context = tauri::generate_context!();
    let (directory, launcher) = match workspace_launch::startup(&context.config().identifier) {
        Ok(Some(startup)) => startup,
        Ok(None) => return,
        Err(error) => {
            workspace_launch::console_message(&error, true);
            std::process::exit(1);
        }
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Sessions::default())
        .manage(Database(directory.join("termhub.db")))
        .manage(std::sync::Arc::new(launcher))
        .invoke_handler(tauri::generate_handler![
            workspace_list,
            workspace_create,
            workspace_delete,
            workspace_set_directory,
            workspace_launch_next,
            workspace_launch::workspace_profile_tasks,
            workspace_launch::workspace_run,
            workspace_services::service_status,
            workspace_services::service_restart,
            workspace_services::service_open,
            workspace_services::workspace_ports,
            workspace_profile::workspace_profile_open,
            workspace_profile::workspace_profile_detect,
            workspace_profile::workspace_profile_save,
            workspace_profile::workspace_profile_pick_script,
            choose_directory,
            terminal_start,
            terminal_input,
            terminal_read,
            terminal_resize,
            terminal_close
        ])
        .run(context)
        .expect("could not start the TermHub desktop host");
}
