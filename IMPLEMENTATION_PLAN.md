# TermHub — Implementation Plan

## 0. Codex execution contract
Implement the application, not merely a proposal. Inspect the repository, existing instructions (including AGENTS.md), toolchains and uncommitted changes before editing. Preserve unrelated work. If empty, scaffold the project. Use the current repository unless explicitly instructed otherwise. Execute phases in order, implement tests alongside code, run applicable checks after each phase, fix failures before proceeding, and record evidence in `docs/PROGRESS.md`. Do not fabricate test results, silently skip requirements, or substitute mock data for working OS integration. If a prerequisite is missing, document the exact blocker and continue independent work. Do not install system-wide software, elevate privileges, or terminate unrelated processes without explicit approval. Keep architecture, security, performance and design documentation in `docs/`. Finish with build instructions, actual verification results, remaining risks and changed files.

## 1. Product scope and defaults
Build a local-first desktop terminal and development environment manager, provisionally named TermHub. Windows 10/11 x64 first; isolate OS-specific adapters for later Linux/macOS support. No account, telemetry, remote backend, HTTP listener, Docker or external database. Default dark theme; Turkish UI with English localization resources and English source identifiers. No fixed product limit on workspaces, terminal profiles or task buttons; enforce configurable runtime resource budgets and report exhaustion clearly. Distinguish saved configuration from live runtime state. Never automatically execute imported tasks. Do not claim zero vulnerabilities or unmeasured performance.

## 2. Architecture and dependency decisions
Use a modular monolith with hexagonal boundaries, typed IPC, event-driven state updates and independent session actors. React + TypeScript (strict) + Vite; Tauri 2 desktop host; Rust core; SQLite. Use pnpm and Cargo lockfiles. Resolve current stable compatible versions at implementation time; inspect maintenance status, licenses and advisories. Pin resolved versions, commit lockfiles, use frozen installs in CI. Do not blindly install every optional package. Document substitutions and rationale.

| Layer | Dependencies / implementation |
|---|---|
| Desktop | tauri, tauri-build, @tauri-apps/api; narrowly scoped plugins only |
| Terminal | portable-pty, @xterm/xterm, @xterm/addon-fit, addon-search, addon-webgl (fallback renderer), optional addon-serialize and addon-unicode11 |
| Runtime | tokio, tokio-util, bounded channels; dedicated blocking PTY workers |
| Windows | windows crate, ConPTY, Job Objects, IP Helper API, Service Control Manager |
| Metrics | sysinfo; native port enumeration, no shell polling |
| Persistence | rusqlite, SQLite migrations, dedicated DB worker |
| Types/errors | serde, serde_json, uuid, thiserror, tracing, tracing-subscriber |
| Secrets | keyring with verified Windows credential backend, secrecy, zeroize where useful |
| Health checks | reqwest with bounded timeout, explicit destinations and restricted redirects |
| UI | zustand, Tailwind CSS, Radix UI primitives, lucide-react, react-resizable-panels, dnd-kit, react-hook-form, zod, @tanstack/react-virtual, clsx |
| Testing | Vitest, React Testing Library, Playwright, tauri-driver where supported, cargo-nextest, proptest, cargo-fuzz, Criterion |

Do not use Next.js, Express, Electron, Redis, PostgreSQL, WebSocket servers or microservices for the application itself. These may be user-managed workloads. Node.js is a build-time tool only. Prefer native Windows APIs over netstat2 for the initial platform; optional portable adapters require separate validation.

### Repository layout
```text
termhub/
  src/{app,features,components,hooks,stores,services/ipc,types,lib,styles,i18n}/
  src-tauri/{src/commands,src/events,src/state,capabilities,tauri.conf.json,Cargo.toml}
  crates/{app-core,terminal-engine,process-manager,port-manager,command-parser,task-engine,workspace-manager,storage,security,platform,shared}/
  migrations/
  tests/
  benchmarks/
  scripts/
  docs/{ARCHITECTURE,SECURITY,PERFORMANCE,DESIGN,PROGRESS}.md
  Cargo.toml
  Cargo.lock
  package.json
  pnpm-lock.yaml
  vite.config.ts
```
Frontend features: terminals, command-center, tasks, ports, processes, workspaces, shortcuts, settings. Core domain must not depend on Tauri or React. Platform traits: PtyBackend, ProcessBackend, PortProvider, ServiceProvider, SecretStore. Use dependency injection through traits; avoid circular dependencies and excessive abstraction. Rust owns authoritative runtime state; UI owns presentation state. Use structured error codes and versioned DTOs; generate or verify TypeScript contracts against Rust schemas.

## 3. Workspace and terminal domain
Use immutable UUIDs internally and editable, unique case-insensitive workspace slugs and terminal aliases within each workspace. Reserve `all` and syntax delimiters. A workspace is a saved project configuration; a runtime session is a separate object. Support multiple active workspaces and multiple live terminals per workspace. Workspace view modes: single, selected multiple, all. Selection changes visibility only, never process lifetime. Provide grouped panels and optional workspace tabs; persist layouts per workspace and combined view. Global overview shows active sessions, task status, ports and resource usage. Closing a view is distinct from stopping a process, deleting a profile or closing a session. Confirm destructive workspace deletion; explicitly resolve active sessions first. Application shutdown offers stop managed sessions or cancel; tray mode may keep sessions alive while the host remains running. Do not promise session reattachment after host exit in v1.

Each terminal profile stores alias, label, shell executable and args, working directory, environment references, appearance, startup task and optional expected ports. Detect installed PowerShell, pwsh, CMD, Git Bash and WSL; validate executable paths. Use shell-specific quoting and path handling; never concatenate untrusted arguments into a shell string. WSL process/port visibility is limited to what the Windows host exposes; do not claim complete Linux guest enumeration. Support interactive input, paste confirmation for multiline commands, ANSI/Unicode, Ctrl+C, resize, search, clear, copy, split, drag, maximize and close. Persist profiles, not live process handles. Track lifecycle states starting/running/stopping/exited/failed and shell readiness separately; never infer idle solely from output silence.

## 4. Terminal engine and data flow
PTY -> blocking reader -> bounded byte queue -> batching -> Tauri channel -> xterm.write(Uint8Array) -> render acknowledgment. Preserve byte order, UTF-8 boundaries via streaming decoding if needed, and escape sequence integrity. Use per-session sequence numbers and generation IDs; reject stale events. Apply backpressure with bounded in-flight bytes and fair scheduling across sessions. Never silently drop arbitrary bytes; if recovery requires truncation, report it and reset/resynchronize terminal state. Avoid unbounded buffers, per-character IPC, and React/Zustand log storage. Keep xterm instances outside React render state. Hidden sessions retain bounded scrollback and parser state without unnecessary GPU rendering; cap WebGL contexts and fall back gracefully. Dispose subscriptions, PTY handles, threads, renderers and channels on closure. Use resize coalescing and immediate final resize. Separate control events from bulk output so stop/input remain responsive under log floods.

## 5. Central command center
Implement a deterministic Rust parser, target resolver and dispatcher. Syntax:
```text
@kurumsal/T01 npm run build
@kurumsal/T01,ir/T02 git status
@kurumsal/* :stop
@all :status
@kurumsal :run start-all
@all :clear
:ports
:kill-port 5175
:help
```
Support local shorthand `@T01` only with an unambiguous selected workspace. Reject unknown/ambiguous targets, duplicate targets and invalid aliases. Snapshot resolved targets at dispatch. Show preview for broad or destructive actions. `@all` means all active workspace sessions, not just visible ones. Internal commands are typed operations, never shell commands. Port kill requires selecting an exact verified process when ambiguous. Separate raw interactive input (explicit user intent) from managed task execution. Never inject a task into a busy interactive shell. Use managed child processes with dedicated output routing or an explicitly idle session. Return per-target outcomes, exit codes, cancellation and errors; partial failure must be visible. Provide command history, autocomplete and help; sensitive history opt-out and deletion.

## 6. Tasks and responsive buttons
Unlimited saved buttons with configurable name, icon, color, order, group, scope (terminal/workspace/global), keyboard shortcut, confirmation and task reference. Responsive flex/grid wrapping, overflow menu or virtualized task drawer for large sets; preserve terminal space. CRUD, drag reorder, duplicate, search, import/export and preview. Built-ins: start, build, restart, reset, stop, terminate, clear, test. Reset is user-defined and potentially destructive; no implicit file deletion. Stop means graceful stop, terminate means force after confirmation, close means session/view action explicitly selected.

Task definitions contain typed steps: executable + args, explicit shell script, start/stop/restart managed process, port check, HTTP health check, wait for output pattern, delay, internal action. Support sequential and parallel DAG execution, dependency validation, cycle rejection, bounded concurrency, timeout, cancellation, failure policy, retry limits, per-step logs and exit codes. Long-lived start steps complete readiness on explicit health criteria, not process exit. Keep process ownership after readiness. Prevent duplicate starts by default; allow explicitly configured concurrency. Workflows can target multiple workspaces by UUID. Resolve environment secrets at execution only; never export them. Provide clear preview of commands, targets and working directories before trusting imported tasks. No automatic execution on import.

## 7. Process lifecycle and port management
Windows native APIs: GetExtendedTcpTable and GetExtendedUdpTable for IPv4/IPv6, OpenProcess with minimal access, process creation time, executable metadata, SCM service-to-PID mapping. Track managed process trees with Job Objects; attach before child spawning where feasible (validate portable-pty integration; implement a native adapter if necessary). Use graceful interrupt/shutdown first, bounded wait, then explicit force policy. Do not terminate unrelated child trees automatically. For external processes, show exact executable, PID, creation time, ports and ownership; verify identity and port ownership again using a retained handle immediately before action. Handle PID reuse, races, permission denied, protected processes and shared service hosts. Block critical/system process termination by default. Do not elevate the entire application. A port cannot itself be killed: terminating its owning process may close multiple ports and disrupt services; show this consequence. Refresh and verify outcome. Do not promise access to all protected processes.

### Port inventory and filters
Show host-visible TCP listeners, optional TCP connections, UDP bound endpoints, IPv4/IPv6, local/remote address, state (UDP has no TCP LISTEN state), PID, executable, process start time, service names, workspace/terminal association, ownership, CPU/RAM where accessible. Deduplicate only identical endpoint identities; preserve distinct protocols, addresses and PIDs. Use stable row keys. Provide search, sorting, refresh, pause, pagination/virtualization and combined filters:
- Category: All, Frontend, Backend/API, Database, Cache/Queue, Web Server, System Service, Other/Unknown.
- Ownership: All, TermHub-managed, External, Unknown.
- Workspace: All, one, multiple, Unassigned. Managed ownership comes from verified process lineage; external processes may be manually associated without changing ownership.
- Protocol: TCP/UDP; IP family; listener/bound/connection state; port range; PID; executable; service name.
- Service filter: Windows service / non-service / unknown; database filter independent of service status. PostgreSQL running as a Windows service must match both relevant filters.

Classification uses explicit user overrides, managed task metadata, verified executable identity/path, service metadata and process lineage. Port number is a weak hint only. Use multi-label categories and confidence/evidence; ambiguous entries remain Unknown. Never classify a process as safe to terminate based on category. Support user rules and reset to defaults. No automatic termination on port conflict. Show conflict details and offer cancel, change configured port, or confirmed termination. Poll only while needed (initial 2s interval), diff snapshots, cancel stale refreshes, avoid spawning shell commands. Use bounded background workers and lower frequency when hidden.

## 8. Persistence
SQLite local application data directory, user-only permissions where supported. Dedicated DB worker, WAL, foreign_keys=ON, busy timeout, prepared statements, transactions, versioned migrations, backup before destructive migration. Schema: workspaces, terminal_profiles, shell_profiles, terminal_groups, layouts, tasks, task_steps, task_dependencies, task_buttons, task_runs, command_history, keyboard_shortcuts, environment_profiles, port_rules, app_settings, schema_migrations. Add indexes for workspace foreign keys and task run time; unique normalized aliases. Use explicit scope constraints and cascading deletes only where intended. Store bounded task history and configurable retention; no raw terminal output persistence by default. Persist no passwords/tokens in SQLite or logs; keyring references only. Export versioned JSON excluding secrets and runtime state. Validate size, schema, references, cycles and paths on import; preview changes and apply transactionally. No auto-run. Restore saved layouts without auto-start unless explicitly trusted and enabled by user.

## 9. Security requirements
Threat model: malicious terminal output, compromised frontend, malicious imported workspace/task, dependency compromise, command injection, unsafe process termination, secret leakage, resource exhaustion. User-authorized arbitrary shell execution is core functionality, not a sandbox. A compromised UI with interactive terminal access can execute user-level commands; document this residual risk. Do not claim IPC validation alone prevents it.
- Strict local-only CSP, no remote scripts, eval, arbitrary HTML or remote navigation. Disable production devtools where practical. Restrict Tauri capabilities per window; deny generic shell/fs/network permissions. Expose narrow typed Rust commands and validate every input, identifier, scope, size and runtime state. No arbitrary frontend SQL.
- Separate structured executable/args from explicitly trusted shell scripts. Canonicalize and validate paths where applicable; handle symlinks/reparse points and TOCTOU. Never silently change user's command semantics. No implicit admin privileges.
- Treat terminal output as untrusted; disable OSC 52 clipboard writes and automatic external actions; validate links, allow only approved protocols, confirm opening external links. Never execute escape sequence payloads as commands. Test malicious sequences.
- Protect credentials with OS credential store; avoid logging command arguments or environment values containing secrets. Redaction is best-effort, not a guarantee. Provide history opt-out and clear history. No telemetry or crash upload by default.
- Restrict health-check redirects, timeouts and response sizes; explicit trusted destination configuration. No background network access except user-configured checks and opt-in signed updates.
- Bounded queues, input/import size limits, concurrency budgets and cancellation. Protect against regex denial of service; use Rust regex or bounded matching.
- Supply-chain: lockfiles, cargo-audit, cargo-deny, pnpm audit, OSV-Scanner, Gitleaks; review transitive dependencies and unsafe Rust. Forbid unsafe code in domain crates; isolate necessary FFI with documented invariants. No unresolved known critical/high exploitable findings at release without explicit documented approval. Generate SBOM. Sign Windows installers and verify update signatures; do not invent signing credentials or publish unsigned builds as trusted releases.

## 10. UI and design
Default dark theme, compact developer-oriented interface, no redundant headings or large explanatory cards. Main layout: compact title bar/workspace selector; left icon navigation (Terminals, Ports, Tasks, Workspaces, Settings); global task toolbar; resizable terminal grid; collapsible central command bar; status bar. Terminal header includes workspace/alias, status, optional ports, maximize/menu; responsive task buttons below header. Multi-workspace view groups terminals with compact labels, allows selecting multiple groups, preserves layouts. Port screen uses compact filter bar with multi-select workspace and category, search and virtualized table. Use keyboard navigation, accessible names, visible focus, contrast, tooltips, reduced motion. Use color plus text/icon for statuses. Support 1920x1080, 1366x768 and smaller resizable windows, minimum panel sizes, scroll/overflow without clipping. Provide real loading, empty, error and permission-denied states. No fake active indicators. Command palette Ctrl+Shift+P with conflict-aware shortcuts. Settings for font, scrollback, theme, shell, refresh intervals and resource budgets.

## 11. Performance and measurement
Initial tuning: 8–16ms output batching or 16–64KiB threshold; bounded per-session and global buffers; 10k scrollback lines configurable with byte/resource budgets; 50ms resize coalescing; 2s port/metrics refresh. Benchmark before tuning. Target cold start under 1s, idle app CPU under 1%, idle RAM under 100MB including WebView, 60fps typical interaction, p95 input-to-render under 16ms under normal load; these are aspirational targets, not guarantees. Report hardware, OS, WebView version, release build, measurement method, median/p95, and managed child consumption separately. Stress 1/4/16/50 sessions, simultaneous output floods, repeated resize, workspace switching, thousands of saved buttons and ports, cancellation during flood, 100 open/close cycles. Check no unbounded growth, handle/thread leaks, silent data corruption or UI lockup. Record actual results and justify missed targets. Prefer correctness over artificial benchmark wins.

## 12. Ordered implementation phases and gates
1. **Bootstrap:** inspect repo/toolchain, scaffold Tauri/React/Rust workspace, dependency audit, CI, docs, strict TS, formatting and lint. Gate: frontend and Rust build/check pass on available target.
2. **Core/storage:** domain types, platform traits, typed IPC, migrations, repository tests, workspace/profile CRUD. Gate: persistence and migration tests, invalid IPC rejected.
3. **Terminal engine:** real ConPTY/portable-pty integration, input/output/resize, process ownership, cleanup, bounded channels. Gate: actual Windows shell integration, Unicode/ANSI, cancellation and child cleanup tests.
4. **UI and multi-workspace:** dark layout, split panels, workspace multi-select/all, independent live sessions, responsive buttons skeleton backed by real state. Gate: switching views never stops sessions; layout restores; no duplicate subscriptions.
5. **Command center:** parser, resolver, dispatch, typed internal commands, per-target results. Gate: cross-workspace tests, ambiguity rejection, fuzz/property tests, busy-shell safety.
6. **Task engine:** CRUD, button assignment, managed execution, DAG, readiness, cancellation, import/export. Gate: real build/test commands in temporary fixtures, dependency failure, timeout, cycle and concurrent workspace tests.
7. **Ports/processes:** native enumeration, service metadata, multi-label classification, combined filters, safe termination. Gate: test-owned TCP/UDP IPv4/IPv6 fixtures, service/DB overlap, unknown classification, PID reuse simulation, permission errors, multi-port process warning. Never kill arbitrary real system processes in tests.
8. **Hardening and polish:** threat model review, malicious terminal/import tests, keyboard/accessibility, localization, resource limits, performance benchmarks. Gate: audit results and measured regressions documented.
9. **Packaging:** Windows release build, installer, clean-machine smoke test, signing configuration, SBOM, usage guide. Gate: actual installer verified where environment permits; missing Windows runner or signing certificate explicitly reported. No publication without approval.

## 13. Verification commands and final acceptance
Use repository scripts and actual supported commands: `pnpm install --frozen-lockfile` after lockfile creation, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo nextest run --workspace` (or cargo test), `cargo audit`, `cargo deny check`, `pnpm audit`, `pnpm tauri build`. Add scripts as needed. Use Windows CI for native integration and packaging; browser tests alone do not prove desktop functionality. Verify release builds, not only dev mode.

Acceptance: user can create two workspaces, start independent real shells, display either/both/all, send targeted commands, run custom tasks in parallel, switch views without stopping work, inspect managed and external ports, combine database/service/workspace filters, safely stop a test-owned process, restore saved configuration, and use the app offline. Test failures and unavailable checks remain visible in PROGRESS.md. Deliver source code in repository, not a ZIP or mockup. Begin implementation immediately after repository inspection.
