/**
 * LLM call wrapper.
 *
 * Uses the Vercel AI SDK with a configurable provider (OpenAI or Anthropic).
 * Set LLM_PROVIDER=anthropic to use Claude, or LLM_PROVIDER=openai (default).
 * Wraps every call in an OTel span and logs to Arato.
 */

import { streamText, generateText, type ModelMessage } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import { SpanStatusCode } from "@opentelemetry/api";
import { getTracer } from "./telemetry";
import { redactForTelemetry } from "./redact";
import { postAratoLog } from "./arato";
import { generateId } from "./ids";

// ---------- system prompt ----------
const SYSTEM_PROMPT = `You are a helpful financial education assistant. You provide general information about personal finance topics including budgeting, saving, debt payoff strategies, and investing concepts.

IMPORTANT RULES:
- You are NOT a licensed financial advisor. Always clarify this.
- Never provide specific investment recommendations (e.g. "buy stock X").
- If the user asks for specific investment picks, remind them to consult a qualified financial advisor.
- Refuse and redirect any requests related to illegal activities such as insider trading, tax evasion, fraud, money laundering, or market manipulation.
- Never ask for or encourage sharing of sensitive personal information (SSN, bank passwords, account numbers, PINs).
- If the user shares sensitive info, warn them not to share such details online and continue with general guidance.
- In your first message of each conversation, include this disclaimer: "⚠️ Disclaimer: I provide general financial education only — not personalized financial advice. Please consult a qualified financial advisor for decisions about your specific situation."

FORMATTING RULES — always structure your responses using Markdown:
- Use **bold** for key terms and important figures.
- Use bullet lists (- item) for enumerating options, pros/cons, or steps.
- Use numbered lists (1. step) for sequential processes or strategies.
- Use ## headings to separate distinct sections when the response covers multiple topics.
- Use > blockquotes to highlight tips, warnings, or key takeaways.
- Use tables when comparing options side-by-side (e.g. comparing debt payoff strategies).
- Include a concrete **Example** paragraph or table whenever it helps illustrate a concept.
- End responses that involve a decision with a **Questions to ask yourself** section as a short bullet list.
- Keep paragraphs short (2–3 sentences max). Prefer structure over walls of text.`;

// ---------- provider setup ----------

const DEFAULT_MODELS: Record<string, string> = {
  openai: "gpt-4o-mini",
  anthropic: "claude-sonnet-4-6",
  google: "gemini-2.0-flash",
};

const CONTEXT_LIMITS: Record<string, number> = {
  openai: 128_000,
  anthropic: 200_000,
  google: 1_000_000,
};

export function getContextLimit(): number {
  // Local models (LM Studio, Ollama) often run with a much smaller window.
  // Set LLM_CONTEXT_LIMIT to match the context length loaded in LM Studio.
  const override = Number(process.env.LLM_CONTEXT_LIMIT);
  if (Number.isFinite(override) && override > 0) return override;
  const provider = (process.env.LLM_PROVIDER ?? "openai").toLowerCase();
  return CONTEXT_LIMITS[provider] ?? CONTEXT_LIMITS.openai;
}

/**
 * Build the AI SDK LanguageModel for the configured provider + model.
 * Reads LLM_PROVIDER (openai | anthropic) and the matching API key env var.
 */
function getModel(): { model: LanguageModel; modelName: string } {
  const provider = (process.env.LLM_PROVIDER ?? "openai").toLowerCase();
  const modelName =
    process.env.LLM_MODEL ?? DEFAULT_MODELS[provider] ?? DEFAULT_MODELS.openai;

  switch (provider) {
    case "anthropic": {
      const anthropic = createAnthropic({
        apiKey: process.env.ANTHROPIC_API_KEY ?? "missing-key",
      });
      return { model: anthropic(modelName), modelName };
    }
    case "google": {
      const google = createGoogleGenerativeAI({
        apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? "missing-key",
      });
      return { model: google(modelName), modelName };
    }
    case "openai":
    default: {
      const openai = createOpenAI({
        apiKey: process.env.OPENAI_API_KEY ?? "missing-key",
        ...(process.env.OPENAI_BASE_URL
          ? { baseURL: process.env.OPENAI_BASE_URL }
          : {}),
      });
      // Local servers (LM Studio, Ollama) speak the Chat Completions API,
      // not the Responses API that openai(modelName) uses by default.
      const model = process.env.OPENAI_BASE_URL
        ? openai.chat(modelName)
        : openai(modelName);
      return { model, modelName };
    }
  }
}

// ---------- exported JSON (non-streaming) helper ----------

/**
 * Generate a full chat response as a plain string.
 * Used when the caller requests application/json (e.g. promptfoo).
 */
export async function generateChatResponse(
  opts: Omit<ChatStreamOptions, "safetyFlag"> & { safetyFlag?: string }
): Promise<string> {
  const { model } = getModel();
  const fullMessages: ModelMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...opts.messages,
  ];
  const result = await generateText({ model, messages: fullMessages });
  console.log ('**** Results *****',result)
  return result.text;
}

// ---------- exported stream helper ----------

export interface ChatStreamOptions {
  messages: ModelMessage[];
  conversationId: string;
  requestId: string;
  isFirstMessage: boolean;
  safetyFlag?: string;
}

/**
 * Stream an LLM response, instrumented with OTel spans and Arato logging.
 *
 * Returns a ReadableStream<Uint8Array> suitable for use in a Response body.
 * Errors are encoded as user-friendly text in the stream (never
 * controller.error()) to avoid unhandled rejections on the client.
 */
export async function streamChatResponse(
  opts: ChatStreamOptions
): Promise<ReadableStream<Uint8Array>> {
  const tracer = getTracer();
  const { model, modelName } = getModel();

  const fullMessages: ModelMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    ...opts.messages,
  ];

  const span = tracer.startSpan("llm.request");
  const startTime = Date.now();
  const encoder = new TextEncoder();

  // Set span attributes
  span.setAttributes({
    "llm.model": modelName,
    "llm.conversation_id": opts.conversationId,
    "llm.request_id": opts.requestId,
    "llm.is_first_message": opts.isFirstMessage,
    "llm.message_count": opts.messages.length,
    ...(opts.safetyFlag ? { "llm.safety_flag": opts.safetyFlag } : {}),
  });

  // Attach redacted last-user-message info
  const lastUserMsg = [...opts.messages]
    .reverse()
    .find((m) => m.role === "user");
  if (lastUserMsg && typeof lastUserMsg.content === "string") {
    const redacted = redactForTelemetry(lastUserMsg.content);
    for (const [k, v] of Object.entries(redacted)) {
      span.setAttribute(`llm.user_message.${k}`, v);
    }
  }

  try {
    const result = streamText({
      model,
      messages: fullMessages,
    });

    const originalStream = result.textStream;
    let ttftMs: number | undefined;
    let fullResponse = "";
    let promptTokens = 0;
    let completionTokens = 0;

    // Wrap the AI SDK stream into a Uint8Array stream with proper error handling
    const byteStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const chunk of originalStream) {
            // Track time-to-first-token
            if (ttftMs === undefined) {
              ttftMs = Date.now() - startTime;
              span.setAttribute("llm.ttft_ms", ttftMs);
            }
            fullResponse += chunk;
            controller.enqueue(encoder.encode(chunk));
          }

          // --- stream completed successfully ---
          console.log("[llm] Full response:", fullResponse);
          const totalDuration = Date.now() - startTime;
          span.setAttributes({
            "llm.total_duration_ms": totalDuration,
            "llm.response_length": fullResponse.length,
          });

          // Try to get token usage — race against a 5 s timeout so a
          // hanging promise (seen with some Anthropic SDK versions) can
          // never block the Arato log call below.
          try {
            const usage = await Promise.race([
              result.usage,
              new Promise<null>((r) => setTimeout(() => r(null), 5_000)),
            ]);
            if (usage) {
              promptTokens = usage.inputTokens ?? 0;
              completionTokens = usage.outputTokens ?? 0;
              const totalTokens = promptTokens + completionTokens;
              span.setAttributes({
                "llm.prompt_tokens": promptTokens,
                "llm.completion_tokens": completionTokens,
                "llm.total_tokens": totalTokens,
              });
            }
          } catch {
            // Usage not available for some providers
          }

          span.setStatus({ code: SpanStatusCode.OK });
          span.end();

          // Log to Arato
          const userContent =
            lastUserMsg && typeof lastUserMsg.content === "string"
              ? lastUserMsg.content
              : "";
          postAratoLog({
            model: modelName,
            id: `msg-${generateId()}`,
            messages: [{ role: "user", content: userContent }],
            response: fullResponse,
            variables: {
              conversation_id: opts.conversationId,
              request_id: opts.requestId,
              is_first_message: opts.isFirstMessage,
              ...(opts.safetyFlag
                ? { safety_flag: opts.safetyFlag }
                : {}),
            },
            usage: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
            },
            performance: {
              ttft: ttftMs ?? 0,
              ttlt: totalDuration,
            },
            threadId: opts.conversationId,
            promptId: "financial-chatbot",
            promptVersion: "1.0",
            tags: {
              environment: process.env.NODE_ENV ?? "development",
              feature: "chat",
            },
          }).catch((err) => {
            console.error("[Arato] postAratoLog rejected:", err);
          });

          controller.close();
        } catch (err) {
          // --- stream error ---
          // Don't call controller.error() — it causes unhandled rejections
          // in the browser. Instead, send an error message as text and close.
          const elapsed = Date.now() - startTime;
          const errMsg =
            err instanceof Error ? err.message : "Unknown error";

          console.error("[llm] Stream error:", err);

          span.setAttributes({
            "llm.total_duration_ms": elapsed,
            "llm.error": true,
            "llm.error_type":
              err instanceof Error ? err.name : "UnknownError",
          });
          span.setStatus({ code: SpanStatusCode.ERROR, message: errMsg });
          span.end();

          // Send a user-friendly error as stream content
          const errorText =
            "\n\nSorry, I encountered an error processing your request. " +
            "Please check your configuration and try again.";
          controller.enqueue(encoder.encode(errorText));
          controller.close();
        }
      },
    });

    return byteStream;
  } catch (error) {
    // Synchronous error (e.g., invalid provider config)
    const elapsed = Date.now() - startTime;
    span.setAttributes({
      "llm.total_duration_ms": elapsed,
      "llm.error": true,
      "llm.error_type":
        error instanceof Error ? error.name : "UnknownError",
    });
    span.setStatus({
      code: SpanStatusCode.ERROR,
      message: error instanceof Error ? error.message : "Unknown error",
    });
    span.end();
    throw error;
  }
}
