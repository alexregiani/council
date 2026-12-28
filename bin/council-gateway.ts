#!/usr/bin/env node
import { resolve } from "node:path";
import { activate, provision } from "../lib/gateway-setup.ts";
import { createBroker, openLedger, readTerms } from "../lib/gateway-server.ts";
import { Refusal } from "../lib/gateway-protocol.ts";
import { creditIdentity, creditKey, fundingKeyNames } from "../lib/gateway-funding.ts";
import { health } from "../lib/gateway-client.ts";

process.umask(0o077);
const [cmd, path, host, port] = process.argv.slice(2);
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
const help = `Council text gateway
  init <new-dir> [server-name] [port]      Issue private identities and a disabled policy
  activate <dir>                           Pin the approved policy and initialize the broker ledger once
  credit-pin <broker-dir> <source>         Print the dedicated credit key fingerprint
  chatgpt-login <broker-dir>               Authorize Council to use an eligible ChatGPT plan
  chatgpt-refresh <broker-dir>             Refresh the existing ChatGPT session without inference
  serve <broker-dir> [bind-address] [port] Serve approved providers on mutual TLS (default 127.0.0.1 9443)
  check <controller/client.json>           Confirm the authenticated policy without contacting providers
  probe <client.json> <index> <micro-USD>  Authorize ONE synthetic request within this ceiling
  release-pause <broker-dir> <account>    Clear a confirmed provider pause after reconciling allowance
  audit <broker-dir>                       Verify all records, then report the ledger head and usage
  export <broker-dir>                      Export signed audit events without private conversation contents
Read GATEWAY.md before activating. Never place deployment directories under version control.`;
try {
  if (!cmd || ["help", "--help", "-h"].includes(cmd)) console.log(help);
  else if (!path) throw new Refusal(help);
  else if (cmd === "init") print(provision(resolve(path), host, port === undefined ? undefined : Number(port)));
  else if (cmd === "activate") print(activate(resolve(path)));
  else if (cmd === "check") print(await health(resolve(path)));
  else if (cmd === "credit-pin") {
    if (!host || !Object.hasOwn(fundingKeyNames, host))
      throw new Refusal("Use anthropic-plan-credits or google-cloud-credits.");
    const source = host as keyof typeof fundingKeyNames;
    const key = creditKey(source);
    print({ source, credentialSha256: creditIdentity(readTerms(resolve(path)).ledgerId, source, key) });
  } else if (cmd === "chatgpt-login" || cmd === "chatgpt-refresh") {
    const { loginChatGpt, refreshChatGpt } = await import("../lib/gateway-chatgpt-auth.ts");
    const broker = resolve(path);
    print(
      cmd === "chatgpt-refresh"
        ? await refreshChatGpt(broker)
        : await loginChatGpt(broker, (url) => console.error("Continue with ChatGPT in your browser:\n" + url)),
    );
  } else if (cmd === "probe") {
    const { commission } = await import("../lib/gateway-probe.ts");
    const result = await commission(resolve(path), Number(host), Number(port));
    print(result);
    if (!result.passed) process.exitCode = 2;
  } else if (cmd === "release-pause") {
    if (!host) throw new Refusal("Specify the account from gateway audit after stopping the service.");
    const ledger = openLedger(resolve(path), "serve");
    try {
      print(ledger.releasePause(host));
    } finally {
      ledger.close();
    }
  } else if (cmd === "audit" || cmd === "export") {
    const ledger = openLedger(resolve(path), "audit");
    try {
      if (cmd === "audit") print(ledger.status());
      else for (const row of ledger.proofs()) console.log(row);
      if (ledger.status().blocked) process.exitCode = 2;
    } finally {
      ledger.close();
    }
  } else if (cmd === "serve") {
    const server = createBroker(resolve(path));
    server.on("error", () => {
      console.error("Cannot start private gateway listener.");
      process.exitCode = 1;
    });
    server.listen(Number(port ?? 9443), host ?? "127.0.0.1", () => print({ listening: server.address() }));
    const stop = () => server.close();
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  } else throw new Refusal(help);
} catch (error) {
  console.error(
    error instanceof Refusal
      ? error.message
      : "Gateway setup or audit failed. Check the private files, TLS identity, deployment path and ledger.",
  );
  process.exitCode = 1;
}
