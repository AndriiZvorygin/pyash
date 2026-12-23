import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_TEXT_MODEL } from "../program/runtime/gpu/text-model.mjs";
import {
  auditGroundedSummaryLlm,
  summarizeGroundedUnit,
} from "../program/library/reporter_shared/agenda-stage3-summary-renderer.mjs";

const TABLE_SOURCE = [
  "Planning and Community Development Fund | Human Services",
  "Transportation | Corporate Services",
].join("\n");

function installModelResponse(t, responseForRequest) {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    return {
      ok: true,
      async json() {
        return { message: { content: JSON.stringify(responseForRequest(request)) } };
      },
    };
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  return requests;
}

test("stage3 generation tells the model to frame table-only attachments neutrally", async (t) => {
  const requests = installModelResponse(t, () => ({
    summary: "The table lists the Planning and Community Development Fund and Human Services.",
    "chapter text": "Budget categories listed",
    confidence: 0.9,
    notes: "",
  }));

  await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_table_only",
      label: "Draft Budget Tables",
      "structured attachment title": "Draft Budget Tables",
      "source excerpt": TABLE_SOURCE,
      "source rows": 2,
      "duration seconds": 0,
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
  });

  assert.equal(requests.length, 1);
  assert.match(requests[0].messages[1].content, /TABLE-ONLY DOCUMENT FRAMING/iu);
  assert.match(requests[0].messages[1].content, /lists, shows, records, or describes/iu);
  assert.match(requests[0].messages[1].content, /A table can describe its subject matter without narrative sentences/iu);
  assert.match(requests[0].messages[1].content, /Do not say that the table, budget, or attachment presents/iu);
});

test("stage3 grounding audit treats neutral table framing as document content", async (t) => {
  const requests = installModelResponse(t, () => ({
    grounded: true,
    "unsupported claims": [],
    notes: "Neutral table framing accurately describes the listed categories.",
  }));

  const result = await auditGroundedSummaryLlm({
    label: "Draft Budget Tables",
    summary: "The table lists the Planning and Community Development Fund and Human Services.",
    sourceExcerpt: TABLE_SOURCE,
    documentSourceOnly: true,
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
  });

  assert.equal(result.grounded, true);
  assert.equal(requests.length, 1);
  assert.match(requests[0].messages[1].content, /TABLE-ONLY DOCUMENT FRAMING/iu);
  assert.match(requests[0].messages[1].content, /Treat 'the table lists' as neutral document-content framing/iu);
});

test("stage3 grounding audit accepts source-supported descriptions of table entries", async (t) => {
  const requests = installModelResponse(t, (request) => {
    const prompt = request.messages?.[1]?.content || "";
    return /Accept a concise, source-supported paraphrase of the listed subjects/iu.test(prompt)
      ? { grounded: true, "unsupported claims": [], notes: "The description accurately summarizes the listed project." }
      : {
        grounded: false,
        "unsupported claims": ["The table has no narrative sentence describing the project."],
        notes: "The source is tabular only.",
      };
  });

  const result = await auditGroundedSummaryLlm({
    label: "2027 Ten-Year Capital Forecast",
    summary: "The forecast describes a Concession 12 land acquisition project along Grey Road 3 to Sideroad 25.",
    sourceExcerpt: [
      "CON-0178 | Concession 12 Land Acquisition: Grey Road 3 to Sideroad 25",
      "Project Type: Transportation | Region: West Grey",
      "Project Status: Rolled Forward",
    ].join("\n"),
    documentSourceOnly: true,
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
  });

  assert.equal(result.grounded, true);
  assert.equal(requests.length, 1);
  assert.match(requests[0].messages[1].content, /A table can describe its subject matter without narrative sentences/iu);
  assert.match(requests[0].messages[1].content, /not a claim that the meeting body presented the attachment/iu);
});

test("stage3 document chunks are explicitly bounded to their own part", async (t) => {
  const requests = installModelResponse(t, () => ({
    summary: "The budget list includes a Community Room Renovation consideration, with details on the request to follow in later pages.",
    "chapter text": "Community Room Renovation consideration",
    confidence: 0.9,
    notes: "",
  }));

  await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_document_part",
      label: "Draft Budget Package",
      "structured attachment title": "Draft Budget Package",
      "source kind": "attachment-backed",
      "source excerpt": [
        "Attachment: draft-budget.pdf",
        "Community Room Renovation",
        "The list below is a summary of budget considerations presented for council's consideration.",
        "The following pages will provide more detailed information on each request.",
      ].join("\n"),
      "source rows": 4,
      "duration seconds": 0,
      "part index": 2,
      "part total": 3,
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
  });

  assert.equal(requests.length, 1);
  assert.match(requests[0].messages[1].content, /BOUNDED SOURCE PART CONTRACT/iu);
  assert.match(requests[0].messages[1].content, /part 2 of 3/iu);
  assert.match(requests[0].messages[1].content, /Do not import facts from earlier or later pages/iu);
});

test("document grounding repair repeats the bounded part contract after rejecting cross-part details", async (t) => {
  let groundingAudits = 0;
  const requests = installModelResponse(t, (request) => {
    const prompt = request.messages?.[1]?.content || "";
    if (/Check every concrete claim in CANDIDATE_SUMMARY/iu.test(prompt)) {
      groundingAudits += 1;
      return groundingAudits === 1
        ? {
          grounded: false,
          "unsupported claims": ["This chunk does not say that Grey County was asked to partner with Bruce County."],
          notes: "The detailed request appears outside the bounded source excerpt.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The repaired summary stays within this source part." };
    }
    if (/Document-only grounding repair attempt/iu.test(prompt)) {
      return {
        summary: "The budget contents list a Saugeen Hospice 5 Year Commitment section, with details on the request to follow in later pages.",
        "chapter text": "Saugeen Hospice 5 Year Commitment listed",
        confidence: 0.9,
        notes: "",
      };
    }
    return {
      summary: "The budget documents request that Grey County partner with Bruce County on a Saugeen Hospice Family Room.",
      "chapter text": "Hospice partnership request",
      confidence: 0.9,
      notes: "",
    };
  });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_document_part_repair",
      label: "Draft Budget Package",
      "structured attachment title": "Draft Budget Package",
      "source kind": "attachment-backed",
      "source excerpt": [
        "Attachment: draft-budget.pdf",
        "Saugeen Hospice 5 Year Commitment",
        "The following pages will provide more detailed information on each request.",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
      "part index": 2,
      "part total": 3,
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const repair = requests.find((request) => /Document-only grounding repair attempt/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(repair);
  assert.match(repair.messages[1].content, /BOUNDED SOURCE PART CONTRACT/iu);
  assert.match(repair.messages[1].content, /part 2 of 3/iu);
  assert.match(result.summary, /details on the request to follow in later pages/iu);
  assert.equal(groundingAudits, 2);
});

test("document repair keeps structured item identity over conflicting boilerplate and drops cross-part details", async (t) => {
  let groundingAudits = 0;
  const requests = installModelResponse(t, (request) => {
    const prompt = request.messages?.[1]?.content || "";
    if (/Check every concrete claim in CANDIDATE_SUMMARY/iu.test(prompt)) {
      groundingAudits += 1;
      return groundingAudits === 1
        ? {
          grounded: false,
          "unsupported claims": [
            "Quorum and the Microsoft Teams platform are not present in this bounded source part.",
            "A subordinate miscellaneous sentence uses a different working-group name than the authoritative agenda identity.",
          ],
          notes: "Keep attachment identity from the structured agenda and omit facts outside this source part.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The repaired prose uses structured identity and only this part's content." };
    }
    if (/Document-only grounding repair attempt/iu.test(prompt)) {
      return {
        summary: "The Multi-Municipal Energy Working Group terms of reference state that meetings will be held primarily virtually.",
        "chapter text": "Energy Working Group meetings are primarily virtual",
        confidence: 0.9,
        notes: "",
      };
    }
    return {
      summary: "The Multi-Municipal Energy Working Group terms of reference require quorum from a majority of municipalities and specify Microsoft Teams meetings.",
      "chapter text": "Quorum and Microsoft Teams meetings",
      confidence: 0.9,
      notes: "",
    };
  });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_document_identity_part_repair",
      label: "9.b Correspondence from the Recording Secretary, Multi-Municipal Energy Working Group",
      "structured attachment title": "MMEWG Re Request for Council Representation.pdf",
      "authoritative structured agenda source excerpt": "Agenda item 9.b identifies correspondence from the Multi-Municipal Energy Working Group. The structured attachment title is MMEWG Re Request for Council Representation.pdf.",
      "source kind": "attachment-backed",
      "source excerpt": [
        "Terms of Reference",
        "Meetings will be primarily held virtually.",
        "Miscellaneous: These Terms of Reference for the Multi-Municipal Wind Turbine Working Group are established by consensus.",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
      "part index": 2,
      "part total": 3,
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: DEFAULT_TEXT_MODEL,
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const repair = requests.find((request) => /Document-only grounding repair attempt/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(repair);
  assert.match(repair.messages[1].content, /BOUNDED SOURCE PART CONTRACT/iu);
  assert.match(repair.messages[1].content, /part 2 of 3/iu);
  assert.match(repair.messages[1].content, /a conflicting subordinate boilerplate or miscellaneous sentence does not rename the item or attachment/iu);
  assert.match(result.summary, /Multi-Municipal Energy Working Group terms of reference/iu);
  assert.match(result.summary, /primarily virtually/iu);
  assert.doesNotMatch(result.summary, /Microsoft Teams|quorum|Wind Turbine/iu);
  assert.equal(groundingAudits, 2);
});

test("document generation and repair keep adjacent facts from implying an unstated relationship", async (t) => {
  let groundingAudits = 0;
  const requests = installModelResponse(t, (request) => {
    const prompt = request.messages?.[1]?.content || "";
    if (/Check every concrete claim in CANDIDATE_SUMMARY/iu.test(prompt)) {
      groundingAudits += 1;
      return groundingAudits === 1
        ? {
          grounded: false,
          "unsupported claims": ["The source does not make the technician role a formal proposal or connect it to the North Garage."],
          notes: "The workload and service-location statements are separate facts.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The repaired summary keeps the facts separate." };
    }
    if (/Source-topic relationship repair attempt/iu.test(prompt)) {
      return {
        summary: "The report describes increased workload and says an additional technician would support routine maintenance and reduce overtime. It separately states that local service operates from the North Garage.",
        "chapter text": "Staffing pressure and local service description",
        confidence: 0.9,
        notes: "",
      };
    }
    return {
      summary: "The staffing report proposes a technician at the North Garage to address workload delays.",
      "chapter text": "Technician proposal at North Garage",
      confidence: 0.9,
      notes: "",
    };
  });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_document_relationship",
      label: "Staffing Report",
      "structured attachment title": "Staffing Report",
      "source kind": "attachment-backed",
      "source excerpt": [
        "Attachment: staffing-report.pdf",
        "Technicians report increased workload and service delays.",
        "Adding a technician would support routine maintenance and reduce overtime.",
        "Based at the North Garage, local service will cover the south district.",
      ].join("\n"),
      "source rows": 4,
      "duration seconds": 0,
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const generation = requests[0];
  const repair = requests.find((request) => /Source-topic relationship repair attempt/iu.test(request.messages?.[1]?.content || ""));
  const audit = requests.find((request) => /Check every concrete claim in CANDIDATE_SUMMARY/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(generation);
  assert.ok(repair);
  assert.ok(audit);
  assert.match(generation.messages[1].content, /DOCUMENT FACT AND RELATIONSHIP SCOPE/iu);
  assert.match(audit.messages[1].content, /DOCUMENT FACT AND RELATIONSHIP SCOPE/iu);
  assert.match(repair.messages[1].content, /DOCUMENT FACT AND RELATIONSHIP SCOPE/iu);
  assert.match(result.summary, /additional technician would support routine maintenance/iu);
  assert.doesNotMatch(result.summary, /propos\w*[^.]*North Garage/iu);
  assert.equal(groundingAudits, 2);
});

test("document repair binds budget amounts to fiscal-year columns instead of the title year", async (t) => {
  let groundingAudits = 0;
  const requests = installModelResponse(t, (request) => {
    const prompt = request.messages?.[1]?.content || "";
    if (/Audit the financial meaning of a civic headline or summary/iu.test(prompt)) {
      return {
        verdict: "PASS",
        claim_type: "requested_funding_or_cost",
        source_support: "direct",
        needs_attribution: false,
        needs_category_qualifier: false,
        feedback: "The amount is source-supported.",
      };
    }
    if (/Check every concrete claim in CANDIDATE_SUMMARY/iu.test(prompt)) {
      groundingAudits += 1;
      return groundingAudits === 1
        ? {
          grounded: false,
          "unsupported claims": ["The candidate places the 2027 title year beside the line-item request, making it unclear which fiscal period the amount belongs to. The row places $0 under 2027 Impact and $127,300 under 2028 Impact."],
          notes: "Omit the title year from item-level prose and bind each amount to its explicit fiscal-period column.",
        }
        : { grounded: true, "unsupported claims": [], notes: "The repaired summary preserves both column periods." };
    }
    if (/Document-only grounding repair attempt/iu.test(prompt)) {
      return {
        summary: "The Manager of Performance and Culture row lists $0 for the 2027 Impact column and $127,300 for the 2028 Impact column.",
        "chapter text": "Manager of Performance and Culture: $0 for 2027 and $127,300 for 2028",
        confidence: 0.9,
        notes: "",
      };
    }
    return {
      summary: "The draft budget documents for the Operating Fund in 2027 request a Manager of Performance and Culture position with a total budget of $127,300.00 for the 2028 fiscal year.",
      "chapter text": "Manager request: $127,300 in 2027",
      confidence: 0.9,
      notes: "",
    };
  });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_document_budget_periods",
      label: "2027 Draft Budget",
      "structured attachment title": "2027 Draft Budget",
      "source kind": "attachment-backed",
      "source excerpt": [
        "Attachment: draft-budget.pdf",
        "FTE Requests | 2027 Impact | 2028 Impact",
        "Manager of Performance and Culture | $0 | $127,300",
      ].join("\n"),
      "source rows": 3,
      "duration seconds": 0,
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
    semanticGroundingAudit: true,
  });

  const repair = requests.find((request) => /Document-only grounding repair attempt/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(repair);
  assert.match(requests[0].messages[1].content, /explicit fiscal-period column/iu);
  assert.match(requests[0].messages[1].content, /omit the title year from item-level prose/iu);
  assert.match(requests[0].messages[1].content, /Do not frame a row as/iu);
  assert.match(repair.messages[1].content, /explicit fiscal-period column/iu);
  assert.match(repair.messages[1].content, /omit the title year from item-level prose/iu);
  assert.match(result.summary, /\$127,300 for the 2028 Impact column/iu);
  assert.doesNotMatch(result.summary, /in 2027 request/iu);
  assert.doesNotMatch(result.summary, /\$127,300[^.]*2027/iu);
  assert.equal(groundingAudits, 2);
});

test("stage3 does not require an attachment child summary to repeat inherited agenda context", async (t) => {
  let groundingAudits = 0;
  const candidate = "Grey County's current mechanic team is struggling to keep up with maintenance and repair requests. Hiring an additional full-time mechanic will let Transportation Services increase preventative maintenance, reduce downtime and overtime, and support service agreements.";
  const requests = installModelResponse(t, (request) => {
    const prompt = request.messages?.[1]?.content || "";
    if (/Check every concrete claim in CANDIDATE_SUMMARY/iu.test(prompt)) {
      groundingAudits += 1;
      if (/DOCUMENT SUBSECTION CONTEXT AUDIT/iu.test(prompt)) {
        return { grounded: true, "unsupported claims": [], notes: "The source facts are supported; item and attachment identity are supplied separately." };
      }
      return {
        grounded: false,
        "unsupported claims": ["The candidate presents the source as a standalone report because it omits the attached document and agenda item context."],
        notes: "The facts are supported, but the summary does not repeat the parent document identity.",
      };
    }
    return {
      summary: candidate,
      "chapter text": "Mechanic staffing need and intended benefits",
      confidence: 0.9,
      notes: "",
    };
  });

  const result = await summarizeGroundedUnit({
    unit: {
      "unit id": "ground_attachment_child_context",
      "agenda item": "3.a",
      label: "3.a Draft Budget Documents",
      "source kind": "attachment-backed",
      "authoritative structured agenda source excerpt": [
        "Authoritative structured eScribe agenda item: 3.a",
        "Structured agenda title: 2027 Draft Budget Documents",
        "Structured attachment title: 2027 Draft Budget Documents",
      ].join("\n"),
      "source excerpt": [
        "Mechanic",
        "Due to increasing contract demands and a growing volume of work, Grey County's current mechanic team is struggling to keep up with maintenance and repair requests.",
        "Hiring an additional full-time mechanic will let Transportation Services increase preventative maintenance, reduce downtime and overtime, and support service agreements.",
      ].join("\n\n"),
      "source rows": 4,
      "duration seconds": 0,
      substantive: true,
    },
    focus: "newsworthy factual civic reporting",
    llmModel: "qwen3.5:9b",
    ollamaUrl: "http://ollama.invalid/api/chat",
    isChild: true,
    semanticGroundingAudit: true,
  });

  const audit = requests.find((request) => /Check every concrete claim in CANDIDATE_SUMMARY/iu.test(request.messages?.[1]?.content || ""));
  assert.ok(audit);
  assert.match(audit.messages[1].content, /DOCUMENT SUBSECTION CONTEXT AUDIT/iu);
  assert.match(audit.messages[1].content, /Structured agenda title: 2027 Draft Budget Documents/iu);
  assert.match(audit.messages[1].content, /Structured attachment title: 2027 Draft Budget Documents/iu);
  assert.equal(groundingAudits, 1);
  assert.equal(result.summary, candidate);
  assert.equal(requests.some((request) => /Document-only grounding repair attempt/iu.test(request.messages?.[1]?.content || "")), false);
});
