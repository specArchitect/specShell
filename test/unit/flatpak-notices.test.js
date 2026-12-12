const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "../..");
const appId = require("../../package.json").build.appId;
const sha = data => createHash("sha256").update(data).digest("hex");
const write = (file, data, mode) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { mode });
};

// Run the actual builder, installer and inspector. Only the packaging tools
// are stand-ins: the simulated bundle can differ from the build directory.
function fixture(t) {
  const internal = path.resolve(root, "../internal");
  fs.mkdirSync(internal, { recursive: true });
  const work = fs.mkdtempSync(path.join(internal, "notice-test-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const cwd = path.join(work, "source");
  const packaging = "packaging/flatpak";
  fs.cpSync(path.join(root, packaging), path.join(cwd, packaging), { recursive: true });
  const tools = path.join(work, "bin");
  const manifest = { baseCommit: "base", components: {} };
  const app = path.join(cwd, "dist/flatpak-build/files");
  const licenses = `share/licenses/${appId}`;
  const binary = path.join(cwd, "dist/linux-unpacked/specshell");
  const original = Buffer.from("Copyright fixture\r\n\0\xff\n", "latin1");
  write(binary, "", 0o755);
  write(path.join(cwd, "package.json"), '{"version":"1.0.0"}');
  write(path.join(cwd, "package-lock.json"), '{"packages":{"node_modules/electron":{"version":"1"}}}');
  write(path.join(tools, "npm"), "#!/bin/sh\nexit 0\n", 0o755);
  write(path.join(tools, "flatpak-builder"), `#!/bin/bash
set -eu
mkdir -p "$3"
cp -a ../inputs "$3/files"
if [[ ! -e ../cache ]]; then
  cd ..
  python3 packaging/flatpak/notices/notices.py install "$3/files" || true
fi
`, 0o755);
  write(path.join(tools, "flatpak"), `#!/bin/bash
set -eu
case "$1" in
  --default-arch) echo x86_64 ;;
  build-bundle)
    if [[ -e broken-build ]]; then exit 27; fi
    rm -rf "$3"
    cp -a dist/flatpak-build/files "$3"
    if [[ -f mutate ]]; then bash mutate "$3"; fi ;;
  install)
    [[ "$*" == "install --user --bundle --no-deps --no-related --noninteractive $PWD/dist/specshell_1.0.0_x86_64.flatpak" ]]
    [[ "$FLATPAK_USER_DIR" == "\${PWD%/*}"/internal/notice-check-*/FLATPAK_USER_DIR ]]
    echo "$FLATPAK_USER_DIR" > deployment
    if [[ -e broken-inspection ]]; then exit 8; fi
    mkdir "$FLATPAK_USER_DIR/deployed"
    cp -a "$7" "$FLATPAK_USER_DIR/deployed/files"
    if [[ -f permissions ]]; then bash permissions "$FLATPAK_USER_DIR/deployed/files"; fi ;;
  info) echo "$FLATPAK_USER_DIR/deployed" ;;
  *) exit 9 ;;
esac
`, 0o755);
  write(path.join(cwd, "inputs/manifest.json"), JSON.stringify({ id: appId, branch: "stable", "base-commit": "base" }));
  function add(name, data = original) {
    const component = { source: `https://example.org/${name}/v1`, files: { LICENSE: sha(data) } };
    manifest.components[name] = component;
    write(path.join(cwd, "inputs/share/licenses/org.electronjs.Electron2.BaseApp", name, "LICENSE"), data);
    return component;
  }
  function build(status = 0, inspect = true) {
    write(path.join(cwd, packaging, "notices/manifest.json"), JSON.stringify(manifest));
    fs.rmSync(path.join(cwd, "deployment"), { force: true });
    const result = spawnSync("bash", [`${packaging}/release/build-flatpak.sh`], {
      cwd, env: { ...process.env, PATH: `${tools}:${process.env.PATH}` }, encoding: "utf8",
    });
    assert.equal(result.status, status, result.stderr);
    if (status === 0) {
      assert.match(result.stdout, /Built .*\.flatpak/);
      if (fs.existsSync(path.join(work, "internal"))) assert.deepEqual(fs.readdirSync(path.join(work, "internal")), []);
      assert.equal(fs.existsSync(path.join(cwd, "deployment")), inspect, result.stderr);
    }
    return result;
  }
  return { add, build, cwd, original, licenses, installed: path.join(app, licenses) };
}

test("one unavailable original leaves 199 distinct byte-identical notices and one advisory warning", t => {
  const { add, build, installed, original } = fixture(t);
  add("unresolved").source = null;
  for (let i = 1; i < 200; i++) add(`library-${i}`);
  const { stderr } = build();
  assert.equal(fs.readdirSync(installed).length, 199);
  for (let i = 1; i < 200; i++) assert.deepEqual(fs.readFileSync(path.join(installed, `library-${i}/LICENSE`)), original);
  assert.equal(stderr.match(/Warning:/g)?.length, 1);
  assert.equal(stderr.match(/unresolved\/LICENSE/g)?.length, 1);
  assert.match(stderr, /unresolved upstream source.*omitted/);
});

test("bad checksums, stale pins, failed copies and unavailable sources leave verified supplements intact", t => {
  const { add, build, cwd, installed, licenses } = fixture(t);
  const supplement = Buffer.from("pinned upstream original\r\n");
  write(path.join(cwd, "packaging/flatpak/notices/supplements/fixture/LICENSE"), supplement);
  add("bad").supplement = "fixture";
  add("electron").lockedVersion = "0";
  add("missing").supplement = "absent";
  add("unsafe").supplement = "../fixture";
  add("blocked");
  write(path.join(cwd, "inputs", licenses, "blocked"), "not a directory");
  add("valid", supplement).supplement = "fixture";
  const { stderr } = build();
  assert.deepEqual(fs.readFileSync(path.join(installed, "valid/LICENSE")), supplement);
  assert.deepEqual(fs.readdirSync(installed).sort(), ["blocked", "valid"]);
  assert.equal(stderr.match(/Warning:/g)?.length, 1);
  assert.match(stderr, /bad\/LICENSE: source: SHA-256 mismatch/);
  assert.match(stderr, /electron\/LICENSE: source: stale notice pin/);
  assert.match(stderr, /missing\/LICENSE: source: missing/);
  assert.match(stderr, /unsafe .*invalid notice path/);
  assert.match(stderr, /blocked\/LICENSE: embedding failed/);
});

test("the exported bundle, including cache hits, is checked independently of correct staging", t => {
  const { add, build, cwd, original, licenses } = fixture(t);
  for (const name of ["changed", "empty", "omitted", "unreadable"]) {
    add(name);
    write(path.join(cwd, "inputs", licenses, name, "LICENSE"), original);
  }
  write(path.join(cwd, "cache"), "");
  write(path.join(cwd, "mutate"), `set -e
cd "$1/${licenses}"
echo different > changed/LICENSE
: > empty/LICENSE
rm omitted/LICENSE
`);
  write(path.join(cwd, "permissions"), `chmod 000 "$1/${licenses}/unreadable/LICENSE"`);
  const { stderr } = build();
  assert.match(stderr, /specshell_1.0.0_x86_64\.flatpak .*stable/);
  assert.match(stderr, /changed\/LICENSE: bundle discrepancy.*SHA-256 mismatch/);
  assert.match(stderr, /empty\/LICENSE: bundle discrepancy.*empty file/);
  assert.match(stderr, /omitted\/LICENSE: bundle discrepancy.*missing/);
  assert.match(stderr, /unreadable\/LICENSE: bundle discrepancy; unverified.*[Pp]ermission denied/);
  assert.equal(stderr.match(/Warning:/g)?.length, 1);
});

test("changed BaseApp and embedded dependencies cannot silently reuse the reviewed coverage", t => {
  const { add, build, cwd, installed } = fixture(t);
  add("helper").binarySha256 = sha("reviewed");
  add("dependency").embeddedIn = "helper";
  write(path.join(cwd, "inputs/bin/helper"), "replacement");
  write(path.join(cwd, "inputs/manifest.json"), JSON.stringify({ id: appId, branch: "stable", "base-commit": "new" }));
  const { stderr } = build();
  assert.match(stderr, /BaseApp changed from base to new; inherited coverage unverified/);
  assert.match(stderr, /dependency\/LICENSE: source: unverified helper executable.*SHA-256 mismatch/);
  assert.deepEqual(fs.readdirSync(installed), ["helper"]);
  assert.equal(stderr.match(/Warning:/g)?.length, 1);
});

test("complete bundle produces no warning; failed inspection retains known gaps and cleans up", t => {
  const { add, build, cwd, licenses } = fixture(t);
  add("good");
  const clean = build();
  assert.match(clean.stdout, /Verified 1 notice/);
  assert.equal(clean.stderr, "");
  add("unknown").source = null;
  add("conflict");
  write(path.join(cwd, "inputs", licenses, "conflict/LICENSE"), "existing unrelated file");
  write(path.join(cwd, "broken-inspection"), "");
  const { stderr } = build();
  assert.match(stderr, /bundle contents unverified: flatpak install exited 8/);
  assert.match(stderr, /unknown\/LICENSE: source: unresolved upstream source; unverified/);
  assert.match(stderr, /conflict\/LICENSE: embedding failed: invalid .*SHA-256 mismatch.*; unverified/);
  assert.doesNotMatch(stderr, /omitted/);
  assert.equal(stderr.match(/Warning:/g)?.length, 1);
});

test("setup failure retains source issues and a crashed inspector is advisory", t => {
  const { add, build, cwd } = fixture(t);
  add("unknown").source = null;
  write(path.join(cwd, "inputs/manifest.json"), "{}");
  const setup = build(0, false);
  assert.match(setup.stderr, /bundle contents unverified.*branch/);
  assert.match(setup.stderr, /unknown\/LICENSE: source: unresolved upstream source; unverified/);
  write(path.join(cwd, "packaging/flatpak/notices/notices.py"), "raise SystemExit(9)\n");
  const crash = build(0, false);
  assert.match(crash.stderr, /Warning: Flatpak notices for specshell_1.0.0_x86_64.flatpak .*inspector failed/);
  assert.equal(crash.stderr.match(/Warning:/g)?.length, 1);
});

test("the advisory check cannot mask a failed Flatpak export", t => {
  const { add, build, cwd } = fixture(t);
  add("unknown").source = null;
  write(path.join(cwd, "broken-build"), "");
  assert.doesNotMatch(build(27).stdout, /Built |Verified /);
  assert.ok(!fs.existsSync(path.join(cwd, "deployment")));
});
