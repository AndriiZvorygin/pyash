# Container Layout

Each container now lives in its own self-contained folder.

## Folders

- `container/pyash/`: Pyash development container (Dockerfile, compose, scripts, generated override, minds).
- `container/searxng/`: SearXNG + Redis container (compose, settings, scripts, env).
- `container/whisperx/`: WhisperX transcription service (compose, API wrapper, scripts, cache).
- `container/speaker/`: Speaker identity service (compose, API wrapper, scripts, cache).
- `container/glimmer/`: Muse Glimmer llama.cpp runtime image (CUDA 12.8, sm_86); also used by the `glimmer` service in `container/gpu-housekeeper/`.

## Standalone Git Projects

You can initialize and publish either subtree independently:

- `container/pyash/`
- `container/searxng/`
- `container/whisperx/`
- `container/speaker/`

## Compatibility Wrappers

Legacy entrypoints remain in `container/command/` and `container/build.sh`, forwarding to `container/pyash/command/`.
