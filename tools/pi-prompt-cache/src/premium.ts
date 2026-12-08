// This TypeScript file is executed with Bun.
import type { Row } from "./ledger.ts";

/** Requests that asked for a cache write before the provider is judged: one cold start is no pattern. */
export const WRITE_REQUESTS = 4;
/** Reads below this share of the writes mean the provider is not serving what it was paid to keep. */
export const READ_SHARE = 0.1;

/** Whether the provider was paid for cache writes it never served back as reads. */
export function writesWasted(rows: readonly Row[]): boolean {
  const asked = rows.filter((row) => row.wrote > 0);
  const wrote = asked.reduce((sum, row) => sum + row.wrote, 0);
  const read = asked.reduce((sum, row) => sum + row.cached, 0);
  return asked.length >= WRITE_REQUESTS && read < wrote * READ_SHARE;
}

/** The numbers behind the verdict, for the line that explains it. */
export function wasteText(rows: readonly Row[]): string {
  const wrote = rows.reduce((sum, row) => sum + row.wrote, 0);
  const read = rows.reduce((sum, row) => sum + row.cached, 0);
  return `${wrote.toLocaleString("en-US")} tokens written, ${read.toLocaleString("en-US")} read back`;
}
