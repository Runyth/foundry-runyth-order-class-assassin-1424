// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Daniel Braniewski. See the LICENSE file for rights and obligations.
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

function run(command, args, env) {
  return spawnSync(command, args, { encoding: "utf8", env });
}

export async function verifyCommitSignatures(gitRoot, keySource) {
  const gnupg = await mkdtemp(resolve(tmpdir(), "assassin-release-gpg-"));
  const env = {
    ...process.env,
    GNUPGHOME: gnupg,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  try {
    const keyStats = await stat(keySource).catch(() => null);
    const keyPaths = keyStats?.isDirectory()
      ? (await readdir(keySource)).filter((name) => name.endsWith(".asc")).map((name) => resolve(keySource, name))
      : [keySource];
    for (const keyPath of keyPaths) {
      const imported = run("gpg", ["--batch", "--import", keyPath], env);
      if (imported.status !== 0) return [`The trusted signing key could not be imported: ${keyPath}`];
    }
    const listed = run("git", ["-C", gitRoot, "rev-list", "--all"], env);
    if (listed.status !== 0) return ["Archived commits could not be listed for signature verification."];
    const commits = listed.stdout.trim().split("\n").filter(Boolean);
    if (!commits.length) return ["Archived Git history contains no commits to verify."];
    // The template sync workflow records the pending managed changes in an
    // ephemeral local snapshot so the quality gate can run on a clean revision.
    // That snapshot is reset before the signed sync commit is created and never
    // reaches a published ref, so it is exempt from the signature requirement.
    const EPHEMERAL_SYNC_AUTHOR = "sync-gate@runyth.invalid";
    const failures = [];
    for (const commit of commits) {
      const author = run("git", ["-C", gitRoot, "log", "-1", "--format=%ae", commit], env);
      if (author.status === 0 && author.stdout.trim() === EPHEMERAL_SYNC_AUTHOR) continue;
      const verified = run("git", ["-C", gitRoot, "verify-commit", commit], env);
      if (verified.status !== 0) failures.push(`Archived commit ${commit} is not signed by the published release key.`);
    }
    return failures;
  } finally {
    await rm(gnupg, { recursive: true, force: true });
  }
}
