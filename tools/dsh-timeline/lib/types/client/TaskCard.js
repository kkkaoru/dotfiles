import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useId, useMemo } from 'react';
import { Button, DisclosureRow, IconCheckOutlineRegular, IconChevronRightOutlineRegular, IconClockOutlineRegular, IconRightUpOutlineRegular, Tooltip, } from '@deepseek-ai/dsh-client-ui-primitives';
import { z } from 'zod';
import { taskReceiptSchema } from "../records.js";
import { MINUTE_MS } from "../policy.js";
import { formatProgress } from "./Progress.js";
import { TimelineIcon } from "./TimelineIcon.js";
const metadataSchema = z.object({ timeline: taskReceiptSchema.nullable() });
/** Render a fixed saved receipt; pending, rejected and older calls keep their ordinary tool details. */
export function TaskCard({ phase, block, useDisclosure, useSettings, useLocale, openTask, inspect, t, }) {
    const { expanded, toggle } = useDisclosure();
    const descriptionId = useId();
    const locale = useLocale(value => value.active);
    const decimals = useSettings(value => value.value?.progressDecimals ?? 2);
    const receipt = useMemo(() => {
        if (phase !== 'result' || block.isError)
            return null;
        return metadataSchema.safeParse(block.meta).data?.timeline ?? null;
    }, [phase, block]);
    const failed = phase === 'result' && block.isError;
    const pending = phase !== 'result';
    const text = phase === 'result'
        ? block.content
            .filter(item => item.type === 'text')
            .map(item => item.text)
            .join('\n')
        : '';
    const gap = receipt?.previousAt == null ? null : receipt.at - receipt.previousAt;
    const minutes = gap === null ? 0 : Math.floor(gap / MINUTE_MS);
    const hours = Math.floor(minutes / 60);
    const duration = minutes < 1
        ? `< 1 ${t('minutes')}`
        : [hours > 0 ? `${hours} ${t('hours')}` : '', minutes % 60 > 0 ? `${minutes % 60} ${t('minutes')}` : '']
            .filter(Boolean)
            .join(' ');
    const gapLabel = t('taskUpdateGap', { duration });
    const percent = (value) => `${formatProgress(value, decimals)}%`;
    // A change that rounds to the same displayed value shows only that value.
    const change = (before, after) => percent(before) === percent(after) ? percent(after) : `${percent(before)} → ${percent(after)}`;
    return (_jsxs(DisclosureRow, { className: "timeline-tool-update", icon: _jsx(TimelineIcon, { size: 14 }), title: t(failed ? 'taskUpdateFailed' : phase === 'start' ? 'taskUpdatePending' : 'taskUpdate'), open: expanded, expandable: !pending, onToggle: toggle, running: pending, expandOnRowClick: true, collapsedContent: receipt === null ? null : (_jsxs("span", { className: "timeline-tool-summary", children: [_jsx("span", { children: receipt.title }), _jsx("span", { children: change(receipt.before, receipt.after) })] })), headerAccessory: receipt === null ? null : (_jsx(Button, { size: "sm", className: "timeline-card-open", "aria-label": t('openTaskTree'), title: t('openTaskTree'), onClick: () => { openTask(receipt.tree); }, children: _jsx(IconRightUpOutlineRegular, { size: 14 }) })), children: [receipt === null ? (_jsx("pre", { className: failed ? 'timeline-card-failure' : 'timeline-card-raw', children: text })) : (_jsxs("section", { className: "timeline-task-card", "aria-label": receipt.title, "data-increased": receipt.after > receipt.before, children: [_jsxs("header", { className: "timeline-card-heading", children: [_jsxs("strong", { title: receipt.title, children: [_jsx(TimelineIcon, { size: 14 }), _jsx("span", { children: receipt.title })] }), _jsxs("div", { className: "timeline-card-progress", "aria-label": `${t('progress')}: ${change(receipt.before, receipt.after)}`, children: [percent(receipt.before) === percent(receipt.after) ? null : (_jsxs(_Fragment, { children: [_jsxs("strong", { children: [formatProgress(receipt.before, decimals), _jsx("span", { children: "%" })] }), _jsx(IconChevronRightOutlineRegular, { size: 12 })] })), _jsxs("strong", { children: [formatProgress(receipt.after, decimals), _jsx("span", { children: "%" })] })] })] }), _jsxs("div", { className: "timeline-card-meta", children: [_jsx("span", { children: receipt.branch }), _jsxs("span", { title: new Date(receipt.at).toLocaleString(locale), children: [_jsx("time", { dateTime: new Date(receipt.at).toISOString(), children: new Date(receipt.at).toLocaleTimeString(locale, {
                                            hour: '2-digit',
                                            minute: '2-digit',
                                            hour12: false,
                                        }) }), gap !== null && gap >= 0 ? _jsxs(_Fragment, { children: [" \u00B7 ", gapLabel] }) : null] })] }), _jsx("ul", { className: "timeline-card-tasks", children: receipt.tasks.map((task, index) => (_jsx("li", { children: _jsx(Tooltip, { label: `${task.title}\n${t(task.status)}${task.note ? ` · ${task.note}` : ''}`, side: "top", portal: true, delayMs: 500, children: _jsxs("button", { type: "button", className: "timeline-card-task", "data-status": task.status, "aria-label": `${task.title} · ${t(task.status)} · ${change(task.before, task.after)}`, "aria-describedby": task.note ? `${descriptionId}-${index}` : undefined, onClick: () => { openTask(receipt.tree, task.id); }, children: [_jsx("span", { className: "timeline-card-status", "aria-hidden": "true", children: task.status === 'done' ? (_jsx(IconCheckOutlineRegular, { size: 14 })) : task.status === 'active' ? (_jsx(IconClockOutlineRegular, { size: 14 })) : (_jsx("span", { className: "timeline-status-dot" })) }), _jsxs("span", { className: "timeline-card-task-copy", children: [_jsx("span", { children: task.title }), _jsx("span", { id: `${descriptionId}-${index}`, children: task.note })] }), ['blocked', 'paused', 'retired'].includes(task.status) ? (_jsx("span", { className: "timeline-card-state", children: t(task.status) })) : null, _jsxs("span", { className: "timeline-card-task-progress", children: [percent(task.before) === percent(task.after) ? null : (_jsxs(_Fragment, { children: [_jsx("span", { children: percent(task.before) }), _jsx(IconChevronRightOutlineRegular, { size: 10 })] })), _jsx("span", { children: percent(task.after) })] })] }) }) }, task.id))) }), receipt.total > receipt.tasks.length ? (_jsxs("button", { type: "button", className: "timeline-card-more", onClick: () => { openTask(receipt.tree); }, children: [t('taskUpdateMore', { count: receipt.total - receipt.tasks.length }), _jsx(IconRightUpOutlineRegular, { size: 14 })] })) : null] })), receipt !== null || inspect === undefined ? null : (_jsx(Button, { size: "sm", className: "timeline-card-inspect", onClick: inspect, children: t('details') }))] }));
}
//# sourceMappingURL=TaskCard.js.map