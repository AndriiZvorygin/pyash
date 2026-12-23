function isYoutubeUrl(value = "") {
  try {
    const hostname = new URL(String(value || "").trim()).hostname.toLowerCase();
    return hostname === "youtu.be" || hostname === "youtube.com" || hostname.endsWith(".youtube.com");
  } catch {
    return false;
  }
}

export function appendYoutubeExtractorArgs(baseArgs = [], url = "", extractorArgs = "") {
  const args = Array.isArray(baseArgs) ? [...baseArgs] : [];
  const configured = String(extractorArgs || "").trim();
  if (!configured || !isYoutubeUrl(url)) return args;
  return [...args, "--extractor-args", configured];
}
