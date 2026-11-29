import { z } from 'zod';
import { outputLanguages } from "./policy.js";
import { CHECKPOINT_BYTES } from "./checkpoint.js";
import { annotationId, annotationSchema, annotationTargetSchema, annotationText, controlActionSchema, controlDeliverySchema, controlTargetSchema, prioritySchema, taskId, treeId, } from "./records.js";
/** Authenticated RPC channel for Timeline edits. */
export const TIMELINE_CHANNEL = '/timeline';
/** Method for applying a user edit. */
export const TIMELINE_EDIT = 'edit';
/** Method for reporting the owner browser's resolved UI language. */
export const TIMELINE_LOCALE = 'locale';
/** Accept only language identifiers supported for Timeline output. */
export const browserLanguageSchema = z.enum(outputLanguages);
const sessionId = z.string().min(1).max(256).transform(value => value);
/** Validate user actions before they reach session state. */
export const editRequestSchema = z.discriminatedUnion('action', [
    z
        .object({
        action: z.literal('import'),
        sessionId,
        id: z.string().min(1).max(128),
        content: z.string().max(CHECKPOINT_BYTES),
        copy: z.boolean().default(false),
        continue: z.boolean().default(false),
    })
        .strict(),
    z.object({ action: z.literal('remove'), sessionId, tree: treeId, draft: z.boolean().optional() }).strict(),
    z
        .object({
        action: z.literal('control'),
        sessionId,
        target: controlTargetSchema,
        id: annotationId,
        intent: controlActionSchema,
        text: annotationText,
    })
        .strict(),
    z
        .object({
        action: z.literal('delivery'),
        sessionId,
        id: annotationId,
        delivery: controlDeliverySchema.exclude(['sending']),
    })
        .strict(),
    z
        .object({
        action: z.literal('annotate'),
        sessionId,
        target: annotationTargetSchema,
        id: annotationId,
        text: annotationText,
    })
        .strict(),
    z
        .object({
        action: z.literal('priority'),
        sessionId,
        tree: treeId,
        task: taskId,
        priority: prioritySchema,
    })
        .strict(),
]);
/** Validate the server result of a user action. */
export const editResponseSchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('import'), tree: treeId, reused: z.boolean(), notified: z.boolean() }),
    z.object({
        action: z.literal('remove'),
        removed: z.boolean(),
        notified: z.boolean(),
        draft: z.boolean().default(false),
    }),
    z.object({
        action: z.literal('control'),
        annotation: annotationSchema,
        dispatch: z.boolean(),
        context: z.json(),
    }),
    z.object({ action: z.literal('delivery') }),
    z.object({ action: z.literal('annotate'), annotation: annotationSchema, context: z.json() }),
    z.object({ action: z.literal('priority') }),
]);
//# sourceMappingURL=protocol.js.map