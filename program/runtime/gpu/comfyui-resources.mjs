const DEFAULT_COMFYUI_VRAM_MB = 12000;
const ACESTEP_XL_VRAM_MB = 20000;

function positiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function collectModelNames(value, names = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectModelNames(item, names);
    return names;
  }
  if (!value || typeof value !== "object") return names;

  for (const [key, item] of Object.entries(value)) {
    if (["unet_name", "ckpt_name", "checkpoint", "model_name"].includes(key) && typeof item === "string") {
      names.push(item);
    }
    if (item && typeof item === "object") collectModelNames(item, names);
  }
  return names;
}

export function resolveComfyUiVramRequiredMb({ prompt, configuredVramRequiredMb } = {}) {
  const configured = positiveInteger(configuredVramRequiredMb, DEFAULT_COMFYUI_VRAM_MB);
  const containsAceStepXl = collectModelNames(prompt).some((name) => /acestep[^/\\]*_xl/iu.test(name));
  return containsAceStepXl ? Math.max(configured, ACESTEP_XL_VRAM_MB) : configured;
}
