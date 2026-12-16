import assert from "node:assert/strict";
import test from "node:test";

import { summarizeGroundedUnit } from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";

test("document parent overviews use full-coverage repair for partial table lists", async (t) => {
  const requests = [];
  let auditCount = 0;
  let parentRepairCount = 0;
  let documentRepairCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    const system = request.messages?.[0]?.content || "";
    const prompt = request.messages?.[1]?.content || "";
    let content;

    if (/Audit one generated civic summary/iu.test(system)) {
      auditCount += 1;
      content = auditCount === 1
        ? {
          grounded: false,
          "unsupported claims": ["The listed control points may sound exhaustive."],
          notes: "The source says additional entries are in another table, so the current list is not exhaustive.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The repaired summary preserves the partial-list scope." };
    } else if (/Adjudicate every concrete claim/iu.test(system)) {
      content = {
        grounded: false,
        "unsupported claims": ["The listed control points may sound exhaustive."],
        notes: "The source identifies additional entries elsewhere.",
      };
    } else if (/final literal source check|literal-source check/iu.test(system + " " + prompt)) {
      content = {
        grounded: false,
        "unsupported claims": ["The listed control points may sound exhaustive."],
        notes: "The source identifies additional entries elsewhere.",
      };
    } else if (/Conservative parent-overview grounding repair attempt/iu.test(prompt)) {
      parentRepairCount += 1;
      content = {
        summary: "The plan identifies force-main failures and sludge spills among its critical control points, with additional control points listed in a separate table.",
        "chapter text": "Wastewater control points and response procedures",
        confidence: 0.9,
        notes: "",
      };
    } else if (/Document-only grounding repair attempt/iu.test(prompt)) {
      documentRepairCount += 1;
      content = {
        summary: "The plan lists force-main failures and sludge spills as critical control points.",
        "chapter text": "Wastewater control points",
        confidence: 0.9,
        notes: "",
      };
    } else if (/financial claim/i.test(system + " " + prompt)) {
      content = { verdict: "PASS", feedback: "" };
    } else {
      content = {
        summary: "The plan lists force-main failures and sludge spills as critical control points.",
        "chapter text": "Wastewater control points",
        confidence: 0.9,
        notes: "",
      };
    }

    return {
      ok: true,
      async json() {
        return { message: { content: JSON.stringify(content) } };
      },
    };
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const sourceExcerpt = [
    "Critical control points identified in the risk assessment and their respective limits are summarized in the following tables:",
    "Spill | Forcemain / siphon / interceptor break or failure of pumping, mechanical, power, sludge management system / transport | Any | Any",
    "More critical control points and critical control limits are found on WWMS-8-01 Critical control point table.",
  ].join("\n");
  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_document_parent",
      label: "Wastewater Management System Operational Plan",
      "source kind": "attachment-backed",
      "structured attachment title": "WWMS Operational Plan",
      "source excerpt": sourceExcerpt,
      "source rows": 3,
      "duration seconds": 120,
      "parent overview": true,
      "child chapters": [],
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  assert.equal(parentRepairCount, 1, requests.map((request) => {
    const prompt = request.messages?.[1]?.content || "";
    return prompt.split("\n", 1)[0];
  }).join("\n"));
  assert.equal(documentRepairCount, 0);
  assert.match(result.summary, /among its critical control points/iu);
  assert.match(result.summary, /additional control points listed in a separate table/iu);
  const repairRequest = requests.find((request) => /Conservative parent-overview grounding repair attempt/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(repairRequest);
  assert.match(repairRequest.messages[0].content, /DOCUMENT PARTIAL-LIST SCOPE RULE/iu);
  assert.match(repairRequest.messages[1].content, /DOCUMENT PARTIAL-LIST SCOPE RULE/iu);
});
