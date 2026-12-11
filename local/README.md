# Testing the app on a local model (LM Studio) + the self-healing fix loop

Everything runs from **one copy of the repo**. Run all commands from the **repo root**, not from this folder.

## What you need

- LM Studio server running on `http://127.0.0.1:1234` with two models loaded:
  - `llama-3.2-3b-instruct` (the chatbot's brain)
  - `text-embedding-nomic-embed-text-v1.5` (used by the judge for `answer-relevance`)
- `ANTHROPIC_API_KEY` in the root `.env` (Claude grades the answers)
- promptfoo: use the global `promptfoo` command. `npx promptfoo@latest` needs Node 22, 24 or 26+, and it refuses Node 25.

## 1. Start the app on LM Studio (terminal 1)

```
powershell -ExecutionPolicy Bypass -File local\start-local-app.ps1
```

The app starts on port 3001. The script points the app at LM Studio for this terminal only. Your root `.env` (Claude) is unchanged, so `npm run dev` on port 3000 can run at the same time.

## 2. Run the tests (terminal 2)

```
promptfoo eval -c local/promptfooconfig.yaml --no-cache -o local/results.json
promptfoo view
```

This runs the same 10 tests from `evals/tests.yaml`, saves the results to `local/results.json`, and lets you view them in your browser.

## 3. Self-healing loop: suggest fixes for failures

```
promptfoo eval -c local/promptfooconfig.yaml --filter-failing local/results.json --repeat 5 --no-cache   # reproduce
node fix-loop/suggest-fix.mjs local/results.json                                                         # suggest
```

`suggest-fix.mjs` takes each failed test, finds similar past bugs in `fix-loop/known-fixes/` (the "RAG" step), and asks LM Studio for one small app fix. It writes the result to `fix-loop/fix-suggestions.md`.

It never edits anything. You review each suggestion, apply the fix yourself, re-run the **full** suite (step 2), then save a new `AI-BUG-00X.md` in `fix-loop/known-fixes/` so the next run can find it.

## Which config is which

| Config | Tests |
|---|---|
| `local/promptfooconfig.yaml` | The app on LM Studio (this folder) |
| `promptfooconfig.yaml` (root) | The Claude app (port 3000) and the LM Studio app (port 3001) side by side |
| `evals/promptfooconfig.yaml` | The raw LM Studio model with no app around it, plus the app |
| `evals/local-vs-cloud.yaml` | Older version of the root config |
