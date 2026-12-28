import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "../..");
const workflow = async (name) =>
  parse(await readFile(join(root, ".github/workflows", name + ".yml"), "utf8"));
const remote = await workflow("remote-release");
const tag = await workflow("tag-compile");

// 运行工作流真实的矩阵解析代码，避免测试和发布分别维护一套筛选逻辑。
async function plan(t, inputs = {}) {
  const dir = await mkdtemp(join(tmpdir(), "zcode-plan-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, "output");
  const step = remote.jobs.resolve.steps.find((step) => step.id === "plan");
  const [, script] = step.run.match(/<<'EOF'\n([\s\S]+)\nEOF/u);
  const env = { GITHUB_OUTPUT: output };
  for (const [key, input] of Object.entries(remote.on.workflow_dispatch.inputs)) {
    if (input.type === "boolean")
      env["INPUT_" + key.toUpperCase()] = String(inputs[key] ?? input.default);
  }
  await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {
    cwd: root,
    env,
  });
  const result = await readFile(output, "utf8");
  return JSON.parse(result.match(/^desktop_matrix=(.+)$/mu)[1]);
}

test("两种发布入口均在匹配的 runner 上构建六个桌面目标", async (t) => {
  const targets = (rows) => rows.map((r) => [r.target_os, r.target_arch, r.runner]).sort();
  const expected = [
    ["linux", "arm64", "ubuntu-24.04-arm"],
    ["linux", "x64", "ubuntu-24.04"],
    ["mac", "arm64", "macos-26-intel"],
    ["mac", "x64", "macos-26-intel"],
    ["win", "arm64", "windows-2022"],
    ["win", "x64", "windows-2022"],
  ];
  assert.deepEqual(targets(tag.jobs.desktop.strategy.matrix.include), expected);
  assert.deepEqual(targets(await plan(t)), expected);
  assert.deepEqual(
    targets(await plan(t, { build_linux: false, build_windows: false })),
    expected.filter(([os]) => os === "mac"),
  );
});

test("桌面和 CLI 均冻结锁文件并串行构建依赖", () => {
  for (const { jobs } of [remote, tag]) {
    for (const job of [jobs.desktop, jobs.cli]) {
      const install = job.steps.find((step) => step.name === "Install dependencies");
      assert.equal(install.run, "pnpm install --frozen-lockfile --child-concurrency=1");
    }
  }
});

test("交叉构建的 Mac arm64 应用在上传前校验原生架构", () => {
  for (const { jobs } of [remote, tag]) {
    const { steps } = jobs.desktop;
    const verify = steps.findIndex((step) => step.name === "Verify macOS arm64 binaries");
    assert.ok(verify > steps.findIndex((step) => step.name === "Bundle desktop"));
    assert.ok(verify < steps.findIndex((step) => step.name === "Upload desktop artifacts"));
    assert.equal(steps[verify].if, "matrix.target_os == 'mac' && matrix.target_arch == 'arm64'");
    for (const binary of ["MacOS/ZCode", "Electron Framework", "darwin-arm64/pty.node"]) {
      assert.ok(
        steps[verify].run
          .split("\n")
          .some((line) => line.includes("lipo -verify_arch arm64") && line.includes(binary)),
      );
    }
  }
});

test("Windows 单独使用系统 PowerShell，并且每个平台只执行一次桌面打包", () => {
  for (const { jobs } of [remote, tag]) {
    const steps = jobs.desktop.steps.filter((step) => step.run?.includes("pnpm bundle:desktop"));
    assert.equal(steps.length, 2);
    const windows = steps.find((step) => step.if === "runner.os == 'Windows'");
    const unix = steps.find((step) => step.if === "runner.os != 'Windows'");
    assert.equal(windows.shell, "powershell");
    assert.ok(windows.run.includes('$env:PSModulePath = "$PSHOME\\Modules"'));
    assert.equal(windows.run.trim().split("\n").at(-1), unix.run);
  }
});
