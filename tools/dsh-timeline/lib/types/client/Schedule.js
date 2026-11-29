import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { formatDuration, formatPeriod, reportPeriods, savedPeriod } from "../periods.js";
import { HISTORY_MS, MINUTE_MS, minuteAt } from "../policy.js";
import { TimeScale } from "./TimeScale.js";
const hour = 3600000;
function scaleAt(zoom, scales) {
    const position = Math.max(0, Math.min(scales.length - 1, zoom));
    const lower = Math.floor(position);
    // The nonempty zoom ladder clamps both indexes to its bounds.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const start = scales[lower];
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const end = scales[Math.ceil(position)];
    return start * (end / start) ** (position - lower);
}
function zoomFor(pixels, scales) {
    const upper = scales.findIndex(value => value >= pixels);
    if (upper <= 0)
        return upper === 0 ? 0 : scales.length - 1;
    // findIndex found an upper bound after the first stop.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const low = scales[upper - 1];
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const high = scales[upper];
    return upper - 1 + Math.log(pixels / low) / Math.log(high / low);
}
/** All hierarchy levels share one reverse time ruler; focus changes width and scale, never report identity. */
export function Schedule({ view, cadence, state, now, update, openReport, t, locale = 'en' }) {
    const scroll = useRef(null);
    const horizontal = useRef(null);
    const fontMetric = useRef(null);
    const [viewport, setViewport] = useState(420);
    const [fontSize, setFontSize] = useState(13);
    const [frameInset, setFrameInset] = useState(null);
    const clock = minuteAt(now);
    // Newly saved reports may end after the last minute tick; show them without a faster clock.
    const liveAnchor = view.reports.reduce((latest, report) => (report.end < clock + MINUTE_MS ? Math.max(latest, report.end) : latest), clock);
    const anchor = state.anchor ?? liveAnchor;
    const pastLiveWindow = anchor <= liveAnchor - HISTORY_MS;
    const scales = useMemo(() => [2, 24, 120, 360, 1200, 3600, viewport * 60], [viewport]);
    const configured = reportPeriods(cadence);
    const spans = Array.from({ length: view.reports.reduce((count, report) => Math.max(count, report.level + 1), configured.length) }, (_, index) => {
        const saved = view.reports.findLast(report => report.level === index);
        return configured[index] ?? (saved && savedPeriod(saved)) ?? MINUTE_MS;
    });
    const blocks = useMemo(() => [...view.reports].sort((a, b) => b.end - a.end), [view.reports]);
    const available = blocks.filter(report => report.end > anchor - HISTORY_MS && report.start < anchor);
    const latest = blocks.find(report => report.end <= liveAnchor);
    const lastReceived = view.reports.at(-1)?.id ?? null;
    const newReports = state.historyReport !== undefined && state.historyReport !== lastReceived && lastReceived !== null;
    const historyReport = state.anchor === null ? lastReceived : state.historyReport;
    const firstLevel = Math.max(0, spans.findIndex((_, index) => available.some(report => report.level === index)));
    const canCollapse = spans.length > 1;
    const level = state.level === 'all' && canCollapse
        ? null
        : typeof state.level === 'number' && state.level >= 0 && state.level < spans.length
            ? state.level
            : firstLevel;
    const windowFor = (index, target, at = anchor, near = at - state.scrollMs) => {
        const candidates = blocks.filter(report => report.level === index && report.end > at - HISTORY_MS && report.start < at);
        const distance = (report) => Math.max(report.start - near, near - report.end, 0);
        const nearest = target ??
            candidates.reduce((best, report) => (best === undefined || distance(report) < distance(best) ? report : best), undefined);
        const position = candidates.findIndex(report => report === nearest);
        const first = Math.max(0, Math.min(position - 1, candidates.length - 3));
        const durations = candidates
            .slice(first, first + 3)
            .map(report => report.end - report.start)
            .sort((a, b) => a - b);
        // Focus only addresses a rendered column or its report.
        // oxlint-disable-next-line typescript/no-non-null-assertion
        const span = spans[index];
        const typical = Math.max(MINUTE_MS, target === undefined
            ? durations[Math.floor(durations.length / 2)] ?? span
            : target.end - target.start);
        const fitted = (viewport * hour) / (typical * (target === undefined ? (durations.length || 3) + 0.5 : 1.25));
        const readable = target === undefined ? 0 : (fontSize * 8 * hour) / Math.max(1, target.end - target.start);
        const density = Math.max(viewport / (HISTORY_MS / hour), Math.min(viewport * 60, Math.max(fitted, readable)));
        const next = new TimeScale(at, density);
        const offset = Math.max(0, Math.min(next.height - viewport, next.position(nearest?.end ?? at) - viewport * 0.08));
        return { zoom: zoomFor(density, scales), scrollMs: at - next.time(offset) };
    };
    const initial = state.zoom === null ? windowFor(level ?? firstLevel) : { zoom: state.zoom, scrollMs: state.scrollMs };
    const { zoom, scrollMs } = initial;
    const pixelsPerHour = Math.max(scaleAt(zoom, scales), viewport / (HISTORY_MS / hour));
    const scale = useMemo(() => new TimeScale(anchor, pixelsPerHour), [anchor, pixelsPerHour]);
    const height = Math.max(viewport, scale.height);
    const followLatest = state.anchor === null && state.zoom !== null && state.scrollMs > 0;
    const position = followLatest
        ? scale.position(available[0]?.end ?? anchor) - viewport * 0.08
        : scale.position(anchor - scrollMs);
    const offset = Math.max(0, Math.min(height - viewport, position));
    const columns = `52px ${spans.map((_, index) => `minmax(48px, ${index === level ? 12 : 1}fr)`).join(' ')}`;
    const upper = scale.time(Math.max(0, offset - viewport));
    const lower = scale.time(offset + viewport * 2);
    const reports = available.filter(report => report.level < spans.length && report.end >= lower && report.start <= upper);
    const major = scale.ticks(Math.max(0, offset - viewport), viewport * 3, fontSize * 8);
    const majorTimes = new Set(major.map(Number));
    const minor = scale
        .ticks(Math.max(0, offset - viewport), viewport * 3, fontSize * 3)
        .filter(tick => !majorTimes.has(Number(tick)) &&
        major.every(value => Math.abs(scale.position(Number(value)) - scale.position(Number(tick))) > fontSize * 1.6));
    const time = (value, precise = false) => new Date(value).toLocaleString(locale, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        ...(precise ? { second: '2-digit' } : {}),
    });
    const tickLabel = (value) => new Date(value).toLocaleString(locale, {
        ...(new Date(value).toDateString() !== new Date(anchor).toDateString() ||
            (viewport / pixelsPerHour) * hour >= 86400000
            ? { month: 'short', day: 'numeric' }
            : {}),
        ...((viewport / pixelsPerHour) * hour >= 86400000
            ? {}
            : { hour: '2-digit', minute: '2-digit' }),
    });
    useLayoutEffect(() => {
        // Both refs are attached by the layout commit before measurement.
        // oxlint-disable-next-line typescript/no-non-null-assertion
        const element = scroll.current;
        // oxlint-disable-next-line typescript/no-non-null-assertion
        const metric = fontMetric.current;
        const measure = () => {
            if (element.clientHeight > 0)
                setViewport(element.clientHeight);
            setFrameInset(element.offsetWidth - element.clientWidth);
            const size = metric.getBoundingClientRect().height;
            if (size > 0)
                setFontSize(size);
        };
        measure();
        const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
        observer?.observe(element);
        observer?.observe(metric);
        return () => observer?.disconnect();
    }, []);
    useLayoutEffect(() => {
        if (horizontal.current !== null && frameInset !== null)
            horizontal.current.scrollLeft = state.scrollLeft;
    }, [frameInset, state.scrollLeft, spans.length]);
    useLayoutEffect(() => {
        if (scroll.current !== null && Math.abs(scroll.current.scrollTop - offset) > 0.5)
            scroll.current.scrollTop = offset;
    }, [offset]);
    // Fit once when reports arrive. Only user navigation freezes the live anchor.
    useEffect(() => {
        if (state.zoom === null && available.length > 0)
            update({ zoom, scrollMs });
    }, [state.zoom, available.length, zoom, scrollMs, update]);
    const zoomAt = (value, pointer, scrollTop) => {
        const zoom = Math.max(0, Math.min(scales.length - 1, value));
        const nextScale = Math.max(scaleAt(zoom, scales), viewport / (HISTORY_MS / hour));
        const atPointer = scale.time(scrollTop + pointer);
        const next = new TimeScale(anchor, nextScale);
        const nextOffset = Math.max(0, Math.min(Math.max(0, next.height - viewport), next.position(atPointer) - pointer));
        const pinned = state.anchor !== null || nextOffset > 0;
        update({
            zoom,
            anchor: pinned ? anchor : null,
            historyReport: pinned ? historyReport : undefined,
            scrollMs: anchor - next.time(nextOffset),
        });
    };
    const focus = (index, target) => {
        const nextAnchor = target === undefined && !pastLiveWindow ? liveAnchor : anchor;
        const fitted = windowFor(index, target, nextAnchor, scale.time(offset + viewport * 0.35));
        const pinned = state.anchor !== null || fitted.scrollMs > 0;
        // Apply the ruler and cards together; only the column widths animate.
        update({
            level: index,
            ...fitted,
            anchor: pinned ? nextAnchor : null,
            historyReport: pinned ? historyReport : undefined,
        });
    };
    // Own only modifier gestures. Ordinary wheel events retain native scrolling.
    useEffect(() => {
        // The scroll element is present whenever Schedule is mounted.
        // oxlint-disable-next-line typescript/no-non-null-assertion
        const element = scroll.current;
        const wheel = (event) => {
            if ((!event.ctrlKey && !event.metaKey) || event.deltaY === 0)
                return;
            event.preventDefault();
            const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport : 1);
            zoomAt(zoom - Math.max(-240, Math.min(240, delta)) / 300, Math.max(0, Math.min(viewport, event.clientY - element.getBoundingClientRect().top)), element.scrollTop);
        };
        element.addEventListener('wheel', wheel, { passive: false });
        return () => { element.removeEventListener('wheel', wheel); };
    });
    const ticks = (values, kind) => values.map(tick => (_jsx("div", { className: `timeline-tick timeline-tick-${kind}`, "data-tick": Number(tick), style: { top: scale.position(Number(tick)) }, children: _jsx("time", { children: tickLabel(Number(tick)) }) }, `${kind}-${Number(tick)}`)));
    return (_jsxs("section", { className: "timeline-schedule", "aria-label": t('reports'), children: [_jsx("p", { className: "timeline-muted timeline-scroll-hint", children: t('scrollHint') }), _jsxs("div", { className: "timeline-viewport", children: [_jsx("span", { ref: fontMetric, className: "timeline-font-metric", "aria-hidden": "true" }), _jsx("div", { ref: horizontal, className: "timeline-table-scroll", onScroll: (event) => {
                            const scrollLeft = event.currentTarget.scrollLeft;
                            if (scrollLeft !== state.scrollLeft)
                                update({ scrollLeft });
                        }, children: _jsxs("div", { style: { minWidth: 52 + spans.length * 48 + (frameInset ?? 0) }, children: [_jsxs("div", { className: "timeline-column-headers", style: { gridTemplateColumns: columns }, role: "group", "aria-label": t('hierarchy'), children: [_jsx("span", { className: "timeline-ruler-heading", children: t('time') }), spans.map((span, index) => (_jsxs("button", { "data-level": index, "data-history": index >= configured.length, "aria-description": index >= configured.length ? t('savedPeriod') : undefined, "aria-pressed": level === index, "aria-label": `${formatPeriod(span)} ${t('column')}`, title: canCollapse && level === index ? t('equalColumns') : undefined, onClick: () => {
                                                if (canCollapse && level === index)
                                                    update({ level: 'all' });
                                                else
                                                    focus(index);
                                            }, children: [_jsx("span", { className: "timeline-level-dot", "aria-hidden": "true" }), _jsx("strong", { children: formatPeriod(span) })] }, index)))] }), _jsx("div", { ref: scroll, className: "timeline-scroll", "aria-label": t('history'), tabIndex: 0, onKeyDown: (event) => {
                                        if (event.key === '+' || event.key === '=' || event.key === '-') {
                                            event.preventDefault();
                                            zoomAt(zoom + (event.key === '-' ? -1 : 1), viewport / 2, event.currentTarget.scrollTop);
                                        }
                                    }, onScroll: (event) => {
                                        if (Math.abs(event.currentTarget.scrollTop - offset) < 1)
                                            return;
                                        const scrollMs = anchor - scale.time(event.currentTarget.scrollTop);
                                        const pinned = scrollMs > 0 || pastLiveWindow;
                                        update({ zoom, scrollMs, anchor: pinned ? anchor : null, historyReport: pinned ? historyReport : undefined });
                                    }, children: _jsxs("div", { className: "timeline-canvas", style: { height }, children: [_jsxs("div", { className: "timeline-now", children: [state.anchor === null ? t('now') : t('history'), " \u00B7 ", time(anchor)] }), ticks(minor, 'minor'), ticks(major, 'major'), _jsxs("div", { className: "timeline-columns", style: { gridTemplateColumns: columns }, children: [_jsx("span", {}), spans.map((_, index) => (_jsx("div", { className: "timeline-column", "data-level": index, "data-focused": level === index, children: reports
                                                            .filter(report => report.level === index)
                                                            .map((report) => {
                                                            const { start, end } = report;
                                                            // Validated reports have at least one progress line.
                                                            const [excerpt] = report.summary.progress;
                                                            const top = scale.position(Math.min(anchor, end));
                                                            const size = Math.max(1, Math.min(height, scale.position(start)) - top);
                                                            const contentTop = Math.max(0, offset - top);
                                                            const visibleSize = Math.max(0, Math.min(top + size, offset + viewport) - Math.max(top, offset));
                                                            // Budget whole text lines and pin long-card labels to the visible viewport.
                                                            const timeHeight = fontSize * 0.8 * 1.4;
                                                            const lines = Math.min(4, Math.floor((visibleSize - 14 - timeHeight - 4) / (fontSize * 1.5)));
                                                            const density = lines > 0 ? 'full' : visibleSize >= fontSize * 1.5 + 4 ? 'compact' : 'bar';
                                                            const needsFocus = report.level !== level ||
                                                                (density === 'bar' &&
                                                                    zoom <
                                                                        zoomFor((fontSize * 8 * hour) / Math.max(1, end - start), scales) - 0.001);
                                                            return (_jsx("button", { className: "timeline-block", "data-report-id": report.id, "data-report-start": start, "data-source": report.source, "data-level": report.level, "data-density": density, "data-needs-focus": needsFocus || undefined, "aria-label": `${t(needsFocus ? 'showReport' : 'openReport')}: ${time(start, end - start < MINUTE_MS)} – ${time(end, end - start < MINUTE_MS)}: ${excerpt}`, style: { top, height: size }, onClick: () => {
                                                                    if (needsFocus)
                                                                        focus(report.level, report);
                                                                    else
                                                                        openReport(report.id);
                                                                }, children: _jsxs("span", { className: "timeline-block-content", style: {
                                                                        top: contentTop,
                                                                        height: density === 'bar' ? Math.max(1, visibleSize) : undefined,
                                                                    }, children: [_jsxs("span", { className: "timeline-block-open", "aria-hidden": "true", children: [t(needsFocus ? 'showShort' : 'openShort'), " \u2197"] }), _jsx("span", { className: "timeline-block-mark", "aria-hidden": "true", children: "\u22EF" }), density !== 'full' ? null : (_jsxs("span", { className: "timeline-block-time", children: [new Date(end).toLocaleTimeString(locale, {
                                                                                    hour: '2-digit',
                                                                                    minute: '2-digit',
                                                                                }), ' ', "\u00B7 ", end - start < 1000 ? t('underSecond') : formatDuration(end - start)] })), density === 'bar' ? null : (_jsx("span", { className: "timeline-block-copy", style: { WebkitLineClamp: Math.max(1, lines) }, children: excerpt }))] }) }, report.id));
                                                        }) }, index)))] })] }) })] }) }), state.anchor === null && offset <= 0 ? null : (_jsxs(Button, { className: "timeline-return-now", onClick: () => {
                            scroll.current?.focus({ preventScroll: true });
                            update({ anchor: null, historyReport: undefined, scrollMs: 0, zoom });
                        }, children: [_jsx("span", { "aria-hidden": "true", children: "\u2191" }), t(newReports ? 'returnNowNewReports' : 'returnNow')] }))] }), available.length === 0 ? (_jsxs("div", { className: "timeline-empty", children: [_jsx("p", { className: "timeline-muted", role: "status", children: t('emptyReports') }), latest === undefined ? null : (_jsx(Button, { onClick: () => {
                            update({
                                level: latest.level,
                                anchor: Math.max(latest.end, latest.start + 1),
                                historyReport,
                                scrollMs: 0,
                                zoom: null,
                            });
                            scroll.current?.focus({ preventScroll: true });
                        }, children: t('jumpToLastReport') }))] })) : null] }));
}
//# sourceMappingURL=Schedule.js.map