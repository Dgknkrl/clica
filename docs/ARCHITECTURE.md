# Architecture

React renders the local desktop interface. Tauri owns the IPC boundary. SQLite stores workspace configuration in the application's local data directory. Storage IPC opens a connection on a background worker for each operation. The core crate is independent of Tauri.

The desktop host owns live CMD processes and bounded input and output queues. Separate workers service each pipe, and the frontend polls bounded batches and maintains a bounded text transcript. Closing a session drops its Windows Job Object and ends its managed process tree. Workspace associations and filters are presentation state at this stage. Changing visibility does not close sessions.

Terminal profiles, a dedicated database worker, and a complete PTY and terminal renderer are later phases.
