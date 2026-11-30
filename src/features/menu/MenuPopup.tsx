import { type FormEvent, useEffect, useRef, useState } from "react";
import {
	type Shell,
	shellLabels,
	type Workspace,
} from "../../services/ipc/desktop";
import {
	type CursorStyle,
	FONT_OPTIONS,
	hexToRgba,
	type TerminalSettings,
	THEME_PRESETS,
} from "../../services/settings/appearance";
import { DirectoryField } from "./DirectoryField";
import { WorkspaceProfileEditor } from "./WorkspaceProfileEditor";

export type MenuTab =
	| "workspaces"
	| "create"
	| "terminal"
	| "directory"
	| "layout"
	| "settings";

const TABS: { id: MenuTab; label: string; description: string }[] = [
	{
		id: "workspaces",
		label: "Alanlar",
		description: "Aktif çalışma alanını seçin veya ekranda gösterimi yönetin.",
	},
	{
		id: "create",
		label: "Yeni Alan",
		description: "Yeni bir çalışma alanı ve başlangıç klasörü oluşturun.",
	},
	{
		id: "terminal",
		label: "Terminal",
		description:
			"Ctrl+T varsayılan kabuğunu belirleyin veya tek seferlik açın.",
	},
	{
		id: "directory",
		label: "Klasör",
		description: "Seçili çalışma alanının başlangıç klasörünü ayarlayın.",
	},
	{
		id: "layout",
		label: "Düzen",
		description:
			"Terminal pencerelerini hizalayın ve klavye kısayollarını görün.",
	},
	{
		id: "settings",
		label: "Ayarlar",
		description:
			"Uygulama saydamlığı (0-100%), yazı boyutu, renkler ve imleci özelleştirin.",
	},
];

const CURSOR_STYLES: { value: CursorStyle; label: string }[] = [
	{ value: "block", label: "Kutu" },
	{ value: "underline", label: "Alt Çizgi" },
	{ value: "bar", label: "Çubuk" },
];

type MenuPopupProps = {
	open: boolean;
	activeTab: MenuTab;
	busy: boolean;
	loading: boolean;
	error: string;
	workspaces: Workspace[];
	workspaceId: string;
	hiddenWorkspaces: string[];
	defaultShell: Shell;
	directory: string;
	hasVisibleTerminals: boolean;
	canSaveDirectory: boolean;
	settings: TerminalSettings;
	onClose: () => void;
	onChangeTab: (tab: MenuTab) => void;
	onSelectWorkspace: (id: string) => void;
	onToggleVisibleWorkspace: (id: string) => void;
	onShowAllWorkspaces: () => void;
	onSelectDefaultShell: (shell: Shell) => void;
	onChangeDirectory: (directory: string) => void;
	onSaveDirectory: () => void;
	onOpenTerminal: (shellOverride?: Shell) => void;
	onCreateWorkspace: (
		slug: string,
		label: string,
		directory: string,
	) => Promise<boolean>;
	onDeleteWorkspace: (workspace: Workspace) => void;
	onTileWindows: () => void;
	onCascadeWindows: () => void;
	onOpenSnapLayouts: () => void;
	onUpdateSettings: (patch: Partial<TerminalSettings>) => void;
	onResetSettings: () => void;
};

export function MenuPopup({
	open,
	activeTab,
	busy,
	loading,
	error,
	workspaces,
	workspaceId,
	hiddenWorkspaces,
	defaultShell,
	directory,
	hasVisibleTerminals,
	canSaveDirectory,
	settings,
	onClose,
	onChangeTab,
	onSelectWorkspace,
	onToggleVisibleWorkspace,
	onShowAllWorkspaces,
	onSelectDefaultShell,
	onChangeDirectory,
	onSaveDirectory,
	onOpenTerminal,
	onCreateWorkspace,
	onDeleteWorkspace,
	onTileWindows,
	onCascadeWindows,
	onOpenSnapLayouts,
	onUpdateSettings,
	onResetSettings,
}: MenuPopupProps) {
	const [newDirectory, setNewDirectory] = useState("");
	const [label, setLabel] = useState("");
	const [slug, setSlug] = useState("");
	const [customShell, setCustomShell] = useState<Shell>(defaultShell);
	const [profileDirectory, setProfileDirectory] = useState("");
	const dialogRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		setCustomShell(defaultShell);
	}, [defaultShell]);

	useEffect(() => {
		if (open) {
			dialogRef.current?.focus();
		}
	}, [open]);

	if (!open) return null;

	const workspaceEntries = [{ id: "", label: "Yerel oturum" }, ...workspaces];
	const activeWorkspaceLabel =
		workspaceEntries.find((entry) => entry.id === workspaceId)?.label ??
		"Yerel oturum";
	const currentTabMeta = TABS.find((tab) => tab.id === activeTab) ?? TABS[0];

	async function handleCreateWorkspace(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const created = await onCreateWorkspace(slug, label, newDirectory);
		if (created) {
			setSlug("");
			setLabel("");
			setNewDirectory("");
			onChangeTab("workspaces");
		}
	}

	function handleTabKeyDown(index: number, key: string) {
		if (key !== "ArrowUp" && key !== "ArrowDown") return;
		const nextIndex =
			key === "ArrowDown"
				? (index + 1) % TABS.length
				: (index - 1 + TABS.length) % TABS.length;
		const nextTab = TABS[nextIndex];
		if (nextTab) onChangeTab(nextTab.id);
	}

	return (
		<div
			className="popup-backdrop"
			role="presentation"
			onPointerDown={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<div
				ref={dialogRef}
				className="popup-dialog is-fullscreen-menu"
				role="dialog"
				aria-modal="true"
				aria-labelledby="popup-menu-title"
				tabIndex={-1}
			>
				<aside className="menu-sidebar">
					<div className="menu-brand">
						<span className="menu-brand-mark" aria-hidden="true">
							&gt;_
						</span>
						<div>
							<h2 id="popup-menu-title">TermHub</h2>
							<p className="popup-subtitle">
								<strong>{activeWorkspaceLabel}</strong> ·{" "}
								{shellLabels[defaultShell]}
							</p>
						</div>
					</div>

					<button
						type="button"
						className="primary-btn menu-new-terminal-btn"
						disabled={busy || loading}
						onClick={() => onOpenTerminal()}
					>
						<span>+ Yeni Terminal</span>
						<kbd>Ctrl+T</kbd>
					</button>

					<div
						className="menu-nav"
						role="tablist"
						aria-orientation="vertical"
						aria-label="Menü kategorileri"
					>
						{TABS.map((tab, index) => (
							<button
								key={tab.id}
								id={`menu-tab-${tab.id}`}
								type="button"
								role="tab"
								aria-selected={activeTab === tab.id}
								aria-controls={`menu-panel-${tab.id}`}
								tabIndex={activeTab === tab.id ? 0 : -1}
								className={`menu-nav-item${
									activeTab === tab.id ? " is-active" : ""
								}`}
								onClick={() => onChangeTab(tab.id)}
								onKeyDown={(event) => handleTabKeyDown(index, event.key)}
							>
								{tab.label}
							</button>
						))}
					</div>

					<div className="menu-sidebar-footer">
						<span>Kapatmak için</span>
						<kbd>Esc</kbd>
					</div>
				</aside>

				<div className="menu-content">
					<header className="menu-content-header">
						<div>
							<h3>{currentTabMeta?.label}</h3>
							<p>{currentTabMeta?.description}</p>
						</div>
						<button
							type="button"
							className="icon-btn menu-close-btn"
							onClick={onClose}
							aria-label="Menüyü kapat"
							title="Kapat (Esc)"
						>
							×
						</button>
					</header>

					{error && (
						<p className="popup-error" role="alert">
							{error}
						</p>
					)}

					<div
						id={`menu-panel-${activeTab}`}
						role="tabpanel"
						aria-labelledby={`menu-tab-${activeTab}`}
						className="menu-panel-scroll"
					>
						{activeTab === "workspaces" && (
							<div className="tab-body">
								<div className="workspace-list is-spacious">
									{workspaceEntries.map((entry) => {
										const selected = workspaceId === entry.id;
										const visible = !hiddenWorkspaces.includes(entry.id);
										return (
											<div
												key={entry.id || "__local__"}
												className={`workspace-row${
													selected ? " is-selected" : ""
												}`}
											>
												<button
													type="button"
													className="workspace-pick"
													disabled={busy || loading}
													onClick={() => onSelectWorkspace(entry.id)}
													aria-pressed={selected}
												>
													<span className="radio-dot" aria-hidden="true" />
													<span>{entry.label}</span>
													{selected && <span className="badge">Ctrl+T</span>}
												</button>
												<label
													className="visibility-toggle"
													title="Ekranda göster / gizle"
												>
													<input
														type="checkbox"
														checked={visible}
														onChange={() => onToggleVisibleWorkspace(entry.id)}
													/>
													<span>Göster</span>
												</label>
												{"slug" in entry && (
													<button
														type="button"
														disabled={busy || loading}
														aria-label={`${entry.label} çalışma alanını sil`}
														className="icon-btn is-close"
														title="Çalışma alanını sil"
														onClick={() => onDeleteWorkspace(entry)}
													>
														<svg
															aria-hidden="true"
															width="16"
															height="16"
															viewBox="0 0 24 24"
															fill="none"
															stroke="currentColor"
															strokeWidth="1.6"
															strokeLinecap="round"
															strokeLinejoin="round"
														>
															<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" />
														</svg>
													</button>
												)}
											</div>
										);
									})}
								</div>
								{hiddenWorkspaces.length > 0 && (
									<button
										type="button"
										className="text-btn"
										onClick={onShowAllWorkspaces}
									>
										Tüm çalışma alanlarını göster
									</button>
								)}
							</div>
						)}

						{activeTab === "create" && (
							<form
								onSubmit={handleCreateWorkspace}
								className="tab-body form-narrow"
							>
								<label className="field-label">
									<span>Çalışma alanı adı</span>
									<input
										value={label}
										onChange={(event) => setLabel(event.target.value)}
										placeholder="ör. Kurumsal"
										required
										maxLength={128}
									/>
								</label>
								<label className="field-label">
									<span>Kısa ad</span>
									<input
										value={slug}
										onChange={(event) => setSlug(event.target.value)}
										placeholder="ör. kurumsal"
										required
										maxLength={64}
									/>
								</label>
								<DirectoryField
									value={newDirectory}
									onChange={setNewDirectory}
								/>
								<button
									type="submit"
									className="primary-btn full-btn"
									disabled={busy || loading}
								>
									Çalışma Alanı Ekle
								</button>
							</form>
						)}

						{activeTab === "terminal" && (
							<div className="tab-body form-narrow">
								<div className="setting-block">
									<span className="setting-label">
										Varsayılan Kabuk (Ctrl+T)
									</span>
									<fieldset
										className="shell-pills"
										aria-label="Varsayılan kabuk"
									>
										{(Object.keys(shellLabels) as Shell[]).map((option) => (
											<button
												key={option}
												type="button"
												className={`pill-btn${
													defaultShell === option ? " is-active" : ""
												}`}
												onClick={() => onSelectDefaultShell(option)}
												aria-pressed={defaultShell === option}
											>
												{shellLabels[option]}
											</button>
										))}
									</fieldset>
								</div>

								<div className="custom-open-row">
									<label className="field-label grow">
										<span>Farklı kabuk ile tek seferlik aç</span>
										<select
											value={customShell}
											onChange={(event) =>
												setCustomShell(event.target.value as Shell)
											}
										>
											{(Object.keys(shellLabels) as Shell[]).map((option) => (
												<option key={option} value={option}>
													{shellLabels[option]}
												</option>
											))}
										</select>
									</label>
									<button
										type="button"
										disabled={busy || loading}
										onClick={() => onOpenTerminal(customShell)}
									>
										Aç
									</button>
								</div>
							</div>
						)}

						{activeTab === "directory" && (
							<div className="tab-body form-narrow">
								<DirectoryField
									key={workspaceId}
									value={directory}
									onChange={onChangeDirectory}
								/>
								{workspaceId ? (
									<button
										type="button"
										className="primary-btn full-btn"
										disabled={!canSaveDirectory || busy}
										onClick={onSaveDirectory}
									>
										{activeWorkspaceLabel} için klasörü kaydet
									</button>
								) : (
									<p className="tab-hint">
										Yerel oturum için geçici klasör kullanılır; kalıcı klasör
										için bir çalışma alanı seçin.
									</p>
								)}
								{directory.trim() && profileDirectory !== directory.trim() && (
									<button
										type="button"
										onClick={() => setProfileDirectory(directory.trim())}
									>
										Başlangıç profilini düzenle
									</button>
								)}
								{profileDirectory && profileDirectory === directory.trim() && (
									<WorkspaceProfileEditor
										key={profileDirectory}
										directory={profileDirectory}
									/>
								)}
							</div>
						)}

						{activeTab === "layout" && (
							<div className="tab-body form-narrow">
								<div className="layout-btn-row">
									<button
										type="button"
										disabled={!hasVisibleTerminals}
										onClick={onTileWindows}
									>
										{settings.windowMode === "fixed"
											? "Panel Boyutlarını Eşitle"
											: "Izgaraya Diz"}
									</button>
									<button
										type="button"
										disabled={!hasVisibleTerminals}
										onClick={onCascadeWindows}
									>
										Basamakla
									</button>
								</div>
								<button type="button" onClick={onOpenSnapLayouts}>
									Hizalama Düzenlerini Aç <kbd>Ctrl+A</kbd>
								</button>
								<div className="shortcut-list">
									<div className="shortcut-row">
										<span>Yeni terminal aç</span>
										<kbd>Ctrl+T</kbd>
									</div>
									<div className="shortcut-row">
										<span>Hizalama düzenleri</span>
										<kbd>Ctrl+A</kbd>
									</div>
									<div className="shortcut-row">
										<span>Çalışma alanı çubuğu</span>
										<kbd>Ctrl+W</kbd>
									</div>
									<div className="shortcut-row">
										<span>Terminaller arası geç</span>
										<kbd>Ctrl+Tab</kbd>
									</div>
									<div className="shortcut-row">
										<span>Menüyü aç / kapat</span>
										<kbd>Ctrl+M</kbd>
									</div>
									<div className="shortcut-row">
										<span>Odaklı terminali kapat</span>
										<kbd>Ctrl+Shift+W</kbd>
									</div>
									<div className="shortcut-row">
										<span>
											{settings.windowMode === "fixed"
												? "Ayırıcıları sürükle: boyutlandır · Başlığı sürükle: yer değiştir"
												: "Başlık sürükle: taşı · Kenar/köşe: boyutlandır"}
										</span>
										<kbd>Fare</kbd>
									</div>
								</div>
							</div>
						)}

						{activeTab === "settings" && (
							<div className="tab-body settings-layout">
								<div className="terminal-preview-checker">
									<div
										className="terminal-preview-stage"
										style={{
											background: (() => {
												const base =
													settings.appOpacity <= 0
														? "transparent"
														: hexToRgba(
																settings.backgroundColor,
																settings.appOpacity,
															);
												if (settings.vignette <= 0) return base;
												const vig = `radial-gradient(circle at center, transparent 35%, ${hexToRgba(
													"#000000",
													settings.vignette * 0.88,
												)} 100%)`;
												return base === "transparent" ? vig : `${vig}, ${base}`;
											})(),
										}}
									>
										<div
											className="terminal-preview-box"
											style={{
												backgroundColor: hexToRgba(
													settings.backgroundColor,
													settings.opacity,
												),
												color: settings.foregroundColor,
												borderColor: hexToRgba(settings.accentColor, 0.55),
												fontFamily: settings.fontFamily,
												fontSize: `${settings.fontSize}px`,
												lineHeight: settings.lineHeight,
											}}
										>
											<div className="preview-line">
												<span style={{ color: settings.accentColor }}>
													{activeWorkspaceLabel}
												</span>{" "}
												<span>&gt; git status</span>
											</div>
											<div className="preview-line">
												<span>On branch main — 100% hazır</span>
												<span
													className={`preview-cursor is-${settings.cursorStyle}`}
													style={{
														backgroundColor:
															settings.cursorStyle === "bar" ||
															settings.cursorStyle === "block"
																? settings.accentColor
																: "transparent",
														borderBottomColor: settings.accentColor,
													}}
													aria-hidden="true"
												/>
											</div>
										</div>
									</div>
								</div>

								<div className="settings-grid">
									<div className="setting-card">
										<span className="setting-card-title">Hazır Temalar</span>
										<div className="theme-preset-row">
											{THEME_PRESETS.map((preset) => {
												const active =
													preset.backgroundColor.toLowerCase() ===
														settings.backgroundColor.toLowerCase() &&
													preset.accentColor.toLowerCase() ===
														settings.accentColor.toLowerCase();
												return (
													<button
														key={preset.id}
														type="button"
														className={`theme-chip${
															active ? " is-active" : ""
														}`}
														onClick={() =>
															onUpdateSettings({
																backgroundColor: preset.backgroundColor,
																foregroundColor: preset.foregroundColor,
																accentColor: preset.accentColor,
															})
														}
													>
														<span
															className="theme-swatch"
															style={{
																backgroundColor: preset.backgroundColor,
																borderColor: preset.accentColor,
															}}
															aria-hidden="true"
														/>
														<span>{preset.name}</span>
													</button>
												);
											})}
										</div>
									</div>

									<div className="setting-card">
										<span className="setting-card-title">
											Renkler & Saydamlık
										</span>
										<div className="color-pickers">
											<label className="color-field">
												<span>Arka plan</span>
												<div className="color-input-wrap">
													<input
														type="color"
														value={settings.backgroundColor}
														onChange={(event) =>
															onUpdateSettings({
																backgroundColor: event.target.value,
															})
														}
													/>
													<code>{settings.backgroundColor}</code>
												</div>
											</label>
											<label className="color-field">
												<span>Yazı rengi</span>
												<div className="color-input-wrap">
													<input
														type="color"
														value={settings.foregroundColor}
														onChange={(event) =>
															onUpdateSettings({
																foregroundColor: event.target.value,
															})
														}
													/>
													<code>{settings.foregroundColor}</code>
												</div>
											</label>
											<label className="color-field">
												<span>Vurgu / İmleç</span>
												<div className="color-input-wrap">
													<input
														type="color"
														value={settings.accentColor}
														onChange={(event) =>
															onUpdateSettings({
																accentColor: event.target.value,
															})
														}
													/>
													<code>{settings.accentColor}</code>
												</div>
											</label>
										</div>

										<label className="range-field">
											<div className="range-head">
												<span>Uygulama genel saydamlığı</span>
												<strong>
													{Math.round(settings.appOpacity * 100)}%
												</strong>
											</div>
											<input
												type="range"
												min={0}
												max={1}
												step={0.01}
												value={settings.appOpacity}
												onChange={(event) =>
													onUpdateSettings({
														appOpacity: Number.parseFloat(event.target.value),
													})
												}
											/>
										</label>

										<label className="range-field">
											<div className="range-head">
												<span>Etraf karartma (Vinyet)</span>
												<strong>{Math.round(settings.vignette * 100)}%</strong>
											</div>
											<input
												type="range"
												min={0}
												max={1}
												step={0.01}
												value={settings.vignette}
												onChange={(event) =>
													onUpdateSettings({
														vignette: Number.parseFloat(event.target.value),
													})
												}
											/>
										</label>

										<label className="range-field">
											<div className="range-head">
												<span>Terminal arka plan saydamlığı</span>
												<strong>{Math.round(settings.opacity * 100)}%</strong>
											</div>
											<input
												type="range"
												min={0}
												max={1}
												step={0.01}
												value={settings.opacity}
												onChange={(event) =>
													onUpdateSettings({
														opacity: Number.parseFloat(event.target.value),
													})
												}
											/>
										</label>

										<div className="opacity-presets">
											<button
												type="button"
												onClick={() =>
													onUpdateSettings({
														appOpacity: 0,
														vignette: 0,
														opacity: 0,
													})
												}
											>
												Tam Saydam (0%)
											</button>
											<button
												type="button"
												onClick={() =>
													onUpdateSettings({
														appOpacity: 1,
														vignette: 0,
														opacity: 1,
													})
												}
											>
												Tam Mat (100%)
											</button>
										</div>
									</div>

									<div className="setting-card">
										<span className="setting-card-title">
											Yazı Tipi & Boyut
										</span>
										<label className="field-label">
											<span>Yazı tipi</span>
											<select
												value={settings.fontFamily}
												onChange={(event) =>
													onUpdateSettings({ fontFamily: event.target.value })
												}
											>
												{FONT_OPTIONS.map((font) => (
													<option key={font.label} value={font.value}>
														{font.label}
													</option>
												))}
											</select>
										</label>

										<label className="range-field">
											<div className="range-head">
												<span>Yazı boyutu</span>
												<strong>{settings.fontSize} px</strong>
											</div>
											<input
												type="range"
												min={10}
												max={24}
												step={0.5}
												value={settings.fontSize}
												onChange={(event) =>
													onUpdateSettings({
														fontSize: Number.parseFloat(event.target.value),
													})
												}
											/>
										</label>

										<label className="range-field">
											<div className="range-head">
												<span>Satır yüksekliği</span>
												<strong>{settings.lineHeight.toFixed(2)}</strong>
											</div>
											<input
												type="range"
												min={1}
												max={1.6}
												step={0.05}
												value={settings.lineHeight}
												onChange={(event) =>
													onUpdateSettings({
														lineHeight: Number.parseFloat(event.target.value),
													})
												}
											/>
										</label>
									</div>

									<div className="setting-card">
										<span className="setting-card-title">
											Pencere Modu & İmleç
										</span>
										<fieldset
											className="shell-pills two-cols"
											aria-label="Pencere modu"
										>
											<button
												type="button"
												className={`pill-btn${
													settings.windowMode === "free" ? " is-active" : ""
												}`}
												onClick={() => onUpdateSettings({ windowMode: "free" })}
												aria-pressed={settings.windowMode === "free"}
											>
												Serbest Mod
											</button>
											<button
												type="button"
												className={`pill-btn${
													settings.windowMode === "fixed" ? " is-active" : ""
												}`}
												onClick={() =>
													onUpdateSettings({ windowMode: "fixed" })
												}
												aria-pressed={settings.windowMode === "fixed"}
											>
												Sabit Mod
											</button>
										</fieldset>
										<p className="tab-hint">
											{settings.windowMode === "free"
												? "Serbest mod: Pencereler bağımsız taşınır ve boyutlandırılır."
												: "Sabit mod: Tüm terminaller ekranda bölünmüş düzende kalır."}
										</p>
										<fieldset className="shell-pills" aria-label="İmleç stili">
											{CURSOR_STYLES.map((style) => (
												<button
													key={style.value}
													type="button"
													className={`pill-btn${
														settings.cursorStyle === style.value
															? " is-active"
															: ""
													}`}
													onClick={() =>
														onUpdateSettings({ cursorStyle: style.value })
													}
													aria-pressed={settings.cursorStyle === style.value}
												>
													{style.label}
												</button>
											))}
										</fieldset>

										<label className="checkbox-row">
											<input
												type="checkbox"
												checked={settings.cursorBlink}
												onChange={(event) =>
													onUpdateSettings({
														cursorBlink: event.target.checked,
													})
												}
											/>
											<span>İmleç yanıp sönsün</span>
										</label>

										<label className="range-field">
											<div className="range-head">
												<span>Kaydırma geçmişi</span>
												<strong>{settings.scrollback} satır</strong>
											</div>
											<input
												type="range"
												min={1000}
												max={20000}
												step={1000}
												value={settings.scrollback}
												onChange={(event) =>
													onUpdateSettings({
														scrollback: Number.parseInt(event.target.value, 10),
													})
												}
											/>
										</label>

										<button
											type="button"
											className="reset-settings-btn"
											onClick={onResetSettings}
										>
											Ayarları Varsayılana Sıfırla
										</button>
									</div>
								</div>
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
