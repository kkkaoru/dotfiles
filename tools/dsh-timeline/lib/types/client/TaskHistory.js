import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState } from 'react';
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives';
import { formatProgress, formatWeight } from "./Progress.js";
import { statusTones } from "./status.js";
import { Markdown } from "./Markdown.js";
/** Read-only revisions stay folded and unmounted until the user opens them. */
export function TaskHistory({ task, decimals, locale = 'en', t, }) {
    const [open, setOpen] = useState(false);
    return (_jsxs("details", { className: "timeline-task-history", open: open, onToggle: (event) => { setOpen(event.currentTarget.open); }, children: [_jsxs("summary", { children: [t('taskHistory'), " ", _jsx("span", { className: "timeline-tab-count", children: task.history.length })] }), !open ? null : task.history.length === 0 ? (_jsx("p", { className: "timeline-muted", children: t('emptyTaskHistory') })) : (_jsx("ol", { className: "timeline-annotation-list", children: task.history.toReversed().map((revision, index) => (_jsxs("li", { className: "timeline-annotation", children: [_jsxs("div", { className: "timeline-annotation-heading", children: [_jsx("time", { dateTime: new Date(revision.at).toISOString(), children: new Date(revision.at).toLocaleString(locale) }), _jsx(Tag, { tone: statusTones[revision.status], children: t(revision.status) })] }), revision.title === task.title ? null : _jsx("p", { children: revision.title }), _jsxs("dl", { className: "timeline-task-metrics", children: [_jsxs("div", { children: [_jsx("dt", { children: t('progress') }), _jsxs("dd", { children: [revision.previousProgress === null ||
                                                    formatProgress(revision.previousProgress, decimals) === formatProgress(revision.progress, decimals)
                                                    ? ''
                                                    : `${formatProgress(revision.previousProgress, decimals)}% → `, formatProgress(revision.progress, decimals), "%"] })] }), _jsxs("div", { children: [_jsx("dt", { children: t('durationWeight') }), _jsx("dd", { children: formatWeight(revision.weight) })] })] }), revision.description ? _jsx(Markdown, { text: revision.description, t: t }) : null, revision.note ? _jsx(Markdown, { text: revision.note, t: t }) : null, revision.details ? _jsx(Markdown, { text: revision.details, t: t }) : null] }, task.history.length - index))) }))] }));
}
//# sourceMappingURL=TaskHistory.js.map