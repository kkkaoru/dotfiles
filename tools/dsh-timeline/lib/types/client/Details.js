import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { Button, IconQuestionOutlineRegular, Tag, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives';
import { measureAll } from "../tasks.js";
import { ReportDetails } from "./ReportDetails.js";
import { statusTones } from "./status.js";
import { formatProgress, formatWeight } from "./Progress.js";
import { DetailHeader } from "./DetailHeader.js";
import { TaskActions } from "./TaskActions.js";
import { TaskHistory } from "./TaskHistory.js";
import { Markdown } from "./Markdown.js";
import { AnnotationEditor, Annotations, useAnnotationDraft } from "./Annotations.js";
/** The active Task Tree or Timeline tab owns this detail page and its return history. */
export function Details({ view, locale = 'en', target, decimals, back, open, requestTask, playback, setPriority, annotate, annotationDraft, t, }) {
    return (_jsx("div", { className: "timeline-detail-page", children: target.kind === 'report' ? (_jsx(ReportDetails, { locale: locale, view: view, reportId: target.report, openReport: (report) => { open({ kind: 'report', report }); }, t: t, back: back, annotate: annotate, annotationDraft: annotationDraft }, target.report)) : (_jsx(TaskDetails, { locale: locale, view: view, target: target, decimals: decimals, back: back, requestTask: requestTask, playback: playback, setPriority: setPriority, annotate: annotate, annotationDraft: annotationDraft, t: t }, `${target.tree}:${target.task}`)) }));
}
function TaskDetails({ view, locale = 'en', target, decimals, back, requestTask, playback, setPriority, annotate, annotationDraft, t, }) {
    const draft = useAnnotationDraft(annotationDraft);
    const noteOpen = draft.draft.open;
    const tree = view.trees.find(tree => tree.id === target.tree);
    const task = tree?.tasks.find(task => task.id === target.task);
    if (tree === undefined || task === undefined)
        return (_jsxs(_Fragment, { children: [_jsx(DetailHeader, { title: t('details'), back: back, t: t }), _jsx("p", { role: "status", children: t('detailUnavailable') })] }));
    const measure = measureAll(tree.tasks).get(task.id);
    const group = tree.tasks.some(child => child.parent === task.id && child.status !== 'retired');
    return (_jsxs("article", { className: "timeline-detail-layout", "aria-label": t('details'), children: [_jsx(DetailHeader, { title: task.title, back: back, t: t, children: _jsx(Tag, { tone: statusTones[measure?.status ?? task.status], children: t(measure?.status ?? task.status) }) }), _jsxs("div", { className: "timeline-detail-scroll", children: [_jsx("p", { className: "timeline-eyebrow", children: tree.title }), task.description ? _jsx(Markdown, { text: task.description, t: t }) : null, task.note ? _jsx(Markdown, { text: task.note, t: t }) : null, _jsxs("dl", { className: "timeline-task-metrics", children: [_jsxs("div", { children: [_jsx("dt", { children: t('progress') }), _jsxs("dd", { children: [formatProgress(measure?.progress ?? 0, decimals), "%"] })] }), _jsxs("div", { children: [_jsxs("dt", { children: [t('durationWeight'), _jsx(Tooltip, { label: t('weightHint'), side: "top", maxWidth: 320, portal: true, openOnClick: true, children: _jsx(Button, { className: "timeline-icon-button timeline-estimate-help", "aria-label": t('weightHint'), children: _jsx(IconQuestionOutlineRegular, { size: 14 }) }) })] }), _jsx("dd", { children: formatWeight(task.timeShare) })] }), group ? null : (_jsxs("div", { children: [_jsx("dt", { children: t('completedUnits') }), _jsxs("dd", { children: [task.done[0], " / ", task.done[1]] })] }))] }), task.details ? _jsx(Markdown, { text: task.details, t: t }) : null, _jsx(Annotations, { locale: locale, annotations: view.annotations.filter(annotation => annotation.target.kind === 'task' &&
                            annotation.target.tree === tree.id &&
                            annotation.target.task === task.id), t: t }), _jsx(TaskHistory, { locale: locale, task: task, decimals: decimals, t: t })] }), _jsxs("footer", { className: "timeline-detail-actions", children: [_jsx(AnnotationEditor, { target: { kind: 'task', tree: tree.id, task: task.id }, ...draft, save: annotate, t: t }), _jsx(TaskActions, { playback: playback, tree: tree, task: task, status: measure?.status ?? task.status, request: requestTask, setPriority: priority => setPriority({ tree: tree.id, task: task.id, priority }), annotationOpen: noteOpen, annotate: () => { draft.update({ open: !noteOpen }); }, t: t }, `${tree.id}:${task.id}`)] })] }));
}
//# sourceMappingURL=Details.js.map