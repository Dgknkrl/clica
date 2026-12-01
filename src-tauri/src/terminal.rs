//! Managed Windows ConPTY shell session with raw input, output streaming, and resize.
use std::{
    collections::BTreeMap,
    env,
    ffi::OsString,
    io::{self, Read, Write},
    mem::{size_of, zeroed},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    sync::mpsc::{Receiver, SyncSender, TryRecvError, TrySendError, sync_channel},
    thread,
};
use windows_sys::Win32::{
    Foundation::{HANDLE, WAIT_OBJECT_0},
    System::{
        Console::{COORD, ClosePseudoConsole, CreatePseudoConsole, HPCON, ResizePseudoConsole},
        JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        },
        SystemInformation::GetSystemDirectoryW,
        Threading::{
            CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, CreateProcessW,
            DeleteProcThreadAttributeList, EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess,
            InitializeProcThreadAttributeList, LPPROC_THREAD_ATTRIBUTE_LIST,
            PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROCESS_INFORMATION, ResumeThread,
            STARTF_USESTDHANDLES, STARTUPINFOEXW, UpdateProcThreadAttribute, WaitForSingleObject,
        },
    },
};

#[derive(Clone, Copy, Debug, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ShellKind {
    Cmd,
    GitBash,
    PowerShell,
}

impl ShellKind {
    fn launch_spec(self) -> io::Result<(PathBuf, Vec<String>, BTreeMap<OsString, OsString>)> {
        let mut extra_env = BTreeMap::new();
        let (path, args) = match self {
            Self::Cmd => (system_directory()?.join("cmd.exe"), vec!["/D".into()]),
            Self::PowerShell => (
                system_directory()?.join(r"WindowsPowerShell\v1.0\powershell.exe"),
                vec!["-NoLogo".into()],
            ),
            Self::GitBash => {
                let bash = git_bash_path()
                    .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Git Bash"))?;
                extra_env.insert(OsString::from("CHERE_INVOKING"), OsString::from("1"));
                extra_env.insert(OsString::from("MSYSTEM"), OsString::from("MINGW64"));
                if let Some(root) = bash.ancestors().nth(3) {
                    let inherited = env::var_os("PATH").unwrap_or_default();
                    let paths = [root.join(r"mingw64\bin"), root.join(r"usr\bin")]
                        .into_iter()
                        .chain(env::split_paths(&inherited));
                    let joined = env::join_paths(paths).map_err(io::Error::other)?;
                    extra_env.insert(OsString::from("PATH"), joined);
                }
                (bash, vec!["--login".into(), "-i".into()])
            }
        };
        Ok((path, args, extra_env))
    }
}

fn git_bash_path() -> Option<PathBuf> {
    let installations = ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(env::var_os)
        .map(|parent| PathBuf::from(parent).join("Git"))
        .chain(
            env::var_os("LOCALAPPDATA").map(|parent| PathBuf::from(parent).join(r"Programs\Git")),
        );
    let path = env::var_os("PATH").unwrap_or_default();
    let from_path = env::split_paths(&path)
        .filter(|directory| directory.is_absolute() && directory.join("git.exe").is_file())
        .filter_map(|directory| directory.parent().map(Path::to_path_buf));
    installations
        .chain(from_path)
        .filter(|root| root.is_absolute())
        .filter(|root| root.join(r"cmd\git.exe").is_file())
        .map(|root| root.join(r"usr\bin\bash.exe"))
        .find(|bash| bash.is_file())
}

fn to_wide_null(value: &std::ffi::OsStr) -> Vec<u16> {
    value.encode_wide().chain(std::iter::once(0)).collect()
}

fn build_command_line(executable: &Path, args: &[String]) -> Vec<u16> {
    let mut line = String::new();
    push_quoted_arg(&mut line, &executable.to_string_lossy());
    for arg in args {
        line.push(' ');
        push_quoted_arg(&mut line, arg);
    }
    line.encode_utf16().chain(std::iter::once(0)).collect()
}

fn push_quoted_arg(out: &mut String, arg: &str) {
    if !arg.is_empty() && !arg.contains([' ', '\t', '"']) {
        out.push_str(arg);
        return;
    }
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            for _ in 0..(backslashes * 2 + 1) {
                out.push('\\');
            }
            out.push('"');
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push(ch);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
}

fn build_environment_block(overrides: &BTreeMap<OsString, OsString>, remove: &[&str]) -> Vec<u16> {
    let mut vars: BTreeMap<OsString, OsString> = env::vars_os().collect();
    for key in remove {
        vars.retain(|existing, _| !existing.eq_ignore_ascii_case(key));
    }
    for (k, v) in overrides {
        vars.retain(|existing, _| !existing.eq_ignore_ascii_case(k.as_os_str()));
        vars.insert(k.clone(), v.clone());
    }
    if !vars.keys().any(|k| k.eq_ignore_ascii_case("TERM")) {
        vars.insert(OsString::from("TERM"), OsString::from("xterm-256color"));
    }

    let mut block = Vec::new();
    for (k, v) in vars {
        block.extend(k.encode_wide());
        block.push('=' as u16);
        block.extend(v.encode_wide());
        block.push(0);
    }
    block.push(0);
    block
}

struct ProcThreadAttrList {
    _buffer: Vec<usize>,
    ptr: LPPROC_THREAD_ATTRIBUTE_LIST,
    initialized: bool,
}

impl ProcThreadAttrList {
    fn new_with_pseudoconsole(hpcon: HPCON) -> io::Result<Self> {
        let mut size = 0usize;
        // SAFETY: Querying required buffer size for 1 attribute entry.
        unsafe { InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size) };
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let words = size.div_ceil(size_of::<usize>());
        let mut buffer = vec![0usize; words];
        let ptr = buffer.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
        // SAFETY: Buffer has exact queried size and usize alignment.
        if unsafe { InitializeProcThreadAttributeList(ptr, 1, 0, &mut size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut attr_list = Self {
            _buffer: buffer,
            ptr,
            initialized: true,
        };
        // SAFETY: hpcon is a valid live HPCON passed directly as lpValue per Windows ConPTY spec.
        let ok = unsafe {
            UpdateProcThreadAttribute(
                attr_list.as_mut_ptr(),
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                hpcon as *const core::ffi::c_void,
                size_of::<HPCON>(),
                null_mut(),
                null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(attr_list)
    }

    fn as_mut_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.ptr
    }
}

impl Drop for ProcThreadAttrList {
    fn drop(&mut self) {
        if self.initialized {
            // SAFETY: Initialized successfully in constructor.
            unsafe { DeleteProcThreadAttributeList(self.as_mut_ptr()) };
        }
    }
}

pub struct Terminal {
    hpcon: Option<HPCON>,
    output: Receiver<Vec<u8>>,
    input: Option<SyncSender<Vec<u8>>>,
    process: OwnedHandle,
    job: Option<OwnedHandle>,
    exit_code: Option<i32>,
    output_finished: bool,
}

// SAFETY: HPCON and OwnedHandle represent kernel handles synchronized behind the Mutex<HashMap<..>> in State.
unsafe impl Send for Terminal {}

impl Terminal {
    pub(crate) fn owns_process(&self, pid: u32) -> bool {
        use windows_sys::Win32::System::{
            JobObjects::IsProcessInJob,
            Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        };
        let Some(job) = &self.job else { return false; };
        // SAFETY: The returned handle is checked before transferring ownership.
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if process.is_null() { return false; }
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        let mut belongs = 0;
        // SAFETY: Both handles remain valid and belongs points to writable storage.
        let queried =
            unsafe { IsProcessInJob(process.as_raw_handle(), job.as_raw_handle(), &mut belongs) };
        queried != 0 && belongs != 0
    }

    pub fn start(
        shell: ShellKind,
        directory: Option<&Path>,
        cols: u16,
        rows: u16,
    ) -> io::Result<Self> {
        Self::start_with_args(shell, directory, cols, rows, None)
    }

    pub fn start_with_args(
        shell: ShellKind,
        directory: Option<&Path>,
        cols: u16,
        rows: u16,
        args: Option<&[String]>,
    ) -> io::Result<Self> {
        let cols = cols.clamp(10, 500) as i16;
        let rows = rows.clamp(4, 200) as i16;

        let (pty_in_read, mut pty_in_write) = io::pipe()?;
        let (mut pty_out_read, pty_out_write) = io::pipe()?;

        let mut hpcon: HPCON = 0;
        // SAFETY: Pipe handles are valid and live; CreatePseudoConsole duplicates them internally.
        let hr = unsafe {
            CreatePseudoConsole(
                COORD { X: cols, Y: rows },
                pty_in_read.as_raw_handle() as HANDLE,
                pty_out_write.as_raw_handle() as HANDLE,
                0,
                &mut hpcon,
            )
        };
        if hr != 0 {
            return Err(io::Error::from_raw_os_error(hr));
        }
        drop(pty_in_read);
        drop(pty_out_write);

        let result = Self::spawn_into_pty(hpcon, shell, directory, args);
        let (process, job) = match result {
            Ok(handles) => handles,
            Err(err) => {
                // SAFETY: hpcon was created above and spawning failed.
                unsafe { ClosePseudoConsole(hpcon) };
                return Err(err);
            }
        };

        let (output_tx, output) = sync_channel(128);
        let (input_tx, input_rx) = sync_channel::<Vec<u8>>(64);

        thread::Builder::new()
            .name("pty-output".into())
            .spawn(move || {
                let mut buffer = [0u8; 8192];
                while let Ok(n) = pty_out_read.read(&mut buffer) {
                    if n == 0 || output_tx.send(buffer[..n].to_vec()).is_err() {
                        break;
                    }
                }
            })?;

        thread::Builder::new()
            .name("pty-input".into())
            .spawn(move || {
                while let Ok(bytes) = input_rx.recv() {
                    if pty_in_write.write_all(&bytes).is_err() {
                        break;
                    }
                }
            })?;

        Ok(Self {
            hpcon: Some(hpcon),
            output,
            input: Some(input_tx),
            process,
            job: Some(job),
            exit_code: None,
            output_finished: false,
        })
    }

    fn spawn_into_pty(
        hpcon: HPCON,
        shell: ShellKind,
        directory: Option<&Path>,
        override_args: Option<&[String]>,
    ) -> io::Result<(OwnedHandle, OwnedHandle)> {
        let (executable, args, extra_env) = shell.launch_spec()?;
        let mut command_line = build_command_line(&executable, override_args.unwrap_or(&args));
        let remove = if matches!(shell, ShellKind::GitBash) {
            &["BASH_ENV"][..]
        } else {
            &[][..]
        };
        let env_block = build_environment_block(&extra_env, remove);
        let cwd_wide = directory.map(|path| to_wide_null(path.as_os_str()));

        let mut attr_list = ProcThreadAttrList::new_with_pseudoconsole(hpcon)?;
        // SAFETY: Zero-initialized STARTUPINFOEXW with cb set to struct size.
        let mut startup: STARTUPINFOEXW = unsafe { zeroed() };
        startup.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        startup.lpAttributeList = attr_list.as_mut_ptr();

        // SAFETY: Zero-initialized PROCESS_INFORMATION filled by CreateProcessW.
        let mut pi: PROCESS_INFORMATION = unsafe { zeroed() };
        let created = unsafe {
            CreateProcessW(
                null(),
                command_line.as_mut_ptr(),
                null(),
                null(),
                0,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
                env_block.as_ptr().cast(),
                cwd_wide.as_ref().map_or(null(), |w| w.as_ptr()),
                &startup.StartupInfo,
                &mut pi,
            )
        };
        if created == 0 {
            return Err(io::Error::last_os_error());
        }

        // SAFETY: Handles returned by CreateProcessW are valid and owned by us.
        let process = unsafe { OwnedHandle::from_raw_handle(pi.hProcess as _) };
        let thread = unsafe { OwnedHandle::from_raw_handle(pi.hThread as _) };

        let job = create_job()?;
        // SAFETY: Both handles are live owned handles.
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle()) } == 0 {
            let err = io::Error::last_os_error();
            return Err(err);
        }
        // SAFETY: Thread handle is live and suspended.
        if unsafe { ResumeThread(thread.as_raw_handle()) } == u32::MAX {
            return Err(io::Error::last_os_error());
        }
        Ok((process, job))
    }

    pub fn input(&self, data: String) -> Result<(), &'static str> {
        let Some(tx) = &self.input else {
            return Err("session_closed");
        };
        if self.job.is_none() {
            return Err("session_closed");
        }
        tx.try_send(data.into_bytes()).map_err(|error| match error {
            TrySendError::Full(_) => "input_busy",
            TrySendError::Disconnected(_) => "session_closed",
        })
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), &'static str> {
        let Some(hpcon) = self.hpcon else {
            return Err("session_closed");
        };
        let cols = cols.clamp(10, 500) as i16;
        let rows = rows.clamp(4, 200) as i16;
        // SAFETY: hpcon is live and owned by Terminal until closed.
        let hr = unsafe { ResizePseudoConsole(hpcon, COORD { X: cols, Y: rows }) };
        if hr != 0 {
            return Err("terminal_unavailable");
        }
        Ok(())
    }

    pub fn read(&mut self) -> io::Result<(Vec<u8>, Option<i32>)> {
        if self.exit_code.is_none() {
            // SAFETY: process handle is live and owned by Terminal.
            if unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) } == WAIT_OBJECT_0 {
                let mut code = 0u32;
                // SAFETY: process has signaled exit.
                if unsafe { GetExitCodeProcess(self.process.as_raw_handle(), &mut code) } != 0 {
                    self.exit_code = Some(code as i32);
                } else {
                    self.exit_code = Some(-1);
                }
                // Drop job so descendants don't keep PTY alive, then close pseudo console
                // so conhost flushes remaining output and signals EOF on pty_out_read.
                drop(self.job.take());
                self.input.take();
                self.close_console();
            }
        }

        let mut output = Vec::new();
        for _ in 0..32 {
            match self.output.try_recv() {
                Ok(chunk) => output.extend(chunk),
                Err(TryRecvError::Disconnected) => {
                    self.output_finished = true;
                    break;
                }
                Err(TryRecvError::Empty) => break,
            }
        }

        let exit_code = if self.output_finished {
            self.exit_code
        } else {
            None
        };
        Ok((output, exit_code))
    }
}

impl Terminal {
    fn close_console(&mut self) {
        if let Some(hpcon) = self.hpcon.take() {
            // Older Windows versions may wait for the output pipe to drain.
            // Keep the polling thread and session lock free during that wait.
            tauri::async_runtime::spawn_blocking(move || {
                // SAFETY: This closure owns the live handle and closes it once.
                unsafe { ClosePseudoConsole(hpcon) };
            });
        }
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        drop(self.job.take());
        self.input.take();
        self.close_console();
    }
}

pub(crate) fn system_directory() -> io::Result<PathBuf> {
    let mut buffer = [0u16; 260];
    // SAFETY: The buffer is writable for the length passed.
    let len = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if len == 0 || len >= buffer.len() {
        return Err(io::Error::other("system directory unavailable"));
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..len])))
}

fn create_job() -> io::Result<OwnedHandle> {
    // SAFETY: Null parameters request an unnamed, non-inheritable job. Only a
    // valid returned handle is converted to an owned handle.
    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
        return Err(io::Error::last_os_error());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(job) };
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: The structure and handle are live and the size matches the requested class.
    let result = unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if result == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn drains_shell_output_before_reporting_exit() {
        let mut terminal = Terminal::start(ShellKind::Cmd, None, 100, 30).unwrap();
        terminal
            .input(
                "for /L %i in (1,1,3000) do @echo drain-%i\recho final-output-marker\rexit 23\r"
                    .into(),
            )
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(15);
        let mut output = Vec::new();
        while Instant::now() < deadline {
            let (bytes, code) = terminal.read().unwrap();
            output.extend(bytes);
            if let Some(code) = code {
                let text = String::from_utf8_lossy(&output);
                assert_eq!(code, 23);
                assert!(text.contains("drain-3000"));
                assert!(text.matches("final-output-marker").count() >= 2);
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("CMD did not report its exit after the output burst");
    }

    #[test]
    fn separate_sessions_keep_their_own_environment() {
        let mut first = Terminal::start(ShellKind::Cmd, None, 100, 30).unwrap();
        let mut second = Terminal::start(ShellKind::Cmd, None, 100, 30).unwrap();
        first.input("set TERMHUB_TEST=isolated\r".into()).unwrap();
        second
            .input("if defined TERMHUB_TEST (exit 9) else (exit 0)\r".into())
            .unwrap();
        first
            .input("if defined TERMHUB_TEST (exit 0) else (exit 8)\r".into())
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(10);
        let (mut first_status, mut second_status) = (None, None);
        while Instant::now() < deadline {
            first_status = first_status.or(first.read().unwrap().1);
            second_status = second_status.or(second.read().unwrap().1);
            if first_status.is_some() && second_status.is_some() {
                assert_eq!(first_status, Some(0));
                assert_eq!(second_status, Some(0));
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("sessions did not exit: {first_status:?}, {second_status:?}");
    }

    fn assert_shell_output(shell: ShellKind, command: &str, expected: &str) {
        let mut terminal = Terminal::start(shell, None, 100, 30).unwrap();
        terminal.input(format!("{command}\r")).unwrap();
        terminal.input("exit 23\r".into()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut output = Vec::new();
        while Instant::now() < deadline {
            let (bytes, code) = terminal.read().unwrap();
            output.extend(bytes);
            if let Some(code) = code {
                if matches!(shell, ShellKind::GitBash)
                    && code == -1073741502
                    && env::var_os("CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY").is_some()
                {
                    eprintln!(
                        "Skipping Git Bash execution: Windows sandbox DLL initialization failed"
                    );
                    return;
                }
                let text = String::from_utf8_lossy(&output);
                assert_eq!(code, 23, "{text}");
                assert!(text.contains(expected), "{text}");
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!(
            "{shell:?} did not exit: {}",
            String::from_utf8_lossy(&output)
        );
    }

    #[test]
    fn powershell_runs_commands_and_exits() {
        assert_shell_output(ShellKind::PowerShell, "Write-Output (318 + 429)", "747");
    }

    #[test]
    fn git_bash_runs_commands_and_exits_when_installed() {
        if git_bash_path().is_none() {
            eprintln!("Skipping Git Bash integration: Git for Windows not installed");
            return;
        }
        assert_shell_output(ShellKind::GitBash, "printf '%s\\n' $((318 + 429))", "747");
    }

    #[test]
    fn real_shell_runs_commands_and_exits_and_supports_resize() {
        let mut terminal = Terminal::start(ShellKind::Cmd, None, 80, 24).unwrap();
        terminal.resize(120, 40).unwrap();
        terminal.input("set /a 318+429\r".into()).unwrap();
        terminal.input("exit 23\r".into()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut output = Vec::new();
        while Instant::now() < deadline {
            let (bytes, code) = terminal.read().unwrap();
            output.extend(bytes);
            if let Some(code) = code {
                let text = String::from_utf8_lossy(&output);
                assert_eq!(code, 23, "{text}");
                assert!(text.contains("747"), "{text}");
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("command did not exit: {}", String::from_utf8_lossy(&output));
    }
}
