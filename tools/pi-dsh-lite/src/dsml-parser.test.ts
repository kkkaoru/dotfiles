/** Runs with bun. Tests for the DSML tool-call parser. */

import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { acceptedCalls, parseCalls, type DsmlTool } from "./dsml-parser.ts";

const bashTool: DsmlTool = {
  name: "bash",
  description: "Run a command",
  parameters: Type.Object({ command: Type.String() }),
};

const tools = new Map<string, DsmlTool>([["bash", bashTool]]);

describe("parseCalls", () => {
  it("returns no calls for plain text", () => {
    expect(parseCalls("hello")).toStrictEqual({ calls: [], removals: [] });
  });

  it("parses a DSML-prefixed tool_calls block", () => {
    const text =
      '<｜DSML｜tool_calls><｜DSML｜invoke name="bash"><｜DSML｜parameter name="command" string="true">ls</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜tool_calls>';
    const parsed = parseCalls(text);
    expect(parsed.calls).toStrictEqual([
      {
        name: "bash",
        arguments: { command: "ls" },
        start: text.indexOf("<｜DSML｜invoke"),
        end: text.indexOf("</｜DSML｜invoke>") + "</｜DSML｜invoke>".length,
      },
    ]);
    expect(parsed.removals).toStrictEqual([
      { start: 0, end: text.indexOf(">") + 1 },
      {
        start: text.indexOf("</｜DSML｜tool_calls>"),
        end: text.length,
      },
    ]);
  });

  it("parses bare invocations and JSON values", () => {
    const text =
      '<invoke name="bash"><parameter name="command">"ls"</parameter><parameter name="count">2</parameter><parameter name="flag">true</parameter></invoke>';
    expect(parseCalls(text).calls).toStrictEqual([
      {
        name: "bash",
        arguments: { command: "ls", count: 2, flag: true },
        start: 0,
        end: text.length,
      },
    ]);
  });

  it("parses a raw JSON object body", () => {
    const text = '<invoke name="bash">{"command":"ls"}</invoke>';
    expect(parseCalls(text).calls).toStrictEqual([
      { name: "bash", arguments: { command: "ls" }, start: 0, end: text.length },
    ]);
  });

  it("parses an empty invocation as empty arguments", () => {
    const text = '<invoke name="bash"></invoke>';
    expect(parseCalls(text).calls).toStrictEqual([
      { name: "bash", arguments: {}, start: 0, end: text.length },
    ]);
  });

  it("preserves non-JSON values in default mode", () => {
    const text = '<invoke name="bash"><parameter name="command">ls -la</parameter></invoke>';
    expect(parseCalls(text).calls[0]?.arguments).toStrictEqual({ command: "ls -la" });
  });

  it("decodes an empty default parameter as an empty string", () => {
    const text = '<invoke name="bash"><parameter name="command">   </parameter></invoke>';
    expect(parseCalls(text).calls[0]?.arguments).toStrictEqual({ command: "" });
  });
});

describe("parseCalls malformed input", () => {
  it("rejects malformed JSON in string=false mode", () => {
    const text =
      '<invoke name="bash"><parameter name="command" string="false">ls</parameter></invoke>';
    expect(parseCalls(text).calls).toStrictEqual([]);
  });

  it("rejects duplicate parameters", () => {
    const text =
      '<invoke name="bash"><parameter name="command">a</parameter><parameter name="command">b</parameter></invoke>';
    expect(parseCalls(text).calls).toStrictEqual([]);
  });

  it("rejects an invocation without a name", () => {
    expect(
      parseCalls('<invoke><parameter name="command">ls</parameter></invoke>').calls,
    ).toStrictEqual([]);
  });

  it("rejects unknown attributes and malformed attribute values", () => {
    expect(parseCalls('<invoke name="bash" extra="x"></invoke>').calls).toStrictEqual([]);
    expect(
      parseCalls(
        '<invoke name="bash"><parameter name="command" string="yes">x</parameter></invoke>',
      ).calls,
    ).toStrictEqual([]);
  });

  it("rejects unclosed blocks and invocations", () => {
    expect(parseCalls('<tool_calls><invoke name="bash"></invoke>').calls).toStrictEqual([]);
    expect(parseCalls("<tool_calls></tool_calls>").calls).toStrictEqual([]);
    expect(parseCalls('<invoke name="bash">').calls).toStrictEqual([]);
  });

  it("rejects non-whitespace text between parameters", () => {
    const text = '<invoke name="bash">noise<parameter name="command">ls</parameter></invoke>';
    expect(parseCalls(text).calls).toStrictEqual([]);
  });

  it("rejects non-json scalar bodies", () => {
    expect(parseCalls('<invoke name="bash">[1,2]</invoke>').calls).toStrictEqual([]);
    expect(parseCalls('<invoke name="bash">true</invoke>').calls).toStrictEqual([]);
  });

  it("parses multiple invocations", () => {
    const text =
      '<tool_calls><invoke name="bash"><parameter name="command">a</parameter></invoke><invoke name="bash"><parameter name="command">b</parameter></invoke></tool_calls>';
    expect(parseCalls(text).calls.map((call) => call.arguments)).toStrictEqual([
      { command: "a" },
      { command: "b" },
    ]);
  });

  it("ignores text before a bare invocation", () => {
    const text = '  <invoke name="bash"><parameter name="command">a</parameter></invoke>';
    expect(parseCalls(text).calls[0]?.start).toBe(2);
  });

  it("does not treat a quoted angle bracket as a tag end", () => {
    const text = '<invoke name="a>b"></invoke>';
    expect(parseCalls(text).calls).toStrictEqual([
      { name: "a>b", arguments: {}, start: 0, end: text.length },
    ]);
  });

  it("accepts single-quoted attribute values", () => {
    const text = "<invoke name='bash'><parameter name='command'>ls</parameter></invoke>";
    expect(parseCalls(text).calls[0]?.arguments).toStrictEqual({ command: "ls" });
  });

  it("accepts nested JSON objects as argument values", () => {
    const text = '<invoke name="bash">{"command":{"nested":true}}</invoke>';
    expect(parseCalls(text).calls[0]?.arguments).toStrictEqual({ command: { nested: true } });
  });

  it("rejects an unterminated tag", () => {
    expect(parseCalls('<invoke name="bash"').calls).toStrictEqual([]);
  });
});

describe("acceptedCalls", () => {
  it("accepts valid calls and applies tool argument validation", () => {
    const parsed = parseCalls(
      '<invoke name="bash"><parameter name="command">ls</parameter></invoke>',
    );
    expect(acceptedCalls(parsed.calls, tools)).toStrictEqual(parsed.calls);
  });

  it("drops unknown tools and invalid arguments", () => {
    const parsed = parseCalls(
      '<invoke name="unknown"><parameter name="command">ls</parameter></invoke>',
    );
    expect(acceptedCalls(parsed.calls, tools)).toStrictEqual([]);
    const invalid = parseCalls(
      '<invoke name="bash"><parameter name="other">ls</parameter></invoke>',
    );
    expect(acceptedCalls(invalid.calls, tools)).toStrictEqual([]);
  });
});
describe("parseCalls edge input", () => {
  it("returns no calls for empty or whitespace text", () => {
    expect(parseCalls("").calls).toStrictEqual([]);
    expect(parseCalls("   \n  ").calls).toStrictEqual([]);
  });

  it("rejects non-empty prose without parameter tags", () => {
    expect(parseCalls('<invoke name="bash">junk</invoke>').calls).toStrictEqual([]);
  });

  it("accepts trailing whitespace after the last parameter", () => {
    const text = '<invoke name="bash"><parameter name="command">ls</parameter>  </invoke>';
    expect(parseCalls(text).calls[0]?.arguments).toStrictEqual({ command: "ls" });
  });
});

describe("acceptedCalls tool shapes", () => {
  it("validates tools without a description", () => {
    const bare: DsmlTool = { name: "bash", parameters: Type.Object({ command: Type.String() }) };
    const parsed = parseCalls(
      '<invoke name="bash"><parameter name="command">ls</parameter></invoke>',
    );
    expect(acceptedCalls(parsed.calls, new Map([["bash", bare]]))).toStrictEqual(parsed.calls);
  });

  it("rejects arguments validated against a non-object schema", () => {
    const scalar: DsmlTool = { name: "bash", description: "scalar", parameters: Type.String() };
    const parsed = parseCalls(
      '<invoke name="bash"><parameter name="command">ls</parameter></invoke>',
    );
    expect(acceptedCalls(parsed.calls, new Map([["bash", scalar]]))).toStrictEqual([]);
  });
});

describe("parseCalls attribute and value edge cases", () => {
  it("accepts unquoted attribute values", () => {
    const text = "<invoke name=bash><parameter name=command>ls</parameter></invoke>";
    expect(parseCalls(text).calls).toStrictEqual([
      { name: "bash", arguments: { command: "ls" }, start: 0, end: text.length },
    ]);
  });

  it("rejects trailing junk after attributes", () => {
    expect(parseCalls('<invoke name="bash" junk></invoke>').calls).toStrictEqual([]);
  });

  it("rejects non-finite numbers", () => {
    expect(
      parseCalls('<invoke name="bash"><parameter name="count">1e999</parameter></invoke>').calls,
    ).toStrictEqual([]);
  });
});
