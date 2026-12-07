const fs = require("fs");
const path = require("path");

function stageRuntimeDependencies(sourceRoot, stageRoot, names = ["@electron/asar"]) {
  const copied = new Set();
  function copyPackage(name, fromDir) {
    const manifest = require.resolve(`${name}/package.json`, { paths: [fromDir] });
    const source = path.dirname(manifest);
    if (copied.has(source)) return;
    copied.add(source);
    const target = path.join(stageRoot, "node_modules", name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true, force: true });
    const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
    for (const dependency of Object.keys(pkg.dependencies || {})) copyPackage(dependency, source);
  }
  for (const name of names) copyPackage(name, sourceRoot);
}

module.exports = { stageRuntimeDependencies };
