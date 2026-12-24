#!/usr/bin/env python3
"""Benchmark free CommandCode Provider API models on low-tier vs coding tasks.

Reads the API key from $CMD_API_KEY, else ~/.commandcode/auth.json (never printed).
Usage: python3 command/commandcode_bench.py [--models a,b] [--reps 2] [--out results.json]
"""
import argparse
import json
import os
import re
import time
import urllib.error
import urllib.request
import uuid

BASE = os.environ.get("CMD_BASE_URL", "https://api.commandcode.ai/provider/v1")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
FREE_MODELS = [
    "recursive/flint-v1.1:free",
    "reflection/beam-contributor:free",
    "stealth/crux-alpha:free",
    "stealth/glyph-cluster:free",
]

# (id, tier, prompt, checker) — checker returns (ok, detail) from the raw reply.
TASKS = [
    ("extract-emails", "low",
     "Extract every email address from this text and list them one per line, nothing else: "
     "Contact alice@example.com or bob.smith@test.org. Also try carol@domain (no TLD) and "
     "dave@sub.example.co.uk. Ignore the invalid one.",
     lambda r: ("alice@example.com" in r and "bob.smith@test.org" in r
                and "dave@sub.example.co.uk" in r and "carol@domain" not in r)),
    ("classify-sentiment", "low",
     "Classify the sentiment of this review as exactly one word: POSITIVE, NEGATIVE, or NEUTRAL. "
     "Review: 'The battery dies in two hours and the screen flickers constantly. Terrible.'",
     lambda r: r.strip().upper().startswith("NEGATIVE")),
    ("summarize", "low",
     "Summarize this paragraph in at most 20 words: 'The city council voted on Tuesday to approve "
     "a new public library, funding $4.2 million from the general budget. Construction begins "
     "in March and the library is expected to open in eighteen months, adding 40,000 square feet "
     "of reading space near the central train station.'",
     lambda r: len(r.split()) <= 25 and "library" in r.lower()),
    ("reformat-json", "low",
     "Return only valid JSON, no markdown fences, for: name Ada, age 36, city Toronto, "
     "tags [math, chess].",
     lambda r: _json_ok(r, {"name": "Ada", "age": 36, "city": "Toronto", "tags": ["math", "chess"]})),
    ("count-words", "low",
     "How many words are in the sentence 'The quick brown fox jumps over the lazy dog'? "
     "Reply with just the number.",
     lambda r: r.strip().startswith("9")),
    ("fix-typos", "low",
     "Correct the spelling in this sentence and return only the corrected sentence: "
     "'Ths librry is oppen on Wednsday evning.'",
     lambda r: "library" in r.lower() and "wednesday" in r.lower() and "Ths" not in r),
    ("code-fizzbuzz", "high",
     "Write a Python function fizzbuzz(n) returning a list of strings for 1..n using Fizz/Buzz/"
     "FizzBuzz rules. Return only the Python code.",
     lambda r: _exec_ok(r, "fizzbuzz", [("fizzbuzz(15)[-1]", "FizzBuzz"), ("fizzbuzz(5)[2]", "Fizz")])),
    ("code-dedup", "high",
     "Write a Python function dedup(seq) that returns the input with duplicates removed, "
     "preserving first-seen order. Return only the Python code.",
     lambda r: _exec_ok(r, "dedup", [("dedup([1,2,2,3,1])", [1, 2, 3])])),
    ("code-bugfix", "high",
     "Fix this buggy Python function so it returns the average of a list (0 for empty):\n"
     "def avg(xs):\n    return sum(xs) / len(xs) + 1\nReturn only the corrected function.",
     lambda r: _exec_ok(r, "avg", [("avg([2,4])", 3.0), ("avg([])", 0)])),
    ("code-sql", "high",
     "Write a SQL query returning the names of customers who ordered more than twice, from "
     "tables customers(id, name) and orders(id, customer_id). Return only the SQL.",
     lambda r: "count" in r.lower() and "group by" in r.lower() and "having" in r.lower()
     and "> 2" in r.replace(" ", "") or ">2" in r),
]


def _json_ok(text, expected):
    try:
        return json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())) == expected
    except Exception:
        return False


def _exec_ok(text, _name, checks):
    code = re.search(r"```(?:python)?\s*(.*?)```", text, re.S)
    code = code.group(1) if code else text
    ns = {}
    try:
        exec(code, ns)
        return all(eval(expr, ns) == want for expr, want in checks)
    except Exception:
        return False


def load_key():
    if os.environ.get("CMD_API_KEY"):
        return os.environ["CMD_API_KEY"]
    with open(os.path.expanduser("~/.commandcode/auth.json")) as fh:
        return json.load(fh)["apiKey"]


def chat(key, model, prompt, max_tokens=512):
    body = json.dumps({
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": max_tokens, "stream": False,
    }).encode()
    req = urllib.request.Request(BASE + "/chat/completions", data=body, headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json",
        "CommandCode-Session-Id": str(uuid.uuid4()), "User-Agent": UA})
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read())
        return {"ok": True, "latency": round(time.monotonic() - t0, 2),
                "text": data["choices"][0]["message"]["content"],
                "usage": data.get("usage", {})}
    except urllib.error.HTTPError as err:
        return {"ok": False, "latency": round(time.monotonic() - t0, 2),
                "error": f"HTTP {err.code}: {err.read().decode(errors='replace')[:160]}"}
    except Exception as err:  # noqa: BLE001 - bench records failures, not crashes
        return {"ok": False, "latency": round(time.monotonic() - t0, 2),
                "error": f"{type(err).__name__}: {str(err)[:160]}"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", default=",".join(FREE_MODELS))
    ap.add_argument("--reps", type=int, default=2)
    ap.add_argument("--out", default=None)
    args = ap.parse_args()
    key = load_key()
    results = []
    for model in args.models.split(","):
        for task_id, tier, prompt, checker in TASKS:
            for rep in range(args.reps):
                res = chat(key, model, prompt)
                correct = bool(checker(res["text"])) if res["ok"] else False
                results.append({"model": model, "task": task_id, "tier": tier,
                                "rep": rep, "http_ok": res["ok"],
                                "correct": correct, "latency_s": res["latency"],
                                "usage": res.get("usage"), "error": res.get("error")})
                print(f"{model} {task_id} rep{rep}: http={res['ok']} correct={correct} {res['latency']}s"
                      + (f" {res.get('error','')}" if not res["ok"] else ""), flush=True)
    summary = {}
    for model in args.models.split(","):
        for tier in ("low", "high"):
            rows = [r for r in results if r["model"] == model and r["tier"] == tier]
            if rows:
                summary[f"{model}|{tier}"] = {
                    "n": len(rows), "http_ok_rate": round(sum(r["http_ok"] for r in rows) / len(rows), 2),
                    "correct_rate": round(sum(r["correct"] for r in rows) / len(rows), 2),
                    "median_latency_s": sorted(r["latency_s"] for r in rows)[len(rows) // 2]}
    report = {"summary": summary, "results": results}
    print(json.dumps(summary, indent=2))
    if args.out:
        with open(args.out, "w") as fh:
            json.dump(report, fh, indent=2)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
