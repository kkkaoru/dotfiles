/** Runs with bun. DeepSeek-harness minimal-preset constants used for first-turn anchoring. */

export const MINIMAL_SYSTEM_PROMPT = "You are a helpful software engineer assistant.";

export const BASH_DESCRIPTION = `Run commands in a bash shell
* When invoking this tool, the contents of the "command" parameter does NOT need to be XML-escaped.
* Network access depends on the task environment. Prefer configured mirrors/proxies when they are available.
* State is persistent across command calls and discussions with the user.
* To inspect a particular line range of a file, e.g. lines 10-25, try 'sed -n 10,25p /path/to/the/file'.
* Please avoid commands that may produce a very large amount of output.
* Please run long lived commands in the background, e.g. 'sleep 10 &' or start a server in the background.`;

export const EDITOR_DESCRIPTION = `View, create, and edit files.
* State is persistent across calls and discussions with the user.
* Relative paths are resolved against the working directory.
* Use view before editing an existing file.
* str_replace requires old_str to match exactly one location.
* insert inserts new_str after the given 1-based line number.`;

export interface JsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

export interface DshTool {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export const BASH_TOOL: DshTool = {
  name: "bash",
  description: BASH_DESCRIPTION,
  parameters: {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "The bash command to run. Relative path is preferred in the command.",
      },
    },
    required: ["command"],
  },
};

export const EDITOR_TOOL: DshTool = {
  name: "str_replace_editor",
  description: EDITOR_DESCRIPTION,
  parameters: {
    type: "object",
    properties: {
      command: {
        type: "string",
        enum: ["view", "create", "str_replace", "insert"],
        description: "The operation to perform.",
      },
      path: { type: "string", description: "Path to the file or directory." },
      file_text: { type: "string", description: "Content for create." },
      old_str: { type: "string", description: "Exact text to replace." },
      new_str: { type: "string", description: "Replacement or inserted text." },
      insert_line: { type: "integer", description: "1-based line number for insert." },
      view_range: {
        type: "array",
        items: { type: "integer" },
        minItems: 2,
        maxItems: 2,
        description: "Optional [start, end] line range for view.",
      },
    },
    required: ["command", "path"],
  },
};

export const DSH_TOOLS: DshTool[] = [BASH_TOOL, EDITOR_TOOL];

export const DEFAULT_MODEL_PATTERN = "deepseek";
export const ENABLED_ENV = "PI_DSH_LITE";
export const MODEL_ENV = "PI_DSH_LITE_MODELS";
export const COMMAND_NAME = "dsh-lite";
