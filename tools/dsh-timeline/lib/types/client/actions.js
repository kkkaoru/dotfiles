import { z } from 'zod';
import { newId, statuses, summarySchema } from "../records.js";
import { editResponseSchema, TIMELINE_CHANNEL, TIMELINE_EDIT } from "../protocol.js";
const contextPreview = z.object({
    treeTitle: z.string().optional(),
    taskTitle: z.string().nullable().optional(),
    status: z.enum(statuses).nullable().optional(),
    note: z.string().optional(),
    description: z.string().optional(),
    start: z.string().optional(),
    end: z.string().optional(),
    summary: summarySchema.optional(),
});
/** Present the saved target before the request and keep exact references for tool calls. */
function messageContext(annotation, context, t) {
    const data = contextPreview.parse(context ?? {});
    const target = annotation.target;
    const lines = [];
    if (target.kind === 'report') {
        const period = data.start && data.end ? `${data.start} – ${data.end} (${target.report})` : target.report;
        lines.push(`${t('rollup')}: ${period}`);
        if (data.summary !== undefined) {
            lines.push(`${t('progress')}: ${data.summary.progress.join(' ')}`);
            if (data.summary.uncertainties.length > 0)
                lines.push(`${t('uncertainties')}: ${data.summary.uncertainties.join(' ')}`);
            if (data.summary.userActions.length > 0)
                lines.push(`${t('userActions')}: ${data.summary.userActions.join(' ')}`);
        }
    }
    else {
        if (target.kind === 'task') {
            const task = data.taskTitle ? `${data.taskTitle} (${target.task})` : target.task;
            lines.push(`${t('taskTarget')}: ${task}${data.status ? ` · ${t(data.status)}` : ''}`);
        }
        lines.push(`${t('planTarget')}: ${data.treeTitle ? `${data.treeTitle} (${target.tree})` : target.tree}`);
        const note = data.note || data.description;
        if (note)
            lines.push(`${t(data.note ? 'latestUpdate' : 'details')}: ${note.length > 200 ? `${note.slice(0, 200)}…` : note}`);
    }
    lines.push(`${t('discussionRef')}: ${annotation.id}`);
    return lines.join('\n');
}
/**
 * Send visible user instructions through the normal Session admission path; the agent owns task edits.
 * @param sessions - client service that opens sessions for user actions.
 * @param connection - authenticated connection to the host.
 * @param t - Timeline label translator.
 * @returns client actions and a cleanup function.
 */
export function createTaskRequester(sessions, connection, t) {
    const controller = new AbortController();
    const pending = new Set();
    const using = (sessionId, run) => {
        const operation = sessions.using(sessionId, { source: 'timelineTaskAction', signal: controller.signal }, async (reference) => {
            const { session } = await reference.ready;
            controller.signal.throwIfAborted();
            const current = session.getSnapshot();
            if (current.removed || current.openState !== 'open')
                throw new Error(t('taskRequestUnavailable'));
            return run(session);
        });
        pending.add(operation);
        void operation.then(() => pending.delete(operation), () => pending.delete(operation));
        return operation;
    };
    const prompt = async (session, text) => {
        const current = session.getSnapshot();
        const result = await session.prompt([{ type: 'text', text }], current.running ? 'steer' : 'queue', controller.signal);
        if (!result.ok)
            throw new Error(result.error.message);
    };
    const edit = async (value) => {
        controller.signal.throwIfAborted();
        const result = await connection.rpc.call(TIMELINE_CHANNEL, TIMELINE_EDIT, value, controller.signal);
        if (!result.ok)
            throw new Error(result.error.message);
        return editResponseSchema.parse(result.value);
    };
    return {
        importTree(sessionId, request) {
            return using(sessionId, async () => {
                const result = await edit({ ...request, sessionId, action: 'import' });
                if (result.action !== 'import')
                    throw new Error('Invalid Timeline import response');
                return result;
            });
        },
        removeTree(sessionId, tree, draft = false) {
            return using(sessionId, async () => {
                const result = await edit({ action: 'remove', sessionId, tree, ...(draft ? { draft } : {}) });
                if (result.action !== 'remove')
                    throw new Error('Invalid Timeline removal response');
                return result;
            });
        },
        send(sessionId, request) {
            return using(sessionId, async (session) => {
                const key = request.action === 'resume' ? 'resumeRequest' : 'pauseRequest';
                const result = await edit({
                    action: 'control',
                    sessionId,
                    id: newId('note'),
                    intent: request.action,
                    text: t(key),
                    target: request.task === undefined
                        ? { kind: 'tree', tree: request.tree.id }
                        : { kind: 'task', tree: request.tree.id, task: request.task.id },
                });
                if (result.action !== 'control')
                    throw new Error('Invalid Timeline request response');
                if (!result.dispatch)
                    return;
                let delivery = 'accepted';
                try {
                    await prompt(session, [
                        `${t('title')} · ${t('taskControls')}`,
                        messageContext(result.annotation, result.context, t),
                        `${result.annotation.text}\n${t('controlReplyRequest')}`,
                    ].join('\n\n'));
                }
                catch {
                    // Admission can fail after send. Keep the saved request with unknown delivery.
                    delivery = 'unknown';
                }
                await edit({ action: 'delivery', sessionId, id: result.annotation.id, delivery });
            });
        },
        setPriority(sessionId, request) {
            return using(sessionId, async () => {
                const result = await edit({ ...request, sessionId, action: 'priority' });
                if (result.action !== 'priority')
                    throw new Error('Invalid Timeline edit response');
            });
        },
        annotate(sessionId, request) {
            return using(sessionId, async (session) => {
                const result = await edit({ ...request, sessionId, action: 'annotate' });
                if (result.action !== 'annotate')
                    throw new Error('Invalid Timeline annotation response');
                if (result.annotation.reply !== null)
                    return { notified: true };
                try {
                    await prompt(session, [
                        `${t('title')} · ${t('annotations')}`,
                        messageContext(result.annotation, result.context, t),
                        t('annotationRequest'),
                        `${t('discussionMessage')}:\n${result.annotation.text}`,
                    ].join('\n\n'));
                    return { notified: true };
                }
                catch {
                    // Saving and admission have separate outcomes. The committed annotation survives either one.
                    return { notified: false };
                }
            });
        },
        async close() {
            controller.abort();
            await Promise.allSettled(pending);
        },
    };
}
//# sourceMappingURL=actions.js.map