import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { randomUUID } from '@deepseek-ai/dsh-util-crypto';
import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import { Checkpoint, CHECKPOINT_BYTES } from "../checkpoint.js";
import { measureAll } from "../tasks.js";
import { formatProgress } from "./Progress.js";
/** Download the acknowledged plan; no model request or host filesystem write is needed. */
export function exportTree(tree, annotations, sessionId) {
    const text = Checkpoint.fromTree(tree, annotations, Date.now(), sessionId, process.env.DSH_CLIENT_VERSION).toString();
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    try {
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `${tree.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').slice(0, 80)}.timeline.json`;
        anchor.click();
    }
    finally {
        URL.revokeObjectURL(url);
    }
}
/** Review a local checkpoint or confirm deletion through the same user-owned storage path. */
export function TreeTransfer({ mode, sessionId, tree, view, running, decimals, close, imported, removed, importTree, removeTree, t, }) {
    const input = useRef(null);
    const version = useRef(0);
    const requestId = useRef(randomUUID());
    const saving = useRef(false);
    const [file, setFile] = useState(null);
    const [proceed, setProceed] = useState(false);
    const [copy, setCopy] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    useEffect(() => () => { version.current++; }, []);
    const read = async (selected) => {
        const current = ++version.current;
        setBusy(true);
        setFile(null);
        setError(null);
        try {
            if (selected.size > CHECKPOINT_BYTES)
                throw new Error('Timeline checkpoint exceeds 2 MiB');
            const content = await selected.text();
            if (version.current !== current)
                return;
            const checkpoint = Checkpoint.fromString(content);
            setFile({ name: selected.name, content, checkpoint });
            requestId.current = randomUUID();
        }
        catch (error) {
            if (version.current === current)
                setError(error instanceof Error ? error.message.slice(0, 1000) : t('treeTransferFailed'));
        }
        finally {
            if (version.current === current)
                setBusy(false);
        }
    };
    const remove = mode === 'remove' && tree !== undefined;
    const submit = remove
        ? async () => {
            const result = await removeTree(tree.id);
            removed(result.removed && !result.notified && !result.draft);
        }
        : mode === 'import' && file !== null
            ? async () => {
                const result = await importTree({ id: requestId.current, content: file.content, copy, continue: proceed });
                imported(result.tree, proceed && !result.notified);
            }
            : undefined;
    const perform = async (submit) => {
        if (saving.current)
            return;
        saving.current = true;
        setBusy(true);
        setError(null);
        try {
            await submit();
            close();
        }
        catch (error) {
            setError(error instanceof Error ? error.message.slice(0, 1000) : t('treeTransferFailed'));
        }
        finally {
            saving.current = false;
            setBusy(false);
        }
    };
    const progress = file === null ? 0 : (measureAll(file.checkpoint.tasks).get(null)?.progress ?? 0);
    return (_jsxs(Modal, { open: mode !== null, onClose: () => {
            if (!busy)
                close();
        }, title: t(mode === 'remove' ? 'deleteTree' : 'importTree'), closeLabel: t('cancel'), className: "timeline-transfer", description: remove ? t('deleteTreeHint', { title: tree.title }) : t('checkpointHint'), footer: _jsxs(_Fragment, { children: [remove ? (_jsx(Button, { disabled: busy, onClick: () => {
                        try {
                            exportTree(tree, view.annotations, sessionId);
                        }
                        catch (error) {
                            setError(error instanceof Error ? error.message : t('treeTransferFailed'));
                        }
                    }, children: t('exportTree') })) : null, _jsx(Button, { disabled: busy, onClick: close, children: t('cancel') }), _jsx(Button, { variant: mode === 'remove' ? 'outline' : 'primary', className: mode === 'remove' ? 'timeline-delete' : undefined, disabled: busy || running || submit === undefined, onClick: submit === undefined ? undefined : () => { void perform(submit); }, children: t(busy ? 'saving' : mode === 'remove' ? 'deleteTree' : 'importTree') })] }), children: [mode === 'import' ? (_jsxs("div", { className: "timeline-transfer-options", children: [_jsx("input", { ref: input, type: "file", accept: ".json,application/json", hidden: true, "aria-label": t('chooseCheckpoint'), onChange: (event) => {
                            const selected = event.currentTarget.files?.[0];
                            event.currentTarget.value = '';
                            if (selected !== undefined)
                                void read(selected);
                        } }), _jsx(Button, { variant: "outline", disabled: busy, "data-modal-autofocus": true, onClick: () => input.current?.click(), children: t('chooseCheckpoint') }), file === null ? null : (_jsxs("div", { children: [_jsx("strong", { children: file.checkpoint.toJson().title }), _jsx("p", { className: "timeline-muted", children: file.name }), _jsxs("p", { children: [t('taskCount', { count: file.checkpoint.tasks.length }), " \u00B7", ' ', formatProgress(progress, decimals), "%"] })] })), _jsxs("label", { children: [_jsx("input", { type: "checkbox", disabled: busy, checked: proceed, onChange: (event) => {
                                    setProceed(event.currentTarget.checked);
                                    requestId.current = randomUUID();
                                } }), t('continueCheckpoint')] }), _jsxs("label", { children: [_jsx("input", { type: "checkbox", disabled: busy, checked: copy, onChange: (event) => {
                                    setCopy(event.currentTarget.checked);
                                    requestId.current = randomUUID();
                                } }), t('copyCheckpoint')] })] })) : null, running ? _jsx("p", { role: "status", children: t('treeIdleRequired') }) : null, error === null ? null : (_jsx("p", { className: "timeline-error", role: "alert", children: error }))] }));
}
//# sourceMappingURL=TreeTransfer.js.map