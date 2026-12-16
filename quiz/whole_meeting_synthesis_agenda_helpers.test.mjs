import assert from "node:assert/strict";
import test from "node:test";

import {
  filterUpcomingDatedPriorMinutesItems,
  stripUpcomingProceedingsConfirmationBylawAttachmentText,
} from "../program/library/reporter_shared/whole-meeting-synthesis.mjs";

test("upcoming preview excludes only explicitly dated prior minutes from news candidates", () => {
  const items = [
    { item: "1", title: "Minutes of November 12, 2026", attachments: [] },
    { item: "2", title: "Minutes of December 10, 2026", attachments: [] },
    { item: "3", title: "Minutes of previous meeting", attachments: [] },
    { item: "4", title: "Bridge replacement report", attachments: [] },
  ];

  assert.deepEqual(
    filterUpcomingDatedPriorMinutesItems(items, items, "2026-12-10", { upcoming: true }).map((item) => item.item),
    ["2", "3", "4"],
  );
  assert.deepEqual(
    filterUpcomingDatedPriorMinutesItems(items, items, "2026-12-10", { upcoming: false }),
    items,
  );
});

test("upcoming preview strips only structured attachments explicitly titled as proceedings-confirmation bylaws", () => {
  const source = [
    "Agenda item 18: By-law 2026-44 and zoning amendment",
    "",
    "---",
    "",
    "Attachment: By-law 2026-44 Confirmation of Proceedings.pdf",
    "Source: https://example.test/confirmation.pdf",
    "",
    "A by-law to confirm proceedings of the Council meeting.",
    "",
    "---",
    "",
    "Attachment: By-law 2026-45 Zoning Amendment.pdf",
    "Source: https://example.test/zoning.pdf",
    "",
    "The by-law would amend the zoning map for the proposed site.",
  ].join("\n");
  const labels = ["By-law 2026-44 Confirmation of Proceedings.pdf", "By-law 2026-45 Zoning Amendment.pdf"];
  const result = stripUpcomingProceedingsConfirmationBylawAttachmentText(source, labels, { upcoming: true });

  assert.match(result, /Attachment: By-law 2026-44 Confirmation of Proceedings\.pdf/u);
  assert.doesNotMatch(result, /A by-law to confirm proceedings of the Council meeting/u);
  assert.match(result, /The by-law would amend the zoning map/u);
  assert.equal(stripUpcomingProceedingsConfirmationBylawAttachmentText(source, labels, { upcoming: false }), source);
});
