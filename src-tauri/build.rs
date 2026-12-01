fn main() {
    let attributes =
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "workspace_list",
            "workspace_create",
            "workspace_delete",
            "workspace_set_directory",
            "workspace_launch_next",
            "workspace_profile_tasks",
            "workspace_run",
            "service_status",
            "service_restart",
            "service_open",
            "workspace_ports",
            "workspace_profile_open",
            "workspace_profile_detect",
            "workspace_profile_save",
            "workspace_profile_pick_script",
            "choose_directory",
            "terminal_start",
            "terminal_input",
            "terminal_read",
            "terminal_resize",
            "terminal_close",
        ]));
    tauri_build::try_build(attributes).expect("could not configure TermHub");
}
