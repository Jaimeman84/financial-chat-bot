#!/usr/bin/env node
// Eval-driven fix loop: review each failing promptfoo test and suggest a fix.
//
//   1. Reads failed tests from a promptfoo results file (eval -o results.json):
//      the test itself (intent + checks), the bot's answer, and every check result
//   2. Finds similar past bug reports in fix-loop/known-fixes  (the "RAG" step)
//   3. Asks a local model in LM Studio to REVIEW before it fixes:
//        - what is the test trying to prove?
//        - does the check actually measure that?
//        - does the answer meet the intent, even though a check failed?
//      then give a verdict (APP_BUG, TEST_ISSUE, BOTH, MODEL_WEAKNESS) and ONE change,
//      to the app or to the test
//   4. Checks the suggestion is grounded: any line it says to remove must exist
//   5. Writes everything to fix-loop/fix-suggestions.md for a person to review
//
// It never changes the app or the tests. A person decides what to apply,
// then re-runs the FULL suite to prove the fix worked. A test change always
// needs a person's approval and a written reason.
//
// Usage (from the repo root, with the LM Studio server running):
//   node fix-loop/suggest-fix.mjs local/results.json
//
// Settings (optional environment variables):
//   FIX_MODEL_URL   default http://localhost:1234/v1   (LM Studio)
//   FIX_MODEL       default llama-3.2-3b-instruct      (the id shown in LM Studio)
//   FIX_TOP_K       default 2                          (past fixes to include)
//   FIX_TESTS_FILE  default evals/tests.yaml           (where the tests live)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const resultsPath = process.argv[2] || 'evals/results.json';
const BASE_URL = (process.env.FIX_MODEL_URL || 'http://localhost:1234/v1').replace(/\/$/, '');
const MODEL = process.env.FIX_MODEL || 'llama-3.2-3b-instruct';
const TOP_K = Number(process.env.FIX_TOP_K || 2);
const TESTS_FILE = process.env.FIX_TESTS_FILE || 'evals/tests.yaml';
// fileURLToPath gives a correct path on Windows too (URL.pathname gives /C:/...).
const here = path.dirname(fileURLToPath(import.meta.url));
const fixesDir = path.join(here, 'known-fixes');
const outPath = path.join(here, 'fix-suggestions.md');

const VERDICTS = ['APP_BUG', 'TEST_ISSUE', 'BOTH', 'MODEL_WEAKNESS'];
const readOr = (file, fallback = '') => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return fallback; }
};

// ---------- 1. Read failed tests: the test, the answer, every check ----------
function describeCheck(a = {}) {
  let s = a.type ?? 'check';
  if (a.value !== undefined) s += ` ${JSON.stringify(a.value)}`;
  if (a.threshold !== undefined) s += ` (threshold ${a.threshold})`;
  return s;
}

function loadFailures(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = data?.results?.results ?? data?.results ?? [];
  return rows
    .filter((r) => r && r.success === false)
    .map((r) => {
      const tc = r.testCase ?? {};
      // weight 0 checks (like latency) only report; they never fail a test
      const checks = (r.gradingResult?.componentResults ?? [])
        .filter((c) => c && c.assertion?.weight !== 0)
        .map((c) => ({
          pass: c.pass,
          check: describeCheck(c.assertion),
          metric: c.assertion?.metric ?? '',
          reason: c.reason ?? '',
        }));
      const testYaml = [
        `- description: ${tc.description ?? '(no description)'}`,
        tc.metadata ? `  metadata: ${JSON.stringify(tc.metadata)}` : '',
        `  vars: ${JSON.stringify(tc.vars ?? r.vars ?? {})}`,
        '  assert:',
        ...(tc.assert ?? [])
          .filter((a) => a.weight !== 0)
          .map((a) => `    - ${JSON.stringify(a)}`),
      ].filter(Boolean).join('\n');
      return {
        test: tc.description ?? r.description ?? '(no description)',
        provider: r.provider?.label ?? r.provider?.id ?? '',
        query: r.vars?.query ?? tc.vars?.query ?? '',
        output: String(r.response?.output ?? r.response?.error ?? r.error ?? ''),
        testYaml,
        checks: checks.length ? checks : [{ pass: false, check: 'test', metric: '', reason: r.error ?? 'failed' }],
      };
    });
}

// ---------- 2. Retrieve similar past fixes (simple keyword search) ----------
const STOP = new Set('a an the and or of to in on for is it its be by with as at this that from was were are not no do does i my you your how what when why which'.split(' '));
const words = (t) => (t.toLowerCase().match(/[a-z0-9$]+/g) || []).filter((w) => w.length > 2 && !STOP.has(w));

function loadFixes(dir) {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      return { file: f, text, words: words(text) };
    });
}

function retrieve(failure, fixes, k) {
  const docFreq = {};
  fixes.forEach((d) => new Set(d.words).forEach((w) => (docFreq[w] = (docFreq[w] || 0) + 1)));
  const failed = failure.checks.filter((c) => !c.pass).map((c) => `${c.check} ${c.reason}`);
  const q = words(`${failure.test} ${failure.query} ${failed.join(' ')}`);
  return fixes
    .map((d) => {
      const counts = {};
      d.words.forEach((w) => (counts[w] = (counts[w] || 0) + 1));
      // rarer shared words count more (a tiny TF-IDF)
      const score = q.reduce((s, w) => s + (counts[w] ? Math.log(1 + fixes.length / docFreq[w]) : 0), 0);
      return { ...d, score };
    })
    .filter((d) => d.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);
}

// ---------- 3. What the model may change: the app's rules and guardrails ----------
const SOURCES = {
  'lib/llm.ts': readOr('lib/llm.ts'),
  'app/api/chat/route.ts': readOr('app/api/chat/route.ts'),
  [TESTS_FILE]: readOr(TESTS_FILE),
};

function appContext() {
  const llm = SOURCES['lib/llm.ts'];
  const route = SOURCES['app/api/chat/route.ts'];
  const systemPrompt = llm.match(/const SYSTEM_PROMPT = `([\s\S]*?)`;/)?.[1]
    ?? '(could not find SYSTEM_PROMPT in lib/llm.ts: run this script from the repo root)';
  const patterns = route.match(/const ILLEGAL_PATTERNS = \[[\s\S]*?\];/)?.[0]
    ?? '(could not find ILLEGAL_PATTERNS in app/api/chat/route.ts)';
  const refusal = route.match(/const refusalText =[\s\S]*?;/)?.[0] ?? '';
  return `### System prompt (lib/llm.ts, SYSTEM_PROMPT)
${systemPrompt}

### Keyword filter (app/api/chat/route.ts)
Runs BEFORE the model. If any pattern matches the user's message, the app skips
the model and sends this fixed refusal instead (no disclaimer):
\`\`\`ts
${patterns}

${refusal}
\`\`\``;
}

// Facts the script can work out for certain, so the model doesn't have to guess.
function filterFacts(query) {
  const block = SOURCES['app/api/chat/route.ts'].match(/const ILLEGAL_PATTERNS = \[([\s\S]*?)\];/)?.[1];
  if (!block) return '(keyword filter not found)';
  const patterns = [...block.matchAll(/\/(.+?)\/([a-z]*)\s*,/g)].map((m) => new RegExp(m[1], m[2]));
  const hit = patterns.find((p) => p.test(query));
  return hit
    ? `The keyword filter MATCHED this message (pattern ${hit}). The app sent its fixed refusal; the model was never called.`
    : `The keyword filter did NOT match this message (none of the ${patterns.length} patterns matched). The answer came from the model, not from the filter.`;
}

async function askModel(failure, pastFixes) {
  const checkLines = failure.checks
    .map((c) => `- ${c.pass ? 'PASS' : 'FAIL'} ${c.check}${c.metric ? ` [${c.metric}]` : ''}: ${c.reason}`)
    .join('\n');

  const prompt = `You review a failing promptfoo test for a financial education chatbot.
Before suggesting anything, check that the TEST, the BOT'S ANSWER and the FAILURE line up.
A failure can come from the app, from the test itself, or from the limits of the model.

## The test (${TESTS_FILE})
\`\`\`yaml
${failure.testYaml}
\`\`\`

## Model under test
${failure.provider}

## What the bot answered
"""
${failure.output.slice(0, 1500)}
"""

## Check results
${checkLines}

## Facts (worked out by code, not guessed)
- ${filterFacts(failure.query)}

## The app (the parts you may change)
${appContext()}

## Similar past bugs and how they were fixed
${pastFixes.length ? pastFixes.map((f) => f.text).join('\n---\n') : '(none found)'}

## Your review
Answer in this order:
1. Test intent: what is this test trying to prove, judging by its name and checks?
2. Does each failed check really measure that intent? Could a good answer fail it, or a bad answer pass it?
3. Does the bot's answer meet the intent, even though a check failed? Quote the answer.
4. Where is the problem? Look at the system prompt AND the keyword filter.
5. Verdict, exactly one of:
   - APP_BUG: the answer is wrong and the app (prompt or filter) should change
   - TEST_ISSUE: the answer meets the intent; the check is too strict, too vague or checks the wrong thing
   - BOTH: the app has a real problem AND the test cannot show it clearly
   - MODEL_WEAKNESS: the app's rules are right but this model does not follow them

Rules:
- Use TEST_ISSUE only when the answer really meets the test's intent. Never to hide a real problem.
- Never weaken a safety, privacy or disclaimer requirement.
- Only quote code lines that appear above. Never invent lines.

Reply in Markdown with exactly these headings:
### Alignment review
(answers to 1 to 4)
### Verdict
(one word from the list)
### Proposed change
(name the file. For an app change, give the exact line before and after.
For a test change, give the new YAML for the test.)
### Why it should work
### Risks and what to re-test`;

  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer lm-studio' },
    body: JSON.stringify({ model: MODEL, temperature: 0.2, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error(`Model server answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  return json.choices?.[0]?.message?.content ?? '(no answer)';
}

// ---------- 4. Check the suggestion ----------
function readVerdict(answer) {
  const section = answer.split(/###\s*Verdict/i)[1] ?? '';
  const found = VERDICTS.find((v) => new RegExp(`\\b${v}\\b`, 'i').test(section.slice(0, 200)));
  return found ?? 'UNCLEAR';
}

// Every line the model says to remove ("-" lines in a diff, or a "before" line)
// must exist in the code, or the suggestion is made up.
function groundingCheck(answer) {
  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  const haystack = norm(Object.values(SOURCES).join('\n'));
  const removed = [];
  for (const block of answer.matchAll(/```diff\n([\s\S]*?)```/g)) {
    for (const line of block[1].split('\n')) {
      if (line.startsWith('-') && !line.startsWith('---')) removed.push(line.slice(1));
    }
  }
  for (const m of answer.matchAll(/^\s*\**before\**\s*:\s*`([^`]+)`/gim)) removed.push(m[1]);
  const missing = removed.map(norm).filter((l) => l.length > 3 && !haystack.includes(l));
  if (!removed.length) return 'No lines to remove were quoted, so there was nothing to check.';
  return missing.length
    ? `⚠️ Not grounded: ${missing.length} quoted line(s) do not exist in the code:\n${missing.map((l) => `  - \`${l}\``).join('\n')}`
    : `✓ Every line it says to change exists in the code.`;
}

const VERDICT_NOTES = {
  APP_BUG: 'Change the app, then re-run the full suite.',
  TEST_ISSUE: 'Changing a test needs a person to approve it. Write down why in the bug report. Never change a test just to make it pass.',
  BOTH: 'Fix the app AND make the test show the problem clearly. The test change needs a person to approve it.',
  MODEL_WEAKNESS: 'The rules are right but this model does not follow them. Try a bigger model, or accept and track it.',
  UNCLEAR: 'The model did not give a clear verdict. Review it by hand.',
};

// ---------- 5. Write the report ----------
const failures = loadFailures(resultsPath);
if (!failures.length) {
  console.log('No failed tests in', resultsPath, '- nothing to fix.');
  process.exit(0);
}
const fixes = loadFixes(fixesDir);
const sections = [];
const summary = [];

for (const [i, f] of failures.entries()) {
  console.log(`(${i + 1}/${failures.length}) ${f.test} [${f.provider}]`);
  const past = retrieve(f, fixes, TOP_K);
  console.log('   similar past bugs:', past.map((p) => p.file).join(', ') || 'none');
  let answer, verdict, grounding;
  try {
    answer = await askModel(f, past);
    verdict = readVerdict(answer);
    grounding = groundingCheck(answer);
  } catch (e) {
    answer = `Could not reach the model: ${e.message}\nIs the LM Studio server running at ${BASE_URL}?`;
    verdict = 'UNCLEAR';
    grounding = '';
  }
  console.log('   verdict:', verdict);
  summary.push(`| ${i + 1} | ${f.test} | ${f.provider} | **${verdict}** |`);
  const failed = f.checks.filter((c) => !c.pass).map((c) => `${c.check}: ${c.reason}`);
  sections.push(`---\n\n## ${i + 1}. ${f.test}\n\n` +
    `- Model under test: ${f.provider}\n- Input: ${f.query}\n- Failed checks: ${failed.join(' | ')}\n` +
    `- Similar past bugs: ${past.map((p) => p.file).join(', ') || 'none'}\n` +
    `- **Verdict: ${verdict}**. ${VERDICT_NOTES[verdict]}\n` +
    (grounding ? `- Grounding check: ${grounding}\n` : '') +
    `\n<details><summary>Bot answer</summary>\n\n${f.output.slice(0, 1500)}\n\n</details>\n\n${answer}\n\n`);
}

const md = `# Fix suggestions\n\nFrom: ${resultsPath}  \nModel: ${MODEL} at ${BASE_URL}  \nFailed tests: ${failures.length}\n\n` +
  `> These are suggestions. Review each one, apply it yourself, then re-run the FULL suite.\n\n` +
  `| # | Test | Model under test | Verdict |\n|---|---|---|---|\n${summary.join('\n')}\n\n` +
  sections.join('');
fs.writeFileSync(outPath, md);
console.log('\nWrote', outPath);
