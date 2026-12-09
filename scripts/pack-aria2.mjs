#!/usr/bin/env node
// Build on Linux/macOS; Linux also cross-compiles Windows with MinGW-w64.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "1.37.0";
const SOURCE = `aria2-${VERSION}.tar.xz`;
const ROOT_URL = `https://github.com/aria2/aria2/releases/download/release-${VERSION}/`;
const SOURCE_SHA = "60a420ad7085eb616cb6e2bdf0a7206d68ff3d37fb5a956dc44242eb2f79b66b";
const NO_TLS_PATCH = fileURLToPath(new URL("./aria2-no-tls.patch", import.meta.url));
const native = {
  "darwin-arm64": "darwin-aarch64",
  "linux-x64": "linux-x86_64",
}[`${process.platform}-${process.arch}`];
const [directory, target = native] = process.argv.slice(2);
const windows = target === "windows-x86_64";

if (!directory || process.argv.length > 4 || !native || (target !== native && !(windows && native === "linux-x86_64"))) {
  throw new Error("Usage on macOS arm64 or Linux x64: node scripts/pack-aria2.mjs <output directory> [target]");
}
const output = resolve(directory);
const work = mkdtempSync(join(tmpdir(), "shardbrowser-pack-aria2-"));
const packageRoot = join(work, "package");
const run = (program, args, cwd = work, env = process.env) =>
  execFileSync(program, args, { cwd, env, stdio: "inherit" });
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

async function fetchPinned(name, expected) {
  const response = await fetch(new URL(name, ROOT_URL), { signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.url.startsWith("https:")) throw new Error(`Could not fetch ${name}: ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== expected) throw new Error(`Checksum mismatch: ${name}`);
  const path = join(work, name);
  writeFileSync(path, bytes);
  return path;
}

try {
  mkdirSync(packageRoot);
  const source = await fetchPinned(SOURCE, SOURCE_SHA);
  run("tar", ["-xf", source]);
  const tree = join(work, `aria2-${VERSION}`);
  const exe = windows ? "aria2c.exe" : "aria2c";
  // TLS and optional protocols are owned by the launcher, not the loopback helper.
  const env = {
    ...process.env,
    CXXFLAGS: "-O2 -g0",
    ...(process.platform === "linux" ? { ARIA2_STATIC: "yes" } : {
      MACOSX_DEPLOYMENT_TARGET: process.env.MACOSX_DEPLOYMENT_TARGET ?? "11.0",
    }),
  };
  const patch = join(packageRoot, basename(NO_TLS_PATCH));
  writeFileSync(patch, readFileSync(NO_TLS_PATCH, "utf8").replaceAll("\r\n", "\n"));
  run("git", ["apply", "--unidiff-zero", patch], tree);
  run("./configure", [
    ...(windows ? ["--host=x86_64-w64-mingw32", "--without-wintls"] : []),
    "--disable-bittorrent", "--disable-metalink", "--disable-nls", "--disable-websocket",
    "--without-openssl", "--without-gnutls", "--without-libcares",
    "--without-libssh2", "--without-sqlite3", "--without-libxml2", "--without-libexpat", "--without-libz",
  ], tree, env);
  run("make", ["-j4"], tree, env);
  copyFileSync(join(tree, "src", exe), join(packageRoot, exe));
  copyFileSync(join(tree, "COPYING"), join(packageRoot, "COPYING"));
  copyFileSync(source, join(packageRoot, SOURCE));
  if (!windows) run(join(packageRoot, exe), ["--version"]);
  mkdirSync(output, { recursive: true });
  const archive = join(work, `aria2c-${VERSION}-${target}.zip`);
  run("zip", ["-q", "-j", archive, exe, "COPYING", SOURCE, basename(NO_TLS_PATCH)], packageRoot);
  copyFileSync(archive, join(output, basename(archive)));
  writeFileSync(join(output, `aria2c-${target}.json`), JSON.stringify({
    platform: target,
    file: basename(archive),
    bytes: readFileSync(archive).length,
    sha256: sha(archive),
    executable_sha256: sha(join(packageRoot, exe)),
  }, null, 2) + "\n");
} finally {
  rmSync(work, { recursive: true, force: true });
}
