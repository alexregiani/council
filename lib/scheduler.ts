// User session integration. Nothing is installed implicitly by npm or a test run.
import { linuxScheduler } from "./systemd.ts";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function scheduler(root: string, action = "status") {
  if (!["status", "install", "remove"].includes(action)) throw new Error("Use scheduler install, status or remove.");
  const label = "org.council.resume." + createHash("sha256").update(root).digest("hex").slice(0, 12);
  if (process.platform === "linux") return linuxScheduler(root, label, action);
  if (process.platform !== "darwin") {
    if (action !== "status") throw new Error("On this OS schedule 'council retry-due' every minute with your user scheduler.");
    return { backend: "external", command: "council retry-due" };
  }
  const plist = join(homedir(), "Library", "LaunchAgents", label + ".plist");
  const domain = "gui/" + process.getuid!();
  const service = domain + "/" + label;
  const ctl = (...args: string[]) => spawnSync("/bin/launchctl", args, { encoding: "utf8", timeout: 10_000 });
  const loaded = () => ctl("print", service).status === 0;
  const exec = (...args: string[]) => {
    const result = ctl(...args);
    if (result.status !== 0) throw new Error(result.stderr || result.error?.message || "launchctl failed");
  };
  if (action === "install") {
    // Prefer a stable package-manager symlink across patch-level Node upgrades.
    const node = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].find(path =>
      existsSync(path) && spawnSync(path, ["-v"], { encoding: "utf8" }).stdout?.trim() === process.version) ?? process.execPath;
    const args = [node, join(root, "bin", "council.ts"), "retry-due"];
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${args.map(a => "<string>" + xml(a) + "</string>").join("")}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(dirname(node))}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
<key>RunAtLoad</key><true/>
<key>StartInterval</key><integer>60</integer>
<key>ProcessType</key><string>Background</string>
</dict></plist>\n`;
    mkdirSync(dirname(plist), { recursive: true });
    if (!existsSync(plist) || readFileSync(plist, "utf8") !== body) {
      if (loaded()) throw new Error("Use scheduler remove when idle before replacing the loaded agent.");
      writeFileSync(plist, body, { mode: 0o600 });
    }
    if (!loaded()) exec("bootstrap", domain, plist);
  } else if (action === "remove") {
    if (loaded()) {
      if (/state = running/.test(ctl("print", service).stdout)) throw new Error("Worker is busy. Remove after the active run exits.");
      exec("bootout", service);
    }
    rmSync(plist, { force: true });
  }
  return { backend: "launchd", loaded: loaded(), plist };
}

export function desktopNotice(message: string) {
  if (process.env.COUNCIL_NOTIFICATIONS === "off" || process.env.NODE_TEST_CONTEXT) return "disabled";
  if (process.platform === "darwin") {
    const result = spawnSync("/usr/bin/osascript", ["-e", "on run argv", "-e",
      'display notification (item 1 of argv) with title "Council"', "-e", "end run", message], { timeout: 5000 });
    return result.status === 0 ? "submitted" : "failed";
  } else if (process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    return spawnSync("notify-send", ["Council", message], { timeout: 5000 }).status === 0 ? "submitted" : "failed";
  }
  return "unavailable";
}
