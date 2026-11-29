import { defineStore } from '@deepseek-ai/dsh-client-store';
/** Initial state before a discussion editor has been opened. */
export const emptyDraft = { open: false, text: '', id: null, busy: false, messageKey: null };
/**
 * Session-scoped viewing state, owned and instantiated by slot registration.
 * @returns a handle that creates independent session views.
 */
export function createViewStore() {
    return defineStore({
        init: () => ({
            tree: null,
            collapsed: {},
            zoom: null,
            level: null,
            scrollMs: 0,
            scrollLeft: 0,
            anchor: null,
            historyReport: undefined,
            tab: 'tasks',
            historyOpen: false,
            details: { tasks: [], timeline: [] },
            drafts: {},
        }),
        actions: {
            open: (state, tree, task) => {
                state.tree = tree;
                state.tab = 'tasks';
                state.details.tasks =
                    task === undefined ? [] : [{ target: { kind: 'task', tree, task }, scrollTop: 0 }];
            },
            forgetTree: (state, tree) => {
                if (state.tree === tree)
                    state.tree = null;
                for (const tab of ['tasks', 'timeline']) {
                    state.details[tab] = state.details[tab].filter(({ target }) => target.kind !== 'task' || target.tree !== tree);
                }
            },
            update: (state, patch) => {
                Object.assign(state, patch);
            },
            draft: (state, key, patch) => {
                state.drafts = { ...state.drafts, [key]: { ...emptyDraft, ...state.drafts[key], ...patch } };
            },
            toggle: (state, tree, id) => {
                const collapsed = Object.hasOwn(state.collapsed, tree) ? state.collapsed[tree] : undefined;
                state.collapsed = {
                    ...state.collapsed,
                    [tree]: collapsed?.includes(id) ? collapsed.filter(item => item !== id) : [...(collapsed ?? []), id],
                };
            },
        },
    });
}
/**
 * Keep unsaved edits across panel navigation; the official settings service owns accepted values.
 * @returns a handle that creates a settings editor store.
 */
export function createSettingsStore() {
    return defineStore({
        init: () => ({
            draft: null,
            revision: undefined,
            level: -1,
            units: [],
            saving: false,
            messageKey: null,
        }),
        actions: {
            update: (state, patch) => {
                Object.assign(state, patch);
            },
        },
    });
}
//# sourceMappingURL=store.js.map