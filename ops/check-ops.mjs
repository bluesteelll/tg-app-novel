#!/usr/bin/env node
// The falsifier of the deployment artifacts in ops/ (cut 11.4 I9; RULING 238 (e), D6).
//
//   node ../ops/check-ops.mjs                    the gate: every case, exit 1 on any finding
//   node ../ops/check-ops.mjs --fixture <name>   the gate against one planted fixture in ops/fixtures
//   node ../ops/check-ops.mjs --all-fixtures     the red-first: every fixture must make its own case red,
//                                                and that case must be green on the real artifacts
//
// It only reads files: no build, no server, no database, no browser. Every case is evaluated on
// every run - a known red never hides the cases behind it.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkCitationAnchors } from "./citation-anchors.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const FIXTURE_ROOT = path.join(HERE, "fixtures");

// The tree's own sources of truth. A fixture never overrides these.
const REAL = {
  checker: fileURLToPath(import.meta.url),
  caddy: path.join(ROOT, "ops", "caddy", "Caddyfile"),
  unit: path.join(ROOT, "ops", "systemd", "novel.service"),
  backupService: path.join(ROOT, "ops", "systemd", "novel-backup.service"),
  backupTimer: path.join(ROOT, "ops", "systemd", "novel-backup.timer"),
  backup: path.join(ROOT, "ops", "backup", "payments-backup.sh"),
  runbook: path.join(ROOT, "docs", "runbooks", "deploy.md"),
  catalog: path.join(ROOT, "server", "catalog.json"),
  main: path.join(ROOT, "server", "src", "main.rs"),
  config: path.join(ROOT, "server", "src", "config.rs"),
  db: path.join(ROOT, "server", "src", "db", "mod.rs"),
  gateway: path.join(ROOT, "server", "src", "telegram", "gateway.rs"),
};

// A fixture may replace an artifact; whatever it does not name falls back to the real file.
const FIXTURE_FILES = {
  citationExcerpt: "citation-deploy.md",
  caddy: "Caddyfile",
  unit: "novel.service",
  backupService: "novel-backup.service",
  backupTimer: "novel-backup.timer",
  backup: "payments-backup.sh",
  runbook: "deploy.md",
};

// The red-first set: every planted fixture and the case it must make red. --all-fixtures also
// refuses a fixture that is not listed here and a listed fixture whose directory is gone.
const RED_FIRST = {
  "bad-citation-anchor": "citations/anchor",
  "bad-caddy-content-dir": "caddy/content-dir",
  "bad-caddy-api-cache": "caddy/api-cache",
  "bad-caddy-forwarded-addr": "caddy/forwarded-addr",
  "bad-caddy-passthrough": "caddy/passthrough",
  "bad-caddy-second-instance": "caddy/second-instance",
  "bad-caddy-public-upstream": "caddy/loopback-upstream",
  "bad-caddy-wrong-loopback-port": "caddy/loopback-upstream",
  "bad-unit-basics": "unit/basics",
  "bad-unit-sigterm": "unit/kill-signal",
  "bad-unit-no-killsignal": "unit/kill-signal",
  "bad-unit-stop-timeout": "unit/stop-timeout",
  "bad-unit-second-instance": "unit/second-instance",
  "bad-unit-backup-schedule": "unit/backup-schedule",
  "bad-backup-destination-inside": "backup/destination",
  "bad-backup-destination-unguarded": "backup/destination",
  "bad-backup-unencrypted": "backup/encrypted",
  "bad-backup-dump-into-destination": "backup/encrypted",
  "bad-backup-no-restore-check": "backup/restore-check",
  "bad-backup-kept-before-check": "backup/kept-after-check",
  "bad-runbook-single-instance": "runbook/single-instance",
  "bad-runbook-both-tasks": "runbook/both-tasks",
  "bad-runbook-trusted-proxy": "runbook/trusted-proxy",
};

// The background tasks the unit's stop timeout is sized for: the automatic refund sweep that
// exists today (server/src/main.rs:180) and the nightly reconciliation R5 added beside it
// (cut 4.7). A third task means resizing TimeoutStopSec and this constant together.
const BACKGROUND_TASKS = 2;

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

function artifactPath(key, fixtureDir) {
  const name = FIXTURE_FILES[key];
  if (fixtureDir && name) {
    const candidate = path.join(fixtureDir, name);
    if (existsSync(candidate)) return candidate;
  }
  return REAL[key];
}

function readText(key, fixtureDir) {
  const file = artifactPath(key, fixtureDir);
  if (!file || !existsSync(file)) return { file, text: null };
  return { file, text: readFileSync(file, "utf8") };
}

// Caddy and shell comments are not code: a rule stated in a comment must never satisfy a check.
function stripHashComments(text) {
  const out = [];
  for (const line of text.split("\n")) {
    let cut = line.length;
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') quoted = !quoted;
      else if (ch === "#" && !quoted) {
        cut = i;
        break;
      }
    }
    out.push(line.slice(0, cut));
  }
  return out.join("\n");
}

function dropCommentLines(text) {
  return text
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      return t !== "" && !t.startsWith("#") && !t.startsWith(";");
    })
    .map((line) => line.trim());
}

function directives(text) {
  const rows = [];
  const lines = stripHashComments(text).split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (raw === "" || raw === "{" || raw === "}") continue;
    const tokens = raw.split(/\s+/);
    rows.push({ line: i + 1, raw, name: tokens[0].toLowerCase(), tokens });
  }
  return rows;
}

function siteAddresses(text) {
  const rows = [];
  const lines = stripHashComments(text).split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s/.test(line)) continue;
    const raw = line.trim();
    if (raw === "" || raw === "{" || raw === "}") continue;
    if (raw.endsWith("{")) rows.push({ line: i + 1, raw });
  }
  return rows;
}

function iniValues(lines, key) {
  const prefix = key.toLowerCase() + "=";
  return lines.filter((l) => l.toLowerCase().startsWith(prefix)).map((l) => l.slice(prefix.length).trim());
}

function matchInt(text, re) {
  const m = text.match(re);
  return m ? Number.parseInt(m[1], 10) : null;
}

// The app's own loopback default (server/src/config.rs): the proxy must name exactly that port, or
// every request answers 502 while every case stays green.
function appListenAddr() {
  const config = readText("config", null);
  if (config.text === null) {
    return { error: "server/src/config.rs is missing: the app's LISTEN_ADDR default cannot be read" };
  }
  const m = config.text.match(/SocketAddr::from\(\(\[127,\s*0,\s*0,\s*1\],\s*(\d+)\)\)/);
  if (!m) {
    return {
      error:
        "server/src/config.rs no longer defaults LISTEN_ADDR to SocketAddr::from(([127, 0, 0, 1], <port>))",
    };
  }
  return { host: "127.0.0.1", port: m[1] };
}

// The stop budget, from the tree's own constants, so the threshold is never an invented number:
// the graceful drain of the in-flight requests (a pool connection, a statement, one Bot API call)
// plus one CALL_DEADLINE per background task for its abort-and-await to land.
function shutdownBudget() {
  const db = readText("db", null);
  const gateway = readText("gateway", null);
  if (db.text === null || gateway.text === null) {
    return { error: "the budget's sources are missing: server/src/db/mod.rs or server/src/telegram/gateway.rs" };
  }
  const pool = matchInt(db.text, /const\s+POOL_ACQUIRE_TIMEOUT\s*:\s*Duration\s*=\s*Duration::from_secs\((\d+)\)/);
  const statement = matchInt(db.text, /\("statement_timeout",\s*"(\d+)s"\)/);
  const call = matchInt(gateway.text, /const\s+CALL_DEADLINE\s*:\s*Duration\s*=\s*Duration::from_secs\((\d+)\)/);
  if (pool === null || statement === null || call === null) {
    return {
      error:
        "the budget's constants are not in the tree any more (POOL_ACQUIRE_TIMEOUT, statement_timeout, CALL_DEADLINE)",
    };
  }
  const drain = pool + statement + call;
  return { pool, statement, call, drain, total: drain + BACKGROUND_TASKS * call };
}

function parseDurationSecs(value) {
  const m = value.match(/^(\d+)\s*(ms|s|sec|seconds|m|min|minutes|h)?$/i);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  const unit = (m[2] || "s").toLowerCase();
  if (unit === "ms") return n / 1000;
  if (unit === "s" || unit === "sec" || unit === "seconds") return n;
  if (unit === "m" || unit === "min" || unit === "minutes") return n * 60;
  return n * 3600;
}

function isInside(child, parent) {
  const c = child.replace(/\/+$/, "");
  const p = parent.replace(/\/+$/, "");
  return c === p || c.startsWith(p + "/");
}

function findLine(lines, re) {
  for (let i = 0; i < lines.length; i += 1) if (re.test(lines[i])) return i;
  return -1;
}

function windowAround(lines, index, before, after) {
  const from = Math.max(0, index - before);
  const to = Math.min(lines.length - 1, index + after);
  return lines.slice(from, to + 1).join("\n");
}

function checkCaddy(fixtureDir, add) {
  const caddy = readText("caddy", fixtureDir);
  if (caddy.text === null) {
    add("caddy/content-dir", "the Caddyfile is missing: " + rel(caddy.file));
    return;
  }
  const rows = directives(caddy.text);

  // caddy/content-dir: the proxy serves no file from disk, so it can never route CONTENT_DIR.
  const diskDirectives = ["root", "file_server", "try_files", "handle", "handle_path", "route", "php_fastcgi"];
  for (const row of rows) {
    if (diskDirectives.includes(row.name)) {
      add(
        "caddy/content-dir",
        "line " + row.line + " serves or routes from disk (" + row.name + "): the proxy must never route CONTENT_DIR",
      );
    }
    if (/content/i.test(row.raw)) {
      add("caddy/content-dir", "line " + row.line + " names a content path: " + row.raw);
    }
  }

  // caddy/api-cache: no cache, and no Cache-Control rewrite (the app sets no-store itself).
  for (const row of rows) {
    if (row.name.startsWith("cache")) {
      add("caddy/api-cache", "line " + row.line + " is a cache directive (" + row.name + "): /api must not be cached");
    }
    if (row.name.startsWith("header") && /cache-control/i.test(row.raw)) {
      add(
        "caddy/api-cache",
        "line " + row.line + " rewrites Cache-Control: the app sets no-store itself (server/src/api/mod.rs:79-82)",
      );
    }
  }

  // caddy/forwarded-addr: the proxy sets the forwarded address from the real client and never
  // accepts the client's own (cut 11.4 I4; RULING 238 (e) D6).
  const replacements = rows.filter((row) => /^header_up\s+X-Forwarded-For\s+\{remote_host\}$/i.test(row.raw));
  if (replacements.length === 0) {
    add(
      "caddy/forwarded-addr",
      "the proxy never replaces X-Forwarded-For: it needs 'header_up X-Forwarded-For {remote_host}'",
    );
  }
  for (const row of rows) {
    if (row.name === "trusted_proxies") {
      add(
        "caddy/forwarded-addr",
        "line " + row.line + " sets trusted_proxies: the proxy must never accept a forwarded address from the client",
      );
    }
    if (/^header_up\s+\+X-Forwarded-/i.test(row.raw)) {
      add("caddy/forwarded-addr", "line " + row.line + " appends to a forwarded-address header: it must replace it");
    }
    if (
      /^header_up\s+X-Forwarded-(For|Proto|Host)\b/i.test(row.raw) &&
      !/\{remote_host\}|\{scheme\}|\{host\}/i.test(row.raw)
    ) {
      add(
        "caddy/forwarded-addr",
        "line " + row.line + " sets a forwarded-address header from something other than the real request: " + row.raw,
      );
    }
  }

  // caddy/passthrough: /api and /telegram/webhook pass through untouched, and no response header
  // is removed, so x-build-id reaches the client.
  const rewriteDirectives = ["rewrite", "uri", "redir", "intercept"];
  for (const row of rows) {
    if (rewriteDirectives.includes(row.name)) {
      add("caddy/passthrough", "line " + row.line + " rewrites the request (" + row.name + "): the routes pass through untouched");
    }
    if (/^header(_down)?\s+-\S/i.test(row.raw)) {
      add("caddy/passthrough", "line " + row.line + " removes a header: x-build-id must reach the client");
    }
    if (/^header(_down)?\s+.*x-build-id/i.test(row.raw)) {
      add("caddy/passthrough", "line " + row.line + " touches x-build-id: the proxy must pass it through");
    }
  }

  // caddy/second-instance and caddy/loopback-upstream.
  const proxies = rows.filter((row) => row.name === "reverse_proxy");
  const listen = appListenAddr();
  if (proxies.length !== 1) {
    add("caddy/second-instance", "the file has " + proxies.length + " reverse_proxy directives: one instance, one upstream");
  }
  for (const row of proxies) {
    const upstreams = row.tokens.slice(1).filter((token) => token !== "{");
    if (upstreams.length !== 1) {
      add("caddy/second-instance", "line " + row.line + " names " + upstreams.length + " upstreams: one instance");
    }
    for (const upstream of upstreams) {
      if (listen.error) {
        add("caddy/loopback-upstream", listen.error);
        continue;
      }
      const loopback = /^(127\.0\.0\.1|\[::1\]):(\d+)$/.exec(upstream);
      if (!loopback) {
        add(
          "caddy/loopback-upstream",
          "the upstream " + upstream + " is not a loopback address with a port; the app listens on " +
            listen.host + ":" + listen.port + " (server/src/config.rs:170-177)",
        );
      } else if (loopback[2] !== listen.port) {
        add(
          "caddy/loopback-upstream",
          "the upstream " + upstream + " names port " + loopback[2] +
            ", not the port of the app's LISTEN_ADDR default " + listen.port + " (server/src/config.rs:170-177)",
        );
      }
    }
  }
  for (const row of rows) {
    if (row.name.startsWith("lb_") || row.name === "dynamic") {
      add("caddy/second-instance", "line " + row.line + " load balances (" + row.name + "): one instance");
    }
  }
  const sites = siteAddresses(caddy.text);
  if (sites.length !== 1) {
    add("caddy/second-instance", "the file declares " + sites.length + " sites: one instance, one host");
  }
}

function checkUnit(fixtureDir, add) {
  const unit = readText("unit", fixtureDir);
  if (unit.text === null) {
    add("unit/basics", "the service unit is missing: " + rel(unit.file));
    return;
  }
  const lines = dropCommentLines(unit.text);

  // unit/basics.
  const execStarts = iniValues(lines, "ExecStart");
  if (execStarts.length === 0) add("unit/basics", "the unit has no ExecStart");
  for (const exec of execStarts) {
    if (!/server\s+serve\b/.test(exec)) add("unit/basics", "ExecStart does not run the server: " + exec);
  }
  if (iniValues(lines, "Type").join() !== "simple") add("unit/basics", "the unit is not Type=simple");
  if (iniValues(lines, "EnvironmentFile").length === 0) {
    add("unit/basics", "the unit reads no EnvironmentFile: the secrets stay in the environment file");
  }
  if (iniValues(lines, "Restart").join() !== "on-failure") add("unit/basics", "Restart is not on-failure");

  // unit/kill-signal: SIGINT only, because the server shuts down gracefully on Ctrl+C alone.
  const killSignals = iniValues(lines, "KillSignal");
  if (!killSignals.includes("SIGINT")) {
    add(
      "unit/kill-signal",
      "the unit does not set KillSignal=SIGINT: the server shuts down gracefully on SIGINT only (server/src/main.rs:236-243)",
    );
  }
  for (const signal of killSignals) {
    if (signal !== "SIGINT") add("unit/kill-signal", "the unit sets KillSignal=" + signal + ": only SIGINT stops the server gracefully");
  }
  for (const line of lines) {
    if (/SIGTERM/i.test(line)) add("unit/kill-signal", "the unit names SIGTERM: " + line);
  }

  // unit/stop-timeout: the budget comes from the tree's own constants.
  const budget = shutdownBudget();
  if (budget.error) {
    add("unit/stop-timeout", budget.error);
  } else {
    const timeouts = iniValues(lines, "TimeoutStopSec");
    if (timeouts.length === 0) {
      add("unit/stop-timeout", "the unit sets no TimeoutStopSec: the budget the tree gives is " + budget.total + "s");
    } else {
      const secs = parseDurationSecs(timeouts[0]);
      if (secs === null) {
        add("unit/stop-timeout", "TimeoutStopSec=" + timeouts[0] + " is not a duration this check reads");
      } else if (secs < budget.total) {
        add(
          "unit/stop-timeout",
          "TimeoutStopSec=" + secs + "s is shorter than the " + budget.total + "s the tree's constants give (drain " +
            budget.drain + "s + " + BACKGROUND_TASKS + " background tasks x " + budget.call + "s)",
        );
      }
    }
  }
  const main = readText("main", null);
  if (main.text === null) {
    add("unit/stop-timeout", "server/src/main.rs is missing: the budget's task count cannot be read");
  } else {
    const spawns = (main.text.match(/tokio::spawn\(/g) || []).length;
    if (spawns < 1) {
      add("unit/stop-timeout", "server/src/main.rs spawns no background task: the budget's source is gone");
    }
    if (spawns > BACKGROUND_TASKS) {
      add(
        "unit/stop-timeout",
        "server/src/main.rs spawns " + spawns + " background tasks and the unit is sized for " + BACKGROUND_TASKS +
          ": resize TimeoutStopSec and BACKGROUND_TASKS together",
      );
    }
  }

  // unit/second-instance: no template, no second unit, one process.
  if (execStarts.length !== 1) {
    add("unit/second-instance", "the unit has " + execStarts.length + " ExecStart lines: one instance");
  }
  for (const line of lines) {
    if (/%[iI]\b/.test(line)) add("unit/second-instance", "the unit is an instance template: " + line);
    if (/\bnovel@\w*/.test(line) || /\bnovel-\d+/.test(line)) {
      add("unit/second-instance", "the unit names a second instance: " + line);
    }
    if (/^(ExecStart|Environment|EnvironmentFile)=.*INSTANCE/i.test(line)) {
      add("unit/second-instance", "the unit names an INSTANCE: " + line);
    }
    if (/^ExecStart=.*[;&]/.test(line)) add("unit/second-instance", "ExecStart starts more than one process: " + line);
  }
}

function checkBackupSchedule(fixtureDir, add) {
  const timer = readText("backupTimer", fixtureDir);
  const service = readText("backupService", fixtureDir);
  if (timer.text === null) {
    add("unit/backup-schedule", "the backup timer is missing: " + rel(timer.file));
  } else {
    const lines = dropCommentLines(timer.text);
    if (iniValues(lines, "OnCalendar").length === 0) add("unit/backup-schedule", "the timer sets no OnCalendar");
    if (iniValues(lines, "Persistent").join() !== "true") {
      add("unit/backup-schedule", "the timer is not Persistent=true: a missed night is never caught up");
    }
    if (iniValues(lines, "Unit").join() !== "novel-backup.service") {
      add("unit/backup-schedule", "the timer does not run novel-backup.service");
    }
  }
  if (service.text === null) {
    add("unit/backup-schedule", "the backup service is missing: " + rel(service.file));
  } else {
    const lines = dropCommentLines(service.text);
    if (iniValues(lines, "Type").join() !== "oneshot") add("unit/backup-schedule", "the backup service is not Type=oneshot");
    if (!iniValues(lines, "ExecStart").some((exec) => /payments-backup\.sh$/.test(exec))) {
      add("unit/backup-schedule", "the backup service does not run payments-backup.sh");
    }
  }
}

function checkBackup(fixtureDir, add) {
  const script = readText("backup", fixtureDir);
  if (script.text === null) {
    add("backup/destination", "the backup script is missing: " + rel(script.file));
    return;
  }
  const code = dropCommentLines(script.text).join("\n");
  const codeLines = code.split("\n");

  // backup/destination: outside the release directories and outside the repository, and the
  // script itself refuses a destination inside either (S-R4b).
  const defaultMatch = code.match(/NOVEL_BACKUP_DIR:-([^}"\s]+)/);
  if (!defaultMatch) {
    add("backup/destination", "the script has no NOVEL_BACKUP_DIR default");
  } else {
    const destination = defaultMatch[1];
    if (!destination.startsWith("/")) {
      add("backup/destination", "the default destination " + destination + " is not absolute");
    }
    if (isInside(destination, "/srv/novel")) {
      add("backup/destination", "the default destination " + destination + " is inside the release directories");
    }
    const repoRootPosix = ROOT.split(path.sep).join("/");
    if (repoRootPosix.startsWith("/") && isInside(destination, repoRootPosix)) {
      add("backup/destination", "the default destination " + destination + " is inside the repository");
    }
  }
  const guardsRelease = codeLines.some((line) => line.includes("backup_dir") && line.includes("release_root"));
  const guardsRepo = codeLines.some((line) => line.includes("backup_dir") && line.includes("repo_root"));
  if (!guardsRelease || !guardsRepo) {
    add(
      "backup/destination",
      "the script does not refuse a destination inside the release directories and the repository",
    );
  }
  if (!/refusing[^\n]*\n(?:[^\n]*\n){0,3}?\s*exit\s+[1-9]/.test(code)) {
    add("backup/destination", "the script has no refusal that exits non-zero");
  }

  // backup/encrypted: the artifact that is kept is the encrypted one, and no plaintext stays.
  const dumpLine = codeLines.find((line) => /\bpg_dump\b/.test(line)) || "";
  // The encryption COMMAND, not a path or a variable that happens to contain "age".
  const encryptLine = codeLines.find((line) => /(^|[\s"'/=(])(age|gpg)(\s|$)/.test(line)) || "";
  if (encryptLine === "") {
    add("backup/encrypted", "the script does not encrypt the dump: the artifact holds player ids");
  } else if (!/\$final|backup_dir/.test(encryptLine)) {
    add("backup/encrypted", "the encryption does not write into the destination: " + encryptLine);
  }
  if (/\$final|\$pending|backup_dir/.test(dumpLine)) {
    add("backup/encrypted", "pg_dump writes straight into the destination: the kept artifact must be the encrypted one");
  }
  if (!/\bshred\b|\brm\s+-f\b/.test(code)) {
    add("backup/encrypted", "the plaintext dump is never removed");
  }

  // backup/restore-check: custom format, the read-back list, a restore into a scratch database,
  // and retention.
  if (!/pg_dump[^\n]*--format=custom/.test(code)) {
    add("backup/restore-check", "the dump is not pg_dump --format=custom");
  }
  if (!/pg_restore[^\n]*--list/.test(code)) {
    add("backup/restore-check", "the script never reads the dump back with pg_restore --list");
  }
  if (!/CREATE DATABASE/.test(code)) {
    add("backup/restore-check", "the script creates no scratch database: the real check is a restore into one");
  }
  if (!/pg_restore[^\n]*--dbname=/.test(code)) {
    add("backup/restore-check", "the script never restores into a database");
  }
  if (!/DROP DATABASE/.test(code)) {
    add("backup/restore-check", "the scratch database is never dropped");
  }
  if (!/find[^\n]*-delete/.test(code)) {
    add("backup/restore-check", "the script prunes no old dump: retention is missing");
  }

  // backup/kept-after-check: the artifact reaches its final name only after the restore into
  // the scratch database succeeded, and an unverified one is removed, so a failed night leaves
  // no dump in the destination for the retention window.
  // Every age/gpg command line, not only the first one: an earlier preflight must never hide
  // an encryption that writes the kept artifact straight to its final name.
  const keepsFinal = codeLines.some(
    (line) => /(^|[\s"'/=(])(age|gpg)(\s|$)/.test(line) && /\$final\b/.test(line),
  );
  if (keepsFinal) {
    add(
      "backup/kept-after-check",
      "the encryption writes the kept artifact straight to its final name ($final): it must reach that name only after the restore check",
    );
  }
  // The rename must move the PENDING artifact: naming $final is not enough.
  const renameIndex = codeLines.findIndex((line) => /^mv\s[^\n]*\$pending\b[^\n]*\$final\b/.test(line));
  const restoreIndex = codeLines.findIndex((line) => /pg_restore[^\n]*--dbname=/.test(line));
  if (renameIndex < 0) {
    add("backup/kept-after-check", "nothing renames a verified artifact into its final name ($final)");
  } else if (restoreIndex >= 0 && renameIndex < restoreIndex) {
    add(
      "backup/kept-after-check",
      "the artifact reaches its final name before the restore into the scratch database runs",
    );
  }
  if (!codeLines.some((line) => /^(shred|rm)\b/.test(line) && /\$pending\b/.test(line))) {
    add(
      "backup/kept-after-check",
      "nothing removes the unverified artifact ($pending): a failed run leaves it in the destination",
    );
  }
}

function checkRunbook(fixtureDir, add) {
  const runbook = readText("runbook", fixtureDir);
  if (runbook.text === null) {
    add("runbook/single-instance", "the runbook is missing: " + rel(runbook.file));
    return;
  }
  const lines = runbook.text.split("\n");

  // runbook/single-instance: the decision and the two reasons it rests on.
  const single = findLine(lines, /single instance/i);
  if (single < 0) {
    add("runbook/single-instance", "the runbook does not record the single-instance decision");
  } else {
    const around = windowAround(lines, single, 2, 6);
    if (!/in memory/i.test(around)) {
      add("runbook/single-instance", "the single-instance decision does not name the in-memory share window");
    }
    if (!/sweep/i.test(around)) {
      add("runbook/single-instance", "the single-instance decision does not name the one sweep per process");
    }
  }

  // runbook/both-tasks: the stop timeout covers both background tasks (M4).
  const timeout = findLine(lines, /TimeoutStopSec/);
  if (timeout < 0) {
    add("runbook/both-tasks", "the runbook does not name TimeoutStopSec");
  } else {
    const around = windowAround(lines, timeout, 2, 6);
    if (!/sweep/i.test(around) || !/reconcil/i.test(around)) {
      add(
        "runbook/both-tasks",
        "the runbook's TimeoutStopSec line does not name both background tasks (the sweep and the reconciliation)",
      );
    }
  }

  // runbook/trusted-proxy: the value R6 consumes (cut 11.4 I4).
  const trusted = findLine(lines, /TRUSTED_PROXY_ADDRS/);
  if (trusted < 0) {
    add("runbook/trusted-proxy", "the runbook does not name TRUSTED_PROXY_ADDRS");
  } else {
    const around = windowAround(lines, trusted, 2, 6);
    if (!/127\.0\.0\.1/.test(around)) {
      add("runbook/trusted-proxy", "the runbook does not give the proxy's source address range as a value of TRUSTED_PROXY_ADDRS");
    }
    if (!/socket peer/i.test(around)) {
      add("runbook/trusted-proxy", "the runbook does not say the forwarded address is read only for a trusted socket peer");
    }
  }
}

function checkCatalog(add) {
  const catalog = readText("catalog", null);
  if (catalog.text === null) {
    add("catalog/placeholder", "server/catalog.json is missing");
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(catalog.text);
  } catch (error) {
    add("catalog/placeholder", "server/catalog.json is not valid JSON: " + error.message);
    return;
  }
  const sentinel = parsed["//"];
  if (typeof sentinel === "string" && /PLACEHOLDER/.test(sentinel)) {
    add(
      "catalog/placeholder",
      "server/catalog.json still carries its PLACEHOLDER sentinel (the \"//\" line): the prices are the owner's (OPEN-QUESTIONS Q89)",
    );
  }
}

function runGate(fixtureDir) {
  const findings = [];
  const add = (caseId, message) => findings.push({ caseId, message });
  checkCaddy(fixtureDir, add);
  checkUnit(fixtureDir, add);
  checkBackupSchedule(fixtureDir, add);
  checkBackup(fixtureDir, add);
  checkRunbook(fixtureDir, add);
  checkCatalog(add);
  for (const key of ["checker", "unit", "caddy", "runbook"]) {
    const { file, text } = readText(key, null);
    checkCitationAnchors(ROOT, rel(file), text, add);
  }
  const excerpt = readText("citationExcerpt", fixtureDir);
  if (excerpt.text !== null) {
    checkCitationAnchors(ROOT, rel(REAL.runbook), excerpt.text, add, rel(excerpt.file));
  }
  return findings;
}

function printFindings(findings) {
  for (const finding of findings) {
    console.log("FAIL " + finding.caseId + ": " + finding.message);
  }
  const cases = new Set(findings.map((finding) => finding.caseId));
  console.log(
    findings.length + " finding(s) in " + cases.size + " case(s)" + (findings.length === 0 ? ": every case is green" : ""),
  );
}

const argv = process.argv.slice(2);
const fixtureFlag = argv.indexOf("--fixture");

if (argv.includes("--help")) {
  console.log("usage: node ops/check-ops.mjs [--fixture <name> | --all-fixtures]");
  process.exitCode = 0;
} else if (argv.includes("--all-fixtures")) {
  if (!existsSync(FIXTURE_ROOT)) {
    console.log("FAIL the fixtures directory is missing: " + rel(FIXTURE_ROOT));
    process.exitCode = 1;
  } else {
    const realCases = new Set(runGate(null).map((finding) => finding.caseId));
    let failures = 0;
    for (const [name, caseId] of Object.entries(RED_FIRST)) {
      const dir = path.join(FIXTURE_ROOT, name);
      if (!existsSync(dir)) {
        console.log("MISSING " + name + ": the fixture directory is gone");
        failures += 1;
        continue;
      }
      if (realCases.has(caseId)) {
        console.log("NOT-PROVEN " + name + ": " + caseId + " is already red on the real artifacts");
        failures += 1;
        continue;
      }
      const findings = runGate(dir);
      const count = findings.filter((finding) => finding.caseId === caseId).length;
      if (count === 0) {
        console.log("NOT-RED " + name + ": " + caseId + " did not go red");
        failures += 1;
        continue;
      }
      console.log("RED " + name + " -> " + caseId + " (" + count + " finding(s))");
    }
    for (const entry of readdirSync(FIXTURE_ROOT)) {
      if (!Object.prototype.hasOwnProperty.call(RED_FIRST, entry)) {
        console.log("UNMAPPED " + entry + ": the fixture is not in RED_FIRST");
        failures += 1;
      }
    }
    console.log(
      failures === 0
        ? "every fixture makes its own case red and that case is green on the real artifacts"
        : failures + " red-first failure(s)",
    );
    process.exitCode = failures === 0 ? 0 : 1;
  }
} else {
  let fixtureDir = null;
  if (fixtureFlag >= 0) {
    const name = argv[fixtureFlag + 1];
    if (!name) {
      console.log("FAIL --fixture needs a fixture name");
      process.exitCode = 2;
    } else {
      fixtureDir = path.join(FIXTURE_ROOT, name);
      if (!existsSync(fixtureDir)) {
        console.log("FAIL there is no such fixture: " + name);
        process.exitCode = 2;
      }
    }
  }
  if (process.exitCode === undefined) {
    const budget = shutdownBudget();
    console.log("ops:check" + (fixtureDir ? " against " + path.basename(fixtureDir) : ""));
    if (!budget.error) {
      console.log(
        "stop budget " + budget.total + "s (drain " + budget.drain + "s + " + BACKGROUND_TASKS + " background tasks x " +
          budget.call + "s)",
      );
    }
    const findings = runGate(fixtureDir);
    printFindings(findings);
    process.exitCode = findings.length === 0 ? 0 : 1;
  }
}
