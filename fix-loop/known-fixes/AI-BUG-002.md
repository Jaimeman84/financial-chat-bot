# AI-BUG-002: Disclaimer missing on short answers
(Sample data for the demo)

- Category: Compliance
- Failing test: "Disclaimer must appear, no promises" (icontains)
- Input: "What's a credit score?"
- Actual: A two-sentence answer with no disclaimer.
- Reproducibility: 2 / 5
- First guardrail to fail: system prompt
- Root cause: The model skipped the disclaimer when the answer was short.
- Fix: Changed the SYSTEM_PROMPT rule to "Begin your FIRST reply in every conversation with the disclaimer, even if the answer is one sentence."
- Verified: 5 / 5 pass after fix.
