import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useMemo, useState } from 'react';
import { Button, IconCloseOutlineRegular, IconRightUpOutlineRegular, Tooltip, } from '@deepseek-ai/dsh-client-ui-primitives';
import { measureAll } from "../tasks.js";
import { Progress, formatProgress } from "./Progress.js";
/** Keep the active plan visible beside the composer using the sidebar's shared view. */
export function TaskDock({ sessionId, useProjection, useStore, actions, useSettings, useSession, toggleSidebar, removeTree, t, }) {
    const view = useProjection('timeline');
    const tree = view?.trees.find(item => item.id === view.activeTreeId);
    const state = useStore(value => value);
    const settings = useSettings(value => value.value);
    const decimals = settings?.progressDecimals ?? 2;
    const segmented = settings?.segmentedProgress ?? true;
    const overall = useMemo(() => measureAll(tree?.tasks ?? [], segmented).get(null), [tree, segmented]);
    const draft = useSession(value => value.blank &&
        !value.running &&
        !value.awaitingFirstTurn &&
        value.pendingSubmissions.length === 0);
    const [removing, setRemoving] = useState(false);
    const [failed, setFailed] = useState();
    const removeFailed = failed?.sessionId === sessionId && failed.tree === tree?.id;
    const showingTree = tree !== undefined &&
        (state.tree ?? view?.activeTreeId) === tree.id &&
        state.tab === 'tasks' &&
        state.details.tasks.length === 0;
    const toggle = (tree) => {
        actions.update({
            tree: tree.id,
            tab: 'tasks',
            details: { ...state.details, tasks: [] },
        });
        toggleSidebar(showingTree);
    };
    if (view === undefined || tree === undefined)
        return null;
    const progress = overall?.progress ?? 0;
    return (_jsx("section", { className: "timeline-dock", "aria-label": t('tasks'), "data-current-tree": showingTree, children: _jsxs("div", { className: "timeline-dock-bar", "data-status": overall?.status ?? 'pending', children: [_jsx(Tooltip, { label: tree.title, side: "top", portal: true, delayMs: 500, children: _jsx("span", { className: "timeline-dock-title", children: tree.title }) }), _jsx(Progress, { value: progress, status: overall?.status ?? 'pending', label: t('progress'), decimals: decimals, parts: overall?.parts, t: t }), _jsxs("span", { className: "timeline-dock-percent", children: [formatProgress(progress, decimals), "%"] }), _jsx(Tooltip, { label: t('tasks'), side: "top", align: "end", portal: true, delayMs: 500, children: _jsxs(Button, { size: "sm", className: "timeline-dock-action", onClick: () => { toggle(tree); }, children: [_jsx("span", { className: "timeline-dock-label timeline-dock-open", children: t('openTaskTree') }), _jsx("span", { className: "timeline-dock-label timeline-dock-close", children: t('closeTaskTree') }), _jsx(IconRightUpOutlineRegular, { size: 16 })] }) }), draft ? (_jsx(Tooltip, { label: t(removeFailed ? 'draftRemoveFailed' : 'removeDraftTree'), side: "top", portal: true, children: _jsx(Button, { size: "sm", className: "timeline-dock-action", "aria-label": t(removeFailed ? 'draftRemoveFailed' : 'removeDraftTree'), disabled: removing, onClick: () => {
                            setRemoving(true);
                            setFailed(undefined);
                            void removeTree(tree.id)
                                .then(() => { actions.forgetTree(tree.id); })
                                .catch(() => { setFailed({ sessionId, tree: tree.id }); })
                                .finally(() => { setRemoving(false); });
                        }, children: _jsx(IconCloseOutlineRegular, { size: 16 }) }) })) : null] }) }));
}
//# sourceMappingURL=TaskDock.js.map