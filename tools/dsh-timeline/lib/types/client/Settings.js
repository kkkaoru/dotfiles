import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useId, useRef } from 'react';
import { Button, IconPlusOutlineRegular, IconQuestionOutlineRegular, IconTrashOutlineRegular, Switch, Tooltip, } from '@deepseek-ai/dsh-client-ui-primitives';
import defaults from "../defaults.js";
import { formatPeriod, reportPeriods, validReportPeriods } from "../periods.js";
import { HISTORY_MS, languages, languageText, outputLanguages, MINUTE_MS, PROMPT_LIMIT, progressPrecisions, } from "../policy.js";
/** Materialize previous per-rollup overrides before saving level-specific instructions. */
export function editableSettings(value) {
    const periods = reportPeriods(value);
    return {
        language: value.language,
        progressDecimals: value.progressDecimals,
        segmentedProgress: value.segmentedProgress,
        allowTodo: value.allowTodo,
        autoOpenSidebar: value.autoOpenSidebar,
        reminderIterations: value.reminderIterations,
        reportsEnabled: value.reportsEnabled,
        taskPrompt: value.taskPrompt,
        summaryPrompt: value.summaryPrompt,
        periods,
        levelPrompts: periods.map((_, index) => value.levelPrompts[index] ?? ''),
    };
}
function OptionHelp({ text }) {
    return (_jsx(Tooltip, { label: text, side: "top", maxWidth: 280, portal: true, openOnClick: true, children: _jsx("button", { type: "button", className: "timeline-option-help", "aria-label": text, children: _jsx(IconQuestionOutlineRegular, { size: 14 }) }) }));
}
function PromptCount({ length, locale }) {
    return (_jsxs("div", { className: "timeline-prompt-foot timeline-muted", children: [length.toLocaleString(locale), " / ", PROMPT_LIMIT.toLocaleString(locale)] }));
}
/**
 * Edit Timeline settings from its plugin detail page.
 * @param props Localized settings, draft store and save action.
 * @returns The settings form.
 */
export function Settings({ useSettings, useLocale, useStore, actions, save, t }) {
    const field = useId();
    const locale = useLocale(value => value.active);
    const source = useSettings(value => value);
    const state = useStore(value => value);
    const pending = useRef(false);
    const { draft } = state;
    const value = state.draft ?? (source.value === undefined ? undefined : editableSettings(source.value));
    const periods = value?.periods ?? [];
    const lastPeriod = periods.at(-1) ?? 0;
    const level = Math.min(state.level, periods.length - 1);
    const selectedPeriod = periods[level];
    const summaryPrompt = (level < 0 ? value?.summaryPrompt : value?.levelPrompts[level]) ?? '';
    const unitAt = (index, period) => state.units[index] ?? (period >= 3600000 && period % 3600000 === 0 ? 'hour' : 'minute');
    const edit = (value, patch) => {
        actions.update({
            draft: { ...value, ...patch },
            revision: state.draft === null ? source.revision : state.revision,
            messageKey: null,
        });
    };
    const submit = async (draft) => {
        if (pending.current)
            return;
        pending.current = true;
        actions.update({ saving: true, messageKey: null });
        try {
            const accepted = await save(draft, state.revision);
            actions.update(accepted ? { draft: null, messageKey: 'saved' } : { messageKey: 'saveFailed' });
        }
        catch {
            actions.update({ messageKey: 'saveFailed' });
        }
        finally {
            pending.current = false;
            actions.update({ saving: false });
        }
    };
    const invalidReminder = value !== undefined && (!Number.isSafeInteger(value.reminderIterations) || value.reminderIterations < 1);
    const invalid = value !== undefined &&
        (invalidReminder ||
            !languages.includes(value.language) ||
            !progressPrecisions.includes(value.progressDecimals) ||
            !validReportPeriods(periods) ||
            value.taskPrompt.length > PROMPT_LIMIT ||
            !value.summaryPrompt.trim() ||
            value.summaryPrompt.length > PROMPT_LIMIT ||
            value.levelPrompts.some(prompt => prompt.length > PROMPT_LIMIT));
    return (_jsxs("div", { className: "dsh-timeline timeline-settings", children: [_jsx("header", { className: "timeline-page-header", children: _jsxs("div", { className: "timeline-page-title", children: [_jsx("h2", { children: t('settings') }), _jsxs("div", { className: "timeline-save-actions", children: [_jsx("span", { role: "status", className: state.messageKey === 'saveFailed' ? 'timeline-error' : 'timeline-muted', children: value === undefined
                                        ? ''
                                        : state.messageKey === null
                                            ? state.draft === null
                                                ? t('upToDate')
                                                : t('unsaved')
                                            : t(state.messageKey) }), state.draft === null ? null : (_jsx(Button, { disabled: state.saving, onClick: () => { actions.update({ draft: null, messageKey: null }); }, children: t('discard') })), _jsx(Button, { className: "timeline-primary", disabled: state.draft === null || state.saving || invalid || !source.writable, onClick: draft === null ? undefined : () => { void submit(draft); }, children: t(state.saving ? 'saving' : 'save') })] })] }) }), value === undefined ? (_jsx("p", { role: "status", children: t(source.status === 'loading' ? 'loading' : 'settingsUnavailable') })) : (_jsxs(_Fragment, { children: [_jsxs("section", { className: "timeline-settings-section", "aria-label": t('general'), children: [_jsx("h2", { children: t('general') }), _jsxs("div", { className: "timeline-config-controls", children: [_jsxs("div", { className: "timeline-setting", children: [_jsxs("div", { className: "timeline-setting-label", children: [_jsx("label", { htmlFor: `${field}-language`, children: t('language') }), _jsx(OptionHelp, { text: t('languageHint') })] }), _jsxs("select", { id: `${field}-language`, value: value.language, disabled: state.saving || !source.writable, onChange: (event) => {
                                                    const language = languages.find(item => item === event.currentTarget.value);
                                                    if (language !== undefined)
                                                        edit(value, { language });
                                                }, children: [_jsx("option", { value: "ui", children: t('followAppLanguage') }), outputLanguages.map(language => (_jsx("option", { value: language, children: languageText[language].label }, language)))] })] }), _jsxs("div", { className: "timeline-setting", children: [_jsxs("div", { className: "timeline-setting-label", children: [_jsx("label", { htmlFor: `${field}-decimals`, children: t('progressDecimals') }), _jsx(OptionHelp, { text: t('progressDecimalsHint') })] }), _jsx("select", { id: `${field}-decimals`, value: value.progressDecimals, disabled: state.saving || !source.writable, onChange: (event) => {
                                                    const progressDecimals = progressPrecisions.find(precision => String(precision) === event.currentTarget.value);
                                                    if (progressDecimals !== undefined)
                                                        edit(value, { progressDecimals });
                                                }, children: progressPrecisions.map(precision => (_jsx("option", { value: precision, children: precision }, precision))) })] }), _jsxs("div", { className: "timeline-switch-control", children: [_jsxs("div", { className: "timeline-setting-label", children: [_jsx("span", { children: t('segmentedProgress') }), _jsx(OptionHelp, { text: t('segmentedProgressHint') })] }), _jsx("div", { className: "timeline-switch-row", children: _jsx(Switch, { checked: value.segmentedProgress, label: t('segmentedProgress'), disabled: state.saving || !source.writable, onChange: (segmentedProgress) => { edit(value, { segmentedProgress }); } }) })] })] })] }), _jsxs("section", { className: "timeline-settings-section", "aria-label": t('taskTracking'), children: [_jsx("h2", { children: t('taskTracking') }), _jsxs("div", { className: "timeline-config-controls", children: [_jsxs("div", { className: "timeline-switch-control", children: [_jsxs("div", { className: "timeline-setting-label", children: [_jsx("span", { children: t('replaceTodo') }), _jsx(OptionHelp, { text: t('replaceTodoHint') })] }), _jsx("div", { className: "timeline-switch-row", children: _jsx(Switch, { checked: !value.allowTodo, label: t('replaceTodo'), disabled: state.saving || !source.writable, onChange: (replaceTodo) => { edit(value, { allowTodo: !replaceTodo }); } }) })] }), _jsxs("div", { className: "timeline-switch-control", children: [_jsxs("div", { className: "timeline-setting-label", children: [_jsx("span", { children: t('autoOpenSidebar') }), _jsx(OptionHelp, { text: t('autoOpenSidebarHint') })] }), _jsx("div", { className: "timeline-switch-row", children: _jsx(Switch, { checked: value.autoOpenSidebar, label: t('autoOpenSidebar'), disabled: state.saving || !source.writable, onChange: (autoOpenSidebar) => { edit(value, { autoOpenSidebar }); } }) })] }), _jsxs("div", { className: "timeline-setting", children: [_jsxs("div", { className: "timeline-setting-label", children: [_jsx("label", { htmlFor: `${field}-reminder`, children: t('reminderIterations') }), _jsx(OptionHelp, { text: t('reminderHint') })] }), _jsxs("span", { className: "timeline-reminder-input", children: [_jsx("input", { id: `${field}-reminder`, type: "number", min: 1, max: Number.MAX_SAFE_INTEGER, step: 1, value: value.reminderIterations, "aria-invalid": invalidReminder, disabled: state.saving || !source.writable, onChange: (event) => { edit(value, { reminderIterations: Number(event.currentTarget.value) }); } }), _jsx("span", { children: t('iterations') })] })] })] })] }), invalid ? (_jsx("p", { role: "alert", className: "timeline-error", children: t(invalidReminder ? 'invalidReminder' : 'invalidSettings') })) : null, !source.writable ? (_jsx("p", { role: "status", className: "timeline-muted", children: t('settingsReadOnly') })) : null, _jsxs("section", { className: "timeline-settings-section", "aria-label": t('progressReports'), children: [_jsx("h2", { children: t('progressReports') }), _jsxs("div", { className: "timeline-switch-control", children: [_jsxs("div", { className: "timeline-setting-label", children: [_jsx("span", { children: t('reportsEnabled') }), _jsx(OptionHelp, { text: t('reportsEnabledHint') })] }), _jsx("div", { className: "timeline-switch-row", children: _jsx(Switch, { checked: value.reportsEnabled, label: t('reportsEnabled'), disabled: state.saving || !source.writable, onChange: (reportsEnabled) => { edit(value, { reportsEnabled }); } }) })] }), _jsxs("div", { className: "timeline-config-layout", children: [_jsxs("section", { className: "timeline-levels", "aria-label": t('hierarchy'), children: [_jsxs("h3", { className: "timeline-setting-label", children: [t('hierarchy'), _jsx(OptionHelp, { text: t('hierarchyHint') })] }), _jsxs("button", { className: "timeline-global-choice", "aria-pressed": level === -1, onClick: () => { actions.update({ level: -1 }); }, children: [_jsx("strong", { children: t('globalPrompt') }), _jsx("small", { children: t('globalPromptHint') })] }), _jsxs("div", { className: "timeline-level-list", children: [periods.map((period, index) => (_jsxs("div", { className: "timeline-level-row", "data-level": index, children: [_jsxs("button", { className: "timeline-level-choice", "aria-pressed": level === index, onClick: () => { actions.update({ level: index }); }, children: [_jsx("span", { className: "timeline-level-marker", "aria-hidden": "true", children: index + 1 }), _jsxs("span", { children: [_jsx("strong", { children: formatPeriod(period) }), _jsxs("small", { children: [t('level'), " ", index + 1] })] })] }), _jsxs("div", { className: "timeline-period-input", children: [_jsx("input", { "aria-label": `${t('period')} ${index + 1}`, type: "number", min: unitAt(index, period) === 'hour' ? 1 / 60 : 1, step: "any", value: period / (unitAt(index, period) === 'hour' ? 3600000 : MINUTE_MS), disabled: state.saving || !source.writable, onChange: (event) => {
                                                                            edit(value, {
                                                                                periods: periods.map((item, position) => position === index
                                                                                    ? Math.round(Number(event.currentTarget.value) *
                                                                                        (unitAt(index, period) === 'hour' ? 3600000 : MINUTE_MS))
                                                                                    : item),
                                                                            });
                                                                        } }), _jsxs("select", { "aria-label": `${t('unit')} ${index + 1}`, value: unitAt(index, period), disabled: state.saving || !source.writable, onChange: (event) => {
                                                                            const unit = event.currentTarget.value === 'hour' ? 'hour' : 'minute';
                                                                            actions.update({
                                                                                units: periods.map((period, position) => position === index ? unit : unitAt(position, period)),
                                                                            });
                                                                        }, children: [_jsx("option", { value: "minute", children: t('minutes') }), _jsx("option", { value: "hour", children: t('hours') })] })] }), _jsx(Button, { className: "timeline-icon-button timeline-delete", "aria-label": `${t('removeLevel')} ${index + 1}`, title: `${t('removeLevel')} ${index + 1}`, disabled: periods.length <= 1 || state.saving || !source.writable, onClick: () => {
                                                                    edit(value, {
                                                                        periods: periods.filter((_, position) => position !== index),
                                                                        levelPrompts: value.levelPrompts.filter((_, position) => position !== index),
                                                                    });
                                                                    actions.update({
                                                                        level: level === index ? -1 : level > index ? level - 1 : level,
                                                                        units: periods
                                                                            .map((period, position) => unitAt(position, period))
                                                                            .filter((_, position) => position !== index),
                                                                    });
                                                                }, children: _jsx(IconTrashOutlineRegular, { size: 17 }) })] }, index))), _jsx("button", { className: "timeline-add-level", "aria-label": t('addLevel'), title: t('addLevel'), disabled: periods.length >= 5 ||
                                                            lastPeriod >= HISTORY_MS ||
                                                            invalid ||
                                                            state.saving ||
                                                            !source.writable, onClick: () => {
                                                            edit(value, {
                                                                periods: [...periods, Math.min(lastPeriod * 2, HISTORY_MS)],
                                                                levelPrompts: [...value.levelPrompts, ''],
                                                            });
                                                            actions.update({ level: periods.length });
                                                        }, children: _jsx(IconPlusOutlineRegular, { size: 20 }) })] })] }), _jsxs("section", { className: "timeline-prompt-editor", "aria-label": t('prompt'), children: [_jsxs("div", { className: "timeline-heading", children: [_jsx("div", { children: _jsx("h3", { children: selectedPeriod === undefined
                                                                ? t('globalPrompt')
                                                                : `${t('levelSummary', { level: level + 1, period: formatPeriod(selectedPeriod) })} ${t('levelPrompt')}` }) }), _jsx(Button, { disabled: state.saving || !source.writable, title: level < 0 ? t('resetPrompt') : t('resetLevelHint'), onClick: () => {
                                                            edit(value, level < 0
                                                                ? { summaryPrompt: defaults.summaryPrompt }
                                                                : {
                                                                    levelPrompts: value.levelPrompts.map((prompt, index) => index === level ? '' : prompt),
                                                                });
                                                        }, children: t('resetPrompt') })] }), _jsx("p", { className: "timeline-muted", children: t(level < 0 ? 'basePromptHint' : 'rollupPromptHint') }), _jsx("textarea", { "aria-label": t('prompt'), spellCheck: false, maxLength: PROMPT_LIMIT, value: summaryPrompt, placeholder: level < 0 ? undefined : t('levelPromptPlaceholder'), disabled: state.saving || !source.writable, onChange: (event) => {
                                                    edit(value, level < 0
                                                        ? { summaryPrompt: event.currentTarget.value }
                                                        : {
                                                            levelPrompts: value.levelPrompts.map((prompt, index) => index === level ? event.currentTarget.value : prompt),
                                                        });
                                                } }), _jsx(PromptCount, { locale: locale, length: summaryPrompt.length })] })] })] }), _jsxs("section", { className: "timeline-settings-section timeline-task-prompt", "aria-label": t('taskPrompt'), children: [_jsxs("div", { className: "timeline-heading", children: [_jsx("h2", { children: t('taskPrompt') }), _jsx(Button, { "aria-label": `${t('resetPrompt')}: ${t('taskPrompt')}`, disabled: state.saving || !source.writable, onClick: () => { edit(value, { taskPrompt: defaults.taskPrompt }); }, children: t('resetPrompt') })] }), _jsx("p", { className: "timeline-muted", children: t('taskPromptHint') }), _jsxs("div", { children: [_jsx("textarea", { "aria-label": t('taskPrompt'), rows: 4, spellCheck: false, maxLength: PROMPT_LIMIT, value: value.taskPrompt, disabled: state.saving || !source.writable, onChange: (event) => { edit(value, { taskPrompt: event.currentTarget.value }); } }), _jsx(PromptCount, { locale: locale, length: value.taskPrompt.length })] })] })] }))] }));
}
//# sourceMappingURL=Settings.js.map