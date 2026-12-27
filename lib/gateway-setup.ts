import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isIP } from "node:net";
import { dirname, join, resolve, sep } from "node:path";
import { hashJson, requireThat } from "./gateway-protocol.ts";
import { openLedger, readTerms } from "./gateway-server.ts";
import { validateTerms } from "./gateway-ledger.ts";

function write(path: string, value: object) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
}
// Issue a dedicated pair of mutually pinned identities. No private material
// enters the project. No development certificates are shipped with Council.
export function provision(path: string, host = "127.0.0.1", port = 9443) {
  requireThat(
    (isIP(host) === 4 || /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,251}$/.test(host)) &&
      Number.isInteger(port) &&
      port >= 1024 &&
      port <= 65535,
    "Use a DNS name or IPv4 address and an unprivileged port.",
  );
  const project = realpathSync(join(import.meta.dirname, ".."));
  const root = resolve(realpathSync(dirname(path)), resolve(path).split(sep).at(-1)!);
  requireThat(!root.startsWith(project + sep) && !existsSync(root), "Provide a new directory outside the repository.");
  mkdirSync(root, { mode: 0o700 });
  const server = join(root, "broker"),
    client = join(root, "controller"),
    temp = join(root, "issuing");
  for (const d of [server, client, temp]) mkdirSync(d, { mode: 0o700 });
  const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: temp, stdio: "pipe" });
  try {
    const create = (name: string) => {
      // Use named curves on both LibreSSL (macOS) and OpenSSL (Linux).
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      writeFileSync(join(temp, name + ".key"), privateKey.export({ type: "pkcs8", format: "pem" }), {
        flag: "wx",
        mode: 0o600,
      });
      openssl("req", "-new", "-key", name + ".key", "-subj", "/CN=Council-" + name, "-out", name + ".csr");
    };
    create("authority");
    writeFileSync(
      join(temp, "ca.ext"),
      "basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n",
    );
    openssl(
      "x509",
      "-req",
      "-days",
      "366",
      "-sha256",
      "-in",
      "authority.csr",
      "-signkey",
      "authority.key",
      "-extfile",
      "ca.ext",
      "-out",
      "ca.pem",
    );
    for (const [name, usage, owner] of [
      ["server", "serverAuth", server],
      ["client", "clientAuth", client],
    ] as const) {
      create(name);
      const alt = name === "server" ? "subjectAltName=" + (isIP(host) ? "IP:" : "DNS:") + host + "\n" : "";
      writeFileSync(
        join(temp, name + ".ext"),
        "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=" +
          usage +
          "\n" +
          alt,
      );
      openssl(
        "x509",
        "-req",
        "-days",
        "365",
        "-sha256",
        "-in",
        name + ".csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "authority.key",
        "-set_serial",
        "0x" + randomBytes(16).toString("hex"),
        "-extfile",
        name + ".ext",
        "-out",
        name + ".pem",
      );
      writeFileSync(join(owner, name + ".key"), readFileSync(join(temp, name + ".key")), { flag: "wx", mode: 0o600 });
    }
    for (const d of [client, server])
      for (const pem of ["server.pem", "client.pem", "ca.pem"]) copyFileSync(join(temp, pem), join(d, pem));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  writeFileSync(join(server, "storage.key"), randomBytes(32), { flag: "wx", mode: 0o600 });
  write(join(server, "policy.json"), {
    version: 1,
    ledgerId: randomUUID(),
    maxTurns: 0,
    maxTokens: 0,
    maxCostMicroUsd: 0,
    maxWallSec: 3600,
    timeoutMs: 120000,
    maxActive: 4,
    profiles: [],
  });
  write(join(root, "endpoint.json"), { url: "https://" + host + ":" + port, port });
  return { root, policy: join(server, "policy.json"), ready: false };
}

export function activate(root: string) {
  const server = join(root, "broker"),
    client = join(root, "controller");
  const terms = readTerms(server);
  validateTerms(terms);
  const endpoint = JSON.parse(readFileSync(join(root, "endpoint.json"), "utf8"));
  const path = join(client, "client.json");
  requireThat(
    !existsSync(path) && !existsSync(join(server, "ledger.sqlite")),
    "Refusing to replace an existing deployment.",
  );
  for (const dir of [server, client]) {
    const st = lstatSync(dir);
    requireThat(st.isDirectory() && !(st.mode & 0o077), "Use private provisioning directories.");
  }
  const fingerprint = new X509Certificate(readFileSync(join(server, "server.pem"))).fingerprint256;
  const ledger = openLedger(server, "init");
  ledger.close();
  write(path, { version: 1, url: endpoint.url, policyHash: hashJson(terms), terms });
  return { client: path, server, port: endpoint.port, policyHash: hashJson(terms), fingerprint };
}
