# Examples

`examples/pyash/` holds 400+ `.pya` programs. Most are regression evidence for
specific features, not tutorials. This index is the curated ladder: run these
top to bottom, each takes seconds and needs no model backend, network service,
or configuration.

Run any example from the repository root:

```bash
./run examples/pyash/hello-world.pya
```

## Ladder (no setup)

| Step | Example | What it shows |
| --- | --- | --- |
| 1 | `hello-world.pya` | Storing a text fact and writing it out. |
| 2 | `add-basic.pya` | A stored number, an imperative `plus` command, and a query. |
| 3 | `ceremony-invoke.pya` | Defining and invoking a ceremony (function-like reuse). |
| 4 | `evoke-ret.pya` | `this` / `ret` sandpit semantics inside a ceremony. |
| 5 | `read-file.pya` | Reading a file into memory. |
| 6 | `compile-loop.pya` | Compiling a Pyash program toward machine code. |

All six were verified to exit 0 on a plain checkout after `npm ci`.

## Needs a model backend

These exercise `mind` / provider relays and will fail or wait without one.
Configure a relay first with `pyash configure mind`, or use the managed
[GPU Housekeeper](../container/gpu-housekeeper/README.md) path:

- `mind-hello.pya` — minimal model-backed greeting.
- `mind-tool-call.pya` — model tool calling.
- `gptoss-hello.pya`, `mind-glm-hello.pya` — provider-specific greetings.

## Browsing the rest

- `examples/pyash/*.pya` — feature examples grouped by area (compile, hear,
  say, translation, VLIW, agent workflows). Many need backends; the file name
  usually says which.
- `examples/TEMPLATE.md` — template for adding a new example.
- `node command/audit_examples.mjs` executes every example through the real
  runner and reports `passed` / `needs input` / `needs backend` / `failed`.
  It takes about twelve minutes, so it runs on a monthly cadence, not per
  change.
