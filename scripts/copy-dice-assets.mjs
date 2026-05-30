import * as fs from "fs";
import * as path from "path";

const projectRoot = process.cwd();
const sourceRoot = path.join(
  projectRoot,
  "node_modules",
  "@3d-dice",
  "dice-box",
  "dist",
  "assets"
);

const targetRoot = path.join(projectRoot, "assets");

const foldersToCopy = ["ammo", "themes"];

if (!fs.existsSync(sourceRoot)) {
  console.error(
    "[copy-dice-assets] Quelle nicht gefunden:",
    sourceRoot
  );
  process.exit(1);
}

fs.mkdirSync(targetRoot, { recursive: true });

for (const folder of foldersToCopy) {
  const source = path.join(sourceRoot, folder);
  const target = path.join(targetRoot, folder);

  if (!fs.existsSync(source)) {
    console.error(
      `[copy-dice-assets] Erwarteter Ordner fehlt: ${source}`
    );
    process.exit(1);
  }

  fs.rmSync(target, { recursive: true, force: true });
  copyRecursive(source, target);

  console.log(`[copy-dice-assets] Kopiert: ${folder}`);
}

console.log(`[copy-dice-assets] Fertig. Assets liegen jetzt in ${targetRoot}`);

function copyRecursive(source, target) {
  const stat = fs.statSync(source);

  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });

    for (const entry of fs.readdirSync(source)) {
      copyRecursive(
        path.join(source, entry),
        path.join(target, entry)
      );
    }

    return;
  }

  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
}