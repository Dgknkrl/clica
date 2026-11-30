type Invoke = <T>(
	command: string,
	args?: Record<string, unknown>,
) => Promise<T>;

declare global {
	interface Window {
		__TAURI__?: { core: { invoke: Invoke } };
	}
}

export type Workspace = {
	id: string;
	slug: string;
	label: string;
	directory: string;
};
export type Output = { bytes: number[]; exitCode: number | null };
export type WorkspaceLaunch = {
	workspace: Workspace;
	panels: { id: string; label: string; shell: Shell }[];
};

export function invoke<T>(
	command: string,
	args?: Record<string, unknown>,
): Promise<T> {
	const desktop = window.__TAURI__;
	if (!desktop) return Promise.reject("desktop_required");
	return desktop.core.invoke<T>(command, args);
}

export const shellLabels = {
	power_shell: "PowerShell",
	git_bash: "Git Bash",
	cmd: "CMD",
};

export type Shell = keyof typeof shellLabels;
