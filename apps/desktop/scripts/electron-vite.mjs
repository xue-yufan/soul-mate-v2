import { spawn, spawnSync } from "node:child_process";
import fs, { readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const cli = path.resolve(
  desktopDir,
  "node_modules/electron-vite/bin/electron-vite.js",
);

const env = { ...process.env };
// IDEs such as VS Code may export this for their own Electron process. If it
// leaks into electron-vite, our Electron executable runs as Node and exits
// before creating a window.
delete env.ELECTRON_RUN_AS_NODE;
delete env.CHROME_CRASHPAD_PIPE_NAME;
// pnpm exposes electron through a junction. icacls does not reliably traverse
// the reparse point, so resolve the real store directory before fixing labels.
const electronSourceRoot = realpathSync(
  path.resolve(desktopDir, "node_modules/electron"),
);
const electronPackage = JSON.parse(
  readFileSync(path.join(electronSourceRoot, "package.json"), "utf8"),
);
const electronRoot =
  process.platform === "win32" &&
  hasLowIntegrity(path.join(electronSourceRoot, "dist", "electron.exe"))
    ? stagedElectronRoot(electronSourceRoot, electronPackage.version)
    : electronSourceRoot;

if (process.platform === "win32") {
  // A copied/staged workspace can inherit a Low Integrity label. Electron's
  // GUI process crashes before main.ts if its runtime stays at that level.
  spawnSync("icacls", [electronRoot, "/inheritance:e", "/T"], {
    stdio: "ignore",
    windowsHide: true,
  });
  spawnSync(
    "icacls",
    [electronRoot, "/setintegritylevel", "(OI)(CI)M", "/T"],
    {
      stdio: "ignore",
      windowsHide: true,
    },
  );
}

env.ELECTRON_EXEC_PATH = path.resolve(
  electronRoot,
  "dist",
  readFileSync(path.join(electronRoot, "path.txt"), "utf8").trim(),
);
env.ELECTRON_MAJOR_VER = String(electronPackage.version).split(".")[0];

const child = spawn(
  process.execPath,
  [cli, ...(process.argv.length > 2 ? process.argv.slice(2) : ["dev"])],
  {
    cwd: desktopDir,
    env,
    stdio: "inherit",
  },
);

child.on("error", (error) => {
  console.error("[Electron 开发启动器] 启动失败：", error);
  process.exit(1);
});

child.on("exit", (code) => {
  process.exit(code ?? 1);
});

function hasLowIntegrity(file) {
  const result = spawnSync("icacls", [file], {
    encoding: "utf-8",
    windowsHide: true,
  });
  return /Low Mandatory Level/i.test(result.stdout ?? "");
}

function stagedElectronRoot(source, version) {
  const target = path.join(
    os.tmpdir(),
    `soul-mate-electron-${version}-${process.arch}`,
  );
  const executable = path.join(target, "dist", "electron.exe");
  const marker = path.join(target, ".staged");
  if (
    fs.existsSync(executable) &&
    fs.existsSync(marker) &&
    fs.readFileSync(marker, "utf8") === version
  ) {
    return target;
  }

  fs.rmSync(target, { recursive: true, force: true });
  copyNormalTree(source, target);
  fs.writeFileSync(marker, version, "utf8");
  console.log(`Electron 依赖位于低完整性目录，已暂存到：${target}`);
  return target;
}

function copyNormalTree(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      copyNormalTree(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

