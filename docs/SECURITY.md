# Security

The local WebView has a restrictive CSP. The loopback development server is used only in development. The main window capability grants the workspace and session IPC commands. No filesystem or shell plugin is registered.

CMD sessions execute user-entered commands with the desktop user's privileges. A compromised UI with terminal input access has that execution capability. The application starts the system CMD executable with AutoRun disabled. It assigns the child to a Windows Job Object before accepting commands. Closing a session acts on that job alone. The UI renders shell output as text and discards terminal control strings. It persists only workspace configuration.

Dependency advisory and licence review, security integration tests and a complete terminal threat review remain required before release.
