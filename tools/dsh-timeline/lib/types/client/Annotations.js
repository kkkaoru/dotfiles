import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useEffect, useId, useRef, useState } from 'react';
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives';
import { newId } from "../records.js";
import { formatPeriod, savedPeriod } from "../periods.js";
import { Markdown } from "./Markdown.js";
import { emptyDraft } from "./store.js";
/** Use the session-owned draft when mounted in the Timeline panel. */
export function useAnnotationDraft(control) {
    const [draft, setDraft] = useState(emptyDraft);
    return control ?? { draft, update: (patch) => { setDraft(current => ({ ...current, ...patch })); } };
}
const controlStatuses = {
    applied: { labelKey: 'controlApplied', tone: 'success' },
    completed: { labelKey: 'taskCompleted', tone: 'success' },
    unavailable: { labelKey: 'controlUnavailable', tone: 'warning' },
    answered: { labelKey: 'controlAnswered', tone: 'warning' },
    superseded: { labelKey: 'controlSuperseded', tone: 'neutral' },
    waiting: { labelKey: 'controlWaiting', tone: 'info' },
    unknown: { labelKey: 'controlDeliveryUnknown', tone: 'warning' },
};
function annotationStatus(annotation) {
    if (annotation.control !== undefined)
        return controlStatuses[annotation.control.outcome?.status ??
            (annotation.control.delivery === 'unknown' ? 'unknown' : 'waiting')];
    return annotation.reply === null
        ? { labelKey: 'annotationOpen', tone: 'info' }
        : { labelKey: 'annotationResolved', tone: 'success' };
}
/** Append-only user feedback with one agent resolution. */
export function Annotations({ annotations, locale = 'en', targetTitle, t, }) {
    const label = useId();
    return (_jsxs("section", { className: "timeline-annotations", "aria-labelledby": label, children: [_jsxs("h3", { id: label, children: [t('annotations'), " ", _jsx("span", { className: "timeline-muted", children: annotations.length })] }), annotations.length === 0 ? (_jsx("p", { className: "timeline-muted", children: t('emptyAnnotations') })) : (_jsx("ol", { className: "timeline-annotation-list", "aria-live": "polite", children: annotations.map(annotation => (_jsxs("li", { className: "timeline-annotation", "data-resolved": annotation.reply !== null, children: [targetTitle === undefined ? null : (_jsx("p", { className: "timeline-annotation-target", children: targetTitle(annotation.target) })), _jsxs("div", { className: "timeline-annotation-heading", children: [_jsx("strong", { children: t(annotation.control === undefined ? 'annotationUser' : 'controlRequest') }), _jsx("time", { dateTime: new Date(annotation.createdAt).toISOString(), children: new Date(annotation.createdAt).toLocaleString(locale) }), _jsx(Tag, { tone: annotationStatus(annotation).tone, children: t(annotationStatus(annotation).labelKey) })] }), _jsx(Markdown, { text: annotation.text, t: t }), annotation.reply === null ? null : (_jsxs("div", { className: "timeline-annotation-reply", children: [_jsxs("div", { className: "timeline-annotation-heading", children: [_jsx("strong", { children: t('annotationAgent') }), _jsx("time", { dateTime: new Date(annotation.reply.createdAt).toISOString(), children: new Date(annotation.reply.createdAt).toLocaleString(locale) })] }), _jsx(Markdown, { text: annotation.reply.text, t: t })] }))] }, annotation.id))) }))] }));
}
/** One read-only Session history shared by the main pages; collapsed content stays unmounted. */
export function DiscussionHistory({ view, locale = 'en', open, onToggle, t, }) {
    if (view.annotations.length === 0)
        return null;
    return (_jsxs("details", { className: "timeline-discussion-history", open: open, onToggle: (event) => {
            if (event.currentTarget.open !== open)
                onToggle(event.currentTarget.open);
        }, children: [_jsxs("summary", { children: [t('discussionHistory'), " ", _jsx("span", { className: "timeline-tab-count", children: view.annotations.length })] }), open ? (_jsx(Annotations, { locale: locale, annotations: view.annotations, targetTitle: (target) => {
                    if (target.kind === 'report') {
                        const report = view.reports.find(item => item.id === target.report);
                        return report === undefined ? (t('detailUnavailable')) : (_jsxs(_Fragment, { children: [t('levelSummary', { level: report.level + 1, period: formatPeriod(savedPeriod(report) ?? report.end - report.start) }), ": ", new Date(report.start).toLocaleString(locale), " \u2013 ", new Date(report.end).toLocaleString(locale)] }));
                    }
                    const tree = view.trees.find(item => item.id === target.tree);
                    return target.kind === 'tree'
                        ? `${t('tasks')}: ${tree?.title ?? t('detailUnavailable')}`
                        : `${tree?.title ?? ''} · ${tree?.tasks.find(item => item.id === target.task)?.title ?? t('detailUnavailable')}`;
                }, t: t })) : null] }));
}
/** Edit a discussion draft and retain the same identity across failed saves. */
export function AnnotationEditor({ target, draft: { open, text, id, busy, messageKey }, update, save, t, }) {
    const label = useId();
    const input = useRef(null);
    const sending = useRef(false);
    useEffect(() => {
        if (open)
            input.current?.focus();
    }, [open]);
    const submit = async (event) => {
        event.preventDefault();
        if (sending.current || busy || !text.trim())
            return;
        sending.current = true;
        const identity = id ?? newId('note');
        update({ id: identity, busy: true, messageKey: null });
        try {
            const result = await save({ id: identity, target, text: text.trim() });
            update({ ...emptyDraft, messageKey: result.notified ? 'annotationSaved' : 'annotationNotifyFailed' });
        }
        catch {
            update({ busy: false, messageKey: 'annotationSaveFailed' });
        }
        finally {
            sending.current = false;
        }
    };
    return (_jsxs(_Fragment, { children: [open ? (_jsxs("form", { className: "timeline-annotation-editor", onSubmit: (event) => {
                    void submit(event);
                }, "aria-busy": busy, children: [_jsx("label", { htmlFor: `${label}-input`, children: t('addAnnotation') }), _jsx("textarea", { id: `${label}-input`, ref: input, value: text, maxLength: 4000, rows: 4, placeholder: t('annotationPlaceholder'), disabled: busy, onChange: (event) => {
                            update({ text: event.currentTarget.value, id: null, messageKey: null });
                        } }), _jsxs("div", { children: [_jsxs("span", { className: "timeline-annotation-count", children: [text.length, " / 4,000"] }), _jsx(Button, { type: "button", disabled: busy, onClick: () => { update(emptyDraft); }, children: t('cancelAnnotation') }), _jsx(Button, { type: "submit", disabled: busy || !text.trim(), children: t('saveAnnotation') })] })] })) : null, messageKey === null ? null : (_jsx("p", { className: messageKey === 'annotationSaveFailed' ? 'timeline-error' : 'timeline-muted', role: messageKey === 'annotationSaveFailed' ? 'alert' : 'status', children: t(messageKey) }))] }));
}
//# sourceMappingURL=Annotations.js.map