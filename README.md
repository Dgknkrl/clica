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

## Workspaces

Use **+ Yeni alan** to create a workspace. Choose its start folder with **Klasör seç**. To change an existing workspace folder, open the menu and use **Alan için klasörü kaydet**. Click a workspace in the top bar to view its terminals, or **Tüm alanlar** to see the grouped panes. Switching views keeps open sessions running.
