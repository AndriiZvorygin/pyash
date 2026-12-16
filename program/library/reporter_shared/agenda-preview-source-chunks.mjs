function splitOversizedBlock(block = "", targetChars = 8000) {
  const pieces = [];
  let remaining = String(block || "").trim();
  const target = Math.max(1000, Number(targetChars || 8000));
  while (remaining.length > target) {
    const searchFloor = Math.floor(target * 0.6);
    const candidate = remaining.slice(0, target + 1);
    const lineBreakAt = candidate.lastIndexOf("\n");
    const whitespaceAt = lineBreakAt >= searchFloor
      ? lineBreakAt
      : Math.max(candidate.lastIndexOf(" "), candidate.lastIndexOf("\t"));
    const splitAt = whitespaceAt >= searchFloor ? whitespaceAt : target;
    pieces.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining) pieces.push(remaining);
  return pieces.filter(Boolean);
}

// PDF-to-text extraction can turn a drawing, survey plan, or scanned table
// into hundreds of thousands of whitespace-padded coordinate fragments. Such
// OCR is retained in the original attachment and remains linkable, but it is
// not useful prose context and causes character-window summaries to repeat
// the same administrative claim. Keep the attachment heading plus a short
// provenance note in the LLM source bundle while retaining ordinary narrative
// and table text unchanged.
export function prepareAgendaPreviewSource(source = "") {
  const value = String(source || "").trim();
  if (!value) return "";
  const blocks = value.split(/(?=---\n\nAttachment:\s*)/u);
  return blocks.map((block) => {
    const text = String(block || "").trim();
    if (!/^---\n\nAttachment:/u.test(text) || text.length < 20000) return text;
    const alphanumeric = (text.match(/[A-Za-z0-9]/gu) || []).length;
    const density = alphanumeric / Math.max(1, text.length);
    if (density >= 0.08) return text;
    const headerEnd = text.indexOf("\n\n", 16);
    const header = headerEnd > 0 ? text.slice(0, headerEnd).trim() : text.slice(0, 1000).trim();
    return `${header}\n\n[Attachment text omitted from the prose window because PDF extraction is dominated by image/map OCR; the original attachment remains available.]`;
  }).filter(Boolean).join("\n\n");
}

export function chunkAgendaPreviewSource(source = "", {
  maxChars = 16000,
  targetChars = 14000,
} = {}) {
  const maximum = Math.max(2000, Number(maxChars || 16000));
  const target = Math.min(maximum, Math.max(1000, Number(targetChars || 14000)));
  const blocks = String(source || "")
    .split(/\n{2,}/u)
    .map((value) => value.trim())
    .filter(Boolean)
    .flatMap((block) => splitOversizedBlock(block, target));

  const chunks = [];
  let chunk = "";
  for (const block of blocks) {
    const combined = chunk ? `${chunk}\n\n${block}` : block;
    if (chunk && combined.length > maximum) {
      chunks.push(chunk);
      chunk = block;
    } else {
      chunk = combined;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export function groupAgendaPreviewChapters(chapters = [], { maxChars = 16000 } = {}) {
  const maximum = Math.max(2000, Number(maxChars || 16000));
  const result = [];
  let group = [];
  let groupChars = 0;

  const flush = () => {
    if (!group.length) return;
    if (group.length === 1) {
      result.push(group[0]);
      group = [];
      groupChars = 0;
      return;
    }

    const first = group[0];
    const last = group[group.length - 1];
    const sourceExcerpt = group
      .map((chapter) => String(chapter?.["source excerpt"] || "").trim())
      .join("\n\n");
    const sourceChapterIds = [];
    for (const chapter of group) {
      const ids = Array.isArray(chapter?.["source chapter ids"])
        ? chapter["source chapter ids"]
        : [chapter?.["chapter id"]];
      for (const id of ids) {
        const normalized = String(id || "").trim();
        if (normalized && normalized !== sourceChapterIds.at(-1)) sourceChapterIds.push(normalized);
      }
    }
    const combined = {
      ...first,
      "chapter id": `${String(first?.["chapter id"] || "chapter")}..${String(last?.["chapter id"] || "chapter")}`,
      "source chapter ids": sourceChapterIds,
      "ordering index": Number(first?.["ordering index"] || 0),
      "row start": Number(first?.["row start"] || 0),
      "row end": Number(last?.["row end"] || 0),
      "source rows": group.reduce((sum, chapter) => sum + Math.max(0, Number(chapter?.["source rows"] || 0)), 0),
      since: Number(first?.since || 0),
      until: Number(last?.until || 0),
      "source excerpt": sourceExcerpt,
      "source chars": sourceExcerpt.length,
      "part index": 1,
      "part total": 1,
    };
    delete combined.title;
    result.push(combined);
    group = [];
    groupChars = 0;
  };

  for (const chapter of Array.isArray(chapters) ? chapters : []) {
    const excerpt = String(chapter?.["source excerpt"] || "").trim();
    const current = group[group.length - 1];
    const currentOwner = String(current?.["structured attachment title"] || "").trim();
    const nextOwner = String(chapter?.["structured attachment title"] || "").trim();
    const currentOrder = Number(current?.["ordering index"]);
    const nextOrder = Number(chapter?.["ordering index"]);
    const currentBoundary = Number(current?.["source boundary index"]);
    const nextBoundary = Number(chapter?.["source boundary index"]);
    const sameContiguousSource = Boolean(current)
      && currentOwner
      && currentOwner === nextOwner
      && String(current?.["parent unit id"] || "")
        === String(chapter?.["parent unit id"] || "")
      && Number.isFinite(currentOrder)
      && Number.isFinite(nextOrder)
      && nextOrder === currentOrder + 1
      && (!Number.isFinite(currentBoundary)
        || !Number.isFinite(nextBoundary)
        || nextBoundary > currentBoundary);
    const nextLength = groupChars + (group.length ? 2 : 0) + excerpt.length;
    if (group.length && (!sameContiguousSource || nextLength > maximum)) flush();
    group.push(chapter);
    groupChars += (group.length > 1 ? 2 : 0) + excerpt.length;
  }

  flush();
  return result;
}

export function mapAgendaPreviewChapterLineage(chapters = [], sourceChapters = []) {
  const sources = (Array.isArray(sourceChapters) ? sourceChapters : [])
    .map((chapter) => ({
      id: String(chapter?.["chapter id"] || "").trim(),
      rowStart: Number(chapter?.["row start"]),
      rowEnd: Number(chapter?.["row end"]),
    }))
    .filter((chapter) => chapter.id
      && Number.isInteger(chapter.rowStart)
      && Number.isInteger(chapter.rowEnd)
      && chapter.rowEnd >= chapter.rowStart);

  return (Array.isArray(chapters) ? chapters : []).map((chapter) => {
    const rowStart = Number(chapter?.["row start"]);
    const rowEnd = Number(chapter?.["row end"]);
    const sourceChapterIds = sources
      .filter((source) => source.rowEnd >= rowStart && source.rowStart <= rowEnd)
      .map((source) => source.id);
    if (!sourceChapterIds.length) {
      throw new Error(`agenda preview chapter has no source lineage row_start=${rowStart} row_end=${rowEnd}`);
    }
    return { ...chapter, "source chapter ids": sourceChapterIds };
  });
}

export function buildAgendaPreviewChunkSpans(source = "", {
  rowStart = 0,
  sourceRows = 1,
  since = 0,
  durationSeconds = 0,
  maxChars = 16000,
  targetChars = 14000,
  structuredAttachmentTitles = [],
  inheritedAttachmentTitle = "",
  inheritedSourceBoundaryIndex = Number.NaN,
} = {}) {
  const chunks = chunkAgendaPreviewSource(source, { maxChars, targetChars });
  if (!chunks.length) return [];

  const firstRow = Math.max(0, Math.trunc(Number(rowStart) || 0));
  const totalRows = Math.max(chunks.length, Math.trunc(Number(sourceRows) || 1));
  const firstSince = Number.isFinite(Number(since)) ? Number(since) : 0;
  const totalDuration = Math.max(0, Number(durationSeconds) || 0);
  const totalWeight = Math.max(1, chunks.reduce((sum, text) => sum + text.length, 0));
  let remainingRows = totalRows;
  let remainingWeight = totalWeight;
  let nextRow = firstRow;
  let nextSince = firstSince;
  let searchFrom = 0;
  const normalizedSource = String(source || "").replace(/\r\n?/gu, "\n");
  const sourceLower = normalizedSource.toLocaleLowerCase("en-CA");
  const suppliedTitles = (Array.isArray(structuredAttachmentTitles) ? structuredAttachmentTitles : [])
    .map((title) => String(title || "").trim())
    .filter(Boolean);
  const titles = [...new Set(suppliedTitles)];
  const duplicateTitles = new Set(titles.filter((title) => (
    suppliedTitles.filter((candidate) => candidate.toLocaleLowerCase("en-CA") === title.toLocaleLowerCase("en-CA")).length > 1
  )));
  const markers = titles.map((title) => ({
    title,
    marker: `attachment: ${title.toLocaleLowerCase("en-CA")}\n`,
  }));

  return chunks.map((text, index) => {
    const remainingChunks = chunks.length - index;
    const rows = remainingChunks === 1
      ? remainingRows
      : Math.max(
        1,
        Math.min(
          remainingRows - (remainingChunks - 1),
          Math.round((remainingRows * text.length) / Math.max(1, remainingWeight)),
        ),
      );
    const rowEnd = nextRow + rows - 1;
    const isLast = index === chunks.length - 1;
    const until = isLast
      ? firstSince + totalDuration
      : nextSince + ((totalDuration * text.length) / totalWeight);
    const normalizedText = text.replace(/\r\n?/gu, "\n");
    const localSourceBoundaryIndex = normalizedSource.indexOf(normalizedText.slice(0, Math.min(120, normalizedText.length)), searchFrom);
    if (localSourceBoundaryIndex >= 0) searchFrom = localSourceBoundaryIndex + text.length;
    const inheritedBoundaryIndex = Number(inheritedSourceBoundaryIndex);
    const sourceBoundaryIndex = localSourceBoundaryIndex >= 0
      ? (Number.isFinite(inheritedBoundaryIndex) ? inheritedBoundaryIndex + localSourceBoundaryIndex : localSourceBoundaryIndex)
      : inheritedBoundaryIndex;
    const activeMarkers = markers
      .map((entry) => ({ ...entry, index: sourceLower.lastIndexOf(entry.marker, Math.max(0, localSourceBoundaryIndex)) }))
      .filter((entry) => entry.index >= 0)
      .sort((a, b) => b.index - a.index);
    let structuredAttachmentTitle = "";
    if (activeMarkers.length && sourceBoundaryIndex >= 0) {
      const active = activeMarkers[0];
      const endIndex = localSourceBoundaryIndex + text.length;
      const nextMarkerIndex = markers
        .map((entry) => sourceLower.indexOf(entry.marker, localSourceBoundaryIndex + 1))
        .filter((markerIndex) => markerIndex >= 0 && markerIndex < endIndex)
        .sort((a, b) => a - b)[0];
      const duplicateLabel = duplicateTitles.has(active.title);
      if (nextMarkerIndex === undefined && !duplicateLabel) structuredAttachmentTitle = active.title;
    } else if (!activeMarkers.length) {
      structuredAttachmentTitle = String(inheritedAttachmentTitle || "").trim();
    }
    const span = {
      text,
      rowStart: nextRow,
      rowEnd,
      sourceRows: rows,
      since: nextSince,
      until,
      durationSeconds: Math.max(0, until - nextSince),
      "source boundary index": sourceBoundaryIndex,
      "structured attachment title": structuredAttachmentTitle,
    };
    remainingRows -= rows;
    remainingWeight -= text.length;
    nextRow = rowEnd + 1;
    nextSince = until;
    return span;
  });
}

export function buildAgendaPreviewAttachmentChapterSpans(source = "", {
  rowStart = 0,
  sourceRows = 1,
  since = 0,
  durationSeconds = 0,
  maxChars = 16000,
  targetChars = 14000,
  structuredAttachmentTitles = [],
} = {}) {
  const normalizedSource = String(source || "").replace(/\r\n?/gu, "\n");
  const sourceLower = normalizedSource.toLocaleLowerCase("en-CA");
  const titles = [...new Set((Array.isArray(structuredAttachmentTitles) ? structuredAttachmentTitles : [])
    .map((title) => String(title || "").trim())
    .filter(Boolean))];
  if (!normalizedSource || !titles.length) return [];

  const markerRows = [];
  for (const title of titles) {
    const marker = `attachment: ${title.toLocaleLowerCase("en-CA")}\n`;
    let searchFrom = 0;
    let occurrenceCount = 0;
    const starts = [];
    while (searchFrom < sourceLower.length) {
      const markerAt = sourceLower.indexOf(marker, searchFrom);
      if (markerAt < 0) break;
      searchFrom = markerAt + marker.length;
      if (markerAt < 5 || sourceLower.slice(markerAt - 5, markerAt) !== "---\n\n") continue;
      occurrenceCount += 1;
      starts.push(markerAt - 5);
    }
    for (const start of starts) {
      markerRows.push({ start, title: occurrenceCount === 1 ? title : "" });
    }
  }
  markerRows.sort((a, b) => a.start - b.start);
  const uniqueMarkers = markerRows.filter((marker, index) => (
    index === 0 || marker.start !== markerRows[index - 1].start
  ));
  if (!uniqueMarkers.length) return [];

  const segments = [
    { start: 0, end: uniqueMarkers[0].start, title: "" },
    ...uniqueMarkers.map((marker, index) => ({
      start: marker.start,
      end: uniqueMarkers[index + 1]?.start ?? normalizedSource.length,
      title: marker.title,
    })),
  ].filter((segment) => segment.end > segment.start);
  const totalRows = Math.max(segments.length, Math.trunc(Number(sourceRows) || 1));
  const totalDuration = Math.max(0, Number(durationSeconds) || 0);
  const totalWeight = Math.max(1, segments.reduce((sum, segment) => sum + segment.end - segment.start, 0));
  let remainingRows = totalRows;
  let remainingWeight = totalWeight;
  let nextRow = Math.max(0, Math.trunc(Number(rowStart) || 0));
  let nextSince = Number.isFinite(Number(since)) ? Number(since) : 0;
  const output = [];

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    const text = normalizedSource.slice(segment.start, segment.end);
    const remainingSegments = segments.length - index;
    const weight = text.length;
    const rows = remainingSegments === 1
      ? remainingRows
      : Math.max(
        1,
        Math.min(
          remainingRows - (remainingSegments - 1),
          Math.round((remainingRows * weight) / Math.max(1, remainingWeight)),
        ),
      );
    const until = remainingSegments === 1
      ? Number(since || 0) + totalDuration
      : nextSince + ((totalDuration * weight) / totalWeight);
    const spans = buildAgendaPreviewChunkSpans(text, {
      rowStart: nextRow,
      sourceRows: rows,
      since: nextSince,
      durationSeconds: Math.max(0, until - nextSince),
      maxChars,
      targetChars,
      structuredAttachmentTitles: titles,
      inheritedAttachmentTitle: segment.title,
      inheritedSourceBoundaryIndex: segment.start,
    });
    for (const span of spans) {
      output.push({
        ...span,
        "structured attachment title": segment.title,
        "source boundary index": Number.isFinite(Number(span["source boundary index"]))
          ? Number(span["source boundary index"])
          : segment.start,
      });
    }
    remainingRows -= rows;
    remainingWeight -= weight;
    nextRow += rows;
    nextSince = until;
  }

  const reassembled = output.map((span) => span.text).join("\n\n").replace(/\s+/gu, " ").trim();
  const expected = normalizedSource.replace(/\s+/gu, " ").trim();
  if (!output.length || reassembled !== expected) {
    throw new Error("agenda preview attachment chunking changed or lost source text");
  }
  return output;
}
