import { useState } from "react";
import { errorMessage } from "../../i18n/messages";
import { invoke } from "../../services/ipc/desktop";

export function DirectoryField({
	value,
	onChange,
}: {
	value: string;
	onChange: (value: string) => void;
}) {
	const [picking, setPicking] = useState(false);
	const [error, setError] = useState("");

	async function choose() {
		setError("");
		setPicking(true);
		try {
			const selected = await invoke<string | null>("choose_directory", {
				current: value,
			});
			if (selected !== null) onChange(selected);
		} catch (failure) {
			setError(errorMessage(failure));
		} finally {
			setPicking(false);
		}
	}

	return (
		<div className="directory-field">
			<label className="field-label">
				<span>Başlangıç klasörü</span>
				<input
					value={value}
					onChange={(event) => onChange(event.target.value)}
					placeholder="Sistem varsayılanı"
					maxLength={4096}
					disabled={picking}
				/>
			</label>
			<button type="button" onClick={choose} disabled={picking}>
				Klasör seç
			</button>
			{error && <p role="alert">{error}</p>}
		</div>
	);
}
