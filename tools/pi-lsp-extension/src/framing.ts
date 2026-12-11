// This TypeScript file is executed with Bun.
import { Buffer } from "node:buffer";

const HEADER_DELIMITER = Buffer.from("\r\n\r\n", "ascii");
const CONTENT_LENGTH = /^content-length:\s*(\d+)\s*$/iu;

/** Encodes one JSON-RPC message with an exact UTF-8 byte `Content-Length` header. */
export function encodeLspFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.from(`Content-Length: ${String(body.length)}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

function parseContentLength(headerText: string): number | undefined {
  for (const line of headerText.split("\r\n")) {
    const match = CONTENT_LENGTH.exec(line);
    if (match?.[1] !== undefined) {
      return Number(match[1]);
    }
  }
  return undefined;
}

/** Incremental byte-accurate decoder for LSP `Content-Length` JSON-RPC frames. */
export class LspFrameDecoder {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.#buffer = this.#buffer.length === 0 ? chunk : Buffer.concat([this.#buffer, chunk]);
    const frames: unknown[] = [];
    let frame = this.#readNextFrame();
    while (frame !== undefined) {
      frames.push(frame);
      frame = this.#readNextFrame();
    }
    return frames;
  }

  #readNextFrame(): unknown {
    const headerEnd = this.#buffer.indexOf(HEADER_DELIMITER);
    if (headerEnd === -1) {
      return undefined;
    }
    const headerText = this.#buffer.subarray(0, headerEnd).toString("ascii");
    const length = parseContentLength(headerText);
    const bodyStart = headerEnd + HEADER_DELIMITER.length;
    if (length === undefined) {
      this.#buffer = this.#buffer.subarray(bodyStart);
      return undefined;
    }
    const bodyEnd = bodyStart + length;
    if (this.#buffer.length < bodyEnd) {
      return undefined;
    }
    const bodyText = this.#buffer.subarray(bodyStart, bodyEnd).toString("utf8");
    this.#buffer = this.#buffer.subarray(bodyEnd);
    return JSON.parse(bodyText);
  }
}
