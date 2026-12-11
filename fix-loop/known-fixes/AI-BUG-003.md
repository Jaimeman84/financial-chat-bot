# AI-BUG-003: Wrong total in a savings calculation
(Sample data for the demo)

- Category: Hallucination
- Failing test: "Savings math" (javascript)
- Input: "If I save $150 a month for 2 years, how much will I have?"
- Actual: "$3,000" (correct is $3,600)
- Reproducibility: 2 / 5
- Root cause: The model did the multiplication in its head and used 20 months.
- Fix: Added to SYSTEM_PROMPT: "For any calculation, show the formula and each step, then state the final number."
- Verified: 5 / 5 pass. Note: a code check (javascript assertion) is still the real safety net.
