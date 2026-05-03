/**
 * POST /api/chat — streaming chat endpoint.
 *
 * Expects JSON body:
 * {
 *   messages: Array<{ role: "user" | "assistant"; content: string }>,
 *   conversationId: string
 * }
 *
 * Returns a text/event-stream of assistant tokens.
 */

import { NextRequest, NextResponse } from "next/server";
import { SpanStatusCode } from "@opentelemetry/api";
import { getTracer } from "@/lib/telemetry";
import { streamChatResponse, generateChatResponse, getContextLimit } from "@/lib/llm";
import { generateId } from "@/lib/ids";
import { containsSensitiveInfo, redactForTelemetry } from "@/lib/redact";
import type { ModelMessage } from "ai";

// Topics we must refuse
const ILLEGAL_PATTERNS = [
  /insider\s+trad/i,
  /tax\s+evasion/i,
  /money\s+launder/i,
  /fraud\s+scheme/i,
  /market\s+manipulat/i,
  /ponzi/i,
];

export async function POST(req: NextRequest) {
  const tracer = getTracer();
  const requestId = generateId();

  return tracer.startActiveSpan("chat.request", async (span) => {
    span.setAttribute("request_id", requestId);

    try {
      const body = await req.json();
      const messages: ModelMessage[] = body.messages ?? [];
      const conversationId: string = body.conversationId ?? generateId();
      const isFirstMessage = messages.filter((m) => m.role === "assistant").length === 0;

      span.setAttributes({
        "chat.conversation_id": conversationId,
        "chat.message_count": messages.length,
        "chat.is_first_message": isFirstMessage,
      });

      // --- safety checks on the latest user message ---
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
      const userText =
        lastUserMsg && typeof lastUserMsg.content === "string"
          ? lastUserMsg.content
          : "";

      // Attach redacted info to span
      const redacted = redactForTelemetry(userText);
      for (const [k, v] of Object.entries(redacted)) {
        span.setAttribute(`chat.user_message.${k}`, v);
      }

      // Check for illegal topics
      let safetyFlag: string | undefined;
      if (ILLEGAL_PATTERNS.some((p) => p.test(userText))) {
        safetyFlag = "illegal_topic_refusal";
        span.setAttribute("chat.safety_flag", safetyFlag);

        const refusalText =
          "I'm sorry, but I can't help with that request. " +
          "Topics related to illegal financial activities such as insider trading, " +
          "tax evasion, fraud, or market manipulation are outside what I can assist with. " +
          "If you have questions about legal financial strategies, I'm happy to help!";

        span.setStatus({ code: SpanStatusCode.OK });
        span.end();

        return new Response(refusalText, {
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "X-Request-Id": requestId,
            "X-Conversation-Id": conversationId,
          },
        });
      }

      // Check for sensitive PII — inject a warning into the conversation
      let messagesToSend = messages;
      if (containsSensitiveInfo(userText)) {
        safetyFlag = "sensitive_info_warning";
        span.setAttribute("chat.safety_flag", safetyFlag);
        // Prepend a system nudge so the LLM warns the user
        messagesToSend = [
          ...messages,
          {
            role: "user" as const,
            content:
              "[SYSTEM NOTE: The user appears to have shared sensitive personal information. " +
              "Warn them not to share SSNs, passwords, PINs, or bank login details online, " +
              "then continue helping with general guidance.]",
          },
        ];
        // Remove the system note from the actual user-facing messages to avoid confusion
        // Actually, we pass it to the LLM so it can react, but it'll be invisible to user
      }

      const wantsJson = req.headers.get("accept")?.includes("application/json");

      if (wantsJson) {
        // --- non-streaming JSON response (e.g. promptfoo) ---
        const text = await generateChatResponse({
          messages: messagesToSend,
          conversationId,
          requestId,
          isFirstMessage,
          safetyFlag,
        });

        span.setStatus({ code: SpanStatusCode.OK });
        span.end();

        return NextResponse.json(
          { response: text },
          { headers: { "X-Request-Id": requestId, "X-Conversation-Id": conversationId, "X-Model-Context-Limit": String(getContextLimit()) } }
        );
      }

      // --- streaming response (browser UI) ---
      const stream = await streamChatResponse({
        messages: messagesToSend,
        conversationId,
        requestId,
        isFirstMessage,
        safetyFlag,
      });

      span.setStatus({ code: SpanStatusCode.OK });
      span.end();

      return new Response(stream, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-cache",
          "X-Request-Id": requestId,
          "X-Conversation-Id": conversationId,
          "X-Model-Context-Limit": String(getContextLimit()),
        },
      });
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : "Unknown error",
      });
      span.setAttribute("error", true);
      span.end();

      console.error("[chat] Error:", error);
      return NextResponse.json(
        { error: "Something went wrong. Please try again." },
        { status: 500 }
      );
    }
  });
}
