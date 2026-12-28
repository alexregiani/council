// Recognize only documented, structured HTTP rejections before generation.
// Errors embedded in a successful streaming response stay on the unknown path.
import type { IncomingHttpHeaders } from "node:http";
import { id, natural } from "./gateway-protocol.ts";

export type AdmissionDenial = {
  kind: "throttle" | "plan-limit" | "spend-limit";
  retryAt?: number;
};

export class UpstreamDenial extends Error {
  readonly reason: AdmissionDenial;
  readonly requestId: string;
  constructor(reason: AdmissionDenial, requestId: string) {
    super("Provider rejected the request before generation.");
    this.reason = reason;
    this.requestId = requestId;
  }
}

function retryAt(headers: IncomingHttpHeaders, now: number) {
  const millis = headers["retry-after-ms"];
  const after = headers["retry-after"];
  const candidates = [];
  if (typeof millis === "string" && /^\d+$/.test(millis)) candidates.push(now + Number(millis));
  if (typeof after === "string") {
    if (/^\d+$/.test(after)) candidates.push(now + Number(after) * 1000);
    else if (/^[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT$/.test(after))
      candidates.push(Date.parse(after));
  }
  const usable = candidates.filter((value) => natural(value) && value >= now && value <= 8.64e15);
  return usable.length ? Math.max(...usable) : undefined;
}

export function classifyAdmission(
  host: string,
  stream: boolean,
  status: number,
  headers: IncomingHttpHeaders,
  text: string,
  now = Date.now(),
): UpstreamDenial | undefined {
  if (status !== 429) return;
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return;
  }
  const error = body?.error;
  if (!error || typeof error !== "object") return;
  const requestId = host === "api.anthropic.com" ? (body.request_id ?? headers["request-id"]) : headers["x-request-id"];
  if (!id(requestId)) return;
  if (host === "api.openai.com" && stream && error.code === "subscription_sharing_usage_limit_exceeded")
    return new UpstreamDenial({ kind: "plan-limit" }, requestId);
  if (host === "api.openai.com" && !stream && error.code === "insufficient_quota")
    return new UpstreamDenial({ kind: "spend-limit" }, requestId);
  if (
    host === "api.anthropic.com" &&
    error.type === "rate_limit_error" &&
    error.details?.error_code === "enforced_spend_limit_reached"
  )
    return new UpstreamDenial({ kind: "spend-limit" }, requestId);
  if (headers["x-should-retry"] === "false") return;
  const at = retryAt(headers, now);
  const temporary =
    (host === "api.anthropic.com" && error.type === "rate_limit_error" && !error.details?.error_code) ||
    (host === "api.openai.com" && !stream && error.code === "rate_limit_exceeded");
  return temporary && at !== undefined ? new UpstreamDenial({ kind: "throttle", retryAt: at }, requestId) : undefined;
}

export function denialMessage(denial: AdmissionDenial) {
  if (denial.kind === "throttle" && denial.retryAt !== undefined)
    return "Provider rate limit. Retry-After: " + new Date(denial.retryAt).toISOString();
  if (denial.kind === "plan-limit")
    return "Included allowance unavailable. Check ChatGPT Settings → Usage and reconcile before reauthorizing.";
  return "Provider spending cap reached. Verify available credits before reauthorizing.";
}
