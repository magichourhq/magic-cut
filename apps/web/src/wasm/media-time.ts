import {
	formatTimecode as _formatTimecode,
	lastFrameTime as _lastFrameTime,
	parseTimecode as _parseTimecode,
	roundToFrame as _roundToFrame,
	snappedSeekTime as _snappedSeekTime,
	TICKS_PER_SECOND as _TICKS_PER_SECOND,
	mediaTimeFromSeconds as _mediaTimeFromSeconds,
	mediaTimeToSeconds as _mediaTimeToSeconds,
	type FrameRate,
	type TimeCodeFormat,
} from "opencut-wasm";

/**
 * Integer-tick time. Mirrors `MediaTime(i64)` in `rust/crates/time/src/media_time.rs`.
 *
 * `opencut-wasm` exposes `MediaTime` as a bare `number` alias because tsify
 * collapses tuple structs. The brand here is the TS-side discipline that
 * recovers the invariant: a `MediaTime` is an integer count of ticks, and the
 * only legal way to construct one from a fractional `number` is `roundMediaTime`
 * (or `mediaTimeFromSeconds`, which rounds inside the wasm boundary).
 *
 * Reading is free — `MediaTime` is assignable to `number`. Writing is gated —
 * a bare `number` is not assignable to `MediaTime`.
 */
export type MediaTime = number & { readonly __mediaTime: unique symbol };

export const TICKS_PER_SECOND = _TICKS_PER_SECOND();

function isMediaTime(value: number): value is MediaTime {
	return Number.isInteger(value);
}

function requireMediaTime({
	value,
	context,
}: {
	value: number;
	context: string;
}): MediaTime {
	if (!isMediaTime(value)) {
		throw new Error(`${context}: expected an integer tick count, got ${value}`);
	}
	return value;
}

export const ZERO_MEDIA_TIME = requireMediaTime({
	value: 0,
	context: "ZERO_MEDIA_TIME",
});

/**
 * Construct a `MediaTime` from a known-integer tick count. Use `roundMediaTime`
 * when the input may be fractional.
 */
export function mediaTime({ ticks }: { ticks: number }): MediaTime {
	return requireMediaTime({
		value: ticks,
		context: "mediaTime()",
	});
}

/**
 * Project a fractional value onto the integer-tick lattice.
 *
 * Rounds half away from zero (`-1.5 → -2`, `1.5 → 2`) and normalises `-0` to
 * `0`. The away-from-zero rule matches Rust's `.round()` and avoids the
 * `Math.round(-0.5) === -0` quirk that propagates `-0` into stored data.
 */
export function roundMediaTime({ time }: { time: number }): MediaTime {
	const roundedMagnitude = Math.round(Math.abs(time));
	if (roundedMagnitude === 0) {
		return ZERO_MEDIA_TIME;
	}
	return requireMediaTime({
		value: time < 0 ? -roundedMagnitude : roundedMagnitude,
		context: "roundMediaTime()",
	});
}

export function mediaTimeFromSeconds({
	seconds,
}: {
	seconds: number;
}): MediaTime {
	const result = _mediaTimeFromSeconds({ seconds });
	if (result === undefined) {
		throw new Error(
			`mediaTimeFromSeconds: rust returned undefined for seconds=${seconds}`,
		);
	}
	return requireMediaTime({
		value: result,
		context: "mediaTimeFromSeconds()",
	});
}

export function mediaTimeToSeconds({ time }: { time: MediaTime }): number {
	return _mediaTimeToSeconds({ time });
}

/**
 * Sum `MediaTime` values. Inputs are integer ticks, so the sum is integer too.
 */
export function addMediaTime({
	a,
	b,
}: {
	a: MediaTime;
	b: MediaTime;
}): MediaTime {
	return requireMediaTime({
		value: a + b,
		context: "addMediaTime()",
	});
}

export function subMediaTime({
	a,
	b,
}: {
	a: MediaTime;
	b: MediaTime;
}): MediaTime {
	return requireMediaTime({
		value: a - b,
		context: "subMediaTime()",
	});
}

export function maxMediaTime({
	a,
	b,
}: {
	a: MediaTime;
	b: MediaTime;
}): MediaTime {
	return a > b ? a : b;
}

export function minMediaTime({
	a,
	b,
}: {
	a: MediaTime;
	b: MediaTime;
}): MediaTime {
	return a < b ? a : b;
}

export function clampMediaTime({
	time,
	min,
	max,
}: {
	time: MediaTime;
	min: MediaTime;
	max: MediaTime;
}): MediaTime {
	if (time < min) return min;
	if (time > max) return max;
	return time;
}

export function roundFrameTime({
	time,
	fps,
}: {
	time: MediaTime;
	fps: FrameRate;
}): MediaTime {
	const period = rationalFramePeriod(fps);
	if (period === null) return time;
	return requireMediaTime({
		value:
			_roundToFrame({ time, rate: fps }) ??
			roundMediaTime({ time: Math.round(time / period) * period }),
		context: "roundFrameTime()",
	});
}

export function roundFrameTicks({
	ticks,
	fps,
}: {
	ticks: number;
	fps: FrameRate;
}): number {
	const period = rationalFramePeriod(fps);
	if (period === null) return ticks;
	return (
		_roundToFrame({ time: roundMediaTime({ time: ticks }), rate: fps }) ??
		roundMediaTime({ time: Math.round(ticks / period) * period })
	);
}

export function snapSeekMediaTime({
	time,
	duration,
	fps,
}: {
	time: MediaTime;
	duration: MediaTime;
	fps: FrameRate;
}): MediaTime {
	if (rationalFramePeriod(fps) === null)
		return clampMediaTime({ time, min: ZERO_MEDIA_TIME, max: duration });
	return requireMediaTime({
		value:
			_snappedSeekTime({ time, duration, rate: fps }) ??
			Math.max(0, Math.min(duration, roundFrameTime({ time, fps }))),
		context: "snapSeekMediaTime()",
	});
}

export function lastFrameMediaTime({
	duration,
	fps,
}: {
	duration: MediaTime;
	fps: FrameRate;
}): MediaTime {
	const period = rationalFramePeriod(fps);
	if (period === null) return duration;
	return requireMediaTime({
		value:
			_lastFrameTime({ duration, rate: fps }) ??
			roundMediaTime({
				time: Math.max(0, Math.ceil((duration - 0.5) / period) - 1) * period,
			}),
		context: "lastFrameMediaTime()",
	});
}

export function parseMediaTimecode({
	timeCode,
	format,
	fps,
}: {
	timeCode: string;
	format: TimeCodeFormat;
	fps: FrameRate;
}): MediaTime | null {
	const period = rationalFramePeriod(fps);
	if (period === null) return null;
	const parsedTime = _parseTimecode({ timeCode, format, rate: fps });
	if (parsedTime != null) {
		return requireMediaTime({
			value: parsedTime,
			context: "parseMediaTimecode()",
		});
	}
	if (format !== "HH:MM:SS:FF") return null;
	const parts = timeCode.trim().split(":");
	if (parts.length !== 4 || !parts.every((part) => /^\d+$/.test(part)))
		return null;
	const [hours, minutes, seconds, frames] = parts.map(Number);
	if (
		!parts.every((part) => Number.isSafeInteger(Number(part))) ||
		minutes >= 60 ||
		seconds >= 60 ||
		frames >= Math.ceil(fps.numerator / fps.denominator)
	)
		return null;
	const ticks =
		(hours * 3600 + minutes * 60 + seconds) * TICKS_PER_SECOND +
		frames * period;
	if (!Number.isSafeInteger(Math.round(ticks))) return null;
	return roundMediaTime({ time: ticks });
}

function rationalFramePeriod(fps: FrameRate): number | null {
	if (
		!Number.isInteger(fps.numerator) ||
		!Number.isInteger(fps.denominator) ||
		fps.numerator <= 0 ||
		fps.denominator <= 0 ||
		fps.numerator > 0xffffffff ||
		fps.denominator > 0xffffffff
	)
		return null;
	const period = (TICKS_PER_SECOND * fps.denominator) / fps.numerator;
	return Number.isFinite(period) && period >= 1 ? period : null;
}

export function formatMediaTimecode({
	time,
	format = "HH:MM:SS:FF",
	fps,
}: {
	time: MediaTime;
	format?: TimeCodeFormat;
	fps: FrameRate;
}): string | null {
	const period = rationalFramePeriod(fps);
	if (period === null || !Number.isSafeInteger(time)) return null;
	const native = _formatTimecode({ time, format, rate: fps });
	if (native != null) return native;
	if (format !== "HH:MM:SS:FF") return null;
	const ticks = Math.max(0, time);
	const totalSeconds = Math.floor(ticks / TICKS_PER_SECOND);
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor(totalSeconds / 60) % 60;
	const seconds = totalSeconds % 60;
	const frames = Math.min(
		Math.ceil(fps.numerator / fps.denominator) - 1,
		Math.floor(((ticks % TICKS_PER_SECOND) + 0.5) / period),
	);
	return [hours, minutes, seconds, frames]
		.map((value) => String(value).padStart(2, "0"))
		.join(":");
}
