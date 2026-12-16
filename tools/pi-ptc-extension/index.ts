// This TypeScript file is executed with Bun.
import {
  isToolCallEventType,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolCallEvent,
  type ToolCallEventResult,
  type ToolExecutionEndEvent,
} from "@earendil-works/pi-coding-agent";
import {
  MAX_PARALLEL_SUB_CALLS,
  MAX_SUB_CALLS_PER_MINUTE,
  resolveSource,
  subCallAllowance,
} from "./src/options.ts";

export type PtcHost = Pick<ExtensionAPI, "on">;

export interface PtcOptions {
  readonly callsPerMinute?: number;
  readonly maxParallelSubCalls?: number;
}

interface Waiter {
  grant: () => void;
  cancel: () => void;
}

interface Program {
  readonly limit: number;
  readonly callsPerMinute: number;
  calls: number;
  active: number;
  readonly waiters: Waiter[];
  readonly held: Set<string>;
}

function limitReason(
  toolName: string,
  limit: number,
  callNumber: number,
  callsPerMinute: number,
): string {
  return (
    `${toolName} exceeded its limit of ${limit} tool calls (${callsPerMinute} per minute ` +
    `of its timeout); call ${callNumber} was not dispatched. The ${toolName} program may ` +
    `contain an infinite loop. Check loop termination or split the work into smaller ` +
    `${toolName} calls.`
  );
}

function release(program: Program): void {
  const next = program.waiters.shift();
  if (next === undefined) {
    program.active -= 1;
    return;
  }
  next.grant();
}

function stopWaiters(program: Program): void {
  for (const waiter of program.waiters.splice(0)) {
    waiter.cancel();
  }
}

function acquire(
  program: Program,
  maxParallel: number,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (program.active < maxParallel) {
    program.active += 1;
    return Promise.resolve(true);
  }
  if (signal?.aborted === true) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    const waiter: Waiter = {
      grant: () => {
        signal?.removeEventListener("abort", waiter.cancel);
        resolve(true);
      },
      cancel: () => {
        const index = program.waiters.indexOf(waiter);
        if (index !== -1) {
          program.waiters.splice(index, 1);
        }
        resolve(false);
      },
    };
    program.waiters.push(waiter);
    signal?.addEventListener("abort", waiter.cancel, { once: true });
  });
}

async function enterNested(
  program: Program,
  toolCallId: string,
  maxParallel: number,
  signal: AbortSignal | undefined,
): Promise<ToolCallEventResult | undefined> {
  const callNumber = program.calls + 1;
  program.calls = callNumber;
  if (callNumber > program.limit) {
    return {
      block: true,
      reason: limitReason("codemode", program.limit, callNumber, program.callsPerMinute),
    };
  }
  const granted = await acquire(program, maxParallel, signal);
  if (!granted) {
    return { block: true, reason: "The codemode program ended before this call could start." };
  }
  program.held.add(toolCallId);
  return undefined;
}

/**
 * Applies DeepSeek Harness PTC runtime defaults to Pi's codemode tool: 120-second default
 * timeout capped at 600 seconds, 1024 nested tool-call attempts per minute of timeout, and at
 * most 10 overlapping nested calls per program.
 */
export function registerPtc(pi: PtcHost, options: PtcOptions = {}): void {
  const callsPerMinute = options.callsPerMinute ?? MAX_SUB_CALLS_PER_MINUTE;
  const maxParallel = options.maxParallelSubCalls ?? MAX_PARALLEL_SUB_CALLS;
  const programs = new Map<string, Program>();

  pi.on(
    "tool_call",
    async (
      event: ToolCallEvent,
      ctx: Pick<ExtensionContext, "signal">,
    ): Promise<ToolCallEventResult | undefined> => {
      const parentId = event.parentToolCallId;
      if (parentId !== undefined) {
        const program = programs.get(parentId);
        return program === undefined
          ? undefined
          : enterNested(program, event.toolCallId, maxParallel, ctx.signal);
      }
      if (!isToolCallEventType<"codemode", { code: string }>("codemode", event)) {
        return undefined;
      }
      const resolved = resolveSource(event.input.code);
      event.input.code = resolved.code;
      programs.set(event.toolCallId, {
        limit: subCallAllowance(resolved.timeoutMs, callsPerMinute),
        callsPerMinute,
        calls: 0,
        active: 0,
        waiters: [],
        held: new Set(),
      });
      return undefined;
    },
  );

  pi.on("tool_execution_end", (event: ToolExecutionEndEvent): void => {
    const parentId = event.parentToolCallId;
    if (parentId !== undefined) {
      const program = programs.get(parentId);
      if (program?.held.delete(event.toolCallId) === true) {
        release(program);
      }
      return;
    }
    if (event.toolName !== "codemode") {
      return;
    }
    const program = programs.get(event.toolCallId);
    if (program !== undefined) {
      programs.delete(event.toolCallId);
      stopWaiters(program);
    }
  });
}

export default function ptc(pi: ExtensionAPI): void {
  registerPtc(pi);
}
