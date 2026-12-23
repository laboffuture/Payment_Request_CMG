// Runs the built Worker for self-hosting straight on Miniflare - the runtime `wrangler dev`
// itself sits on - without wrangler's developer layer (its proxy worker, a second workerd
// process, esbuild and the dev registry). That layer used about 300 MB more and kept
// memory from every request, so the service reached MemoryMax and was killed several
// times a day. It also starts in about two seconds instead of over a minute.
//
// Same config file (wrangler.selfhost.jsonc), same .dev.vars, same port and the same
// storage folder (.wrangler/state) as scripts/selfhost-server.mjs, which stays as the
// fallback: SELFHOST_LAUNCHER=wrangler in run-selfhost.sh.
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { Log, LogLevel, Miniflare } from "miniflare";

const port = Number(process.env.PORT || 4101);
const state = path.resolve(process.env.PERSIST_TO || ".wrangler/state");

// The config is JSON with whole-line // comments.
const config = JSON.parse(
  readFileSync("wrangler.selfhost.jsonc", "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n"),
);
const serverDir = path.resolve(path.dirname(config.main));

// .dev.vars, read by the same (dotenv) rules wrangler uses.
let vars = {};
try {
  vars = parseEnv(readFileSync(".dev.vars", "utf8"));
} catch {
  console.warn("[selfhost] no .dev.vars - starting without its settings");
}

const mf = new Miniflare({
  log: new Log(LogLevel.WARN),
  host: "127.0.0.1",
  port,
  modules: true,
  modulesRoot: serverDir,
  scriptPath: path.resolve(config.main),
  modulesRules: config.rules.map((r) => ({ type: r.type, include: r.globs })),
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags,
  bindings: vars,
  d1Databases: Object.fromEntries(config.d1_databases.map((d) => [d.binding, d.database_id])),
  r2Buckets: Object.fromEntries(config.r2_buckets.map((b) => [b.binding, b.bucket_name])),
  // wrangler keeps D1 and R2 under <state>/v3; the same folders, so the same data.
  defaultPersistRoot: path.join(state, "v3"),
  assets: { directory: path.resolve(config.assets.directory), routerConfig: { has_user_worker: true } },
});
await mf.ready;
console.log(`[selfhost] worker ready on 127.0.0.1:${port} (miniflare)`);

const stop = async () => {
  try {
    await mf.dispose();
  } finally {
    process.exit(0);
  }
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
