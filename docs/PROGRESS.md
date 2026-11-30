# Implementation progress

## Bootstrap

- Tauri 2, React, strict TypeScript, Windows CI and both lockfiles are present.
- Biome lint and the TypeScript/Vite production asset build passed.

## Workspaces and Windows CMD sessions

- The main WebView can create and list SQLite workspaces using scoped IPC. Rust runs those database operations off the UI thread.
- The terminal view opens independent Windows CMD processes, supports an optional working directory, sends complete command lines, streams their text output and displays exit codes. Confirming close terminates the managed process tree through a Windows Job Object.
- Users can show all workspaces or select multiple areas. Filtering keeps live session panels mounted and continues draining their output.
- All nine Rust tests passed, including real shell output and exit code, isolation between two shells, migration and SQLite persistence. Workspace Clippy passed.
- A native ConPTY attempt failed the shell integration test in this environment. The current transport uses redirected pipes and has no full terminal screen model. Ctrl+C, raw keys, cursor movement, locale-dependent output decoding, resize, shell selection and xterm integration remain open.
- Workspace edit/delete, saved terminal profiles, authoritative workspace ownership on the Rust side, a dedicated DB worker, command routing, tasks, native port inventory, packaging and performance measurements remain open.

## Build and dependency checks

- Windows Tauri debug build passed with the frontend embedded. An alternate Cargo target directory avoided a file lock on the earlier executable. The new build is at target/windows-smoke/debug/termhub-desktop.exe.
- The executable build and Windows CMD integration tests passed. Manual WebView interaction and installer verification were not performed.
- pnpm audit initially reported five Vite 7.3.6 advisories. Upgraded Vite to 7.3.7 and regenerated the pnpm lockfile. A frozen install, lint, production frontend build and repeated pnpm audit passed.
- cargo-audit and cargo-deny were unavailable. Rust dependency and licence checks remain open.

## Shell selection

- Added per-session Windows PowerShell, Git Bash and CMD selection and a persisted default in WebView storage. Existing sessions retain their own shell.
- PowerShell command execution was verified. Git for Windows was detected, but both direct Bash startup and the session integration returned STATUS_DLL_INIT_FAILED in the Windows sandbox. Normal Windows Git Bash execution remains to be verified.

## Workspace views and start folders

- Added a Windows folder picker for new workspaces and terminal launch, behind a dedicated IPC command.
- SQLite migration 0002 preserves existing workspace records and adds a saved start folder. The folder can be changed from the menu.
- The workspace bar switches between one workspace and the grouped view. Terminal components remain mounted during view changes.
- Storage migration and persistence tests, frontend lint, and the frontend production build passed.
