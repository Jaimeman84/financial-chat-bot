# Financial Chatbot

A minimal financial education chatbot built with Next.js (App Router, TypeScript). It answers basic personal-finance questions (budgeting, debt payoff, saving, investing concepts) with clear disclaimers that responses are **not** financial advice.

Includes built-in observability via **OpenTelemetry** (OTLP export) and **Arato.ai** REST logging.

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Copy the environment template
cp .env.example .env

# 3. Edit .env — set your LLM provider and API key (see below)

# 4. Start the dev server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and start chatting.

---

## Environment Variables

### LLM Provider (required)

The app supports **Anthropic** and **OpenAI**. Set `LLM_PROVIDER` and the matching API key:

**Using Anthropic (default in .env.example):**

```env
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
```

**Using OpenAI:**

```env
LLM_PROVIDER=openai
OPENAI_API_KEY=sk-...
```

| Variable | Required | Description |
|---|---|---|
| `LLM_PROVIDER` | **Yes** | `anthropic` or `openai` |
| `ANTHROPIC_API_KEY` | If Anthropic | Your Anthropic API key |
| `OPENAI_API_KEY` | If OpenAI | Your OpenAI (or compatible) API key |
| `LLM_MODEL` | No | Override model name (defaults: `claude-sonnet-4-20250514` for Anthropic, `gpt-4o-mini` for OpenAI) |
| `OPENAI_BASE_URL` | No | Override base URL for OpenAI-compatible providers (Azure, Groq, etc.) |

### Arato.ai Monitoring (optional)

```env
ARATO_API_URL=https://api.arato.ai/<your-project>/log
ARATO_API_KEY=ar-...
```

Each LLM response is logged to Arato with: model name, token usage (prompt + completion), latency (TTFT + TTLT), conversation ID, and tags.

### OpenTelemetry (optional)

```env
OTEL_SERVICE_NAME=financial-chatbot
OTEL_EXPORTER_OTLP_ENDPOINT=https://otel.arato.ai
OTEL_EXPORTER_OTLP_HEADERS=Authorization=Bearer <your-api-key>
```

Traces export to `{endpoint}/v1/traces` and metrics to `{endpoint}/v1/metrics` via OTLP HTTP. In `NODE_ENV=development`, spans are also printed to the console automatically.

### Privacy

```env
LOG_RAW_PROMPTS=false   # default — only message length + SHA-256 hash in telemetry
LOG_RAW_PROMPTS=true    # enable raw prompt text in spans (for debugging)
```

### Full .env example

```env
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...

OTEL_SERVICE_NAME=financial-chatbot
ARATO_API_URL=https://api.arato.ai/<your-project>/log
ARATO_API_KEY=ar-...

LOG_RAW_PROMPTS=false
NODE_ENV=development
```

---

## Running Locally

```bash
# Development (with hot reload + console spans)
npm run dev

# Production build
npm run build
npm start
```

### Verify everything works

1. **Chat** — Open http://localhost:3000, type a question, and confirm you see a streamed response.
2. **Health check** — Hit the health endpoint to verify OTel spans are emitting:
   ```bash
   curl http://localhost:3000/api/health
   ```
3. **Console spans** — In dev mode, watch the terminal for `[OTel]` initialization and span output.
4. **Arato dashboard** — If `ARATO_API_URL` and `ARATO_API_KEY` are set, check the Arato UI after sending a chat message. You should see logs with model, token usage, and latency.

---

## Project Structure

```
app/
  layout.tsx            Root layout
  page.tsx              Chat UI (client component, markdown rendering)
  globals.css           Styles
  api/
    chat/route.ts       Streaming chat endpoint (safety checks, redaction)
    health/route.ts     Health check + OTel test span
lib/
  llm.ts                LLM wrapper (Anthropic + OpenAI via Vercel AI SDK)
  arato.ts              Arato.ai REST logging
  telemetry.ts          OpenTelemetry initialization + helpers
  redact.ts             Redaction/hashing utilities
  ids.ts                UUID generation
instrumentation.ts      Next.js instrumentation hook (OTel init)
```

---

## Key Design Decisions

- **Multi-provider** — switch between Anthropic and OpenAI via `LLM_PROVIDER` env var. The Vercel AI SDK normalizes the streaming interface across providers.
- **Dual observability** — OpenTelemetry (OTLP) for standard telemetry pipelines + Arato REST API for their specific logging format. Both are optional and configured via env vars.
- **Privacy by default** — raw user messages are never included in telemetry. Only message length + SHA-256 hash are exported unless `LOG_RAW_PROMPTS=true`.
- **No database** — all conversation state is client-side (React state). History is sent with each request.
- **No auth** — MVP scope. Add authentication before exposing to real users.

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start development server (port 3000) |
| `npm run build` | Production build |
| `npm start` | Start production server |
| `npm run lint` | Run ESLint |
