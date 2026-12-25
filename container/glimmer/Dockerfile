# Muse Glimmer runtime image.
#
# Builds llama.cpp pinned at the revision that first shipped Muse Glimmer 1.5
# (text + vision) support, compiled for sm_86 (RTX 3090 / Ampere), and ships it
# on an Ubuntu 22.04 + CUDA 12.8 runtime base so the image runs on any host with
# an NVIDIA driver new enough for CUDA 12.
#
# Build:
#   docker build -t liberit/glimmer:cuda12.8-sm86-7e9975545 container/glimmer
#
# Run (models mounted read-only):
#   docker run --rm --gpus all -p 8083:8083 \
#     -v /path/to/muse-glimmer:/models:ro liberit/glimmer:latest \
#     -m /models/Muse-Glimmer-1.5-30B-INT4-Q4_K.gguf \
#     --mmproj /models/mmproj-Muse-Glimmer-1.5-30B-INT4.gguf \
#     --host 0.0.0.0 --port 8083

ARG LLAMA_CPP_REPO=https://github.com/ggml-org/llama.cpp
ARG LLAMA_CPP_REF=7e99755453eb8bde3054c969bc737ae8c5433268
ARG CUDA_ARCHITECTURES=86

FROM nvidia/cuda:12.8.1-devel-ubuntu22.04 AS build

ARG LLAMA_CPP_REPO
ARG LLAMA_CPP_REF
ARG CUDA_ARCHITECTURES

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git cmake build-essential \
  && rm -rf /var/lib/apt/lists/* \
  # The driver library is absent at build time; expose the toolkit stub under its
  # SONAME so shared-library consumers link (the runtime image supplies the real driver).
  && ln -s /usr/local/cuda/lib64/stubs/libcuda.so /usr/lib/x86_64-linux-gnu/libcuda.so.1

RUN git clone --filter=blob:none --no-checkout "$LLAMA_CPP_REPO" /src \
  && git -C /src fetch --depth 1 origin "$LLAMA_CPP_REF" \
  && git -C /src checkout FETCH_HEAD

RUN cmake -S /src -B /build \
    -DCMAKE_BUILD_TYPE=Release \
    -DGGML_CUDA=ON \
    -DCMAKE_CUDA_ARCHITECTURES="$CUDA_ARCHITECTURES" \
    -DGGML_CUDA_FA_QUANTS="f16-f16;bf16-bf16;q4_0-q4_0;q8_0-q8_0" \
    -DLLAMA_CURL=OFF \
    -DBUILD_SHARED_LIBS=ON \
    -DLLAMA_BUILD_TESTS=OFF \
    -DLLAMA_BUILD_EXAMPLES=OFF \
    -DLLAMA_TESTS_INSTALL=OFF \
  && cmake --build /build -j"$(nproc)" \
  && cmake --install /build --prefix /install

FROM nvidia/cuda:12.8.1-runtime-ubuntu22.04

# The shared-library build links OpenMP; the runtime image ships without it.
# libmtmd decodes WebP and video buffers by shelling out to ffmpeg/ffprobe
# (PNG/JPEG go through Wuffs), so vision input fails with "Failed to load
# image or audio file" without them. Ubuntu 22.04's ffmpeg 4.4 is not enough:
# mtmd probes buffers with `cache:pipe:0 -read_ahead_limit -1`, which 4.4's
# cache protocol rejects (exit 1), so every WebP fails. Ship the static
# ffmpeg 7 build, which handles that probe; /usr/local/bin precedes
# /usr/bin on PATH.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libgomp1 curl xz-utils ca-certificates \
  && curl -fsSL -o /tmp/ffmpeg.tar.xz https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz \
  && tar -xf /tmp/ffmpeg.tar.xz -C /tmp \
  && install -m 0755 /tmp/ffmpeg-*-amd64-static/ffprobe /tmp/ffmpeg-*-amd64-static/ffmpeg /usr/local/bin/ \
  && rm -rf /tmp/ffmpeg.tar.xz /tmp/ffmpeg-*-amd64-static /var/lib/apt/lists/*

COPY --from=build /install /usr/local
RUN ldconfig
ENV LD_LIBRARY_PATH=/usr/local/lib

EXPOSE 8083
ENTRYPOINT ["llama-server"]
