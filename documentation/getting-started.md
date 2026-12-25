# Getting started

A five-minute path from clone to first program. Everything here runs locally
with no model, network service, or configuration. Model-backed features
(`mind`, channels, agents) are optional extras, covered at the end.

## 1. Prerequisites

- Node.js 20 or newer (`node --version`).
- Git and npm (bundled with Node).

## 2. Clone and install

```bash
git clone https://gitlab.com/pyac/pyash.git
cd pyash
npm ci
```

`npm ci` installs the runtime dependencies and takes a few seconds. Do not
skip it: the core path imports packages such as `yaml`, so `./run` fails on a
bare clone until dependencies are installed.

The GPU Housekeeper is a git submodule. Clone with
`git clone --recurse-submodules` only if you plan to use `./housekeeper`
(model-backed inference); the language and compiler work without it.

## 3. Run hello world

```bash
./run examples/pyash/hello-world.pya
```

Expected output:

```text
Hello, world!
```

The run also writes a result artifact under `artifacts/` and prints its path.
Artifacts are evidence, not required input; the program itself is the two
sentences in the file.

## 4. Try the REPL

```bash
node program/main.mjs
```

Enter sentences one at a time:

```text
exists su name counter ob num 7 be number ya
ob num 2 to name counter be plus do
su name counter ob what que
```

Commands: `mem` dumps remembered sentences, `reset` clears memory, `paste`
enters multi-line mode, `help` (or `?`) reprints the banner, `quit` exits.

## 5. Write your own program

Create `first.pya`:

```text
exists su name counter ob num 7 be number ya
ob num 2 to name counter be plus do
su name counter ob what que
```

Run it:

```bash
./run first.pya
```

Pyash programs are typed sentences: a subject (`su`), object (`ob`), and verb
(`be` / `do`), with case roles such as `from` and `to`. The runtime dispatches
on the verb plus the case/type shape — there are no positional arguments.
See [Usage](reference.md) for more sentence shapes and
[the specification index](specifications/00-index.md) for the normative
contract.

## 6. Check your work

Fast smoke check:

```bash
node --test quiz/core.test.mjs
```

Full suite (the merge gate):

```bash
npm test
```

New behavior should ship with a quiz under `quiz/`; see
[implementation rules](agent/implementation-rules.md).

## 7. Go further

- [Examples index](../examples/README.md) — a curated ladder of local
  examples, from arithmetic to ceremonies, file reads, and compilation.
- [Usage](reference.md) — REPL, traces, runners, environment, external tools.
- `pyash configure intro` (after `npm link`) — optional setup wizard for
  channels, model relays, and agents, in recommended order.
- [Agent guide](agent/index.md) — task-oriented entry points for contributors.
- [GPU Housekeeper guide](../container/gpu-housekeeper/README.md) — managed
  model inference across hosts. Pyash model work goes through Housekeeper;
  do not build a parallel queue.
