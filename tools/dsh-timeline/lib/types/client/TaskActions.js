import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from 'react';
import { Button, IconCheckOutlineRegular, IconChevronsUpDownOutlineRegular, IconListPenOutlineRegular, IconPauseOutlineRegular, IconPlayOutlineRegular, IconQueueOutlineRegular, Menu, Tooltip, } from '@deepseek-ai/dsh-client-ui-primitives';
import { priorities } from "../records.js";
import { CONTROL_WAIT_MS, latestControl, pendingControl } from "../controls.js";
import { prioritiesOf } from "../tasks.js";
/** Express user intent without editing agent-owned progress optimistically. */
export function TaskActions({ tree, task, status, playback, request, setPriority, annotate, annotationOpen = false, t, children, }) {
    const sending = useRef(false);
    const [message, setMessage] = useState(null);
    const [busy, setBusy] = useState(false);
    const [menu, setMenu] = useState(false);
    const updatedAt = task?.updatedAt ?? Math.max(tree.createdAt, ...tree.tasks.map(task => task.updatedAt));
    useEffect(() => {
        setMessage(null);
    }, [status, updatedAt]);
    const wholePlan = task === undefined;
    const parentPriority = task?.parent == null ? null : (prioritiesOf(tree.tasks).get(task.parent) ?? null);
    const priority = task?.priority ?? parentPriority;
    const target = task === undefined
        ? { kind: 'tree', tree: tree.id }
        : { kind: 'task', tree: tree.id, task: task.id };
    const receipt = pendingControl(playback.annotations, target, playback.trees, playback.now) ??
        latestControl(playback.annotations, target);
    const control = receipt?.control;
    const unconfirmed = control?.outcome === null;
    const waiting = receipt !== undefined && unconfirmed && playback.now - receipt.createdAt < CONTROL_WAIT_MS;
    const retry = unconfirmed || control?.outcome?.status === 'answered';
    const available = status !== 'done' && status !== 'retired' && tree.tasks.some(task => task.status !== 'retired');
    const perform = async (operation, priority = false) => {
        if (sending.current)
            return;
        sending.current = true;
        setBusy(true);
        setMessage(null);
        try {
            await operation();
        }
        catch {
            setMessage(priority ? 'prioritySaveFailed' : 'taskRequestFailed');
        }
        finally {
            sending.current = false;
            setBusy(false);
        }
    };
    const action = retry ? control.action : status === 'active' ? 'pause' : 'resume';
    const requesting = status !== 'done' && !waiting && !retry;
    const text = status === 'done'
        ? t('taskCompleted')
        : waiting
            ? t(action === 'pause' ? 'pausePending' : 'resumePending')
            : retry
                ? t(action === 'pause' ? 'retryPause' : 'retryResume')
                : t(action === 'pause' ? 'pauseTask' : 'resumeTask');
    // The whole-tree button keeps short visible text; its accessible name also names the tree.
    const label = wholePlan && requesting ? t(action === 'pause' ? 'pausePlan' : 'resumePlan') : text;
    const playbackButton = (_jsxs(Button, { className: wholePlan ? 'timeline-playback' : 'timeline-task-action', "data-action": status === 'done' ? 'done' : action, "data-pending": waiting, "aria-label": label, disabled: busy || !available || waiting, onClick: () => {
            void perform(() => request({ action, tree, ...(task === undefined ? {} : { task }) }));
        }, children: [status === 'done' ? (_jsx(IconCheckOutlineRegular, { size: 18 })) : action === 'pause' ? (_jsx(IconPauseOutlineRegular, { size: 18 })) : (_jsx(IconPlayOutlineRegular, { size: 18 })), _jsx("span", { children: text })] }));
    const playbackControl = (_jsx(Tooltip, { label: busy
            ? t('sendingTaskRequest')
            : waiting
                ? `${label} · ${t(control.delivery === 'unknown' ? 'controlDeliveryUnknown' : 'controlWaitingHint')}`
                : retry
                    ? `${label} · ${t('controlUnconfirmedHint')}`
                    : `${label} · ${t('taskControlsHint')}`, side: "top", portal: true, children: _jsx("span", { className: "timeline-playback-anchor", tabIndex: waiting ? 0 : undefined, role: waiting ? 'group' : undefined, "aria-label": waiting ? label : undefined, children: playbackButton }) }));
    return (_jsxs("div", { className: wholePlan ? 'timeline-plan-controls' : 'timeline-task-controls', children: [wholePlan ? (_jsxs("div", { className: "timeline-overall", role: available ? 'group' : undefined, "aria-label": available ? t('taskControls') : undefined, "aria-busy": busy || waiting, children: [available ? playbackControl : null, children] })) : (_jsxs("div", { className: "timeline-task-grid", role: "group", "aria-label": t('taskControls'), "aria-busy": busy || waiting, children: [_jsx(Menu, { open: menu, onClose: () => { setMenu(false); }, side: "top", portal: true, compact: true, autoFocus: true, className: "timeline-priority-menu", selectedId: task.priority ?? 'none', anchor: _jsxs(Button, { className: "timeline-task-action timeline-priority-trigger", "aria-label": `${t('priority')}: ${priority ?? t('noPriority')}`, title: t('priorityHint'), "aria-haspopup": "menu", "aria-expanded": menu, disabled: busy || status === 'retired', onClick: () => { setMenu(!menu); }, children: [_jsx(IconQueueOutlineRegular, { size: 16 }), _jsxs("span", { className: "timeline-priority-title", children: [t('priority'), ":"] }), _jsx("span", { className: "timeline-priority-badge", "data-priority": priority ?? 'none', children: priority ?? t('noPriority') }), _jsx(IconChevronsUpDownOutlineRegular, { size: 12 })] }), items: [
                            ...priorities.map(value => ({
                                id: value,
                                label: (_jsxs("span", { className: "timeline-priority-option", children: [_jsx("span", { className: "timeline-priority-badge", "data-priority": value, children: value }), t(`priority${value}`)] })),
                            })),
                            {
                                id: 'none',
                                label: parentPriority === null ? t('noPriority') : `${t('inheritedPriority')}: ${parentPriority}`,
                            },
                        ], onSelect: (value) => {
                            setMenu(false);
                            const priority = priorities.find(item => item === value) ?? null;
                            if (priority !== task.priority && setPriority !== undefined)
                                void perform(() => setPriority(priority), true);
                        } }), playbackControl, _jsxs(Button, { className: "timeline-task-action", "aria-label": t('addAnnotation'), "aria-pressed": annotationOpen, "aria-expanded": annotationOpen, disabled: busy || status === 'retired', onClick: annotate, children: [_jsx(IconListPenOutlineRegular, { size: 18 }), _jsx("span", { children: t('addAnnotation') })] })] })), message !== null ? (_jsx("small", { className: "timeline-error", role: "alert", children: t(message) })) : null] }));
}
//# sourceMappingURL=TaskActions.js.map