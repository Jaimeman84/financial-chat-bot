/**
 * GET /api/health — health check that also emits a test OTel span.
 */

import { NextResponse } from "next/server";
import { SpanStatusCode } from "@opentelemetry/api";
import { getTracer } from "@/lib/telemetry";

export async function GET() {
  const tracer = getTracer();

  return tracer.startActiveSpan("health.check", (span) => {
    span.setAttributes({
      "health.status": "ok",
      "health.timestamp": new Date().toISOString(),
    });
    span.setStatus({ code: SpanStatusCode.OK });
    span.end();

    return NextResponse.json({
      status: "ok",
      service: "financial-chatbot",
      timestamp: new Date().toISOString(),
      telemetry: "span emitted",
    });
  });
}
