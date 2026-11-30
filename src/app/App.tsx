import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	gridZones,
	SnapLayoutBar,
	type SnapPreset,
	type SnapZone,
} from "../features/layout/SnapLayoutBar";
import { MenuPopup, type MenuTab } from "../features/menu/MenuPopup";
import {
	type Session,
	TerminalPanel,
} from "../features/terminals/TerminalPanel";
import { errorMessage, messages } from "../i18n/messages";
import {
	invoke,
	type Shell,
	shellLabels,
	type Workspace,
	type WorkspaceLaunch,
} from "../services/ipc/desktop";
import {
	DEFAULT_SETTINGS,
	hexToRgba,
	loadTerminalSettings,
	saveTerminalSettings,
	type TerminalSettings,
} from "../services/settings/appearance";

const defaultShellKey = "termhub.defaultShell";
const defaultWorkspaceKey = "termhub.defaultWorkspace";
const MIN_WIN_WIDTH = 260;
const MIN_WIN_HEIGHT = 160;
const WINDOW_GAP = 8;

function readDefaultShell(): Shell {
	try {
		const stored = window.localStorage.getItem(defaultShellKey);
		if (stored === "cmd" || stored === "git_bash" || stored === "power_shell") {
			return stored;
		}
	} catch {
		// Shell selection still works when preferences are unavailable.
	}
	return "power_shell";
}

function readStoredWorkspace(): string | null {
	try {
		return window.localStorage.getItem(defaultWorkspaceKey);
	} catch {
		return null;
	}
}

type PaneRect = {
	leftPct: number;
	topPct: number;
	widthPct: number;
	heightPct: number;
};

type VerticalSplitter = {
	key: string;
	leftId: string;
	rightId: string;
	leftPct: number;
	topPct: number;
	heightPct: number;
	pairPctWidth: number;
};

type HorizontalSplitter = {
	key: string;
	topRow: number;
	bottomRow: number;
	topPct: number;
	pairPctHeight: number;
};

type WindowRect = {
	x: number;
	y: number;
	width: number;
	height: number;
	z: number;
};

type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const RESIZE_EDGES: { edge: ResizeEdge; label: string }[] = [
	{ edge: "n", label: "Üst kenardan boyutlandır" },
	{ edge: "s", label: "Alt kenardan boyutlandır" },
	{ edge: "e", label: "Sağ kenardan boyutlandır" },
	{ edge: "w", label: "Sol kenardan boyutlandır" },
	{ edge: "ne", label: "Sağ üst köşeden boyutlandır" },
	{ edge: "nw", label: "Sol üst köşeden boyutlandır" },
	{ edge: "se", label: "Sağ alt köşeden boyutlandır" },
	{ edge: "sw", label: "Sol alt köşeden boyutlandır" },
];

function computeRows(ids: string[]): string[][] {
	const count = ids.length;
	if (count === 0) return [];
	const maxCols = count <= 1 ? 1 : count <= 4 ? 2 : 3;
	const rowCount = Math.ceil(count / maxCols);
	const base = Math.floor(count / rowCount);
	const extra = count % rowCount;
	const rows: string[][] = [];
	let cursor = 0;
	for (let r = 0; r < rowCount; r++) {
		const size = base + (r < extra ? 1 : 0);
		rows.push(ids.slice(cursor, cursor + size));
		cursor += size;
	}
	return rows;
}

function clampRect(
	rect: WindowRect,
	stageW: number,
	stageH: number,
): WindowRect {
	const width = Math.max(MIN_WIN_WIDTH, rect.width);
	const height = Math.max(MIN_WIN_HEIGHT, rect.height);
	const minVisibleX = Math.min(120, width);
	const x = Math.min(
		Math.max(-(width - minVisibleX), rect.x),
		Math.max(0, stageW - minVisibleX),
	);
	const y = Math.min(Math.max(0, rect.y), Math.max(0, stageH - 36));
	return { ...rect, x, y, width, height };
}

function buildInitialWindowRect(
	existingCount: number,
	stageW: number,
	stageH: number,
	z: number,
): WindowRect {
	if (existingCount === 0) {
		return {
			x: WINDOW_GAP,
			y: WINDOW_GAP,
			width: Math.max(MIN_WIN_WIDTH, stageW - WINDOW_GAP * 2),
			height: Math.max(MIN_WIN_HEIGHT, stageH - WINDOW_GAP * 2),
			z,
		};
	}
	const width = Math.max(
		MIN_WIN_WIDTH,
		Math.min(820, Math.round(stageW * 0.54)),
	);
	const height = Math.max(
		MIN_WIN_HEIGHT,
		Math.min(580, Math.round(stageH * 0.66)),
	);
	const step = (existingCount % 7) * 30;
	const x = Math.max(
		WINDOW_GAP,
		Math.min(stageW - width - WINDOW_GAP, 28 + step),
	);
	const y = Math.max(
		WINDOW_GAP,
		Math.min(stageH - height - WINDOW_GAP, 28 + step),
	);
	return { x, y, width, height, z };
}

export function App() {
	const [defaultShell, setDefaultShell] = useState<Shell>(readDefaultShell);
	const [settings, setSettings] =
		useState<TerminalSettings>(loadTerminalSettings);
	const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
	const [sessions, setSessions] = useState<Session[]>([]);
	const [sessionOrder, setSessionOrder] = useState<string[]>([]);
	const [windowRects, setWindowRects] = useState<Record<string, WindowRect>>(
		{},
	);
	const [widthWeights, setWidthWeights] = useState<Record<string, number>>({});
	const [rowWeights, setRowWeights] = useState<Record<number, number>>({});
	const [terminalPreset, setTerminalPreset] = useState<SnapPreset | null>(null);
	const [workspaceSplit, setWorkspaceSplit] = useState<
		"columns" | "rows" | null
	>(null);
	const [workspaceId, setWorkspaceId] = useState(
		() => readStoredWorkspace() ?? "",
	);
	const [hiddenWorkspaces, setHiddenWorkspaces] = useState<string[]>([]);
	const [directoryDrafts, setDirectoryDrafts] = useState<
		Record<string, string>
	>({});
	const [workspaceBarOpen, setWorkspaceBarOpen] = useState(false);
	const [snapOpen, setSnapOpen] = useState(false);
	const [menuTab, setMenuTab] = useState<MenuTab>("workspaces");
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [menuOpen, setMenuOpen] = useState(false);
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const [focusSignal, setFocusSignal] = useState(0);
	const [maximizedId, setMaximizedId] = useState<string | null>(null);

	const stageRef = useRef<HTMLDivElement>(null);
	const zCounterRef = useRef(1);
	const draggedSessionRef = useRef<string | null>(null);

	const getStageSize = useCallback(() => {
		const stage = stageRef.current;
		return {
			width: stage?.clientWidth || window.innerWidth || 1280,
			height: stage?.clientHeight || window.innerHeight || 760,
		};
	}, []);

	useEffect(() => {
		let cancelled = false;
		invoke<Workspace[]>("workspace_list")
			.then((rows) => {
				if (cancelled) return;
				setWorkspaces(rows);
				setWorkspaceId((current) => {
					if (current === "" && readStoredWorkspace() === "") return current;
					if (rows.some((row) => row.id === current)) {
						return current;
					}
					return rows[0]?.id ?? "";
				});
			})
			.catch((failure) => {
				if (!cancelled) setError(errorMessage(failure));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => {
		const stage = stageRef.current;
		if (!stage) return;
		const observer = new ResizeObserver(() => {
			const stageW = stage.clientWidth;
			const stageH = stage.clientHeight;
			if (stageW <= 0 || stageH <= 0) return;
			setWindowRects((previous) => {
				let changed = false;
				const next: Record<string, WindowRect> = {};
				for (const [id, rect] of Object.entries(previous)) {
					const clamped = clampRect(rect, stageW, stageH);
					if (
						clamped.x !== rect.x ||
						clamped.y !== rect.y ||
						clamped.width !== rect.width ||
						clamped.height !== rect.height
					) {
						changed = true;
					}
					next[id] = clamped;
				}
				return changed ? next : previous;
			});
		});
		observer.observe(stage);
		return () => observer.disconnect();
	}, []);

	const selectWorkspace = useCallback((id: string) => {
		setWorkspaceId(id);
		try {
			window.localStorage.setItem(defaultWorkspaceKey, id);
		} catch {
			// Ignore storage errors.
		}
	}, []);

	useEffect(() => {
		if (loading || !window.__TAURI__) return;
		let stopped = false;
		let timer: number;

		async function receiveLaunch() {
			try {
				const launch = await invoke<WorkspaceLaunch | null>(
					"workspace_launch_next",
				);
				if (stopped || !launch) return;
				const { workspace, panels } = launch;
				setWorkspaces((previous) =>
					previous.some((row) => row.id === workspace.id)
						? previous.map((row) => (row.id === workspace.id ? workspace : row))
						: [...previous, workspace],
				);
				selectWorkspace(workspace.id);
				setHiddenWorkspaces((previous) =>
					previous.filter((id) => id !== workspace.id),
				);
				setMaximizedId(null);
				setMenuOpen(false);
				setError("");
				if (!panels.length) return;
				const { width, height } = getStageSize();
				const rows = computeRows(panels.map((panel) => panel.id));
				const rects: Record<string, WindowRect> = {};
				rows.forEach((row, y) => {
					row.forEach((id, x) => {
						rects[id] = {
							x: (width * x) / row.length,
							y: (height * y) / rows.length,
							width: width / row.length,
							height: height / rows.length,
							z: ++zCounterRef.current,
						};
					});
				});
				setWindowRects((previous) => {
					const existingCount = Object.keys(previous).length;
					if (existingCount === 0) return rects;
					const next = { ...previous };
					Object.entries(rects).forEach(([id, rect], index) => {
						next[id] = buildInitialWindowRect(
							existingCount + index,
							width,
							height,
							rect.z,
						);
					});
					return next;
				});
				setSessions((previous) => [
					...previous,
					...panels.map((panel) => ({
						...panel,
						workspaceId: workspace.id,
					})),
				]);
				setSessionOrder((previous) => [
					...previous,
					...panels.map((panel) => panel.id),
				]);
				setFocusedId(panels[0]?.id ?? null);
				setFocusSignal((count) => count + 1);
			} catch (failure) {
				if (!stopped) {
					const message = errorMessage(failure);
					setError(
						typeof failure === "string" && !Object.hasOwn(messages.tr, failure)
							? failure
							: message,
					);
				}
			} finally {
				if (!stopped) timer = window.setTimeout(receiveLaunch, 350);
			}
		}

		timer = window.setTimeout(receiveLaunch, 0);
		return () => {
			stopped = true;
			window.clearTimeout(timer);
		};
	}, [getStageSize, loading, selectWorkspace]);

	const updateSettings = useCallback((patch: Partial<TerminalSettings>) => {
		setSettings((previous) => {
			const next = { ...previous, ...patch };
			saveTerminalSettings(next);
			return next;
		});
	}, []);

	const resetSettings = useCallback(() => {
		setSettings(DEFAULT_SETTINGS);
		saveTerminalSettings(DEFAULT_SETTINGS);
	}, []);

	const selectDefaultShell = useCallback((nextShell: Shell) => {
		setError("");
		setDefaultShell(nextShell);
		try {
			window.localStorage.setItem(defaultShellKey, nextShell);
		} catch {
			setError(errorMessage("shell_preference_failed"));
		}
	}, []);

	const activeWorkspace = workspaces.find((row) => row.id === workspaceId);
	const directory =
		directoryDrafts[workspaceId] ?? activeWorkspace?.directory ?? "";
	const savedDirectory = activeWorkspace?.directory;

	useEffect(() => {
		if (!savedDirectory) return;
		let active = true;
		void invoke("workspace_profile_open", { directory: savedDirectory }).catch(
			(failure) => {
				if (active) setError(errorMessage(failure, true));
			},
		);
		return () => {
			active = false;
		};
	}, [savedDirectory]);

	async function saveDirectory() {
		if (!workspaceId) return;
		setBusy(true);
		setError("");
		try {
			await invoke("workspace_set_directory", { id: workspaceId, directory });
			setWorkspaces((previous) =>
				previous.map((row) =>
					row.id === workspaceId
						? { ...row, directory: directory.trim() }
						: row,
				),
			);
		} catch (failure) {
			setError(errorMessage(failure));
		} finally {
			setBusy(false);
		}
	}

	function showWorkspace(id: string) {
		selectWorkspace(id);
		setHiddenWorkspaces((previous) => previous.filter((item) => item !== id));
		setMaximizedId(null);
	}

	const bringToFront = useCallback((id: string) => {
		setFocusedId(id);
		setWindowRects((previous) => {
			const current = previous[id];
			if (!current) return previous;
			const nextZ = ++zCounterRef.current;
			if (current.z === nextZ) return previous;
			return {
				...previous,
				[id]: { ...current, z: nextZ },
			};
		});
	}, []);

	const visibleSessionIds = useMemo(() => {
		const hiddenSet = new Set(hiddenWorkspaces);
		const visibleSet = new Set(
			sessions
				.filter((session) => !hiddenSet.has(session.workspaceId))
				.map((session) => session.id),
		);
		const ordered = sessionOrder.filter((id) => visibleSet.has(id));
		for (const session of sessions) {
			if (visibleSet.has(session.id) && !ordered.includes(session.id)) {
				ordered.push(session.id);
			}
		}
		return ordered;
	}, [sessions, sessionOrder, hiddenWorkspaces]);

	const openTerminal = useCallback(
		async (shellOverride?: Shell) => {
			if (busy || loading) return;
			setMenuOpen(false);
			setWorkspaceBarOpen(false);
			setSnapOpen(false);
			setFocusSignal((count) => count + 1);
			const targetShell = shellOverride ?? defaultShell;
			const workspace = workspaces.find((row) => row.id === workspaceId);
			setBusy(true);
			setError("");
			try {
				const id = await invoke<string>("terminal_start", {
					directory,
					shell: targetShell,
					cols: 100,
					rows: 30,
				});
				const projectDirectory = directory.trim();
				if (projectDirectory && projectDirectory !== workspace?.directory) {
					void invoke("workspace_profile_open", {
						directory: projectDirectory,
					}).catch((failure) => {
						setError(errorMessage(failure, true));
					});
				}
				const { width: stageW, height: stageH } = getStageSize();
				const visibleCountInTarget = sessions.filter(
					(session) =>
						!hiddenWorkspaces.includes(session.workspaceId) ||
						session.workspaceId === workspaceId,
				).length;
				const nextRect = buildInitialWindowRect(
					visibleCountInTarget,
					stageW,
					stageH,
					++zCounterRef.current,
				);
				setWindowRects((previous) => ({ ...previous, [id]: nextRect }));
				setSessions((previous) => [
					...previous,
					{
						id,
						workspaceId,
						shell: targetShell,
						label: workspace?.label ?? "Yerel",
					},
				]);
				setSessionOrder((previous) => [...previous, id]);
				setMenuOpen(false);
				setFocusedId(id);
				setFocusSignal((count) => count + 1);
				setMaximizedId(null);
				setHiddenWorkspaces((previous) =>
					previous.filter((item) => item !== workspaceId),
				);
			} catch (failure) {
				setError(errorMessage(failure));
			} finally {
				setBusy(false);
			}
		},
		[
			busy,
			loading,
			defaultShell,
			workspaces,
			workspaceId,
			directory,
			getStageSize,
			sessions,

			hiddenWorkspaces,
		],
	);

	const createWorkspace = useCallback(
		async (slug: string, label: string, newDir: string): Promise<boolean> => {
			setBusy(true);
			setError("");
			try {
				const workspace = await invoke<Workspace>("workspace_create", {
					slug,
					label,
					directory: newDir,
				});
				setWorkspaces((previous) =>
					[...previous, workspace].sort((a, b) => a.slug.localeCompare(b.slug)),
				);
				selectWorkspace(workspace.id);
				setHiddenWorkspaces((previous) =>
					previous.filter((id) => id !== workspace.id),
				);
				setMaximizedId(null);
				return true;
			} catch (failure) {
				setError(errorMessage(failure));
				return false;
			} finally {
				setBusy(false);
			}
		},
		[selectWorkspace],
	);

	async function deleteWorkspace(workspace: Workspace) {
		if (busy || loading) return;
		const hasSessions = sessions.some(
			(session) => session.workspaceId === workspace.id,
		);
		const detail = hasSessions
			? " Açık terminaller Yerel alana taşınacak."
			: "";
		if (
			!window.confirm(
				`“${workspace.label}” çalışma alanı silinsin mi?${detail}`,
			)
		)
			return;

		setBusy(true);
		setError("");
		try {
			await invoke("workspace_delete", { id: workspace.id });
			setWorkspaces((previous) =>
				previous.filter((row) => row.id !== workspace.id),
			);
			setSessions((previous) =>
				previous.map((session) =>
					session.workspaceId === workspace.id
						? { ...session, workspaceId: "" }
						: session,
				),
			);
			setDirectoryDrafts((previous) => {
				const next = { ...previous };
				delete next[workspace.id];
				return next;
			});
			setHiddenWorkspaces((previous) =>
				previous.filter(
					(id) => id !== workspace.id && (!hasSessions || id !== ""),
				),
			);
			if (workspaceId === workspace.id) selectWorkspace("");
		} catch (failure) {
			setError(errorMessage(failure));
		} finally {
			setBusy(false);
		}
	}

	const closeSessionById = useCallback(
		(id: string) => {
			setSessions((previous) => previous.filter((row) => row.id !== id));
			setFocusedId((current) =>
				current === id
					? (visibleSessionIds.filter((visibleId) => visibleId !== id).at(-1) ??
						null)
					: current,
			);
			setSessionOrder((previous) => previous.filter((item) => item !== id));
			setWindowRects((previous) => {
				if (!(id in previous)) return previous;
				const next = { ...previous };
				delete next[id];
				return next;
			});
			setWidthWeights((previous) => {
				if (!(id in previous)) return previous;
				const next = { ...previous };
				delete next[id];
				return next;
			});
			setMaximizedId((current) => (current === id ? null : current));
		},
		[visibleSessionIds],
	);

	const closeFocusedSession = useCallback(async () => {
		const targetId =
			focusedId && visibleSessionIds.includes(focusedId)
				? focusedId
				: visibleSessionIds.at(-1);
		if (!targetId) return;
		if (!window.confirm("Odaklı terminal oturumu kapatılsın mı?")) return;
		try {
			await invoke("terminal_close", { id: targetId });
			closeSessionById(targetId);
		} catch (failure) {
			setError(errorMessage(failure));
		}
	}, [focusedId, visibleSessionIds, closeSessionById]);

	const cycleTerminal = useCallback(
		(reverse: boolean) => {
			if (visibleSessionIds.length === 0) return;
			const currentIndex = focusedId
				? visibleSessionIds.indexOf(focusedId)
				: -1;
			const nextIndex =
				currentIndex === -1
					? reverse
						? visibleSessionIds.length - 1
						: 0
					: reverse
						? (currentIndex - 1 + visibleSessionIds.length) %
							visibleSessionIds.length
						: (currentIndex + 1) % visibleSessionIds.length;
			const nextId = visibleSessionIds[nextIndex];
			if (!nextId) return;
			setWorkspaceBarOpen(false);
			bringToFront(nextId);
			setFocusSignal((count) => count + 1);
			setMaximizedId((current) => (current ? nextId : null));
		},
		[visibleSessionIds, focusedId, bringToFront],
	);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			const key = event.key.toLowerCase();
			if (event.key === "Escape") {
				if (menuOpen) {
					event.preventDefault();
					event.stopPropagation();
					setMenuOpen(false);
					setFocusSignal((count) => count + 1);
					return;
				}
				if (workspaceBarOpen) {
					event.preventDefault();
					event.stopPropagation();
					setWorkspaceBarOpen(false);
					setFocusSignal((count) => count + 1);
					return;
				}
				if (snapOpen) {
					event.preventDefault();
					event.stopPropagation();
					setSnapOpen(false);
					setFocusSignal((count) => count + 1);
					return;
				}
			}

			if (event.ctrlKey && !event.altKey && !event.metaKey) {
				if (event.key === "Tab") {
					event.preventDefault();
					event.stopPropagation();
					if (visibleSessionIds.length > 0) {
						setMenuOpen(false);
						setSnapOpen(false);
						cycleTerminal(event.shiftKey);
					}
					return;
				}
				if (key === "t" && !event.shiftKey) {
					event.preventDefault();
					event.stopPropagation();
					void openTerminal();
					return;
				}
				if (
					key === "a" &&
					(event.shiftKey ||
						!(event.target instanceof HTMLElement) ||
						event.target.matches(".xterm-helper-textarea") ||
						(!event.target.matches("input, textarea, select") &&
							!event.target.isContentEditable))
				) {
					event.preventDefault();
					event.stopPropagation();
					setMenuOpen(false);
					setWorkspaceBarOpen(false);
					setSnapOpen((prev) => {
						if (prev) setFocusSignal((count) => count + 1);
						return !prev;
					});
					return;
				}
				if (key === "w" && !event.shiftKey) {
					event.preventDefault();
					event.stopPropagation();
					setMenuOpen(false);
					setSnapOpen(false);
					setWorkspaceBarOpen((prev) => {
						if (prev) setFocusSignal((count) => count + 1);
						return !prev;
					});
					return;
				}
				if (
					(key === "m" && !event.shiftKey) ||
					(key === "p" && event.shiftKey)
				) {
					event.preventDefault();
					event.stopPropagation();
					setWorkspaceBarOpen(false);
					setSnapOpen(false);
					setMenuOpen((prev) => {
						if (prev) setFocusSignal((count) => count + 1);
						return !prev;
					});
					return;
				}
				if (key === "w" && event.shiftKey) {
					event.preventDefault();
					event.stopPropagation();
					void closeFocusedSession();
				}
			}
		};

		window.addEventListener("keydown", onKeyDown, { capture: true });
		return () => {
			window.removeEventListener("keydown", onKeyDown, { capture: true });
		};
	}, [
		menuOpen,
		workspaceBarOpen,
		snapOpen,
		openTerminal,
		closeFocusedSession,
		cycleTerminal,
		visibleSessionIds.length,
	]);

	function startMoveWindow(
		id: string,
		startClientX: number,
		startClientY: number,
	) {
		const initial = windowRects[id];
		if (!initial) return;
		const { width: stageW, height: stageH } = getStageSize();
		const nextZ = ++zCounterRef.current;

		setFocusedId(id);
		setWindowRects((prev) => {
			const cur = prev[id];
			return cur ? { ...prev, [id]: { ...cur, z: nextZ } } : prev;
		});
		document.body.classList.add("is-moving-window");

		const onMove = (moveEvent: PointerEvent) => {
			const dx = moveEvent.clientX - startClientX;
			const dy = moveEvent.clientY - startClientY;
			const moved = clampRect(
				{
					...initial,
					x: initial.x + dx,
					y: initial.y + dy,
					z: nextZ,
				},
				stageW,
				stageH,
			);
			setWindowRects((prev) => ({ ...prev, [id]: moved }));
		};

		const onUp = () => {
			document.body.classList.remove("is-moving-window");
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};

		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	}

	function startResizeWindow(
		id: string,
		edge: ResizeEdge,
		startClientX: number,
		startClientY: number,
	) {
		const initial = windowRects[id];
		if (!initial) return;
		const { width: stageW, height: stageH } = getStageSize();
		const nextZ = ++zCounterRef.current;

		setFocusedId(id);
		setWindowRects((prev) => {
			const cur = prev[id];
			return cur ? { ...prev, [id]: { ...cur, z: nextZ } } : prev;
		});
		document.body.classList.add(`is-resizing-${edge}`);

		const onMove = (moveEvent: PointerEvent) => {
			const dx = moveEvent.clientX - startClientX;
			const dy = moveEvent.clientY - startClientY;

			let { x, y, width, height } = initial;
			if (edge.includes("e")) {
				width = Math.max(MIN_WIN_WIDTH, initial.width + dx);
			}
			if (edge.includes("s")) {
				height = Math.max(MIN_WIN_HEIGHT, initial.height + dy);
			}
			if (edge.includes("w")) {
				const nextWidth = Math.max(MIN_WIN_WIDTH, initial.width - dx);
				x = initial.x + (initial.width - nextWidth);
				width = nextWidth;
			}
			if (edge.includes("n")) {
				const maxGrow = initial.y;
				const clampedDy = Math.max(-maxGrow, dy);
				const nextHeight = Math.max(MIN_WIN_HEIGHT, initial.height - clampedDy);
				y = Math.max(0, initial.y + (initial.height - nextHeight));
				height = nextHeight;
			}

			setWindowRects((prev) => ({
				...prev,
				[id]: clampRect({ x, y, width, height, z: nextZ }, stageW, stageH),
			}));
		};

		const onUp = () => {
			document.body.classList.remove(`is-resizing-${edge}`);
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};

		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	}

	function tileVisibleWindows() {
		if (visibleSessionIds.length === 0) return;
		const { width: stageW, height: stageH } = getStageSize();
		const rows = computeRows(visibleSessionIds);
		const rowCount = rows.length;
		const rowHeight = Math.max(
			MIN_WIN_HEIGHT,
			Math.floor((stageH - WINDOW_GAP * (rowCount + 1)) / rowCount),
		);

		setMaximizedId(null);
		setWindowRects((previous) => {
			const next = { ...previous };
			for (let r = 0; r < rowCount; r++) {
				const row = rows[r] ?? [];
				const colCount = row.length || 1;
				const colWidth = Math.max(
					MIN_WIN_WIDTH,
					Math.floor((stageW - WINDOW_GAP * (colCount + 1)) / colCount),
				);
				for (let c = 0; c < row.length; c++) {
					const id = row[c];
					if (!id) continue;
					next[id] = {
						x: WINDOW_GAP + c * (colWidth + WINDOW_GAP),
						y: WINDOW_GAP + r * (rowHeight + WINDOW_GAP),
						width: colWidth,
						height: rowHeight,
						z: ++zCounterRef.current,
					};
				}
			}
			return next;
		});
	}

	function cascadeVisibleWindows() {
		if (visibleSessionIds.length === 0) return;
		const { width: stageW, height: stageH } = getStageSize();
		const width = Math.max(
			MIN_WIN_WIDTH,
			Math.min(820, Math.round(stageW * 0.56)),
		);
		const height = Math.max(
			MIN_WIN_HEIGHT,
			Math.min(580, Math.round(stageH * 0.68)),
		);
		setMaximizedId(null);
		setWindowRects((previous) => {
			const next = { ...previous };
			for (let i = 0; i < visibleSessionIds.length; i++) {
				const id = visibleSessionIds[i];
				if (!id) continue;
				const step = (i % 7) * 30;
				next[id] = {
					x: Math.max(
						WINDOW_GAP,
						Math.min(stageW - width - WINDOW_GAP, 24 + step),
					),
					y: Math.max(
						WINDOW_GAP,
						Math.min(stageH - height - WINDOW_GAP, 24 + step),
					),
					width,
					height,
					z: ++zCounterRef.current,
				};
			}
			return next;
		});
	}

	function toggleVisibleWorkspace(id: string) {
		setMaximizedId(null);
		setFocusedId(null);
		setHiddenWorkspaces((previous) =>
			previous.includes(id)
				? previous.filter((item) => item !== id)
				: [...previous, id],
		);
	}

	function showAllWorkspaces() {
		setHiddenWorkspaces([]);
		setMaximizedId(null);
		setFocusedId(null);
	}

	const activeWorkspaceLabel =
		workspaces.find((row) => row.id === workspaceId)?.label ?? "Yerel";

	const workspaceGroups = useMemo(() => {
		const workspaceBySession = new Map(
			sessions.map((session) => [session.id, session.workspaceId]),
		);
		const groups = new Map<string, string[]>();
		for (const id of visibleSessionIds) {
			const workspace = workspaceBySession.get(id) ?? "";
			const group = groups.get(workspace);
			if (group) group.push(id);
			else groups.set(workspace, [id]);
		}
		return [...groups.values()];
	}, [sessions, visibleSessionIds]);

	const isFixedMode = settings.windowMode === "fixed";
	const activeMaximizedId =
		maximizedId && visibleSessionIds.includes(maximizedId) ? maximizedId : null;
	const visibleSet = new Set(visibleSessionIds);

	const { fixedRects, verticalSplitters, horizontalSplitters } = useMemo(() => {
		const nextRects: Record<string, PaneRect> = {};
		const nextV: VerticalSplitter[] = [];
		const nextH: HorizontalSplitter[] = [];

		if (!isFixedMode) {
			return {
				fixedRects: nextRects,
				verticalSplitters: nextV,
				horizontalSplitters: nextH,
			};
		}

		if (activeMaximizedId) {
			nextRects[activeMaximizedId] = {
				leftPct: 0,
				topPct: 0,
				widthPct: 100,
				heightPct: 100,
			};
			return {
				fixedRects: nextRects,
				verticalSplitters: nextV,
				horizontalSplitters: nextH,
			};
		}

		function place(id: string, zone: SnapZone) {
			nextRects[id] = {
				leftPct: zone.x * 100,
				topPct: zone.y * 100,
				widthPct: zone.w * 100,
				heightPct: zone.h * 100,
			};
		}

		if (workspaceSplit && workspaceGroups.length > 1) {
			const size = 1 / workspaceGroups.length;
			const columns = workspaceSplit === "columns";
			workspaceGroups.forEach((group, index) => {
				gridZones(group.length).forEach((zone, position) => {
					const id = group[position];
					if (id)
						place(id, {
							x: columns ? (index + zone.x) * size : zone.x,
							y: columns ? zone.y : (index + zone.y) * size,
							w: columns ? zone.w * size : zone.w,
							h: columns ? zone.h : zone.h * size,
						});
				});
			});
			return {
				fixedRects: nextRects,
				verticalSplitters: nextV,
				horizontalSplitters: nextH,
			};
		}
		if (terminalPreset?.zones.length === visibleSessionIds.length) {
			terminalPreset.zones.forEach((zone, index) => {
				const id = visibleSessionIds[index];
				if (id) place(id, zone);
			});
			return {
				fixedRects: nextRects,
				verticalSplitters: nextV,
				horizontalSplitters: nextH,
			};
		}

		const rows = workspaceGroups.flatMap(computeRows);
		if (rows.length === 0) {
			return {
				fixedRects: nextRects,
				verticalSplitters: nextV,
				horizontalSplitters: nextH,
			};
		}

		const rawRowWeights = rows.map((_, idx) => rowWeights[idx] ?? 1);
		const totalRowWeight = rawRowWeights.reduce((acc, w) => acc + w, 0) || 1;
		const rowHeights = rawRowWeights.map((w) => (w / totalRowWeight) * 100);

		let topCursor = 0;
		for (let r = 0; r < rows.length; r++) {
			const row = rows[r] ?? [];
			const heightPct = rowHeights[r] ?? 100;
			const rawColWeights = row.map((id) => widthWeights[id] ?? 1);
			const totalColWeight = rawColWeights.reduce((acc, w) => acc + w, 0) || 1;

			let leftCursor = 0;
			const colWidths = rawColWeights.map((w) => (w / totalColWeight) * 100);
			for (let c = 0; c < row.length; c++) {
				const id = row[c];
				const widthPct = colWidths[c] ?? 100;
				if (!id) continue;
				nextRects[id] = {
					leftPct: leftCursor,
					topPct: topCursor,
					widthPct,
					heightPct,
				};
				if (c > 0) {
					const leftId = row[c - 1];
					const leftWidth = colWidths[c - 1] ?? 50;
					if (leftId) {
						nextV.push({
							key: `v-${leftId}-${id}`,
							leftId,
							rightId: id,
							leftPct: leftCursor,
							topPct: topCursor,
							heightPct,
							pairPctWidth: leftWidth + widthPct,
						});
					}
				}
				leftCursor += widthPct;
			}

			if (r > 0) {
				const prevHeight = rowHeights[r - 1] ?? 50;
				nextH.push({
					key: `h-${r - 1}-${r}`,
					topRow: r - 1,
					bottomRow: r,
					topPct: topCursor,
					pairPctHeight: prevHeight + heightPct,
				});
			}
			topCursor += heightPct;
		}

		return {
			fixedRects: nextRects,
			verticalSplitters: nextV,
			horizontalSplitters: nextH,
		};
	}, [
		isFixedMode,
		visibleSessionIds,
		activeMaximizedId,
		widthWeights,
		rowWeights,
		workspaceGroups,
		workspaceSplit,
		terminalPreset,
	]);

	function startVerticalDrag(splitter: VerticalSplitter, startClientX: number) {
		const stage = stageRef.current;
		if (!stage) return;
		const stageWidth = stage.clientWidth;
		if (stageWidth <= 0) return;

		const pairPx = (splitter.pairPctWidth / 100) * stageWidth;
		const initialLeft = widthWeights[splitter.leftId] ?? 1;
		const initialRight = widthWeights[splitter.rightId] ?? 1;
		const pairWeight = initialLeft + initialRight;
		const initialFrac = initialLeft / pairWeight;

		document.body.classList.add("is-resizing-col");

		const onMove = (moveEvent: PointerEvent) => {
			const dx = moveEvent.clientX - startClientX;
			const nextFrac = Math.min(
				0.85,
				Math.max(0.15, initialFrac + dx / pairPx),
			);
			setWidthWeights((prev) => ({
				...prev,
				[splitter.leftId]: pairWeight * nextFrac,
				[splitter.rightId]: pairWeight * (1 - nextFrac),
			}));
		};

		const onUp = () => {
			document.body.classList.remove("is-resizing-col");
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};

		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	}

	function startHorizontalDrag(
		splitter: HorizontalSplitter,
		startClientY: number,
	) {
		const stage = stageRef.current;
		if (!stage) return;
		const stageHeight = stage.clientHeight;
		if (stageHeight <= 0) return;

		const pairPx = (splitter.pairPctHeight / 100) * stageHeight;
		const initialTop = rowWeights[splitter.topRow] ?? 1;
		const initialBottom = rowWeights[splitter.bottomRow] ?? 1;
		const pairWeight = initialTop + initialBottom;
		const initialFrac = initialTop / pairWeight;

		document.body.classList.add("is-resizing-row");

		const onMove = (moveEvent: PointerEvent) => {
			const dy = moveEvent.clientY - startClientY;
			const nextFrac = Math.min(
				0.85,
				Math.max(0.15, initialFrac + dy / pairPx),
			);
			setRowWeights((prev) => ({
				...prev,
				[splitter.topRow]: pairWeight * nextFrac,
				[splitter.bottomRow]: pairWeight * (1 - nextFrac),
			}));
		};

		const onUp = () => {
			document.body.classList.remove("is-resizing-row");
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
		};

		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
	}

	function swapSessions(targetId: string) {
		const sourceId = draggedSessionRef.current;
		draggedSessionRef.current = null;
		if (!sourceId || sourceId === targetId) return;
		setSessionOrder((previous) => {
			const next = [...previous];
			const sourceIndex = next.indexOf(sourceId);
			const targetIndex = next.indexOf(targetId);
			if (sourceIndex === -1 || targetIndex === -1) return previous;
			next[sourceIndex] = targetId;
			next[targetIndex] = sourceId;
			return next;
		});
	}

	function handleSnapZone(
		zone: SnapZone,
		preset: SnapPreset,
		applyAll: boolean,
	) {
		const { width: stageW, height: stageH } = getStageSize();
		const targetId =
			focusedId && visibleSessionIds.includes(focusedId)
				? focusedId
				: visibleSessionIds.at(-1);

		const zoneToRect = (z: SnapZone, zOrder: number): WindowRect => ({
			x: Math.round(z.x * stageW) + Math.round(WINDOW_GAP / 2),
			y: Math.round(z.y * stageH) + Math.round(WINDOW_GAP / 2),
			width: Math.max(
				1,
				Math.round((z.x + z.w) * stageW) -
					Math.round(z.x * stageW) -
					WINDOW_GAP,
			),
			height: Math.max(
				1,
				Math.round((z.y + z.h) * stageH) -
					Math.round(z.y * stageH) -
					WINDOW_GAP,
			),
			z: zOrder,
		});

		setMaximizedId(null);
		if (targetId) setFocusedId(targetId);
		if (isFixedMode) {
			setWorkspaceSplit(null);
			setTerminalPreset(preset);
			setSnapOpen(false);
			setFocusSignal((count) => count + 1);
			return;
		}

		if (applyAll) {
			setWindowRects((previous) => {
				const next = { ...previous };
				preset.zones.forEach((position, index) => {
					const id = visibleSessionIds[index];
					if (id) next[id] = zoneToRect(position, ++zCounterRef.current);
				});
				return next;
			});
		} else if (targetId) {
			setWindowRects((previous) => ({
				...previous,
				[targetId]: zoneToRect(zone, ++zCounterRef.current),
			}));
		}
		setSnapOpen(false);
		setFocusSignal((count) => count + 1);
	}

	function splitWorkspaces(direction: "columns" | "rows") {
		setWorkspaceSplit(direction);
		setTerminalPreset(null);
		setMaximizedId(null);
		setWorkspaceBarOpen(false);
		updateSettings({ windowMode: "fixed" });
		setFocusSignal((count) => count + 1);
	}

	const appBackground = (() => {
		const baseColor =
			settings.appOpacity <= 0
				? "transparent"
				: hexToRgba(settings.backgroundColor, settings.appOpacity);
		if (settings.vignette <= 0) {
			return baseColor;
		}
		const vignetteGrad = `radial-gradient(circle at center, transparent 35%, ${hexToRgba(
			"#000000",
			settings.vignette * 0.88,
		)} 100%)`;
		return baseColor === "transparent"
			? vignetteGrad
			: `${vignetteGrad}, ${baseColor}`;
	})();

	return (
		<main
			className="app-shell"
			style={{
				background: appBackground,
			}}
		>
			<SnapLayoutBar
				open={snapOpen && !menuOpen}
				windowMode={settings.windowMode}
				hasFocused={
					Boolean(focusedId && visibleSessionIds.includes(focusedId)) ||
					visibleSessionIds.length > 0
				}
				visibleCount={visibleSessionIds.length}
				onSnapZone={handleSnapZone}
				onClose={() => {
					setSnapOpen(false);
					setFocusSignal((count) => count + 1);
				}}
			/>
			{workspaceBarOpen && !menuOpen && (
				<nav className="workspace-bar" aria-label="Çalışma alanı görünümü">
					<button
						type="button"
						disabled={workspaceGroups.length < 2}
						aria-pressed={isFixedMode && workspaceSplit === "columns"}
						onClick={() => splitWorkspaces("columns")}
					>
						Sol / sağ böl
					</button>
					<button
						type="button"
						disabled={workspaceGroups.length < 2}
						aria-pressed={isFixedMode && workspaceSplit === "rows"}
						onClick={() => splitWorkspaces("rows")}
					>
						Üst / alt böl
					</button>
					<button
						type="button"
						aria-pressed={hiddenWorkspaces.length === 0}
						onClick={() => {
							showAllWorkspaces();
							setWorkspaceBarOpen(false);
							setFocusSignal((count) => count + 1);
						}}
					>
						Tüm alanlar
					</button>
					{[{ id: "", label: "Yerel" }, ...workspaces].map((workspace) => (
						<button
							key={workspace.id}
							type="button"
							aria-pressed={!hiddenWorkspaces.includes(workspace.id)}
							disabled={busy || loading}
							title="Ekranda göster / gizle"
							onClick={() => toggleVisibleWorkspace(workspace.id)}
						>
							{workspace.label}
						</button>
					))}
					<button
						type="button"
						disabled={loading || busy}
						onClick={() => {
							setWorkspaceBarOpen(false);
							setMenuTab("create");
							setMenuOpen(true);
						}}
					>
						+ Yeni alan
					</button>
					<button
						type="button"
						className="icon-btn workspace-bar-close"
						onClick={() => {
							setWorkspaceBarOpen(false);
							setFocusSignal((count) => count + 1);
						}}
						aria-label="Çalışma alanı çubuğunu kapat"
						title="Kapat (Esc / Ctrl+W)"
					>
						×
					</button>
				</nav>
			)}
			<div
				ref={stageRef}
				className="terminal-stage"
				inert={menuOpen}
				onPointerDown={() => {
					if (workspaceBarOpen) setWorkspaceBarOpen(false);
					if (snapOpen) setSnapOpen(false);
				}}
			>
				{visibleSessionIds.length === 0 && (
					<div className="empty-stage">
						<div className="empty-card">
							<p className="empty-context">
								{activeWorkspaceLabel} · {shellLabels[defaultShell]}
							</p>
							<button
								type="button"
								className="primary-btn empty-launch-btn"
								disabled={busy || loading}
								onClick={() => void openTerminal()}
							>
								Yeni Terminal Aç <kbd>Ctrl+T</kbd>
							</button>
							<p className="empty-hint">
								{sessions.length > 0
									? "Bu çalışma alanı filtresinde açık terminal yok."
									: "Çalışma alanı ve terminal seçimi için sağ alttaki menüyü açın."}
							</p>
						</div>
					</div>
				)}

				{sessions.map((session) => {
					const fixedRect = fixedRects[session.id];
					const isVisible = isFixedMode
						? Boolean(fixedRect)
						: activeMaximizedId
							? session.id === activeMaximizedId
							: visibleSet.has(session.id);
					const isHidden = !isVisible;
					const isMax = activeMaximizedId === session.id;
					const freeRect = windowRects[session.id];

					const slotStyle = isFixedMode
						? fixedRect
							? {
									left: `${fixedRect.leftPct}%`,
									top: `${fixedRect.topPct}%`,
									width: `${fixedRect.widthPct}%`,
									height: `${fixedRect.heightPct}%`,
								}
							: undefined
						: isMax
							? {
									left: 0,
									top: 0,
									width: "100%",
									height: "100%",
									zIndex: 30,
								}
							: freeRect
								? {
										left: `${freeRect.x}px`,
										top: `${freeRect.y}px`,
										width: `${freeRect.width}px`,
										height: `${freeRect.height}px`,
										zIndex: freeRect.z,
									}
								: undefined;

					return (
						<div
							key={session.id}
							className={`pane-slot${isMax ? " is-maximized" : ""}${
								isFixedMode ? " is-fixed-slot" : ""
							}`}
							hidden={isHidden}
							style={slotStyle}
						>
							<TerminalPanel
								session={session}
								hidden={isHidden}
								focused={!menuOpen && focusedId === session.id}
								maximized={isMax}
								focusSignal={focusSignal}
								settings={settings}
								onFocus={bringToFront}
								onToggleMaximize={(id) =>
									setMaximizedId((current) => (current === id ? null : id))
								}
								onClose={closeSessionById}
								onExit={(id, code) => {
									closeSessionById(id);
									if (code !== 0) {
										setError(
											`${session.label} · ${shellLabels[session.shell]} çıkış kodu: ${code}`,
										);
									}
								}}
								onStartMove={startMoveWindow}
								onDragSwapStart={(id) => {
									draggedSessionRef.current = id;
								}}
								onDropSwap={swapSessions}
							/>
							{!isFixedMode &&
								!isMax &&
								!isHidden &&
								RESIZE_EDGES.map(({ edge, label }) => (
									<button
										key={edge}
										type="button"
										tabIndex={-1}
										aria-label={label}
										className={`win-resize win-resize-${edge}`}
										onPointerDown={(event) => {
											if (event.button !== 0) return;
											event.preventDefault();
											event.stopPropagation();
											startResizeWindow(
												session.id,
												edge,
												event.clientX,
												event.clientY,
											);
										}}
									/>
								))}
						</div>
					);
				})}

				{isFixedMode &&
					verticalSplitters.map((splitter) => (
						<hr
							key={splitter.key}
							aria-orientation="vertical"
							aria-label="Terminal genişliğini ayarla"
							aria-valuemin={15}
							aria-valuemax={85}
							aria-valuenow={Math.round(splitter.leftPct)}
							tabIndex={0}
							className="splitter splitter-vertical"
							style={{
								left: `${splitter.leftPct}%`,
								top: `${splitter.topPct}%`,
								height: `${splitter.heightPct}%`,
							}}
							onPointerDown={(event) => {
								event.preventDefault();
								startVerticalDrag(splitter, event.clientX);
							}}
							onKeyDown={(event) => {
								const step =
									event.key === "ArrowLeft"
										? -0.1
										: event.key === "ArrowRight"
											? 0.1
											: 0;
								if (!step) return;
								event.preventDefault();
								const left = widthWeights[splitter.leftId] ?? 1;
								const right = widthWeights[splitter.rightId] ?? 1;
								const total = left + right;
								const nextFrac = Math.min(
									0.85,
									Math.max(0.15, left / total + step),
								);
								setWidthWeights((prev) => ({
									...prev,
									[splitter.leftId]: total * nextFrac,
									[splitter.rightId]: total * (1 - nextFrac),
								}));
							}}
							onDoubleClick={() => {
								const left = widthWeights[splitter.leftId] ?? 1;
								const right = widthWeights[splitter.rightId] ?? 1;
								const avg = (left + right) / 2;
								setWidthWeights((prev) => ({
									...prev,
									[splitter.leftId]: avg,
									[splitter.rightId]: avg,
								}));
							}}
						/>
					))}

				{isFixedMode &&
					horizontalSplitters.map((splitter) => (
						<hr
							key={splitter.key}
							aria-orientation="horizontal"
							aria-label="Terminal yüksekliğini ayarla"
							aria-valuemin={15}
							aria-valuemax={85}
							aria-valuenow={Math.round(splitter.topPct)}
							tabIndex={0}
							className="splitter splitter-horizontal"
							style={{
								top: `${splitter.topPct}%`,
							}}
							onPointerDown={(event) => {
								event.preventDefault();
								startHorizontalDrag(splitter, event.clientY);
							}}
							onKeyDown={(event) => {
								const step =
									event.key === "ArrowUp"
										? -0.1
										: event.key === "ArrowDown"
											? 0.1
											: 0;
								if (!step) return;
								event.preventDefault();
								const top = rowWeights[splitter.topRow] ?? 1;
								const bottom = rowWeights[splitter.bottomRow] ?? 1;
								const total = top + bottom;
								const nextFrac = Math.min(
									0.85,
									Math.max(0.15, top / total + step),
								);
								setRowWeights((prev) => ({
									...prev,
									[splitter.topRow]: total * nextFrac,
									[splitter.bottomRow]: total * (1 - nextFrac),
								}));
							}}
							onDoubleClick={() => {
								const top = rowWeights[splitter.topRow] ?? 1;
								const bottom = rowWeights[splitter.bottomRow] ?? 1;
								const avg = (top + bottom) / 2;
								setRowWeights((prev) => ({
									...prev,
									[splitter.topRow]: avg,
									[splitter.bottomRow]: avg,
								}));
							}}
						/>
					))}
			</div>

			{error && !menuOpen && (
				<div className="floating-error" role="alert">
					<span>{error}</span>
					<button
						type="button"
						className="icon-btn"
						onClick={() => setError("")}
						aria-label="Hatayı kapat"
					>
						×
					</button>
				</div>
			)}

			<button
				type="button"
				className="menu-fab"
				inert={menuOpen}
				onClick={() => setMenuOpen((prev) => !prev)}
				aria-haspopup="dialog"
				aria-expanded={menuOpen}
				title="Çalışma alanı ve terminal menüsü (Ctrl+M)"
			>
				<span className="menu-fab-dot" aria-hidden="true">
					&gt;_
				</span>
				<span className="menu-fab-workspace">{activeWorkspaceLabel}</span>
				<span className="menu-fab-label">Menü</span>
				<kbd>Ctrl+M</kbd>
			</button>

			<MenuPopup
				open={menuOpen}
				activeTab={menuTab}
				busy={busy}
				loading={loading}
				error={error}
				workspaces={workspaces}
				workspaceId={workspaceId}
				hiddenWorkspaces={hiddenWorkspaces}
				defaultShell={defaultShell}
				directory={directory}
				hasVisibleTerminals={visibleSessionIds.length > 0}
				canSaveDirectory={
					directory.trim() !== (activeWorkspace?.directory ?? "")
				}
				settings={settings}
				onClose={() => {
					setMenuOpen(false);
					setFocusSignal((count) => count + 1);
				}}
				onChangeTab={setMenuTab}
				onSelectWorkspace={showWorkspace}
				onToggleVisibleWorkspace={toggleVisibleWorkspace}
				onShowAllWorkspaces={showAllWorkspaces}
				onSelectDefaultShell={selectDefaultShell}
				onChangeDirectory={(value) =>
					setDirectoryDrafts((previous) => ({
						...previous,
						[workspaceId]: value,
					}))
				}
				onSaveDirectory={() => void saveDirectory()}
				onOpenTerminal={(shellOverride) => void openTerminal(shellOverride)}
				onCreateWorkspace={createWorkspace}
				onDeleteWorkspace={(workspace) => void deleteWorkspace(workspace)}
				onTileWindows={() => {
					if (isFixedMode) {
						setWorkspaceSplit(null);
						setTerminalPreset(null);
						setMaximizedId(null);
						setWidthWeights({});
						setRowWeights({});
					} else {
						tileVisibleWindows();
					}
					setMenuOpen(false);
				}}
				onCascadeWindows={() => {
					if (isFixedMode) {
						updateSettings({ windowMode: "free" });
					}
					cascadeVisibleWindows();
					setMenuOpen(false);
				}}
				onOpenSnapLayouts={() => {
					setMenuOpen(false);
					setSnapOpen(true);
				}}
				onUpdateSettings={updateSettings}
				onResetSettings={resetSettings}
			/>
		</main>
	);
}
