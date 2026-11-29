import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useMemo, useRef, useState } from 'react';
import { Button, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconChevronLeftOutlineRegular, IconEllipsisOutlineRegular, IconDownloadOutlineRegular, IconPlusOutlineRegular, IconTrashOutlineRegular, IconQuestionOutlineRegular, Menu, Tag, Tooltip, } from '@deepseek-ai/dsh-client-ui-primitives';
import { measureAll, prioritiesOf } from "../tasks.js";
import { Progress, formatProgress } from "./Progress.js";
import { MINUTE_MS } from "../policy.js";
import { formatDuration } from "../periods.js";
import { statusTones } from "./status.js";
import { TaskActions } from "./TaskActions.js";
import { TreeTransfer, exportTree } from "./TreeTransfer.js";
/** Whole minutes in the units of formatDuration; less than one minute reads `<1m`. */
function formatMinutes(minutes) {
    return minutes < 1 ? '<1m' : minutes < 60 ? `${minutes}m` : formatDuration(minutes * MINUTE_MS);
}
/** Expandable task hierarchy with host-native semantic status tags. */
export function TaskTree({ sessionId, view, state, now, decimals, segmented = true, update, toggle, openTask, requestTask, playback, running, importTree, removeTree, t, }) {
    const menuButton = useRef(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [transfer, setTransfer] = useState(null);
    const [deleteTarget, setDeleteTarget] = useState();
    const [message, setMessage] = useState(null);
    const tree = view.trees.find(item => item.id === (state.tree ?? view.activeTreeId));
    const missing = state.tree !== null && tree === undefined;
    const treeIndex = view.trees.findIndex(item => item.id === tree?.id);
    // Paging needs another tree, or a way to reach the only tree when none is shown.
    const single = view.trees.length === 1 && tree !== undefined;
    const previous = view.trees[treeIndex - 1];
    const next = view.trees[treeIndex + 1];
    const select = (tree) => {
        update({ tree: tree.id });
        setMenuOpen(false);
    };
    const measures = useMemo(() => measureAll(tree?.tasks ?? [], segmented), [tree, segmented]);
    const priorities = useMemo(() => prioritiesOf(tree?.tasks ?? []), [tree]);
    const parents = useMemo(() => new Set(tree?.tasks.filter(task => task.status !== 'retired').map(task => task.parent)), [tree]);
    const overall = measures.get(null);
    const leaves = tree?.tasks.filter(item => item.status !== 'retired' && !parents.has(item.id)) ?? [];
    const done = leaves.filter(item => item.status === 'done').length;
    const working = overall?.status === 'active' && running;
    const observedAt = !working && tree !== undefined
        ? Math.max(tree.createdAt, ...tree.tasks.map(item => item.updatedAt))
        : now;
    const elapsed = tree === undefined ? 0 : Math.max(0, observedAt - tree.createdAt);
    const remaining = overall === undefined || overall.progress <= 0
        ? null
        : (elapsed * (1 - overall.progress)) / overall.progress;
    const remainingText = remaining === null ? t('unknown') : `≈${formatMinutes(Math.max(1, Math.round(remaining / MINUTE_MS)))}`;
    const estimateHint = `${t('estimateCalculated')}: ${remainingText}\n\n${t('estimateHint')}`;
    const collapsed = tree !== undefined && Object.hasOwn(state.collapsed, tree.id) ? state.collapsed[tree.id] : undefined;
    const rows = (parent) => tree?.tasks
        .filter(item => item.parent === parent && item.status !== 'retired')
        .map((item) => {
        // Rows are reached through the same non-retired branches as measureAll.
        // oxlint-disable-next-line typescript/no-non-null-assertion
        const measure = measures.get(item.id);
        const nested = parents.has(item.id);
        const expanded = !collapsed?.includes(item.id);
        const status = measure.status;
        const priority = priorities.get(item.id) ?? null;
        return (_jsxs("li", { children: [_jsxs("div", { className: "timeline-task", "data-status": status, children: [nested ? (_jsx("button", { className: "timeline-disclosure", "aria-label": item.title, "aria-expanded": expanded, onClick: () => { toggle(tree.id, item.id); }, children: _jsx("span", { className: "timeline-caret", "data-expanded": expanded, children: _jsx(IconChevronRightOutlineRegular, { size: 14 }) }) })) : (_jsx("span", { className: "timeline-leaf", "data-status": status, "aria-hidden": "true", children: status === 'done' ? (_jsx(IconCheckOutlineRegular, { size: 14 })) : (_jsx("span", { className: "timeline-status-dot" })) })), _jsxs("button", { className: "timeline-task-title", "data-tree-id": tree.id, "data-task-id": item.id, onClick: () => { openTask(tree.id, item.id); }, children: [_jsx("span", { children: item.title }), _jsxs("small", { children: [_jsx(Tag, { tone: statusTones[status], children: t(status) }), priority === null ? null : (_jsx("span", { className: "timeline-priority-badge", "data-priority": priority, children: priority })), item.note ? _jsx("span", { className: "timeline-task-note", children: item.note }) : null] })] }), _jsx(Progress, { label: `${item.title} ${t('progress')}`, value: measure.progress, status: status, decimals: decimals, parts: measure.parts, t: t }), _jsxs("span", { className: "timeline-percent", children: [formatProgress(measure.progress, decimals), "%"] })] }), nested && expanded ? _jsx("ul", { children: rows(item.id) }) : null] }, item.id));
    });
    return (_jsxs("section", { className: "timeline-task-tree", "aria-label": t('tasks'), children: [_jsxs("nav", { className: "timeline-tree-navigation", "aria-label": t('taskTreeChoice'), "data-single": single || undefined, children: [view.trees.length === 0 || missing ? null : (_jsxs(_Fragment, { children: [single ? null : (_jsx(Button, { className: "timeline-icon-button", "aria-label": t('previousTree'), title: t('previousTree'), disabled: previous === undefined, onClick: previous === undefined ? undefined : () => { select(previous); }, children: _jsx(IconChevronLeftOutlineRegular, { size: 18 }) })), _jsxs("div", { className: "timeline-tree-label", children: [_jsx("div", { className: "timeline-tree-picker", children: _jsx("select", { "aria-label": t('taskTreeChoice'), value: tree?.id ?? '', onChange: (event) => {
                                                const selected = view.trees.find(item => item.id === event.currentTarget.value);
                                                if (selected !== undefined)
                                                    select(selected);
                                            }, children: view.trees.map(item => (_jsx("option", { value: item.id, children: item.title }, item.id))) }) }), single ? null : (_jsxs("small", { children: [treeIndex + 1, " / ", view.trees.length] }))] }), single ? null : (_jsx(Button, { className: "timeline-icon-button", "aria-label": t('nextTree'), title: t('nextTree'), disabled: next === undefined, onClick: next === undefined ? undefined : () => { select(next); }, children: _jsx(IconChevronRightOutlineRegular, { size: 18 }) }))] })), _jsx("div", { className: "timeline-tree-actions", children: _jsx(Menu, { open: menuOpen, onClose: () => { setMenuOpen(false); }, align: "end", portal: true, compact: true, autoFocus: true, anchor: _jsx(Button, { ref: menuButton, className: "timeline-icon-button", "aria-label": t('treeActions'), title: t('treeActions'), "aria-haspopup": "menu", "aria-expanded": menuOpen, onClick: () => { setMenuOpen(!menuOpen); }, children: _jsx(IconEllipsisOutlineRegular, { size: 18 }) }), items: [
                                ...(tree?.tasks.some(task => parents.has(task.id))
                                    ? [
                                        {
                                            id: 'expand',
                                            label: t('expandAll'),
                                            icon: _jsx(IconChevronDownOutlineRegular, { size: 16 }),
                                        },
                                        {
                                            id: 'collapse',
                                            label: t('collapseAll'),
                                            icon: _jsx(IconChevronRightOutlineRegular, { size: 16 }),
                                        },
                                    ]
                                    : []),
                                {
                                    id: 'import',
                                    label: t('importTree'),
                                    icon: _jsx(IconPlusOutlineRegular, { size: 16 }),
                                    disabled: running,
                                },
                                ...(tree === undefined
                                    ? []
                                    : [
                                        {
                                            id: 'export',
                                            label: t('exportTree'),
                                            icon: _jsx(IconDownloadOutlineRegular, { size: 16 }),
                                        },
                                        {
                                            id: 'remove',
                                            label: t('deleteTree'),
                                            icon: _jsx(IconTrashOutlineRegular, { size: 16 }),
                                            danger: true,
                                            disabled: running,
                                        },
                                    ]),
                            ], onSelect: (id) => {
                                setMenuOpen(false);
                                setMessage(null);
                                if (id === 'import' || id === 'remove') {
                                    menuButton.current?.focus({ preventScroll: true });
                                    if (id === 'remove')
                                        setDeleteTarget(tree);
                                    setTransfer(id);
                                    return;
                                }
                                // Every remaining menu item is registered only for a selected tree.
                                // oxlint-disable-next-line typescript/no-non-null-assertion
                                const selected = tree;
                                if (id === 'export') {
                                    try {
                                        exportTree(selected, view.annotations, sessionId);
                                    }
                                    catch (error) {
                                        setMessage(error instanceof Error ? error.message : t('treeTransferFailed'));
                                    }
                                    return;
                                }
                                update({
                                    collapsed: {
                                        ...state.collapsed,
                                        [selected.id]: id === 'expand'
                                            ? []
                                            : selected.tasks.filter(task => parents.has(task.id)).map(task => task.id),
                                    },
                                });
                                setMenuOpen(false);
                            } }) })] }), message === null ? null : (_jsx("p", { className: "timeline-error", role: "alert", children: message })), _jsx(TreeTransfer, { sessionId: sessionId, mode: transfer, tree: transfer === 'remove'
                    ? (view.trees.find(item => item.id === deleteTarget?.id) ?? deleteTarget)
                    : tree, view: view, running: running, decimals: decimals, t: t, close: () => { setTransfer(null); }, importTree: importTree, removeTree: removeTree, imported: (id, warning) => {
                    update({ tree: id, tab: 'tasks', details: { ...state.details, tasks: [] } });
                    setMessage(warning ? t('treeNotifyUnknown') : null);
                }, removed: (warning) => {
                    setMessage(warning ? t('treeNotifyUnknown') : null);
                } }, transfer), tree === undefined ? (_jsx("div", { className: "timeline-empty", children: missing ? (_jsxs(_Fragment, { children: [_jsx("p", { role: "status", children: t('treeUnavailable') }), view.activeTreeId === null ? null : (_jsx(Button, { variant: "outline", onClick: () => { update({ tree: null }); }, children: t('openActiveTree') }))] })) : (_jsxs(_Fragment, { children: [_jsx("p", { children: t('emptyTasks') }), _jsx("p", { className: "timeline-muted", children: t('planHint') }), _jsx(Button, { variant: "outline", disabled: running, title: running ? t('treeIdleRequired') : undefined, onClick: () => { setTransfer('import'); }, children: t('importTree') })] })) })) : (_jsxs(_Fragment, { children: [_jsxs("div", { className: "timeline-overview", "data-status": overall?.status ?? 'pending', children: [_jsxs("div", { className: "timeline-overview-title", children: [_jsx("strong", { children: t('progress') }), _jsx(Tag, { tone: statusTones[overall?.status ?? 'pending'], children: t(overall?.status ?? 'pending') })] }), _jsxs(TaskActions, { playback: playback, tree: tree, status: overall?.status ?? 'pending', request: requestTask, t: t, children: [_jsx(Progress, { label: t('progress'), value: overall?.progress ?? 0, status: overall?.status ?? 'pending', decimals: decimals, parts: overall?.parts, t: t }), _jsxs("strong", { children: [formatProgress(overall?.progress ?? 0, decimals), _jsx("span", { children: "%" })] })] }, tree.id), _jsxs("div", { className: "timeline-task-stats", children: [_jsxs("span", { children: [done, "/", leaves.length, " ", t('leafTasks')] }), _jsxs("span", { children: [t('elapsed'), ": ", formatMinutes(Math.floor(elapsed / MINUTE_MS)), working ? (_jsxs(_Fragment, { children: [' · ', _jsxs("span", { className: "timeline-eta", children: [t('remaining'), ": ", remainingText, _jsx(Tooltip, { label: estimateHint, side: "top", maxWidth: 320, portal: true, openOnClick: true, children: _jsx(Button, { className: "timeline-icon-button timeline-estimate-help", "aria-label": t('estimateHelp'), children: _jsx(IconQuestionOutlineRegular, { size: 14 }) }) })] })] })) : null] })] })] }), _jsx("ul", { className: "timeline-tasks", children: rows(null) })] }))] }));
}
//# sourceMappingURL=TaskTree.js.map