import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import systemOne from "../index.ts";

if (!process.argv.includes("--live"))
  throw new Error(
    "Pass --live to spend real classifier and worker tokens. Only inquiry is enabled; standing sources are disabled and the prompt forbids tool use.",
  );
const settingsManager = SettingsManager.inMemory({
  packages: [],
  extensions: [],
});
const loader = new DefaultResourceLoader({
  cwd: process.cwd(),
  agentDir: getAgentDir(),
  settingsManager,
  noExtensions: true,
  noSkills: true,
  noContextFiles: true,
  noPromptTemplates: true,
  noThemes: true,
  additionalExtensionPaths: [
    join(
      getAgentDir(),
      "npm",
      "node_modules",
      "pi-provider-litellm",
      "src",
      "index.ts",
    ),
  ],
  extensionFactories: [(pi) => systemOne(pi, { sources: false })],
});
await loader.reload();
if (loader.getExtensions().errors.length)
  throw new Error(JSON.stringify(loader.getExtensions().errors));
const { session } = await createAgentSession({
  cwd: process.cwd(),
  settingsManager,
  resourceLoader: loader,
  sessionManager: SessionManager.inMemory(),
  tools: ["inquiry"],
});
const errors: unknown[] = [];
const timer = setTimeout(() => {
  void session.abort();
}, 30_000);
let requests = 0;
session.subscribe((event) => {
  if (event.type === "turn_start" && ++requests > 3) void session.abort();
});
try {
  await session.bindExtensions({ onError: (error) => errors.push(error) });
  await session.setModel(session.modelRuntime.getModel("s1", "auto")!);
  await session.prompt(
    "Reply with exactly the single word ready. Do not use tools, start background work, or propose follow-ups.",
  );
  const text = session.getLastAssistantText();
  const report = {
    at: new Date().toISOString(),
    session: session.sessionId,
    physicalModels: session.messages
      .filter((m) => m.role === "assistant")
      .map((m) => m.model),
    text,
    requests,
    errors,
    tools: session.getActiveToolNames(),
    kind: "live-classifier-worker-and-inquiry-tool-schema-smoke-not-a-usefulness-test",
  };
  mkdirSync("artifacts", { recursive: true });
  writeFileSync(
    `artifacts/smoke-${Date.now()}.json`,
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  );
  console.log(JSON.stringify(report));
  if (
    errors.length ||
    text?.trim() !== "ready" ||
    requests !== 1 ||
    session.getActiveToolNames().length !== 1 ||
    !session.getActiveToolNames().includes("inquiry")
  )
    process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await session.extensionRunner.emit({
    type: "session_shutdown",
    reason: "quit",
  });
  session.dispose();
}
