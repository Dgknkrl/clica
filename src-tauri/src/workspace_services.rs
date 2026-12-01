use crate::{
    Sessions, session_id,
    terminal::{Terminal, system_directory},
    workspace_launch::{Launcher, Task},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::{BufRead, BufReader, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::Command,
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{Manager, State, WebviewWindow};
use uuid::Uuid;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Service {
    pub(crate) id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    depends_on: Vec<String>,
    ready: Option<Probe>,
    open_port: Option<u16>,
    timeout_seconds: Option<u64>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Probe {
    Tcp { port: u16 },
    Http { port: u16, path: String },
}

impl Probe {
    fn validate(&self) -> bool {
        match self {
            Self::Tcp { port } => *port != 0,
            Self::Http { port, path } => {
                *port != 0
                    && path.starts_with('/')
                    && path.len() <= 512
                    && path.bytes().all(|byte| byte.is_ascii_graphic())
            }
        }
    }

    fn address(&self) -> String {
        match self {
            Self::Tcp { port } => format!("TCP 127.0.0.1:{port}"),
            Self::Http { port, path } => format!("http://127.0.0.1:{port}{path}"),
        }
    }

    fn check(&self) -> bool {
        let port = match self {
            Self::Tcp { port } | Self::Http { port, .. } => *port,
        };
        let elapsed_limit = Duration::from_millis(250);
        let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
        let Ok(mut stream) = TcpStream::connect_timeout(&address, elapsed_limit) else {
            return false;
        };
        let Self::Http { path, .. } = self else {
            return true;
        };
        if stream.set_read_timeout(Some(elapsed_limit)).is_err()
            || stream.set_write_timeout(Some(elapsed_limit)).is_err()
            || write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").is_err()
        {
            return false;
        }
        let mut reader = BufReader::with_capacity(512, stream);
        // Inspect a single available buffer so a partial status line cannot keep
        // the worker occupied indefinitely.
        reader.fill_buf().ok()
            .and_then(|buffer| std::str::from_utf8(buffer.split(|byte| *byte == b'\n').next()?).ok())
            .and_then(|line| {
                let mut parts = line.split_ascii_whitespace();
                if !parts.next()?.starts_with("HTTP/") {
                    return None;
                }
                let status = parts.next()?;
                (status.len() == 3).then(|| status.parse::<u16>().ok()).flatten()
            })
            .is_some_and(|status| (200..300).contains(&status))
    }
}

pub(crate) fn validate(tasks: &[Task]) -> Result<(), String> {
    let mut definitions = HashMap::new();
    for task in tasks {
        let Some(service) = &task.service else { continue };
        if task.manual
            || termhub_core::normalize_identifier(&service.id).as_deref() != Ok(service.id.as_str())
            || service.open_port == Some(0)
            || !service.timeout_seconds.is_none_or(|seconds| (1..=600).contains(&seconds))
            || !service.ready.as_ref().is_none_or(Probe::validate)
            || definitions.insert(service.id.as_str(), service).is_some()
        {
            return Err(format!("Geçersiz servis tanımı: {}", task.label));
        }
    }
    let mut resolved = HashSet::new();
    while resolved.len() < definitions.len() {
        let before = resolved.len();
        for service in definitions.values() {
            if service.depends_on.iter().all(|id| resolved.contains(id.as_str())) {
                resolved.insert(service.id.as_str());
            }
        }
        if resolved.len() == before {
            return Err("Servis bağımlılıklarında döngü veya tanımsız servis var.".into());
        }
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Waiting,
    Starting,
    Ready,
    Error,
    Completed,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    phase: Phase,
    detail: String,
    running: bool,
    open_url: Option<String>,
}

pub(crate) struct Managed {
    task: Task,
    directory: PathBuf,
    dependencies: Vec<(Uuid, String)>,
    started: Option<Instant>,
    status: Status,
}

impl Managed {
    pub(crate) fn new(task: Task, directory: PathBuf, entries: &[(Uuid, usize, Task)]) -> Self {
        let dependencies = task.service.iter().flat_map(|service| &service.depends_on)
            .filter_map(|name| {
                let (id, _, dependency) = entries.iter().find(|(_, _, item)| {
                    item.service.as_ref().is_some_and(|service| &service.id == name)
                })?;
                Some((*id, dependency.label.clone()))
            })
            .collect();
        Self {
            task, directory, dependencies, started: None,
            status: Self::pending(),
        }
    }

    fn pending() -> Status {
        Status { phase: Phase::Waiting, detail: String::new(), running: false, open_url: None }
    }

    pub(crate) fn exited(&mut self, code: i32) {
        let ready_failed = self.status.phase == Phase::Starting;
        self.status = Status {
            phase: if code == 0 && !ready_failed { Phase::Completed } else { Phase::Error },
            detail: if ready_failed { format!("Hazır olmadan kapandı (çıkış kodu: {code}).") } else { format!("Çıkış kodu: {code}") },
            running: false,
            open_url: None,
        };
    }
}

#[tauri::command]
pub(crate) async fn service_status(
    id: String,
    launcher: State<'_, Arc<Launcher>>,
    window: WebviewWindow,
) -> Result<Status, String> {
    let id = session_id(&id)?;
    let launcher = launcher.inner().clone();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || tick(&launcher, &app.state::<Sessions>(), id))
        .await.map_err(|_| "terminal_unavailable")?
}

fn tick(launcher: &Launcher, sessions: &Sessions, id: Uuid) -> Result<Status, String> {
    let mut managed = launcher.managed.lock().map_err(|_| "terminal_unavailable")?;
    let entry = managed.get(&id).ok_or("session_closed")?;
    let waiting_for = entry.dependencies.iter().find_map(|(dependency, label)| {
        match managed.get(dependency).map(|entry| entry.status.phase) {
            Some(Phase::Ready) => None,
            Some(Phase::Error | Phase::Completed) | None => Some(format!("Bağımlılık kullanılamıyor: {label}")),
            _ => Some(format!("Beklenen servis: {label}")),
        }
    });
    let entry = managed.get_mut(&id).ok_or("session_closed")?;
    if entry.status.phase == Phase::Waiting {
        if let Some(detail) = waiting_for {
            entry.status.detail = detail;
            return Ok(entry.status.clone());
        }
        let mut sessions = sessions.lock().map_err(|_| "terminal_unavailable")?;
        match entry.task.start(&entry.directory) {
            Ok(terminal) => {
                sessions.insert(id, terminal);
                entry.started = Some(Instant::now());
                entry.status.running = true;
                entry.status.phase = Phase::Starting;
            }
            Err(error) => {
                entry.status.phase = Phase::Error;
                entry.status.detail = error;
                return Ok(entry.status.clone());
            }
        }
    }
    if entry.status.phase == Phase::Starting {
        let service = entry.task.service.as_ref();
        let probe = service.and_then(|service| service.ready.as_ref());
        if probe.is_none_or(Probe::check) {
            entry.status.phase = Phase::Ready;
            entry.status.detail.clear();
            entry.status.open_url = service.and_then(|service| service.open_port)
                .map(|port| format!("http://127.0.0.1:{port}/"));
        } else if let Some(probe) = probe {
            let seconds = service.and_then(|service| service.timeout_seconds).unwrap_or(30);
            let expired = entry.started.is_some_and(|start| start.elapsed() >= Duration::from_secs(seconds));
            entry.status.detail = format!("{}: {}", if expired { "Hazır olma süresi aşıldı" } else { "Hazır olması bekleniyor" }, probe.address());
            if expired {
                entry.status.phase = Phase::Error;
            }
        }
    }
    Ok(entry.status.clone())
}

#[tauri::command]
pub(crate) async fn service_restart(
    id: String,
    launcher: State<'_, Arc<Launcher>>,
    sessions: State<'_, Sessions>,
) -> Result<(), String> {
    let id = session_id(&id)?;
    let mut managed = launcher.managed.lock().map_err(|_| "terminal_unavailable")?;
    let entry = managed.get_mut(&id).ok_or("session_closed")?;
    let terminal = sessions.lock().map_err(|_| "terminal_unavailable")?.remove(&id);
    drop(terminal);
    entry.status = Managed::pending();
    entry.started = None;
    Ok(())
}

#[tauri::command]
pub(crate) fn service_open(id: String, launcher: State<'_, Arc<Launcher>>) -> Result<(), String> {
    let id = session_id(&id)?;
    let managed = launcher.managed.lock().map_err(|_| "terminal_unavailable")?;
    let url = managed.get(&id).and_then(|entry| entry.status.open_url.as_ref())
        .ok_or("Servis bağlantısı hazır değil.")?;
    Command::new(system_directory().map_err(|error| error.to_string())?.join("../explorer.exe")).arg(url).spawn().map_err(|error| error.to_string())?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PortOwner {
    port: u16,
    pid: Option<u32>,
    process: Option<String>,
    session_id: Option<String>,
}

impl PortOwner {
    pub(crate) fn description(&self) -> String {
        match self.pid {
            Some(pid) => format!("TCP {} kullanımda: {} (PID {pid})", self.port, self.process.as_deref().unwrap_or("bilinmeyen işlem")),
            None => format!("TCP {} kullanılamıyor", self.port),
        }
    }
}

pub(crate) fn port_owners(ports: &[u16], sessions: &HashMap<Uuid, Terminal>) -> Vec<PortOwner> {
    use std::net::TcpListener;
    let system = system_directory().ok();
    let output = system.as_ref().and_then(|directory| Command::new(directory.join("netstat.exe")).args(["-ano", "-p", "tcp"])
        .creation_flags(0x0800_0000).output().ok());
    let output = output.as_ref().map(|output| String::from_utf8_lossy(&output.stdout)).unwrap_or_default();
    ports.iter().copied().flat_map(|port| {
        let mut pids = HashSet::new();
        let mut owners: Vec<_> = output.lines().filter_map(|line| {
            let mut fields = line.split_whitespace();
            if fields.next()? != "TCP" || fields.next()?.rsplit_once(':')?.1.parse::<u16>().ok()? != port
                || !fields.next()?.ends_with(":0") {
                return None;
            }
            fields.next()?;
            let pid = fields.next()?.parse::<u32>().ok()?;
            if !pids.insert(pid) { return None; }
            let session_id = sessions.iter().find_map(|(id, terminal)| terminal.owns_process(pid).then(|| id.to_string()));
            let process = system.as_ref().and_then(|directory| Command::new(directory.join("tasklist.exe")).args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"])
                .creation_flags(0x0800_0000).output().ok())
                .and_then(|result| String::from_utf8_lossy(&result.stdout).trim().strip_prefix('"')?.split('"').next().map(str::to_owned));
            Some(PortOwner { port, pid: Some(pid), process, session_id })
        }).collect();
        if owners.is_empty() && TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err() {
            owners.push(PortOwner { port, pid: None, process: None, session_id: None });
        }
        owners
    }).collect()
}

#[tauri::command]
pub(crate) async fn workspace_ports(
    directory: String,
    window: WebviewWindow,
) -> Result<Vec<PortOwner>, String> {
    let directory = PathBuf::from(crate::validate_directory(&directory)?);
    if directory.as_os_str().is_empty() { return Ok(Vec::new()); }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        use crate::workspace_launch::{parse_profile, read_profile};
        let Some(source) = read_profile(&directory)? else { return Ok(Vec::new()); };
        let ports = parse_profile(&directory, &source)?.ports;
        if ports.is_empty() { return Ok(Vec::new()); }
        let state = app.state::<Sessions>();
        let sessions = state.lock().map_err(|_| "terminal_unavailable")?;
        Ok(port_owners(&ports, &sessions))
    }).await.map_err(|_| "terminal_unavailable")?
}
