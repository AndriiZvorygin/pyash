import assert from "node:assert/strict";
import test from "node:test";

import { ytDlpExtractorArgs } from "../command/draw_meeting_cover_from_transcript_folder.mjs";
import { appendYoutubeExtractorArgs } from "../program/library/reporter_shared/youtube-extractor-args.mjs";

test("YouTube reporter commands leave player-client selection to yt-dlp by default", () => {
  const args = ["--dump-single-json", "--skip-download"];
  assert.deepEqual(appendYoutubeExtractorArgs(args, "https://www.youtube.com/watch?v=example"), args);
});

test("explicit YouTube extractor configuration applies only to YouTube URLs", () => {
  assert.deepEqual(
    appendYoutubeExtractorArgs(["--dump-single-json"], "https://youtu.be/example", "youtube:player_client=android"),
    ["--dump-single-json", "--extractor-args", "youtube:player_client=android"],
  );
  assert.deepEqual(
    appendYoutubeExtractorArgs(["--dump-single-json"], "https://example.com/video", "youtube:player_client=android"),
    ["--dump-single-json"],
  );
});

test("YouTube cover metadata and clip requests leave client selection to yt-dlp by default", () => {
  const andriiArgs = process.env.ANDRII_YTDLP_EXTRACTOR_ARGS;
  const genericArgs = process.env.YTDLP_EXTRACTOR_ARGS;
  delete process.env.ANDRII_YTDLP_EXTRACTOR_ARGS;
  delete process.env.YTDLP_EXTRACTOR_ARGS;
  try {
    assert.deepEqual(ytDlpExtractorArgs("https://www.youtube.com/watch?v=example"), []);
    assert.deepEqual(
      ytDlpExtractorArgs("https://www.youtube.com/watch?v=example", "youtube:player_client=web"),
      ["--extractor-args", "youtube:player_client=web"],
    );
    assert.deepEqual(
      ytDlpExtractorArgs("https://example.com/video", "youtube:player_client=web"),
      [],
    );
  } finally {
    if (andriiArgs === undefined) delete process.env.ANDRII_YTDLP_EXTRACTOR_ARGS;
    else process.env.ANDRII_YTDLP_EXTRACTOR_ARGS = andriiArgs;
    if (genericArgs === undefined) delete process.env.YTDLP_EXTRACTOR_ARGS;
    else process.env.YTDLP_EXTRACTOR_ARGS = genericArgs;
  }
});
