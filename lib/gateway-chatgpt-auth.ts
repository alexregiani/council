// Operator-only OAuth. Inference never reads T3 or Codex login files.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, lstatSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import { credential } from "./gateway-client.ts";
import {
  chatGptFiles,
  openAiIssuer,
  openAiPlanScope,
  openAiResource,
  parsePlanSession,
  planIdentity,
  type ChatGptSession,
} from "./gateway-funding.ts";
import { bounded, id, positive, requireThat } from "./gateway-protocol.ts";

const incoming = () => randomBytes(32).toString("base64url");
const issuerKeys = createRemoteJWKSet(new URL("/.well-known/jwks.json", openAiIssuer));
const scope = "openid profile email offline_access resource.invoke " + openAiPlanScope;
const callbackPath = "/auth/callback";

function withCredentialLock<T>(dir: string, fn: () => Promise<T>) {
  requireThat(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0", "ChatGPT sign-in requires validated TLS.");
  credential(dir, "server.key");
  const st = lstatSync(dir);
  requireThat(st.isDirectory() && !(st.mode & 0o077), "Use the private broker directory.");
  const lock = join(dir, chatGptFiles.lock);
  writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  return fn().finally(() => rmSync(lock));
}

function saved(dir: string) {
  return parsePlanSession(credential(dir, chatGptFiles.session).toString("utf8"));
}

function storeSession(dir: string, value: ChatGptSession) {
  const file = join(dir, chatGptFiles.session);
  const tmp = file + "." + randomUUID() + ".key";
  try {
    writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return { credentialSha256: planIdentity(value), expiresAt: new Date(value.expiresAt).toISOString() };
}

async function token(parameters: Record<string, string>, identity: { nonce: string } | ChatGptSession) {
  const received = await fetch(new URL("/api/accounts/oauth/token", openAiIssuer), {
    method: "POST",
    body: new URLSearchParams({ ...parameters, resource: openAiResource }),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  requireThat(received.status === 200 && received.body, "ChatGPT authorization failed. Reauthorize the app.");
  const payload = JSON.parse(
    await bounded(
      (async function* () {
        const reader = received.body!.getReader();
        try {
          while (true) {
            const read = await reader.read();
            if (read.done) return;
            yield Buffer.from(read.value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      })(),
      64 * 1024,
    ),
  );
  const clientId = parameters.client_id;
  requireThat(
    payload.token_type?.toLowerCase() === "bearer" &&
      typeof payload.scope === "string" &&
      payload.scope.split(/\s+/).includes(openAiPlanScope),
    "ChatGPT plan usage permission was not granted.",
  );
  let subject: string;
  if ("nonce" in identity) {
    const { payload: claims } = await jwtVerify(payload.id_token, issuerKeys, {
      issuer: openAiIssuer,
      audience: clientId,
      algorithms: ["RS256"],
      requiredClaims: ["exp", "sub", "nonce"],
    });
    requireThat(id(claims.sub) && claims.nonce === identity.nonce, "Invalid ChatGPT sign-in identity.");
    subject = claims.sub;
  } else {
    subject = identity.subject;
    if (payload.id_token) {
      const { payload: claims } = await jwtVerify(payload.id_token, issuerKeys, {
        issuer: openAiIssuer,
        audience: clientId,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub"],
      });
      requireThat(claims.sub === subject, "ChatGPT account changed during refresh.");
    }
  }
  // These claims come from the access token returned directly by the pinned
  // HTTPS token endpoint. The resource server verifies it again on inference.
  const claims = decodeJwt(payload.access_token);
  requireThat(
    claims.iss === openAiIssuer &&
      claims.aud === openAiResource &&
      claims.client_id === clientId &&
      id(claims.sub) &&
      positive(claims.exp) &&
      claims.exp > Date.now() / 1000 &&
      claims.exp <= Date.now() / 1000 + 3660 &&
      typeof claims.scope === "string" &&
      claims.scope.split(/\s+/).includes(openAiPlanScope) &&
      ("nonce" in identity || claims.sub === identity.accessSubject),
    "ChatGPT returned an unexpected inference grant.",
  );
  return parsePlanSession(
    JSON.stringify({
      clientId,
      subject,
      accessSubject: claims.sub,
      expiresAt: claims.exp * 1000,
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token,
    }),
  );
}

export function loginChatGpt(dir: string, showUrl: (url: string) => void) {
  return withCredentialLock(dir, async () => {
    const sessionPath = join(dir, chatGptFiles.session);
    const prior = existsSync(sessionPath) ? saved(dir) : undefined;
    const hostPath = join(dir, chatGptFiles.host);
    if (!existsSync(hostPath)) writeFileSync(hostPath, "urn:uuid:" + randomUUID(), { flag: "wx", mode: 0o600 });
    const host = credential(dir, chatGptFiles.host).toString("utf8");
    requireThat(/^urn:uuid:[a-f0-9-]{36}$/.test(host), "Invalid registered ChatGPT host.");
    const state = incoming(),
      nonce = incoming(),
      verifier = incoming();
    let finish!: (url: URL) => void;
    const callback = new Promise<URL>((resolve) => {
      finish = resolve;
    });
    let accepted = false;
    const server = createServer({ requestTimeout: 4000, headersTimeout: 4000, keepAliveTimeout: 1000 }, (req, res) => {
      const expected = server.address();
      const authority = typeof expected === "object" && expected ? "127.0.0.1:" + expected.port : "";
      const path = new URL(req.url?.startsWith("/") ? "http://" + authority + req.url : "http://127.0.0.1");
      const valid =
        req.method === "GET" &&
        req.headers.host === authority &&
        path.pathname === callbackPath &&
        path.searchParams.getAll("state").length === 1 &&
        path.searchParams.get("state") === state &&
        !accepted;
      res.writeHead(valid ? 200 : 400, {
        "Content-Type": "text/plain; charset=UTF-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        Connection: "close",
      });
      res.end(valid ? "ChatGPT responded. Return to Council's terminal." : "Invalid sign-in callback.");
      if (valid) {
        accepted = true;
        finish(path);
      }
    });
    server.listen(0, "127.0.0.1");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await once(server, "listening");
      const port = (server.address() as { port: number }).port;
      const redirect = "http://127.0.0.1:" + port + callbackPath;
      const authorization = new URL("/api/accounts/authorize", openAiIssuer);
      authorization.search = new URLSearchParams({
        client_id: prior?.clientId ?? "dynamic_agent_client",
        ...(prior ? {} : { agent_name_hint: "Council" }),
        ext_agent_host_id: host,
        response_type: "code",
        redirect_uri: redirect,
        scope,
        resource: openAiResource,
        state,
        nonce,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      }).toString();
      showUrl(authorization.href);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("ChatGPT sign-in timed out.")), 300000);
      });
      const result = await Promise.race([callback, timeout]);
      const params = result.searchParams;
      const clientId = params.get("client_id") ?? prior?.clientId;
      const code = params.get("code");
      requireThat(
        !params.has("error") &&
          params.getAll("code").length === 1 &&
          !!code &&
          params.getAll("client_id").length <= 1 &&
          typeof clientId === "string" &&
          /^oaiapp_[a-zA-Z0-9_-]+$/.test(clientId) &&
          (!prior || prior.clientId === clientId),
        "ChatGPT sign-in was declined or registration was incomplete.",
      );
      const fresh = await token(
        {
          grant_type: "authorization_code",
          client_id: clientId,
          code,
          redirect_uri: redirect,
          code_verifier: verifier,
        },
        { nonce },
      );
      requireThat(
        !prior || planIdentity(prior) === planIdentity(fresh),
        "ChatGPT account changed. Use a new deployment.",
      );
      return storeSession(dir, fresh);
    } finally {
      if (timer) clearTimeout(timer);
      server.close();
    }
  });
}

export function refreshChatGpt(dir: string) {
  return withCredentialLock(dir, async () => {
    const prior = saved(dir);
    const value = await token(
      {
        grant_type: "refresh_token",
        client_id: prior.clientId,
        refresh_token: prior.refreshToken,
      },
      prior,
    );
    return storeSession(dir, value);
  });
}
