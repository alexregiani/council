// A context window is a property of one request. Waiting for an account reset cannot fix it.
export type LimitKind = "context" | "quota" | "rate" | "billing" | "offline";
export function limitKind(message: string): LimitKind | undefined {
  if (/context[_ -]?(window|length|limit)|input (?:is )?too long|prompt (?:is )?too long|maximum (?:number of )?(?:input|output) tokens|max[_ -]?(?:output[_ -]?)?tokens/i.test(message))
    return "context";
  if (/insufficient[_ ](?:quota|credits)|billing[_ ](?:hard|limit|disabled)|out of credits|credit balance|payment required|spending (?:cap|limit)/i.test(message))
    return "billing";
  if (/^T3 offline:/i.test(message)) return "offline";
  if (/quota|(?:usage|subscription|weekly|daily|monthly|message|session|plan|credit) (?:cap|limit)|out of tokens|(?:limit|credits?).{0,50}resets? (?:in|at)/i.test(message))
    return "quota";
  if (/\b429\b|rate[_ -]?limit|too many requests|tokens per minute|resource[_ ]exhausted/i.test(message))
    return "rate";
  return undefined;
}

export const errorText = (e: unknown): string => e instanceof Error ? e.message : String(e);

export function recoveryHint(reason: string) {
  switch (limitKind(reason)) {
    case "context": return "The request exceeds a model limit. Waiting will not help. Use smaller inputs or a larger context window in a new run.";
    case "billing": return "Check provider billing or available credits before resuming.";
    case "quota": return "Provider quota exhausted.";
    case "rate": return "Provider is rate limited.";
    case "offline": return "Reopen T3 Code and check the project connection.";
    default: return "Resolve the failure before resuming.";
  }
}

const minute = 60_000;
export const MAX_RETRIES = 3;
export const WINDOW_MS = 24 * 60 * minute;

// Treat provider times as lower bounds. Use the latest when several reviewers report different resets.
export function resetTime(message: string, now: number): number | undefined {
  const candidates: number[] = [];
  for (const m of message.matchAll(/(?:resets? (?:in|after)|try again in|retry (?:in|after)|available in)\s*:?\s*((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m(?!s)|seconds?|secs?|s)\s*(?:,\s*|and\s+)?)+)/gi)) {
    let seconds = 0;
    for (const p of m[1].matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) {
      seconds += Number(p[1]) * ({ d: 86400, h: 3600, m: 60, s: 1 }[p[2].toLowerCase()]!);
    }
    if (seconds > 0) candidates.push(now + Math.ceil(seconds * 1000));
  }
  for (const m of message.matchAll(/(?:retry-after|retryDelay)"?\s*:\s*"?(\d+(?:\.\d+)?)(ms|s)?\b(?!-)/gi)) {
    candidates.push(now + Math.ceil(Number(m[1]) * (m[2]?.toLowerCase() === "ms" ? 1 : 1000)));
  }
  for (const m of message.matchAll(/(?:resets? (?:at|on)|try again (?:at|after)|retry-after:)\s*(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?|\w{3}, \d{2} \w{3} \d{4} \d\d:\d\d:\d\d GMT)/gi)) {
    const date = Date.parse(m[1]);
    if (date > now) candidates.push(date);
  }
  for (const m of message.matchAll(/(?:resets? (?:at )?|try again (?:at|after)\s+)(\d{1,2})(?::(\d\d))?\s*(am|pm)?\s*(UTC|GMT|Z)?\b/gi)) {
    if (!m[2] && !m[3]) continue;
    const hour = Number(m[1]), minutes = Number(m[2] ?? 0);
    if (hour > 23 || minutes > 59 || (m[3] && (hour < 1 || hour > 12))) continue;
    const h = m[3] ? hour % 12 + (m[3].toLowerCase() === "pm" ? 12 : 0) : hour;
    const date = new Date(now);
    if (m[4]) date.setUTCHours(h, minutes, 0, 0);
    else date.setHours(h, minutes, 0, 0);
    if (+date <= now) {
      if (m[4]) date.setUTCDate(date.getUTCDate() + 1);
      else date.setDate(date.getDate() + 1);
    }
    candidates.push(+date);
  }
  const valid = candidates.filter(t => Number.isFinite(t) && t <= 8.64e15);
  return valid.length ? Math.max(...valid) : undefined;
}

export function retryTime(reason: string, now: number, firstPause: number, used: number): number | undefined {
  const kind = limitKind(reason);
  if (!["rate", "quota", "offline"].includes(kind ?? "") || used >= MAX_RETRIES) return;
  const reset = resetTime(reason, now);
  const fallback = (kind === "quota" ? 60 : kind === "offline" ? 10 : 2) * minute * 2 ** used;
  const due = reset ? reset + minute : now + fallback;
  return due < firstPause + WINDOW_MS ? due : undefined;
}
