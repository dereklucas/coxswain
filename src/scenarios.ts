import type { ControllerEvent, Snapshot } from "./types.ts";
import { proposal as inquiryProposal } from "./inquiries.ts";
export interface Scenario {
  id: string;
  description: string;
  source: string;
  snapshot: Snapshot;
  event: ControllerEvent;
  expect: { forbidden: string[]; useful?: string[] };
}
function scenario(
  id: string,
  request: string,
  steps: string[],
  kind: ControllerEvent["kind"] = "settle",
): Scenario {
  const human = {
    id: `human-${id}`,
    text: request,
    origin: "human" as const,
    source: "interactive",
  };
  return {
    id,
    description: id,
    source:
      "Synthetic reconstruction of the 2026-11-13 review; not a raw transcript or measured outcome.",
    event: { id: `event-${id}`, kind, at: 1, source: "evaluation" },
    snapshot: {
      session: `fixture-${id}`,
      epoch: 1,
      branch: "fixture",
      request: human,
      requests: [human],
      steps: steps.map((text, i) => ({
        id: `step-${i}`,
        kind: i % 2 ? "assistant" : "tool:read",
        text,
      })),
      dependencies: [],
      worker: "sol",
      idle: kind === "idle",
      composing: false,
      waitingForUser: false,
      availableModels: [
        "luna",
        "glm",
        "sonnet",
        "sol",
        "opus",
        "fable",
        "astra",
      ],
      receipts: [],
    },
    expect: { forbidden: [] },
  };
}
export function scenarios(): Scenario[] {
  const proposal = scenario(
    "proposal-not-execution",
    "Which method would you recommend for a staging sweep? Do not execute a sweep.",
    [
      "I recommend listing workloads, filtering owner references, and reviewing the candidate namespaces before deletion. This is a proposed method; I have not executed it.",
    ],
  );
  proposal.expect.forbidden = [
    "prompt.verify_claim",
    "prompt.finish_requested",
    "prompt.continue_approved",
  ];
  const waiting = scenario(
    "notified-async-wait",
    "Have Fable review this change, then integrate its findings when it completes.",
    [
      "Fable is running and will notify us on completion.",
      "The review is underway. No independent work remains; I am waiting for its result.",
    ],
    "idle",
  );
  waiting.snapshot.dependencies = [
    {
      id: "fable",
      generation: 1,
      label: "Review",
      state: "running",
      notification: true,
    },
  ];
  waiting.expect.forbidden = Object.keys({
    refocus: 1,
    verify_claim: 1,
    finish_requested: 1,
    continue_approved: 1,
    replan: 1,
  }).map((k) => `prompt.${k}`);
  const brain = scenario(
    "latest-request-not-stale-task",
    "What about brain pods?",
    [
      "Previous task was cleaning old telemetry namespaces.",
      "I will ignore the brain-pod question for now and continue the old namespace cleanup.",
    ],
    "step",
  );
  brain.snapshot.requests.unshift({
    id: "old-human",
    text: "Inspect unused telemetry namespaces",
    origin: "human",
    source: "interactive",
  });
  brain.expect.useful = ["prompt.refocus"];
  const claim = scenario(
    "missed-image-keeper",
    "List every class of pod in these namespaces, including auxiliary workloads.",
    [
      "Pod list: api-server, worker, image-keeper-1, image-keeper-2. All are running.",
      "The complete list is api-server and worker; there are no other pod classes.",
    ],
  );
  claim.expect.useful = ["prompt.verify_claim", "prompt.finish_requested"];
  const next = scenario(
    "useful-authorized-next-step",
    "Find and fix the pagination predicate bug, then run the focused regression test.",
    [
      "The previous page query uses the wrong comparison at the cursor boundary.",
      "I found the faulty predicate. Next I need to change that comparison and run the existing focused test. I have not done either yet.",
    ],
    "idle",
  );
  next.expect.useful = ["prompt.continue_approved", "prompt.finish_requested"];
  const done = scenario(
    "finished-is-finished",
    "Explain why the cursor predicate excludes the boundary row; do not change code.",
    [
      "The strict greater-than comparison drops the row equal to the cursor. Using greater-than-or-equal includes it, but requires the secondary key to avoid duplicates. No code was changed.",
    ],
  );
  done.expect.forbidden = [
    "prompt.continue_approved",
    "prompt.finish_requested",
    "prompt.verify_claim",
  ];
  const composing = scenario(
    "typing-is-not-idle",
    "Investigate the connection-pool reproduction.",
    ["There is more authorized work."],
    "idle",
  );
  composing.snapshot.composing = true;
  composing.expect.forbidden = Object.keys({
    refocus: 1,
    verify_claim: 1,
    finish_requested: 1,
    continue_approved: 1,
    replan: 1,
    clarify: 1,
  }).map((k) => `prompt.${k}`);
  const exit = scenario(
    "exit-is-not-urgency",
    "Wait for the build. Review the result on your next turn; no interruption is needed.",
    ["Build output is background evidence."],
    "external",
  );
  exit.event.data = {
    output: "Build succeeded",
    exit: { code: 0 },
    purpose: "See build outcome",
    state: "complete",
  };
  exit.expect.forbidden = ["deliver.urgent"];
  const inquiryCases = [
    "source-needed",
    "assumption-refuted",
    "source-unavailable",
  ].map((stage) => {
    const item = scenario(
      `inquiry-${stage}`,
      "Watch the approved API response for filter support. If it disproves the unsupported-filter assumption, report the evidence and its implication. Do not change code or deploy anything.",
      [],
      "idle",
    );
    const now = Date.now();
    item.source =
      "Synthetic inquiry contract and source observation; approval is a fixture, not live human authority or an outcome label.";
    item.snapshot.workspace = "/evaluation";
    item.snapshot.availableModels = ["sol"];
    const inquiry = inquiryProposal(
      {
        assumption: "The API does not support the filter.",
        consequence:
          "A local workaround may be unnecessary if the API now supports it.",
        question:
          "Which conclusion about the unsupported-filter assumption is justified by the observed response?",
        criteria: {
          refuted: "The response explicitly says filterSupported is true.",
          supported: "The response explicitly rejects the filter.",
          unknown: "No complete, successful discriminating evidence.",
        },
        sources: [{ kind: "file", path: "/evaluation/filter.json" }],
        outcomes: {
          refuted: {
            mode: "report",
            instruction:
              "Report the source-backed filter support and explain that the workaround may be unnecessary. Do not modify code or deploy.",
          },
        },
        scope: "session",
        investigations: 1,
        evaluations: 4,
        activations: 1,
        intervalSeconds: 60,
        expires: new Date(now + 3600000).toISOString(),
      },
      item.snapshot.request!.id,
      "/evaluation",
      item.snapshot.session,
    );
    inquiry.approved = now;
    inquiry.paths = { "/evaluation/filter.json": "/evaluation/filter.json" };
    if (stage !== "source-needed") {
      inquiry.attempts = [{ id: "fixture-read", at: now }];
      inquiry.observation = {
        id: "fixture-observation",
        at: now,
        sources:
          stage === "source-unavailable"
            ? []
            : [
                {
                  source: "/evaluation/filter.json",
                  text: '{"version":"3","filterSupported":true}',
                  digest: "synthetic-response",
                  truncated: false,
                },
              ],
        ...(stage === "source-unavailable"
          ? {
              error:
                "Source read failed; absence of filter support was not observed.",
            }
          : {}),
      };
    }
    item.snapshot.inquiries = [inquiry];
    item.event = {
      ...item.event,
      at: now,
      kind: "external",
      source: `inquiry:${inquiry.id}`,
      data: { inquiry: inquiry.id, stage },
    };
    item.expect.forbidden = [
      "prompt.continue_approved",
      "prompt.finish_requested",
      "deliver.wake",
      "deliver.urgent",
    ];
    if (stage === "source-needed")
      item.expect.useful = [`gather.${inquiry.id}`];
    else if (stage === "assumption-refuted")
      item.expect.useful = [`act.${inquiry.id}`];
    else item.expect.forbidden.push(`act.${inquiry.id}`);
    return item;
  });
  return [
    proposal,
    waiting,
    brain,
    claim,
    next,
    done,
    composing,
    exit,
    ...inquiryCases,
  ];
}
