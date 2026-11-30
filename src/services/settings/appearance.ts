export type CursorStyle = "block" | "underline" | "bar";
export type WindowMode = "free" | "fixed";

export type AnsiColors = {
	red: string;
	green: string;
	yellow: string;
	blue: string;
	magenta: string;
	cyan: string;
	white: string;
	brightBlack: string;
};

export const DEFAULT_ANSI_COLORS: AnsiColors = {
	red: "#ff7b72",
	green: "#8de7c3",
	yellow: "#e3b341",
	blue: "#79c0ff",
	magenta: "#d2a8ff",
	cyan: "#76e4f7",
	white: "#d0d7de",
	brightBlack: "#6e7681",
};

export const ANSI_COLOR_FIELDS: { key: keyof AnsiColors; label: string }[] = [
	{ key: "red", label: "Kırmızı" },
	{ key: "green", label: "Yeşil" },
	{ key: "yellow", label: "Sarı" },
	{ key: "blue", label: "Mavi" },
	{ key: "magenta", label: "Mor" },
	{ key: "cyan", label: "Camgöbeği" },
	{ key: "white", label: "Açık Metin" },
	{ key: "brightBlack", label: "Soluk / Öneri" },
];

export type TerminalSettings = {
	fontSize: number;
	fontFamily: string;
	lineHeight: number;
	cursorStyle: CursorStyle;
	cursorBlink: boolean;
	backgroundColor: string;
	foregroundColor: string;
	accentColor: string;
	ansiColors: AnsiColors;
	appOpacity: number;
	vignette: number;
	opacity: number;
	scrollback: number;
	windowMode: WindowMode;
};

export const SETTINGS_STORAGE_KEY = "termhub.appearance";

export const FONT_OPTIONS: { label: string; value: string }[] = [
	{
		label: "Cascadia Code",
		value: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace",
	},
	{
		label: "Cascadia Mono",
		value: "'Cascadia Mono', Consolas, 'Courier New', monospace",
	},
	{
		label: "Consolas",
		value: "Consolas, 'Courier New', monospace",
	},
	{
		label: "JetBrains / Fira Mono",
		value: "'JetBrains Mono', 'Fira Code', Consolas, monospace",
	},
	{
		label: "Sistem Monospace",
		value: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
	},
];

export type ThemePreset = {
	id: string;
	name: string;
	backgroundColor: string;
	foregroundColor: string;
	accentColor: string;
};

export const THEME_PRESETS: ThemePreset[] = [
	{
		id: "termhub",
		name: "TermHub Koyu",
		backgroundColor: "#0b0e13",
		foregroundColor: "#e8eef6",
		accentColor: "#8de7c3",
	},
	{
		id: "midnight",
		name: "Gece Mavisi",
		backgroundColor: "#0c1220",
		foregroundColor: "#dce6f7",
		accentColor: "#79c0ff",
	},
	{
		id: "forest",
		name: "Zümrüt",
		backgroundColor: "#091310",
		foregroundColor: "#dcf2e8",
		accentColor: "#56d39b",
	},
	{
		id: "amber",
		name: "Amber",
		backgroundColor: "#14110c",
		foregroundColor: "#f3e7d3",
		accentColor: "#f2b857",
	},
	{
		id: "contrast",
		name: "Saf Siyah",
		backgroundColor: "#000000",
		foregroundColor: "#ffffff",
		accentColor: "#a5f3fc",
	},
];

export const DEFAULT_SETTINGS: TerminalSettings = {
	fontSize: 13.5,
	fontFamily: FONT_OPTIONS[0]?.value ?? "Consolas, monospace",
	lineHeight: 1.2,
	cursorStyle: "block",
	cursorBlink: true,
	backgroundColor: "#0b0e13",
	foregroundColor: "#e8eef6",
	accentColor: "#8de7c3",
	ansiColors: { ...DEFAULT_ANSI_COLORS },
	appOpacity: 0.92,
	vignette: 0,
	opacity: 0.9,
	scrollback: 5000,
	windowMode: "free",
};

function clampNumber(
	value: unknown,
	min: number,
	max: number,
	fallback: number,
) {
	if (typeof value !== "number" || Number.isNaN(value)) return fallback;
	return Math.min(max, Math.max(min, value));
}

function isHexColor(value: unknown): value is string {
	return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function loadTerminalSettings(): TerminalSettings {
	try {
		const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
		if (!raw) return DEFAULT_SETTINGS;
		const parsed = JSON.parse(raw) as Partial<TerminalSettings>;
		return {
			fontSize: clampNumber(parsed.fontSize, 10, 24, DEFAULT_SETTINGS.fontSize),
			fontFamily:
				typeof parsed.fontFamily === "string" && parsed.fontFamily.trim()
					? parsed.fontFamily
					: DEFAULT_SETTINGS.fontFamily,
			lineHeight: clampNumber(
				parsed.lineHeight,
				1.0,
				1.6,
				DEFAULT_SETTINGS.lineHeight,
			),
			cursorStyle:
				parsed.cursorStyle === "block" ||
				parsed.cursorStyle === "underline" ||
				parsed.cursorStyle === "bar"
					? parsed.cursorStyle
					: DEFAULT_SETTINGS.cursorStyle,
			cursorBlink:
				typeof parsed.cursorBlink === "boolean"
					? parsed.cursorBlink
					: DEFAULT_SETTINGS.cursorBlink,
			backgroundColor: isHexColor(parsed.backgroundColor)
				? parsed.backgroundColor
				: DEFAULT_SETTINGS.backgroundColor,
			foregroundColor: isHexColor(parsed.foregroundColor)
				? parsed.foregroundColor
				: DEFAULT_SETTINGS.foregroundColor,
			accentColor: isHexColor(parsed.accentColor)
				? parsed.accentColor
				: DEFAULT_SETTINGS.accentColor,
			ansiColors: {
				red: isHexColor(parsed.ansiColors?.red)
					? parsed.ansiColors.red
					: DEFAULT_ANSI_COLORS.red,
				green: isHexColor(parsed.ansiColors?.green)
					? parsed.ansiColors.green
					: DEFAULT_ANSI_COLORS.green,
				yellow: isHexColor(parsed.ansiColors?.yellow)
					? parsed.ansiColors.yellow
					: DEFAULT_ANSI_COLORS.yellow,
				blue: isHexColor(parsed.ansiColors?.blue)
					? parsed.ansiColors.blue
					: DEFAULT_ANSI_COLORS.blue,
				magenta: isHexColor(parsed.ansiColors?.magenta)
					? parsed.ansiColors.magenta
					: DEFAULT_ANSI_COLORS.magenta,
				cyan: isHexColor(parsed.ansiColors?.cyan)
					? parsed.ansiColors.cyan
					: DEFAULT_ANSI_COLORS.cyan,
				white: isHexColor(parsed.ansiColors?.white)
					? parsed.ansiColors.white
					: DEFAULT_ANSI_COLORS.white,
				brightBlack: isHexColor(parsed.ansiColors?.brightBlack)
					? parsed.ansiColors.brightBlack
					: DEFAULT_ANSI_COLORS.brightBlack,
			},
			appOpacity: clampNumber(
				parsed.appOpacity,
				0,
				1,
				DEFAULT_SETTINGS.appOpacity,
			),
			vignette: clampNumber(parsed.vignette, 0, 1, DEFAULT_SETTINGS.vignette),
			opacity: clampNumber(parsed.opacity, 0, 1, DEFAULT_SETTINGS.opacity),
			scrollback: Math.round(
				clampNumber(
					parsed.scrollback,
					1000,
					20000,
					DEFAULT_SETTINGS.scrollback,
				),
			),
			windowMode:
				parsed.windowMode === "fixed" || parsed.windowMode === "free"
					? parsed.windowMode
					: DEFAULT_SETTINGS.windowMode,
		};
	} catch {
		return DEFAULT_SETTINGS;
	}
}

export function saveTerminalSettings(settings: TerminalSettings) {
	try {
		window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
	} catch {
		// Preferences remain active in memory if storage is unavailable.
	}
}

export function hexToRgba(hex: string, alpha: number): string {
	const normalized = isHexColor(hex) ? hex.slice(1) : "0b0e13";
	const r = Number.parseInt(normalized.slice(0, 2), 16);
	const g = Number.parseInt(normalized.slice(2, 4), 16);
	const b = Number.parseInt(normalized.slice(4, 6), 16);
	return `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`;
}
