"use client";

import { useState, useRef, useEffect, useCallback, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface Message {
  role: "user" | "assistant" | "error";
  content: string;
}

/** Generate a UUID v4 in the browser. */
function browserUUID(): string {
  return crypto.randomUUID();
}

const SYSTEM_PROMPT_TOKENS = 500;

function estimateTokens(msgs: Message[]): number {
  return (
    SYSTEM_PROMPT_TOKENS +
    msgs
      .filter((m) => m.role !== "error")
      .reduce((sum, m) => sum + Math.ceil(m.content.length / 4), 0)
  );
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export default function ChatPage() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [conversationId, setConversationId] = useState(browserUUID);
  const [contextLimit, setContextLimit] = useState(200_000);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom when new messages arrive
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleNewChat = useCallback(() => {
    setMessages([]);
    setConversationId(browserUUID());
    setInput("");
    setIsStreaming(false);
  }, []);

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      const text = input.trim();
      if (!text || isStreaming) return;

      // Add user message
      const userMsg: Message = { role: "user", content: text };
      setMessages((prev) => [...prev, userMsg]);
      setInput("");
      setIsStreaming(true);

      // Build messages for the API (only user + assistant, not error)
      const apiMessages = [...messages, userMsg]
        .filter((m) => m.role !== "error")
        .map((m) => ({ role: m.role, content: m.content }));

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: apiMessages,
            conversationId,
          }),
        });

        const limitHeader = res.headers.get("X-Model-Context-Limit");
        if (limitHeader) setContextLimit(Number(limitHeader));

        if (!res.ok) {
          let errBody: string;
          try {
            errBody = await res.text();
          } catch {
            errBody = "";
          }
          throw new Error(errBody || `Server error (${res.status})`);
        }

        const reader = res.body?.getReader();
        if (!reader) throw new Error("No response stream available.");

        const decoder = new TextDecoder();
        let assistantText = "";

        // Add empty assistant message to fill incrementally
        setMessages((prev) => [...prev, { role: "assistant", content: "" }]);

        // eslint-disable-next-line no-constant-condition
        while (true) {
          let result: ReadableStreamReadResult<Uint8Array>;
          try {
            result = await reader.read();
          } catch {
            // Stream read error (connection reset, etc.)
            break;
          }

          if (result.done) break;

          const chunk = decoder.decode(result.value, { stream: true });
          assistantText += chunk;

          setMessages((prev) => {
            const updated = [...prev];
            updated[updated.length - 1] = {
              role: "assistant",
              content: assistantText,
            };
            return updated;
          });
        }

        // If we got no content at all, show an error
        if (!assistantText.trim()) {
          setMessages((prev) => {
            const updated = [...prev];
            updated[updated.length - 1] = {
              role: "error",
              content: "No response received. Please check your API key and try again.",
            };
            return updated;
          });
        }
      } catch (err) {
        const errorMessage =
          err instanceof Error
            ? err.message
            : "Something went wrong. Please try again.";
        setMessages((prev) => [
          ...prev,
          { role: "error", content: errorMessage },
        ]);
      } finally {
        setIsStreaming(false);
      }
    },
    [input, isStreaming, messages, conversationId]
  );

  return (
    <div className="app">
      {/* Header */}
      <header className="header">
        <h1>Financial Chatbot</h1>
        <button className="new-chat-btn" onClick={handleNewChat}>
          New Chat
        </button>
      </header>

      {/* Disclaimer banner */}
      <div className="disclaimer">
        This chatbot provides general financial education only — not
        personalized financial advice. Always consult a qualified financial
        advisor for decisions about your specific situation.
      </div>

      {/* Messages */}
      <div className="messages">
        {messages.length === 0 && (
          <div
            style={{
              textAlign: "center",
              color: "var(--text-muted)",
              marginTop: "2rem",
            }}
          >
            <p style={{ fontSize: "1.1rem", marginBottom: "0.5rem" }}>
              Ask me about budgeting, saving, debt payoff, investing basics, and
              more.
            </p>
            <p style={{ fontSize: "0.85rem" }}>
              I can share general info, not financial advice.
            </p>
          </div>
        )}

        {messages.map((msg, i) => {
          const isLastAssistant =
            msg.role === "assistant" && i === messages.length - 1 && isStreaming;
          return (
            <div
              key={i}
              className={`message ${msg.role}${isLastAssistant ? " streaming-cursor" : ""}`}
            >
              {msg.role === "assistant" ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
              ) : (
                msg.content
              )}
            </div>
          );
        })}
        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <form className="input-area" onSubmit={handleSubmit}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type a financial question…"
          disabled={isStreaming}
          autoFocus
        />
        <button
          type="submit"
          className="send-btn"
          disabled={isStreaming || !input.trim()}
        >
          {isStreaming ? "…" : "Send"}
        </button>
      </form>

      {/* Token usage bar */}
      {messages.length > 0 && (() => {
        const estimated = estimateTokens(messages);
        const pct = Math.min(Math.round((estimated / contextLimit) * 100), 100);
        const level = pct >= 90 ? "danger" : pct >= 70 ? "warning" : "";
        return (
          <div className="token-bar">
            <div className="token-bar-track">
              <div className={`token-bar-fill ${level}`} style={{ width: `${pct}%` }} />
            </div>
            <div className={`token-bar-label ${level}`}>
              <span>
                {pct >= 90 && "⚠ Approaching limit — consider starting a new chat · "}
                ~{formatTokens(estimated)} / {formatTokens(contextLimit)} tokens
              </span>
              <span>{pct}%</span>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
