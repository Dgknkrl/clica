import { useEffect, useRef, useState } from "react";
import type { WindowMode } from "../../services/settings/appearance";

export type SnapZone = {
	x: number;
	y: number;
	w: number;
	h: number;
};

export type SnapPreset = {
	id: string;
	label: string;
	zones: SnapZone[];
};

export const SNAP_PRESETS: SnapPreset[] = [
	{
		id: "split-2",
		label: "İki eşit sütun (50 / 50)",
		zones: [
			{ x: 0, y: 0, w: 0.5, h: 1 },
			{ x: 0.5, y: 0, w: 0.5, h: 1 },
		],
	},
	{
		id: "wide-left",
		label: "Geniş sol + dar sağ (70 / 30)",
		zones: [
			{ x: 0, y: 0, w: 0.7, h: 1 },
			{ x: 0.7, y: 0, w: 0.3, h: 1 },
		],
	},
	{
		id: "left-two-right",
		label: "Sol tam + sağ iki kat",
		zones: [
			{ x: 0, y: 0, w: 0.5, h: 1 },
			{ x: 0.5, y: 0, w: 0.5, h: 0.5 },
			{ x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
		],
	},
	{
		id: "grid-2x2",
		label: "2x2 dörtlü ızgara",
		zones: [
			{ x: 0, y: 0, w: 0.5, h: 0.5 },
			{ x: 0.5, y: 0, w: 0.5, h: 0.5 },
			{ x: 0, y: 0.5, w: 0.5, h: 0.5 },
			{ x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
		],
	},
	{
		id: "cols-3",
		label: "Üç eşit sütun",
		zones: [
			{ x: 0, y: 0, w: 1 / 3, h: 1 },
			{ x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
			{ x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
		],
	},
	{
		id: "center-focus",
		label: "Yanlar dar + orta geniş (25 / 50 / 25)",
		zones: [
			{ x: 0, y: 0, w: 0.25, h: 1 },
			{ x: 0.25, y: 0, w: 0.5, h: 1 },
			{ x: 0.75, y: 0, w: 0.25, h: 1 },
		],
	},
	{
		id: "rows-2",
		label: "Üst / alt iki satır",
		zones: [
			{ x: 0, y: 0, w: 1, h: 0.5 },
			{ x: 0, y: 0.5, w: 1, h: 0.5 },
		],
	},
];

export function gridZones(count: number): SnapZone[] {
	const rows = Math.ceil(Math.sqrt(count));
	return Array.from({ length: rows }, (_, row) => {
		const columns = Math.floor(count / rows) + Number(row < count % rows);
		return Array.from({ length: columns }, (_, column) => ({
			x: column / columns,
			y: row / rows,
			w: 1 / columns,
			h: 1 / rows,
		}));
	}).flat();
}

function getPresets(count: number): SnapPreset[] {
	const presets = SNAP_PRESETS.filter(
		(preset) => preset.zones.length === count,
	);
	if (count === 0 || presets.length > 0) return presets;
	return [
		{
			id: "grid",
			label: count === 1 ? "Tam alan" : "Izgara",
			zones: gridZones(count),
		},
	];
}

type SnapLayoutBarProps = {
	open: boolean;
	windowMode: WindowMode;
	hasFocused: boolean;
	visibleCount: number;
	onSnapZone: (zone: SnapZone, preset: SnapPreset, applyAll: boolean) => void;
	onClose: () => void;
};

export function SnapLayoutBar({
	open,
	windowMode,
	hasFocused,
	visibleCount,
	onSnapZone,
	onClose,
}: SnapLayoutBarProps) {
	const [applyAll, setApplyAll] = useState(true);
	const dialogRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (open) dialogRef.current?.focus();
	}, [open]);

	if (!open) return null;

	const effectiveApplyAll = windowMode === "fixed" || applyAll;

	return (
		<div
			ref={dialogRef}
			className="snap-bar"
			role="dialog"
			tabIndex={-1}
			aria-label="Pencere boyut ve konum düzenleri"
		>
			<div className="snap-bar-head">
				<span className="snap-bar-title">
					Düzen Seç <kbd>Ctrl+A</kbd>
				</span>
				{windowMode === "free" && visibleCount > 1 && (
					<fieldset className="snap-scope-toggle" aria-label="Hedef">
						<button
							type="button"
							className={!applyAll ? "is-active" : ""}
							disabled={!hasFocused}
							onClick={() => setApplyAll(false)}
						>
							Odaklı pencere
						</button>
						<button
							type="button"
							className={applyAll ? "is-active" : ""}
							onClick={() => setApplyAll(true)}
						>
							Tümünü diz
						</button>
					</fieldset>
				)}
				<button
					type="button"
					className="icon-btn"
					onClick={onClose}
					aria-label="Hizalama çubuğunu kapat"
					title="Kapat (Esc)"
				>
					×
				</button>
			</div>

			<div
				className={`snap-presets${effectiveApplyAll ? " is-apply-all" : ""}`}
			>
				{visibleCount === 0 && <span>Açık terminal yok.</span>}
				{getPresets(visibleCount).map((preset) => (
					<div key={preset.id} className="snap-card" title={preset.label}>
						{preset.zones.map((zone, index) => (
							<button
								key={`${preset.id}-${zone.x}-${zone.y}-${zone.w}-${zone.h}`}
								type="button"
								className="snap-zone"
								aria-label={`${preset.label} - bölge ${index + 1}`}
								style={{
									left: `calc(${zone.x * 100}% + 2px)`,
									top: `calc(${zone.y * 100}% + 2px)`,
									width: `calc(${zone.w * 100}% - 4px)`,
									height: `calc(${zone.h * 100}% - 4px)`,
								}}
								onClick={() => onSnapZone(zone, preset, effectiveApplyAll)}
							/>
						))}
					</div>
				))}
			</div>
		</div>
	);
}
