# Muse Glimmer Docker runtime

Standalone container for running [Muse Glimmer 1.5 30B](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B-GGUF)
locally with llama.cpp on an NVIDIA Ampere GPU (RTX 3090 / 3080 / A6000 class, `sm_86`).

The image builds llama.cpp pinned at
[`7e99755453eb8bde3054c969bc737ae8c5433268`](https://github.com/ggml-org/llama.cpp/tree/7e99755453eb8bde3054c969bc737ae8c5433268)
(the first revision with Muse Glimmer 1.5 text + vision support) with CUDA 12.8 and
`sm_86` kernels, and ships it on Ubuntu 22.04 + the CUDA 12.8 runtime libraries.

## Requirements

- NVIDIA driver new enough for CUDA 12 (525+), tested on 580.x.
- Docker with the NVIDIA container runtime (`--gpus all` works).
- ~22.5 GB of free VRAM for the INT4 model + projector + DFlash drafter at the
  configured 262,144-token context; the 24 GB RTX 3090 can run it, but leave
  competing GPU models unloaded.
- The official GGUF files (~19 GB total):
  `Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf`, `mmproj-Muse-Glimmer-1.5-30B-INT4.gguf`,
  and optionally `dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf` (speculative drafter).

## Build

```bash
docker build -t liberit/glimmer:cuda12.8-sm86-7e9975545 container/glimmer
```

Override the pinned revision or architecture with build args if you need them:

```bash
docker build \
  --build-arg LLAMA_CPP_REF=<sha> \
  --build-arg CUDA_ARCHITECTURES=86 \
  -t liberit/glimmer:cuda12.8-sm86-<sha> container/glimmer
```

## Run

```bash
docker run --rm --gpus all -p 8083:8083 \
  -v /path/to/muse-glimmer:/models:ro \
  liberit/glimmer:latest \
  -m /models/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf \
  --mmproj /models/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf \
  --model-draft /models/dflash-Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf \
  --spec-type draft-dflash2 \
  --alias muse-glimmer \
  --host 0.0.0.0 --port 8083 \
  --ctx-size 262144 --n-gpu-layers all --parallel 1 \
  --flash-attn on --no-webui
```

The entrypoint is `llama-server`, so every llama.cpp flag can be appended.
The server exposes an OpenAI-compatible API at `http://localhost:8083/v1`.

## Notes

- Glimmer is a dense ~29.6B model: it is slower per token than MoE models of
  similar VRAM, but it adds vision/video input and long context.
- The model is Apache-2.0; llama.cpp is MIT. This container only packages the
  runtime — download the weights from Hugging Face yourself.
- In this repository the image is used by the `glimmer` service in
  `container/gpu-housekeeper/service/compose.gpu.yaml`; the GPU Housekeeper owns
  container lifecycle and routes `glimmer-chat` jobs to it.
