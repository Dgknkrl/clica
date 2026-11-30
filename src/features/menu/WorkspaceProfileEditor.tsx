import { useEffect, useState } from "react";
import { errorMessage } from "../../i18n/messages";
import { invoke } from "../../services/ipc/desktop";

type ProfileTask = {
	label: string;
	directory?: string;
	command?: string;
	script?: string;
	shell?: "git_bash" | "power_shell";
	args?: string[];
	generated?: "run" | "build";
};

type Profile = { terminals: ProfileTask[]; ports?: number[] };

function taskKey(task: ProfileTask) {
	return JSON.stringify([
		(task.directory ?? "").replaceAll("\\", "/").replace(/^\.\/?$/, ""),
		task.shell ?? "git_bash",
		task.command,
		task.script,
		task.args ?? [],
	]);
}

export function WorkspaceProfileEditor({ directory }: { directory: string }) {
	const [original, setOriginal] = useState<string | null>(null);
	const [source, setSource] = useState("");
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const [busy, setBusy] = useState(true);
	const [label, setLabel] = useState("");
	const [command, setCommand] = useState("");
	const [shell, setShell] = useState<"git_bash" | "power_shell">("git_bash");

	useEffect(() => {
		let active = true;
		invoke<string>("workspace_profile_open", { directory })
			.then((value) => {
				if (!active) return;
				setOriginal(value);
				setSource(value);
			})
			.catch((failure) => {
				if (active) setError(errorMessage(failure, true));
			})
			.finally(() => {
				if (active) setBusy(false);
			});
		return () => {
			active = false;
		};
	}, [directory]);

	async function perform(operation: () => Promise<void>) {
		setBusy(true);
		setStatus("");
		setError("");
		try {
			await operation();
		} catch (failure) {
			setError(errorMessage(failure, true));
		} finally {
			setBusy(false);
		}
	}

	function changeTasks(
		tasks: ProfileTask[],
		replace?: ProfileTask["generated"],
	) {
		const profile: Profile = JSON.parse(source.replace(/^\uFEFF/, ""));
		if (!Array.isArray(profile?.terminals)) {
			throw new Error("JSON içinde terminals dizisi bulunmalı.");
		}
		const retained = profile.terminals.filter(
			(task) => !replace || task.generated !== replace,
		);
		const existing = new Set(retained.map(taskKey));
		let added = 0;
		for (const task of tasks) {
			const key = taskKey(task);
			if (existing.has(key)) continue;
			if (retained.length === 16) {
				throw new Error(
					"Profil en fazla 16 terminal içerebilir. Önce bir terminali kaldırın.",
				);
			}
			existing.add(key);
			retained.push(task);
			added++;
		}
		setSource(
			`${JSON.stringify({ ...profile, terminals: retained }, null, 2)}\n`,
		);
		setStatus(
			added
				? `${added} görev taslağa eklendi.`
				: "Eklenecek yeni görev bulunamadı.",
		);
	}

	function detect(build: boolean) {
		void perform(async () => {
			const result = await invoke<Profile>("workspace_profile_detect", {
				directory,
				build,
			});
			changeTasks(result.terminals, build ? "build" : "run");
		});
	}

	return (
		<section className="workspace-profile" aria-label="Başlangıç profili">
			<label htmlFor="workspace-profile-source">termhub.workspace.json</label>
			<p className="tab-hint">
				Komutları ve portları inceleyin, ardından profili kaydedin.
			</p>
			<div className="workspace-profile-actions">
				<button
					type="button"
					disabled={busy || original === null}
					onClick={() => detect(false)}
				>
					Başlangıcı tara
				</button>
				<button
					type="button"
					disabled={busy || original === null}
					onClick={() => detect(true)}
				>
					Build görevlerini tara
				</button>
				<button
					type="button"
					disabled={busy || original === null}
					onClick={() => {
						void perform(async () => {
							const task = await invoke<ProfileTask | null>(
								"workspace_profile_pick_script",
								{ directory },
							);
							if (task) changeTasks([task]);
						});
					}}
				>
					Dosya seç
				</button>
			</div>
			<fieldset
				className="workspace-profile-command"
				disabled={busy || original === null}
			>
				<legend>Komut ekle</legend>
				<label>
					Görev adı
					<input
						value={label}
						maxLength={128}
						onChange={(event) => setLabel(event.target.value)}
					/>
				</label>
				<label>
					Kabuk
					<select
						value={shell}
						onChange={(event) =>
							setShell(
								event.target.value === "power_shell"
									? "power_shell"
									: "git_bash",
							)
						}
					>
						<option value="git_bash">Git Bash</option>
						<option value="power_shell">PowerShell</option>
					</select>
				</label>
				<label>
					Komut
					<input
						value={command}
						maxLength={8192}
						onChange={(event) => setCommand(event.target.value)}
					/>
				</label>
				<button
					type="button"
					disabled={!label.trim() || !command.trim()}
					onClick={() => {
						void perform(async () =>
							changeTasks([
								{ label: label.trim(), command: command.trim(), shell },
							]),
						);
					}}
				>
					Ekle
				</button>
			</fieldset>
			<textarea
				id="workspace-profile-source"
				rows={8}
				spellCheck={false}
				value={source}
				disabled={busy || original === null}
				onChange={(event) => {
					setSource(event.target.value);
					setStatus("");
				}}
			/>
			<div className="workspace-profile-actions">
				<button
					type="button"
					disabled={busy}
					onClick={() => {
						if (
							original !== null &&
							source !== original &&
							!window.confirm(
								"Taslak değişiklikleri bırakıp diskteki profili yüklemek istiyor musunuz?",
							)
						)
							return;
						void perform(async () => {
							const value = await invoke<string>("workspace_profile_open", {
								directory,
							});
							setOriginal(value);
							setSource(value);
							setStatus("Profil yüklendi.");
						});
					}}
				>
					Yeniden yükle
				</button>
				<button
					className="primary-btn"
					type="button"
					disabled={busy || original === null || source === original}
					onClick={() => {
						void perform(async () => {
							await invoke("workspace_profile_save", {
								directory,
								original,
								source,
							});
							setOriginal(source);
							setStatus("Profil kaydedildi.");
						});
					}}
				>
					Profili kaydet
				</button>
			</div>
			{status && <p role="status">{status}</p>}
			{error && <p role="alert">{error}</p>}
		</section>
	);
}
