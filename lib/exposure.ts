export function parseExposure(raw: string) {
  const p = JSON.parse(raw);
  if (
    !p ||
    !["none", "draft", "recommend", "execute", "unknown"].includes(p.authority) ||
    !["none", "external", "unknown"].includes(p.recipient) ||
    typeof p.reversible !== "boolean" ||
    !(p.maxExposureMinor === null || (Number.isSafeInteger(p.maxExposureMinor) && p.maxExposureMinor >= 0)) ||
    !/^[A-Z]{3}$/.test(p.currency) ||
    !Array.isArray(p.actions) ||
    p.actions.some((s: unknown) => typeof s !== "string" || !/^[a-z_-]+$/.test(s)) ||
    ![p.language, p.jurisdiction].every((s) => typeof s === "string" && s.trim())
  )
    throw new Error("Invalid risk.json. Use the documented exposure, scope and authority fields.");
  return {
    authority: p.authority,
    recipient: p.recipient,
    reversible: p.reversible,
    maxExposureMinor: p.maxExposureMinor,
    currency: p.currency,
    actions: p.actions as string[],
    language: p.language,
    jurisdiction: p.jurisdiction,
  };
}
