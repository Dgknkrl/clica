# TermHub

TermHub is a local Windows desktop application for development workspaces and shell sessions.

## Start

Use Node.js 24, pnpm 10.15.0, Rust stable with MSVC Build Tools, and WebView2.

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev
```

Select **Kabuk** to choose PowerShell, Git Bash or CMD, then use **Terminal aç**. Use **Varsayılan yap** to remember the selected shell for the next launch. PowerShell is the initial default. Git Bash requires Git for Windows. Set **Başlangıç klasörü** to an absolute local directory if needed. Submit a command such as `dir` using **Gönder**. To save an area, use **Çalışma alanı ekle** and select the saved area when opening a session. The header filter changes which panels are visible.

The current terminal view sends complete lines and displays a text transcript. Interactive console programs that require cursor control, raw keyboard input, or Ctrl+C require the planned PTY renderer.

## Verify

```powershell
pnpm lint
pnpm build
cargo test --workspace --locked
pnpm tauri build --no-bundle
```

See [implementation progress](docs/PROGRESS.md) for verification and outstanding work.

## Build the Windows installer

Run `scripts\build-installer.cmd` from the project root in Command Prompt.
Use `scripts\build-installer.cmd --package-only` to package an existing release
build. The installer is written to
`target/installer-updated/TermHub_0.1.0_x64-setup.exe`.

## Workspaces

Use **+ Yeni alan** to create a workspace. Choose its start folder with **Klasör seç**. To change an existing workspace folder, open the menu and use **Alan için klasörü kaydet**. Click a workspace in the top bar to view its terminals, or **Tüm alanlar** to see the grouped panes. Switching views keeps open sessions running.

### Start a workspace from the CLI

Build or install the current version of TermHub. Add the directory containing
`termhub.exe` to your user PATH and open a new shell, or run the executable
by its full path. TermHub creates `termhub.workspace.json` when you open a
terminal in a project folder or activate a workspace with a saved folder.
Open **Menü → Klasör → Başlangıç profilini düzenle** to rescan startup or build
tasks, add a command, pick a `.sh`, `.bash` or `.ps1` file, and save changes.
The scanner prefers a root or `scripts/` startup script and otherwise checks
`package.json` in the root and up to three directory levels below it. It
chooses npm, pnpm, Yarn or Bun from package metadata and lockfiles. Rescans
refresh generated entries in the draft and preserve ports and manual entries.
Profile creation and scanning do not execute commands.

Run the following from the project directory with a unique workspace name.

```sh
termhub workspace start my-project
```

The first invocation registers the current directory for that workspace. Later
invocations use the saved directory. A repeat invocation shows the existing
workspace while any of its launched services are still running. Different
workspaces can run in the same app, up to 16 active sessions in total.

```json
{
  "ports": [5080, 5173],
  "terminals": [
    { "label": "API", "directory": "backend", "shell": "power_shell", "script": "start.ps1" },
    { "label": "Web", "directory": "frontend", "shell": "git_bash", "command": "pnpm run dev" }
  ]
}
```

Each entry opens one panel. The optional `directory` is relative to the project
root and defaults to it. Provide a `command` or a `script` path relative to that
panel's directory. Script arguments can be provided in `args`.
`shell` defaults to `git_bash`, which requires Git for Windows. Use
`power_shell` for PowerShell scripts. If provided, `ports` are checked on
`127.0.0.1` before launching the panels.

#### MealPay profile

Save this profile next to MealPay's `start.sh`, then use
`termhub workspace start mealpay`. The script handles service readiness.

```json
{
  "ports": [5090, 5085, 5080, 5174, 5173],
  "terminals": [
    { "label": "kart-api", "script": "start.sh", "args": ["--service", "kart-api"] },
    { "label": "gateway", "script": "start.sh", "args": ["--service", "gateway"] },
    { "label": "kasa-api", "script": "start.sh", "args": ["--service", "kasa-api"] },
    { "label": "kart-web", "script": "start.sh", "args": ["--service", "kart-web"] },
    { "label": "kasa-web", "script": "start.sh", "args": ["--service", "kasa-web"] }
  ]
}
```
