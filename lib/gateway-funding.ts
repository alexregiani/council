// Profiles explicitly select a credential and an independently approved allowance.
import { hashJson, id, positive, requireThat } from "./gateway-protocol.ts";

export const fundingProviders = {
  "anthropic-plan-credits": "anthropic",
  "google-cloud-credits": "google",
  "chatgpt-plan": "openai",
} as const;

export type Funding = keyof typeof fundingProviders;

export const fundingKeyNames = {
  "anthropic-plan-credits": "COUNCIL_ANTHROPIC_CREDIT_API_KEY",
  "google-cloud-credits": "COUNCIL_GOOGLE_CREDIT_API_KEY",
} as const;

export type Allowance = {
  credentialSha256: string;
  maxCostMicroUsd: number;
  expiresAt: string;
};

export const isFunding = (value: unknown): value is Funding =>
  typeof value === "string" && Object.hasOwn(fundingProviders, value);

const sessionFile = "chatgpt-session.key";
export const chatGptFiles = {
  session: sessionFile,
  host: "chatgpt-host.key",
  lock: "chatgpt-session.lock",
} as const;

export const openAiIssuer = "https://auth.openai.com";
export const openAiResource = "https://api.openai.com/v1";
export const openAiPlanScope = "chatgpt.tokens.use.direct";

export type ChatGptSession = {
  clientId: string;
  subject: string;
  accessSubject: string;
  expiresAt: number;
  accessToken: string;
  refreshToken: string;
};

export function parsePlanSession(text: string): ChatGptSession {
  const session = JSON.parse(text) as ChatGptSession;
  // Administrative login/refresh validate the token at issuance. The broker
  // only reads that private file and checks expiry and the configured identity.
  requireThat(
    session &&
      /^oaiapp_[a-zA-Z0-9_-]+$/.test(session.clientId) &&
      id(session.subject) &&
      id(session.accessSubject) &&
      positive(session.expiresAt) &&
      typeof session.accessToken === "string" &&
      /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(session.accessToken) &&
      typeof session.refreshToken === "string" &&
      session.refreshToken.length > 0,
    "Invalid ChatGPT plan session.",
  );
  return session;
}

export function planIdentity(session: ChatGptSession) {
  return hashJson([openAiIssuer, session.clientId, session.subject, session.accessSubject]);
}

export function creditKey(source: keyof typeof fundingKeyNames) {
  const variable = fundingKeyNames[source];
  const key = process.env[variable];
  requireThat(typeof key === "string" && !!key && !/\s/.test(key), "Missing broker credential " + variable + ".");
  return key;
}

export function creditIdentity(ledgerId: string, source: keyof typeof fundingKeyNames, key: string) {
  return hashJson([ledgerId, source, key]);
}
