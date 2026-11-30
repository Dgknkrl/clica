import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "../../i18n/messages";
import {
	invoke,
	type Output,
	type Shell,
	shellLabels,
} from "../../services/ipc/desktop";
import {
	hexToRgba,
	type TerminalSettings,
} from "../../services/settings/appearance";

export type Session = {
	id: string;
	workspaceId: string;
	label: string;
	shell: Shell;
};

type TerminalPanelProps = {
	session: Session;
	hidden: boolean;
	focused: boolean;
	maximized: boolean;
	focusSignal: number;
	settings: TerminalSettings;
	onFocus: (id: string) => void;
	onToggleMaximize: (id: string) => void;
	onClose: (id: string) => void;
	onExit: (id: string, code: number) => void;
	onStartMove: (id: string, clientX: number, clientY: number) => void;
	onDragSwapStart: (id: string) => void;
	onDropSwap: (targetId: string) => void;
};

function buildTerminalTheme(settings: TerminalSettings) {
	const ansi = settings.ansiColors;
	return {
		background: hexToRgba(settings.backgroundColor, 0),
		foreground: settings.foregroundColor,
		cursor: settings.accentColor,
		cursorAccent: settings.backgroundColor,
		selectionBackground: hexToRgba(settings.accentColor, 0.28),
		black: "#181d26",
		red: ansi.red,
		green: ansi.green,
		yellow: ansi.yellow,
		blue: ansi.blue,
		magenta: ansi.magenta,
		cyan: ansi.cyan,
		white: ansi.white,
		brightBlack: ansi.brightBlack,
		brightRed: ansi.red,
		brightGreen: ansi.green,
		brightYellow: ansi.yellow,
		brightBlue: ansi.blue,
		brightMagenta: ansi.magenta,
		brightCyan: ansi.cyan,
		brightWhite: settings.foregroundColor,
	};
}

export function TerminalPanel({
	session,
	hidden,
	focused,
	maximized,
	focusSignal,
	settings,
	onFocus,
	onToggleMaximize,
	onClose,
	onExit,
	onStartMove,
	onDragSwapStart,
	onDropSwap,
}: TerminalPanelProps) {
	const [error, setError] = useState("");
	const [failed, setFailed] = useState(false);
	const [dragOver, setDragOver] = useState(false);
	const isFixedMode = settings.windowMode === "fixed";

	const hostRef = useRef<HTMLDivElement>(null);
	const termRef = useRef<Terminal | null>(null);
	const fitRef = useRef<FitAddon | null>(null);
	const lastSizeRef = useRef<{ cols: number; rows: number }>({
		cols: 0,
		rows: 0,
	});
	const activeRef = useRef(true);
	const settingsRef = useRef(settings);
	settingsRef.current = settings;
	const onFocusRef = useRef(onFocus);
	onFocusRef.current = onFocus;
	const onExitRef = useRef(onExit);
	onExitRef.current = onExit;

	const id = session.id;
	const active = !failed;
	activeRef.current = active;

	useEffect(() => {
		const container = hostRef.current;
		if (!container) return;

		const initialSettings = settingsRef.current;
		const term = new Terminal({
			theme: buildTerminalTheme(initialSettings),
			fontFamily: initialSettings.fontFamily,
			fontSize: initialSettings.fontSize,
			lineHeight: initialSettings.lineHeight,
			cursorBlink: initialSettings.cursorBlink,
			cursorStyle: initialSettings.cursorStyle,
			scrollback: initialSettings.scrollback,
			allowTransparency: true,
			allowProposedApi: false,
		});
		const fitAddon = new FitAddon();
		term.loadAddon(fitAddon);
		term.open(container);

		termRef.current = term;
		fitRef.current = fitAddon;

		let stopped = false;
		let inputChain = Promise.resolve();
		const sendData = (data: string) => {
			if (!data || !activeRef.current) return;
			inputChain = inputChain
				.then(() => {
					if (!stopped && activeRef.current) {
						return invoke<void>("terminal_input", { id, input: data });
					}
				})
				.then(() => {
					if (!stopped && activeRef.current) setError("");
				})
				.catch((failure) => {
					if (!stopped && activeRef.current) setError(errorMessage(failure));
				});
		};

		term.attachCustomKeyEventHandler((event) => {
			if (event.type !== "keydown") return true;
			const key = event.key.toLowerCase();
			if (event.ctrlKey && !event.altKey && !event.metaKey) {
				if (key === "t" && !event.shiftKey) return false;
				if (key === "m" && !event.shiftKey) return false;
				if (key === "w" && !event.shiftKey) return false;
				if (key === "a" && event.shiftKey) return false;
				if (key === "p" && event.shiftKey) return false;
				if (key === "w" && event.shiftKey) return false;
				if (event.key === "Tab") return false;
				if (key === "c" && (event.shiftKey || term.hasSelection())) {
					const selection = term.getSelection();
					if (selection) {
						void navigator.clipboard?.writeText(selection);
						term.clearSelection();
					}
					return false;
				}
			}
			return true;
		});

		const dataDisposable = term.onData(sendData);

		const syncPtySize = () => {
			if (!container.isConnected || container.clientWidth < 40) return;
			try {
				fitAddon.fit();
			} catch {
				return;
			}
			const { cols, rows } = term;
			if (
				cols > 0 &&
				rows > 0 &&
				(cols !== lastSizeRef.current.cols || rows !== lastSizeRef.current.rows)
			) {
				lastSizeRef.current = { cols, rows };
				if (activeRef.current) {
					void invoke("terminal_resize", { id, cols, rows }).catch(() => {
						// Session may have already exited.
					});
				}
			}
		};

		let resizeTimer: number | undefined;
		const scheduleFit = () => {
			window.clearTimeout(resizeTimer);
			resizeTimer = window.setTimeout(syncPtySize, 30);
		};

		const observer = new ResizeObserver(scheduleFit);
		observer.observe(container);
		const initialFit = window.requestAnimationFrame(() => {
			syncPtySize();
			term.focus();
		});

		const onPointerDown = () => {
			onFocusRef.current(id);
			term.focus();
		};
		container.addEventListener("pointerdown", onPointerDown);

		let pollTimer: number | undefined;
		async function poll() {
			try {
				const chunk = await invoke<Output>("terminal_read", { id });
				if (stopped) return;
				if (chunk.bytes.length > 0) {
					term.write(Uint8Array.from(chunk.bytes));
				}
				if (chunk.exitCode !== null) {
					activeRef.current = false;
					onExitRef.current(id, chunk.exitCode);
					return;
				}
				pollTimer = window.setTimeout(poll, chunk.bytes.length ? 10 : 60);
			} catch (failure) {
				if (!stopped) {
					setError(errorMessage(failure));
					setFailed(true);
				}
			}
		}
		pollTimer = window.setTimeout(poll, 0);

		return () => {
			stopped = true;
			window.clearTimeout(pollTimer);
			window.clearTimeout(resizeTimer);
			window.cancelAnimationFrame(initialFit);
			observer.disconnect();
			container.removeEventListener("pointerdown", onPointerDown);
			dataDisposable.dispose();
			term.dispose();
			termRef.current = null;
			fitRef.current = null;
		};
	}, [id]);

	useEffect(() => {
		if (hidden) return;
		const timer = window.requestAnimationFrame(() => {
			const container = hostRef.current;
			const fitAddon = fitRef.current;
			const term = termRef.current;
			if (!container || !fitAddon || !term || container.clientWidth < 40)
				return;
			try {
				fitAddon.fit();
				const { cols, rows } = term;
				if (
					cols > 0 &&
					rows > 0 &&
					(cols !== lastSizeRef.current.cols ||
						rows !== lastSizeRef.current.rows)
				) {
					lastSizeRef.current = { cols, rows };
					if (activeRef.current) {
						void invoke("terminal_resize", { id, cols, rows }).catch(() => {});
					}
				}
			} catch {
				// Ignore transient zero-size layout state.
			}
		});
		return () => window.cancelAnimationFrame(timer);
	}, [hidden, id]);

	useEffect(() => {
		const term = termRef.current;
		const fitAddon = fitRef.current;
		const container = hostRef.current;
		if (!term) return;
		term.options.theme = buildTerminalTheme(settings);
		term.options.fontFamily = settings.fontFamily;
		term.options.fontSize = settings.fontSize;
		term.options.lineHeight = settings.lineHeight;
		term.options.cursorBlink = settings.cursorBlink;
		term.options.cursorStyle = settings.cursorStyle;
		term.options.scrollback = settings.scrollback;
		if (term.rows > 0) {
			term.refresh(0, term.rows - 1);
		}

		if (fitAddon && container && !hidden && container.clientWidth >= 40) {
			try {
				fitAddon.fit();
				const { cols, rows } = term;
				if (
					cols > 0 &&
					rows > 0 &&
					(cols !== lastSizeRef.current.cols ||
						rows !== lastSizeRef.current.rows)
				) {
					lastSizeRef.current = { cols, rows };
					if (activeRef.current) {
						void invoke("terminal_resize", { id, cols, rows }).catch(() => {});
					}
				}
			} catch {
				// Ignore transient fit failure.
			}
		}
	}, [settings, hidden, id]);

	useEffect(() => {
		if (!hidden && focused) {
			void focusSignal;
			termRef.current?.focus();
		}
	}, [hidden, focused, focusSignal]);

	async function close() {
		if (!window.confirm("Oturum ve başlattığı işlemler sonlandırılsın mı?")) {
			return;
		}
		try {
			await invoke("terminal_close", { id });
			onClose(id);
		} catch (failure) {
			setError(errorMessage(failure));
		}
	}

	return (
		<article
			className={`terminal-pane${focused ? " is-focused" : ""}${
				isFixedMode && dragOver ? " is-drag-over" : ""
			}`}
			hidden={hidden}
			style={{
				backgroundColor: hexToRgba(settings.backgroundColor, settings.opacity),
				borderColor: focused
					? hexToRgba(settings.accentColor, 0.72)
					: hexToRgba(settings.accentColor, 0.24),
			}}
			onDragOver={
				isFixedMode
					? (event) => {
							event.preventDefault();
							event.dataTransfer.dropEffect = "move";
							if (!dragOver) setDragOver(true);
						}
					: undefined
			}
			onDragLeave={isFixedMode ? () => setDragOver(false) : undefined}
			onDrop={
				isFixedMode
					? (event) => {
							event.preventDefault();
							setDragOver(false);
							onDropSwap(id);
						}
					: undefined
			}
		>
			<div
				className={`terminal-bar${isFixedMode ? " is-fixed-bar" : ""}`}
				role="toolbar"
				aria-label={`${session.label} ${shellLabels[session.shell]} çubuğu`}
				style={{
					backgroundColor: hexToRgba("#10151d", settings.opacity),
				}}
				draggable={isFixedMode && !maximized}
				onDragStart={
					isFixedMode
						? (event) => {
								event.dataTransfer.effectAllowed = "move";
								event.dataTransfer.setData("text/plain", id);
								onDragSwapStart(id);
							}
						: undefined
				}
				onPointerDown={(event) => {
					if (event.button !== 0) return;
					onFocus(id);
					termRef.current?.focus();
					if (!isFixedMode && !maximized) {
						onStartMove(id, event.clientX, event.clientY);
					}
				}}
				onDoubleClick={() => onToggleMaximize(id)}
				title={
					isFixedMode
						? "Yer değiştirmek için sürükleyin, büyütmek için çift tıklayın"
						: "Taşımak için sürükleyin, büyütmek için çift tıklayın"
				}
			>
				<span
					className={`status-dot ${active ? "is-live" : "is-failed"}`}
					aria-hidden="true"
				/>
				<span className="terminal-title">
					<span className="terminal-workspace">{session.label}</span>
					<span className="terminal-sep">·</span>
					<span>{shellLabels[session.shell]}</span>
				</span>
				<span className="terminal-status">
					{failed ? "Bağlantı kesildi" : ""}
				</span>
				<div className="terminal-actions">
					<button
						type="button"
						className="icon-btn"
						onPointerDown={(event) => event.stopPropagation()}
						onClick={(event) => {
							event.stopPropagation();
							onToggleMaximize(id);
						}}
						aria-label={maximized ? "Paneli küçült" : "Paneli büyüt"}
						title={maximized ? "Küçült" : "Tam ekran"}
					>
						{maximized ? "❐" : "□"}
					</button>
					<button
						type="button"
						className="icon-btn is-close"
						onPointerDown={(event) => event.stopPropagation()}
						onClick={(event) => {
							event.stopPropagation();
							void close();
						}}
						aria-label="Terminali kapat"
						title="Kapat (Ctrl+Shift+W)"
					>
						×
					</button>
				</div>
			</div>
			<div className="terminal-viewport" ref={hostRef} />
			{error && (
				<p className="terminal-error" role="alert">
					{error}
				</p>
			)}
		</article>
	);
}
