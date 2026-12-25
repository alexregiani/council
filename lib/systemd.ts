// Optional per-user timer for a persistent Linux T3 host. No remote transfer,
// login policy changes, shell interpolation or provider credentials.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function systemdUnits(root: string, node: string) {
  const argument = (value: string) => {
    if (!value.startsWith("/") || /[\r\n\0]/.test(value)) throw new Error("Invalid systemd path.");
    return '"' + value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", () => "$$") + '"';
  };
  return {
    service: `[Unit]
Description=Council recovery worker

[Service]
Type=oneshot
UMask=0077
ExecStart=${argument(node)} ${argument(join(root, "bin", "council.ts"))} retry-due
StandardOutput=null
StandardError=null
`,
    timer: `[Unit]
Description=Check Council recovery queue

[Timer]
OnCalendar=*-*-* *:*:00
AccuracySec=5s
Persistent=true

[Install]
WantedBy=timers.target
`,
  };
}

export function linuxScheduler(root: string, label: string, action: string) {
  const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user");
  const timer = label + ".timer";
  const ctl = (...args: string[]) => spawnSync("systemctl", ["--user", ...args], { timeout: 10_000, encoding: "utf8" });
  const exec = (...args: string[]) => {
    const result = ctl(...args);
    if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "systemctl failed");
  };
  if (action === "install") {
    const units = systemdUnits(root, process.execPath);
    mkdirSync(dir, { recursive: true });
    for (const [type, body] of Object.entries(units)) {
      const path = join(dir, label + "." + type);
      if (existsSync(path)) {
        if (readFileSync(path, "utf8") !== body) throw new Error("Remove the existing Council timer before upgrading.");
      } else writeFileSync(path, body, { flag: "wx", mode: 0o600 });
    }
    exec("daemon-reload");
    exec("enable", "--now", timer);
  } else if (action === "remove") {
    if (existsSync(join(dir, timer))) exec("disable", "--now", timer);
    // Removing a timer never kills an active review.
    for (const ext of [".timer", ".service"]) rmSync(join(dir, label + ext), { force: true });
    exec("daemon-reload");
  }
  const probe = ctl("is-active", timer);
  const linger = spawnSync("loginctl", ["show-user", String(process.getuid!()), "-p", "Linger", "--value"],
    { encoding: "utf8", timeout: 5000 });
  return { backend: "systemd", timer, loaded: probe.status === 0, linger: linger.status === 0 ? linger.stdout.trim() : "unknown",
    ...(probe.error || probe.stderr ? { detail: probe.error?.message || probe.stderr.trim() } : {}) };
}
