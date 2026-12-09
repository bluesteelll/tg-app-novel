// Deployment citations are checked against the source an operator would actually open.
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const main = "server/src/main.rs";
const lib = "server/src/lib.rs";
const config = "server/src/config.rs";
const api = "server/src/api/mod.rs";
const db = "server/src/db/mod.rs";
const privacy = "docs/runbooks/privacy-ops.md";
const runbook = "docs/runbooks/deploy.md";
const privacyBom = /`JSON\.parse` rejects U\+FEFF \($/;

const sweepSpawn = "let sweep = tokio::spawn(payments::run_auto_refund_sweep";
const sweepStop = ["sweep.abort();", "match sweep.await"];
const sweepEnd = '"auto-refund sweep ended: {e}"),\n}';
const spawn = { target: main, first: sweepSpawn };
const signal = {
  target: main, first: "async fn shutdown_signal()", tokens: ["tokio::signal::ctrl_c().await"],
  end: 'info!("shutting down");\n}',
};
const sweep = { target: main, first: sweepStop[0], tokens: sweepStop, end: sweepEnd };
const both = {
  target: main, first: sweepSpawn,
  tokens: [
    "let reconciliation = tokio::spawn(reconcile::run_reconciliation", ...sweepStop, sweepEnd,
    "reconciliation.abort();", "match reconciliation.await",
  ],
  end: '"stars reconciliation ended: {e}"),\n}',
};
const serve = { target: main, tokens: ["`server serve`", "STATIC_DIR"] };
const sharedWindow = { target: lib, first: "/// The per-user window", tokens: ["in memory", "shared by its clones", "share_limit: Arc<RateWindow>"] };
const listener = {
  target: config, first: "let listen_addr = scan.optional(", tokens: ['"LISTEN_ADDR"', "([127, 0, 0, 1], 8787)"], end: ");",
};
const noStore = {
  target: api, first: ".layer(SetResponseHeaderLayer::if_not_present(", tokens: ["CACHE_CONTROL", 'from_static("no-store")'], end: "));",
};

// Each expression ends immediately before its citation in the citing prose. @ is an earlier
// citation in that same list. Only the three logs use their position within one named list.
const compiled = /the policy template and the migrations\s*\(\s*(?:@\s*,\s*)*$/;
const sites = {
  "ops/check-ops.mjs": [
    [/exists today \($/, spawn],
    [/the app sets no-store itself \($/, noStore],
    [/listen\.host \+ ":" \+ listen\.port \+ " \($/, listener],
    [/LISTEN_ADDR default " \+ listen\.port \+ " \($/, listener],
    [/shuts down gracefully on SIGINT only \($/, signal],
  ],
  "ops/systemd/novel.service": [
    [/holds the per-user share window in memory \($/, sharedWindow],
    [/spawns one auto-refund sweep per process \($/, spawn],
    [/Ctrl\+C only, which is SIGINT on Linux \($/, signal],
    [/the sweep's abort-and-await \($/, sweep],
    [/BOTH background tasks - the auto-refund sweep that exists today \($/, both],
  ],
  "ops/caddy/Caddyfile": [
    [/app stays on loopback \(LISTEN_ADDR,\s*$/, listener],
    [/the app sets `no-store` itself,\s*$/, noStore],
    [/The one process: .*?the built client \($/, serve],
  ],
  [runbook]: [
    [/with `STATIC_DIR`, the built client \($/, serve, 2],
    [/`sslmode=verify-full` \($/, { target: db, first: "/// Checks a `DATABASE_URL`", tokens: ["sslmode=verify-full"], end: "\n}" }],
    [/missing one is a startup error \($/, {
      target: lib, first: "/// Loads the content", tokens: ["Creates no database", "StartupError::Db"], end: "Result<AppState, StartupError> {",
    }],
    [/spelling `ssl-mode` \($/, { target: db, tokens: ['names_any(["sslmode", "ssl-mode"])'] }],
    [/the `\.env\.example` placeholders \($/, {
      target: config, first: "// The placeholder secrets", tokens: ['scan.fail("BOT_TOKEN"', 'scan.fail("WEBHOOK_SECRET"', 'scan.fail("TOKEN_KEY"'],
      end: 'scan.fail("TOKEN_KEY", PLACEHOLDER);\n}\n}',
    }],
    [compiled, { target: "server/src/telegram/texts.rs", tokens: ["bot.ru.json", "include_str!", "bot.en.json"] }],
    [compiled, { target: "server/src/api/legal.rs", tokens: ["include_str!", "privacy-policy.html"] }],
    [compiled, { target: db, tokens: ["migrations", "embedded at compile time"] }],
    [/Ctrl\+C only, which is SIGINT on Linux \($/, signal],
    [/the configuration; the bot texts \($/, {
      target: main, first: "// First: every later step refuses under prod", tokens: ["!bot_texts_ok(cfg.telegram_env)", "return ExitCode::FAILURE;"], end: "\n}",
    }],
    [/the `STATIC_DIR` check \($/, {
      target: main, first: "// Principle 0", tokens: ["let static_dir", "static_files::check", "static dir refused", "return ExitCode::FAILURE;"], end: "},\n};",
    }],
    [/last the database pool and the migrations \($/, {
      target: lib, first: "/// Loads the content",
      tokens: ["ContentStore::load", "Catalog::build", "Policy::load", "FrankensteinGateway::from_config", "Repo::open", "repo.migrate()", "repo.close()"],
      end: "return Err(e.into());\n}",
    }],
    [/per-user share window in memory \($/, sharedWindow],
    [/refund sweep per process \($/, spawn],
    [/\(`LISTEN_ADDR`,\s*$/, listener],
    [/down gracefully on Ctrl\+C only \($/, signal],
    [/the sweep's abort-and-await \($/, sweep],
    [/`listening` with the address \($/, { target: main, tokens: ['info!("bot texts checked")'] }],
    [/`listening` with the address \(@,\s*$/, { target: main, tokens: ["db::database_target", '"opening database"'] }],
    [/`listening` with the address \(@,\s*@,\s*$/, { target: main, tokens: ["listener.local_addr()", '"listening"'] }],
    [/carries it as `build_id` \($/, { target: main, tokens: ["build_id = %dir.build_id()", '"static dir checked"'] }],
    [/then carries `x-build-id: <id>` \($/, {
      target: api, first: "/// The `/api` router", tokens: ["4xx, 405 and 413 included", "no route matched", "match build_id", "SetResponseHeaderLayer::overriding", "BUILD_ID_HEADER"],
      end: "None => api,\n}",
    }],
    [/`INITDATA_MAX_AGE_SECS`, 86400 s by default,\s*$/, { target: config, tokens: ['optional("INITDATA_MAX_AGE_SECS", 86400'] }],
    [/it sends only command replies \($/, {
      target: "server/src/telegram/commands.rs", first: "/// `sendMessage` of `reply`", tokens: ["async fn send("], end: "\n}",
    }],
    [/it keeps the first login,\s*$/, { target: "server/src/db/users.rs", tokens: ["`created_at` keeps the first login"] }],
    [privacyBom, { target: privacy, tokens: ["BOM"] }],
  ],
};

const named = /(\[)?([\w./-]+\.(?:rs|ts|json|sql|sh|mjs|md)):(\d+)(?:-(\d+))?(?:\]\(([^)\r\n]*)\))?/g;
// A bare continuation is introduced by list punctuation or starts a line. "on :80" is prose.
const bare = /(?:^|[(,;])[ \t]*:(\d+)(?:-(\d+))?/g;
// Four runbook sentences name a source once, then refer back to it after intervening prose.
const continuation = [
  /@\s*[,;]\s*$/,
  /the `STATIC_DIR` check \(\s*$/,
  /build-id\.txt is not 16 lowercase hex digits` \(\s*$/,
  /the admins also get the alert of a given-up automatic refund \(\s*$/,
  /the blocker's own request lifts it \(`ask`,\s*$/,
];
const storyCodeSpan = /(?:resolves the same placeholder against the repository root|reads the scratch file as UTF-8) \(`$/;

function discover(text) {
  const citations = [];
  let previous;
  let context = "";
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.replace(/^\s*(?:\/\/|#)\s+/, "");
    const found = [];
    for (const match of line.matchAll(named)) {
      const [, bracket, name, start, end = start, href] = match;
      const after = match.index + match[0].length;
      const closingTick = line[after] === "`" && line[after + 1] !== "`";
      found.push({ offset: match.index, length: match[0].length, name, start, end, bracket, href, closingTick });
    }
    for (const match of line.matchAll(bare)) {
      const [, start, end = start] = match;
      const colon = match[0].indexOf(":");
      found.push({ offset: match.index + colon, length: match[0].length - colon, start, end });
    }
    let from = 0;
    for (const token of found.sort((a, b) => a.offset - b.offset)) {
      const before = context + line.slice(from, token.offset);
      const prose = before.replace(/\s+/g, " ").trimStart();
      if (!token.name && !continuation.some((pattern) => pattern.test(prose))) continue;
      if (token.name) previous = token;
      if (previous) {
        citations.push({ ...token, source: previous, line: index + 1, context: prose });
      }
      context = before + "@";
      from = token.offset + token.length;
    }
    context = (context + line.slice(from) + " ").slice(-512);
  }
  return citations;
}

function hasDisplayPath(target, name) {
  return target === name || target.endsWith("/" + name);
}

function resolveTarget(origin, ref) {
  if (ref.href === undefined) return ref.name;
  const [file] = ref.href.split("#");
  if (!file || !/^[\w./-]+$/.test(file) || path.posix.isAbsolute(file)) return null;
  return path.posix.join(path.posix.dirname(origin), file);
}

// Check both lexical traversal and symlinks before reading the destination. An exported tree
// has no tracked-file list, and a broken href must never silently fall back to its display label.
function readSource(root, target) {
  if (!target || path.isAbsolute(target) || target.split("/").includes("..")) return null;
  try {
    const file = realpathSync(path.resolve(root, target));
    const relative = path.relative(root, file);
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)) return null;
    const bytes = readFileSync(file, "utf8");
    return bytes.length ? bytes.replace(/\r?\n$/, "").split(/\r?\n/) : [];
  } catch {
    return null;
  }
}

function checkLandmarks(lines, { first, tokens = [], end }) {
  const block = lines.map((line) => line.trim()).join("\n");
  if (first && !block.startsWith(first)) return "expected first source line to start with " + JSON.stringify(first);
  let from = 0;
  for (const token of tokens) {
    const at = block.indexOf(token, from);
    if (at < 0) return "expected source token " + JSON.stringify(token) + " in claim order";
    from = at + token.length;
  }
  if (end && !block.endsWith(end)) return "expected source range to end with " + JSON.stringify(end);
  return null;
}

export function checkCitationAnchors(root, origin, text, add, excerpt) {
  const report = (message) => add("citations/anchor", message);
  if (text === null) {
    report(origin + ": missing deployment artifact");
    return;
  }
  const citations = discover(text);
  const subject = excerpt || origin;
  const sources = new Map();
  for (const cite of citations) {
    const ref = cite.source;
    cite.target = resolveTarget(origin, ref);
    const location = subject + ":" + cite.line + " " + (cite.target || ref.href || ref.name) + ":" + cite.start + "-" + cite.end;
    cite.report = (reason) => report(location + ": " + reason);
    if (cite.name) {
      const inlineStory = ref.name === "client/scripts/story.ts" && ref.closingTick && storyCodeSpan.test(cite.context);
      if (origin === runbook && !inlineStory && (!ref.bracket || ref.href === undefined)) {
        cite.report("expected a Markdown source link with fragment #L" + ref.start + " for " + ref.name);
      } else if (ref.bracket && ref.href === undefined) {
        cite.report("expected a Markdown source link for " + ref.name);
      }
      if (ref.href !== undefined) {
        if (!cite.target || !hasDisplayPath(cite.target, ref.name)) cite.report("href " + ref.href + " must point to displayed path " + ref.name);
        // This one runbook link deliberately opens the whole privacy document.
        if (!(origin === runbook && privacyBom.test(cite.context) && ref.name === "privacy-ops.md" && ref.href === "privacy-ops.md")) {
          const fragment = ref.href.match(/#.*$/)?.[0];
          if (fragment !== "#L" + ref.start) cite.report("href fragment " + (fragment || "(missing)") + " must equal displayed start #L" + ref.start);
        }
      }
    }
    if (!sources.has(cite.target)) sources.set(cite.target, readSource(root, cite.target));
    const lines = sources.get(cite.target);
    if (!lines) {
      cite.report("expected a readable repository source for " + ref.name);
    } else if (Number(cite.start) < 1 || Number(cite.end) < Number(cite.start) || Number(cite.end) > lines.length) {
      cite.report("expected an ordered range within source lines 1-" + lines.length);
    } else {
      cite.lines = lines.slice(Number(cite.start) - 1, Number(cite.end));
    }
  }

  for (const [context, claim, count = 1] of sites[origin]) {
    const matches = citations.filter((cite) => context.test(cite.context) && hasDisplayPath(claim.target, cite.source.name));
    // The small excerpt exercises the real runbook's sweep sentence. Other production claims
    // are required in the full artifact, which the gate has also checked in this invocation.
    if (excerpt && matches.length === 0 && claim !== sweep) continue;
    if (matches.length !== count) {
      const where = matches.map((cite) => cite.line).join(", ");
      report(subject + (where ? ":" + where : "") + ": expected " + count + " citation(s) to " + claim.target +
        " for " + context + ", found " + matches.length);
    }
    for (const cite of matches) {
      if (cite.target !== claim.target) cite.report("expected canonical source " + claim.target + " for " + context);
      else if (cite.lines) {
        const problem = checkLandmarks(cite.lines, claim);
        if (problem) cite.report(problem + " for " + context);
      }
    }
  }
}
