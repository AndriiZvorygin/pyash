import test from "node:test";
import assert from "node:assert/strict";

import {
  agendaItemCodeFromHeading,
  isStructuralAgendaParent,
} from "../program/library/reporter_shared/agenda-item-structure.mjs";

test("agenda heading identity extracts canonical parent and child codes", () => {
  assert.equal(agendaItemCodeFromHeading("7 DEPUTATIONS AND PRESENTATIONS"), "7");
  assert.equal(agendaItemCodeFromHeading("7.a Glassworks Village"), "7.a");
  assert.equal(agendaItemCodeFromHeading("Public Forum"), "");
});

test("structural agenda parents are identified only when canonical children exist", () => {
  const sections = [
    { heading: "7 DEPUTATIONS AND PRESENTATIONS" },
    { heading: "7.a Glassworks Village" },
    { heading: "8 PUBLIC FORUM" },
  ];
  assert.equal(isStructuralAgendaParent(sections[0], sections), true);
  assert.equal(isStructuralAgendaParent(sections[2], sections), false);
});
