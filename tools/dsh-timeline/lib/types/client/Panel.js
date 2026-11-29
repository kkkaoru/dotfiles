import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useId, useLayoutEffect, useRef } from 'react';
import { defaultReportCadence } from "../policy.js";
import { emptyDraft } from "./store.js";
import { Schedule } from "./Schedule.js";
import { TaskTree } from "./TaskTree.js";
import { Details } from "./Details.js";
import { DiscussionHistory } from "./Annotations.js";
/** Read the shared committed view; this panel owns only viewing choices. */
export function Panel({ sessionId, useProjection, useStore, actions, useClock, useLocale, useSettings, t, useSession, requestTask, setPriority, annotate, useTabInfo, useSelection, consumeSelection, importTree, removeTree, }) {
    const id = useId();
    const locale = useLocale(value => value.active);
    const container = useRef(null);
    const restore = useRef(null);
    const view = useProjection('timeline');
    const settings = useSettings(value => value.value);
    const state = useStore(value => value);
    const now = useClock(value => value);
    const playback = { annotations: view?.annotations ?? [], trees: view?.trees ?? [], now };
    const running = useSession(value => value.running);
    const selection = useSelection(value => (value === sessionId ? value : null));
    useLayoutEffect(() => {
        if (selection === null)
            return;
        actions.update({ tree: null, tab: 'tasks', details: { tasks: [], timeline: [] } });
        consumeSelection();
    }, [selection]);
    const tabInfo = useTabInfo();
    const pages = state.details[state.tab];
    const page = pages.at(-1);
    const draftKey = JSON.stringify(page?.target);
    useLayoutEffect(() => {
        const root = container.current;
        const page = restore.current;
        if (root === null || page === null)
            return;
        restore.current = null;
        const target = page.target;
        const control = target === null
            ? root.querySelector('[data-detail-back]')
            : [...root.querySelectorAll('[data-task-id],[data-report-id]')].find(button => target.kind === 'task'
                ? button.dataset.taskId === target.task && button.dataset.treeId === target.tree
                : button.dataset.reportId === target.report);
        // Child links return inside their disclosure; focus must not change the saved time position.
        control?.closest('details')?.setAttribute('open', '');
        (root.querySelector('.timeline-detail-scroll') ?? root).scrollTop = page.scrollTop;
        (control ?? root.querySelector('[role=tabpanel]'))?.focus({ preventScroll: true });
    }, [pages]);
    const open = (target) => {
        // Detail links exist only while the panel is mounted.
        // oxlint-disable-next-line typescript/no-non-null-assertion
        const root = container.current;
        restore.current = { scrollTop: 0, target: null };
        actions.update({
            details: {
                ...state.details,
                [state.tab]: [
                    ...pages,
                    {
                        target,
                        scrollTop: (root.querySelector('.timeline-detail-scroll') ?? root).scrollTop,
                    },
                ],
            },
        });
    };
    const back = (previous) => {
        restore.current = previous;
        actions.update({ details: { ...state.details, [state.tab]: pages.slice(0, -1) } });
    };
    const tabIds = ['tasks', 'timeline'];
    return (_jsxs("div", { className: "dsh-timeline", "data-detail": page?.target.kind, ref: container, "data-timeline-dock-open": tabInfo.sidebar.expanded && tabInfo.tab.visible, children: [_jsx("header", { className: "timeline-panel-header", children: _jsxs("span", { children: [_jsx("strong", { children: t('title') }), _jsx("small", { children: t('guide') })] }) }), _jsx("div", { className: "timeline-tabs", role: "tablist", "aria-label": t('title'), children: tabIds.map(tab => (_jsxs("button", { id: `${id}-${tab}`, "data-tab": tab, role: "tab", type: "button", "aria-selected": state.tab === tab, "aria-controls": `${id}-content`, tabIndex: state.tab === tab ? 0 : -1, onClick: () => { actions.update({ tab }); }, onKeyDown: (event) => {
                        const index = tabIds.indexOf(tab);
                        const next = event.key === 'Home'
                            ? tabIds[0]
                            : event.key === 'End'
                                ? tabIds[1]
                                : event.key === 'ArrowRight' || event.key === 'ArrowLeft'
                                    ? tabIds[(index + 1) % tabIds.length]
                                    : undefined;
                        if (next === undefined)
                            return;
                        event.preventDefault();
                        actions.update({ tab: next });
                        event.currentTarget.parentElement
                            ?.querySelector(`[data-tab="${next}"]`)
                            ?.focus();
                    }, children: [t(tab === 'tasks' ? 'tasks' : 'reports'), tab === 'timeline' && view !== undefined ? (_jsx("span", { className: "timeline-tab-count", "aria-hidden": "true", children: view.reports.filter(report => report.source !== 'no-activity').length })) : null] }, tab))) }), view === undefined ? (_jsx("p", { role: "status", children: t('loading') })) : (_jsxs("div", { role: "tabpanel", id: `${id}-content`, "aria-labelledby": `${id}-${state.tab}`, tabIndex: 0, children: [page !== undefined ? (_jsx(Details, { locale: locale, view: view, target: page.target, decimals: settings?.progressDecimals ?? 2, back: () => { back(page); }, open: open, requestTask: requestTask, playback: playback, setPriority: setPriority, annotate: annotate, annotationDraft: {
                            draft: state.drafts[draftKey] ?? emptyDraft,
                            update: (patch) => { actions.draft(draftKey, patch); },
                        }, t: t })) : state.tab === 'tasks' ? (_jsx(TaskTree, { sessionId: sessionId, view: view, state: state, now: now, decimals: settings?.progressDecimals ?? 2, segmented: settings?.segmentedProgress ?? true, update: actions.update, toggle: actions.toggle, openTask: (tree, task) => { open({ kind: 'task', tree, task }); }, requestTask: requestTask, playback: playback, running: running, importTree: importTree, removeTree: async (tree) => {
                            const result = await removeTree(tree);
                            actions.forgetTree(tree);
                            return result;
                        }, t: t })) : (_jsxs(_Fragment, { children: [settings?.reportsEnabled === false ? (_jsx("p", { className: "timeline-notice", role: "status", children: t('reportsDisabled') })) : null, view.error ? (_jsxs("p", { className: "timeline-error", role: "alert", children: [t('failed'), " ", view.error] })) : null, _jsx(Schedule, { locale: locale, cadence: settings ?? defaultReportCadence, view: view, state: state, now: now, update: actions.update, openReport: (report) => { open({ kind: 'report', report }); }, t: t })] })), page === undefined ? (_jsx(DiscussionHistory, { locale: locale, view: view, open: state.historyOpen, onToggle: (historyOpen) => { actions.update({ historyOpen }); }, t: t })) : null] }))] }));
}
//# sourceMappingURL=Panel.js.map