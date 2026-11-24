import { readFileSync } from "node:fs";
import { hash } from "./provenance.ts";

const paths = [
  "index.ts",
  "policy.ts",
  "package.json",
  "src/controller.ts",
  "src/cache.ts",
  "src/inquiries.ts",
  "src/types.ts",
  "src/provenance.ts",
  "src/safety.ts",
  "src/scheduler.ts",
  "src/journal.ts",
  "src/watchers.ts",
  "src/revision.ts",
];
const files = Object.fromEntries(
  paths.map((path) => {
    try {
      return [
        path,
        readFileSync(new URL(`../${path}`, import.meta.url), "utf8"),
      ];
    } catch {
      return [path, "[source unavailable in this installation]"];
    }
  }),
);
/** Source is captured once per content hash; replay never executes code found in a trace. */
export const IMPLEMENTATION = { hash: hash(files), files };
