fn main() {
    let attributes =
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "workspace_list",
            "workspace_create",
            "workspace_set_directory",
            "choose_directory",
            "terminal_start",
            "terminal_input",
            "terminal_read",
            "terminal_resize",
            "terminal_close",
        ]));
    tauri_build::try_build(attributes).expect("could not configure TermHub");
}
