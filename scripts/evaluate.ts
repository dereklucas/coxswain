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
import { Controller } from "../src/controller.ts";
import { Journal } from "../src/journal.ts";
import { scenarios } from "../src/scenarios.ts";
import * as P from "../policy.ts";

const args = process.argv.slice(2);
if (!args.includes("--live"))
  throw new Error(
    "This evaluation spends classifier tokens only. Explicitly pass --live; it never prompts a worker or executes scenario actions.",
  );
const selector =
  args.find((a) => a.startsWith("--selector="))?.slice(11) ?? P.SELECTOR;
const only = args.find((a) => a.startsWith("--case="))?.slice(7);
const provider =
  args.find((a) => a.startsWith("--provider-extension="))?.slice(21) ??
  join(
    getAgentDir(),
    "npm",
    "node_modules",
    "pi-provider-litellm",
    "src",
    "index.ts",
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
  additionalExtensionPaths: [provider],
});
await loader.reload();
const diagnostics = loader.getExtensions().errors;
if (diagnostics.length) throw new Error(JSON.stringify(diagnostics));
const { session } = await createAgentSession({
  cwd: process.cwd(),
  resourceLoader: loader,
  settingsManager,
  sessionManager: SessionManager.inMemory(),
  noTools: "all",
});
const id = `eval-${Date.now()}-${selector.replace(/[^a-z0-9]/gi, "-")}`;
const journal = new Journal(
  join(homedir(), ".pi", "agent", "system-one", "traces"),
  id,
);
const report: any[] = [];
let totalCost = 0,
  totalCalls = 0;
try {
  const model = session.modelRuntime.getModelOfType(
    "classifier",
    P.PROVIDER,
    selector,
  );
  if (!model)
    throw new Error(
      `No classifier ${selector}; provider extension ${provider}`,
    );
  for (const scenario of scenarios().filter((s) => !only || s.id === only)) {
    if (totalCost >= 0.5 || totalCalls >= 56)
      throw new Error("Evaluation aggregate spend/call budget exhausted");
    const result = await new Controller({
      selector,
      audit: journal,
      classify: async (call, signal) => {
        const selected = session.modelRuntime.getModelOfType(
          "classifier",
          P.PROVIDER,
          call.model,
        );
        if (!selected)
          return {
            stopReason: "error",
            answers: {},
            errorMessage: `Missing classifier ${call.model}`,
          };
        return (await session.modelRuntime.classify(
          selected,
          {
            state: JSON.parse(JSON.stringify(call.state)),
            questions: call.questions,
          },
          {
            signal,
            onResponse(response) {
              journal.write("provider.response", {
                model: call.model,
                status: response.status,
                headers: Object.fromEntries(
                  Object.entries(response.headers).filter(([name]) =>
                    /^(x-litellm-(model-id|model-group|response-cost|call-id)|x-request-id)$/i.test(
                      name,
                    ),
                  ),
                ),
              });
            },
          },
        )) as any;
      },
    }).run(scenario.event, scenario.snapshot);
    totalCost += result.cost;
    totalCalls += result.calls;
    const actions = result.effects.map((e) => e.action);
    const row = {
      case: scenario.id,
      expected: scenario.expect,
      actions,
      forbiddenObserved: actions.filter((a) =>
        scenario.expect.forbidden.includes(a),
      ),
      usefulObserved: scenario.expect.useful
        ? actions.some((a) => scenario.expect.useful!.includes(a))
        : null,
      reason: result.reason,
      calls: result.calls,
      elapsedMs: result.elapsedMs,
      cost: result.cost,
      unknownCostCalls: result.unknownCostCalls,
    };
    report.push(row);
    console.log(JSON.stringify(row));
  }
} finally {
  session.dispose();
}
const output = {
  version: P.VERSION,
  selector,
  at: new Date().toISOString(),
  kind: "synthetic-classifier-evaluation-not-human-outcomes",
  totalCost,
  totalCalls,
  report,
};
mkdirSync("artifacts", { recursive: true });
writeFileSync(`artifacts/${id}.json`, JSON.stringify(output, null, 2), {
  mode: 0o600,
});
console.log(
  JSON.stringify({ saved: `artifacts/${id}.json`, totalCost, totalCalls }),
);
