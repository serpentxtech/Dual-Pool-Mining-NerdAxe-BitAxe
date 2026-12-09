# Releasing

Checklist for cutting a release of this repository. It ships **two** firmware
families from one tag, which is where most of the sharp edges come from. Several
of the steps below have each already gone wrong once, so they are called out.

## 1. Bump the version of whichever tree changed

There are two version files and they move independently:

| file | firmware | current line |
|---|---|---|
| `BitAxe-ESP-Miner/version.txt` | BitAxe (AxeOS) | `SerpentX-DualPool-1.13` |
| `NerdAxe-ESP-Miner/version.txt` | NerdAxe (NerdOS) | `SerpentX-DualPool-1.13` |

Bump in the same commit as the code. Shipping changed code under a version
string that already shipped makes field reports impossible to interpret, and it
has already happened here: a NerdAxe was found running an unreleased build
wearing the `1.3` string, reporting a field the released `1.3` binary did not
even contain.

Note the release **tag** is a repo-wide number and need not equal either
family's `version.txt`: 1.11 shipped BitAxe 1.10 and NerdAxe 1.7, while 1.12 put
both trees on 1.12. A device whose version differs from the tag therefore shows
"Update available" against it even when it is already running that release's
binary. Known cosmetic wart of the two-version scheme.

## 2. Build all three targets

```bash
# BitAxe (AxeOS) - needs ESP-IDF >= 5.5 and npm
docker run --rm --user root -v "$PWD/BitAxe-ESP-Miner":/home/builder/project \
  -w /home/builder/project esp-idf-builder-55:latest \
  bash -c '. /opt/esp/idf/export.sh; idf.py fullclean && idf.py build'

# NerdAxe and NerdAxeGamma - ESP-IDF 5.3.3, BOARD as an ENV var
for B in NERDAXE NERDAXEGAMMA; do
  docker run --rm --user root -e BOARD=$B -v "$PWD/NerdAxe-ESP-Miner":/home/builder/project \
    -w /home/builder/project esp-idf-builder:latest \
    bash -c '. /opt/esp/idf/export.sh; idf.py fullclean && idf.py build'
done
```

**A local `sdkconfig` outranks `sdkconfig.defaults`.** It is untracked, so it
can drift from the tree for months and nobody notices; CI never has one. Delete
it and let `idf.py reconfigure` regenerate it whenever the defaults change, which
the CA bundle guard will now insist on anyway.

Deleting it used to break the NerdAxe build in a way that looked like a code
fault: `sdkconfig.defaults` did not name a target, so a fresh configure chose
plain `esp32`, turned on the ESP32 PSRAM cache workaround, pulled libc into IRAM
and failed to link with `region 'iram0_0_seg' overflowed by 4844 bytes`. CI hid
this by running `idf.py set-target esp32s3` first. `CONFIG_IDF_TARGET="esp32s3"`
is now stated in all three trees' defaults, so do not remove it.

**`idf.py build` alone does NOT rebuild the web UI after a TypeScript change.**
It reuses the cached Angular output, so a UI fix can appear to build fine and
simply not be in `www.bin`. This cost a full debugging round once: the device
kept enforcing the old filename check after an apparently successful build.
Delete `main/http_server/axe-os/dist` (or `fullclean`) whenever any file under
`axe-os/src` changed, and confirm the lazy chunk hash moved — the chunk name
changes on every real rebuild, so it is a reliable fingerprint:

```bash
ls NerdAxe-ESP-Miner/main/http_server/axe-os/dist/axe-os/*.js.gz
gzip -dc .../dist/axe-os/28.<hash>.js.gz | grep -o 'selectedWebsiteFile\.name'
```

**Changing the CA bundle needs a clean build**, and `tools/test_ca_bundle.py
--build-dir build` is the gate: it re-converts the pinned PEM with ESP-IDF's own
generator and fails unless the store embedded in `esp-miner.bin` matches byte for
byte. Run it per board, not once per release.

Two things about that gate:

- **Run it inside the builder container, not on native Windows.** `check_build()`
  compares the configured bundle path against `str(BUNDLE.relative_to(ROOT))`,
  which on Windows is `certificates\cacert-...pem` with a backslash, so it
  reports "Build must use the pinned CA file" on a perfectly good build.
- **Nothing runs it for you.** Each firmware tree carries its own
  `.github/workflows`, but they sit in subdirectories, and GitHub only runs
  workflows from the repository root, so neither repo has active CI. The
  `ca-bundle-test` job from the upstream PRs was not ported either. The guard in
  `CMakeLists.txt` still fires at configure time, but the bundle test is a manual
  step and will stay manual until a root-level workflow exists.

## 3. Factory images

```bash
# BitAxe - MUST splice the NVS config at 0x9000 or the board boot-loops
cd BitAxe-ESP-Miner
python $IDF_PATH/components/nvs_flash/nvs_partition_generator/nvs_partition_gen.py \
  generate factory-config-gamma.csv config.bin 0x6000
./merge_bin.sh -c esp-miner-factory.bin

# NerdAxe - no config blob; merge straight after that board's build
cd ../NerdAxe-ESP-Miner && ./merge_bin.sh esp-miner-factory-nerdaxe.bin
```

All three factory images come out at exactly **15802368** bytes. A different
size means something is missing from the merge.

**A factory image is merged from whatever is in `build/` at that moment.** Do
not ship an app binary saved from an earlier build alongside a factory merged
from a later rebuild — every build embeds its own ELF SHA, so they are different
binaries under one version. Stage each app binary from the same build its
factory was merged from, and verify:

```bash
# the app must appear verbatim inside its factory image at 0x10000
python - <<'EOF'
import hashlib
app = open('esp-miner-nerdaxe.bin','rb').read()
fac = open('esp-miner-factory-nerdaxe.bin','rb').read()
print(hashlib.sha256(app).hexdigest() ==
      hashlib.sha256(fac[0x10000:0x10000+len(app)]).hexdigest())
EOF
```

## 4. Required assets

| Asset | Why |
|---|---|
| `esp-miner.bin` | BitAxe firmware (OTA) |
| `www.bin` | BitAxe web UI. Must be exactly this name — the BitAxe UI rejects any other. |
| `esp-miner-factory.bin` | BitAxe full serial flash |
| `esp-miner-nerdaxe.bin` | NerdAxe firmware (OTA) |
| `esp-miner-NerdAxeGamma.bin` | NerdAxeGamma firmware (OTA) |
| `www-nerdaxe.bin` | **NerdAxe web UI.** Added after a rollout found there was no NerdAxe www asset at all, so the only `www.bin` in the release was the BitAxe one — flashing it to a NerdAxe installs the wrong UI over NerdOS. |
| `esp-miner-factory-nerdaxe.bin` | NerdAxe full serial flash |
| `esp-miner-factory-nerdaxegamma.bin` | NerdAxeGamma full serial flash |
| `SHA256SUMS` | Checksums for every asset above, so a download can be verified. Generated **last**, over the exact files being uploaded. |

`www-nerdaxe.bin` is just that build's `www.bin` renamed. The NerdAxe UI accepts
`www.bin`, `www-nerdaxe.bin` and any `www-<tag>.bin` from **NerdAxe 1.5 onward**.
Devices on 1.4 or earlier still enforce the exact name `www.bin`, so a user on an
older build must update the firmware first or rename the file by hand.

## 5. Publish

Create the release with **no assets attached** -- they go in the package registry
instead, for the reason given below, and attaching them here would also claim the
asset-link names you need:

```bash
glab release create <tag> \
  --repo decentralized-mining/Dual-Pool-Mining-NerdAxe-BitAxe \
  --ref <full-40-char-sha> --name "..." --notes-file notes.md
```

Publishing matters beyond distribution: the device's **Settings → Release &
Update** panel reads the GitLab Releases API, so until a release exists it keeps
offering the previous one.

The panel is pinned to this project's **numeric id** (`baseReleasesUrl` in
`github-update.service.ts`, in both the BitAxe and the NerdAxe tree), and the
device-side allowlist in
`NerdAxe-ESP-Miner/main/http_server/handler_ota_factory.cpp` is pinned to the
same id. The id is used rather than the namespace path precisely so that
renaming or transferring the project cannot break either one -- but all three
constants move together if the project is ever recreated. Shipping one half of
that change is worse than shipping neither: the panel then offers URLs the
device refuses.

**Every asset must be published to the generic package registry.** That is the
only place the device trusts:

    https://gitlab.com/api/v4/projects/<id>/packages/generic/firmware/<ver>/<file>

`<ver>` is **the tag with its prefix stripped**, not the tag itself:
`SerpentX-DualPool-1.12` is published under `1.12`. (The Quad repo's `v0.1.11`
likewise goes under `0.1.11`.) Using the full tag 404s on download, and the pages
job refuses the link because the version segment is not numeric.

Attaching a file with `glab release create <tag> file.bin` is *not* enough. That
puts it in the project upload area and links it as
`https://gitlab.com/-/project/<id>/uploads/<hash>/<file>`, which the device
refuses with `400 Invalid or unsafe URL`.

**This is deliberate, not an oversight.** The upload area is writable by anyone:
on a public project with issues enabled, any signed-in user can attach a file
via `POST /projects/:id/uploads` and it is served from that same
`/-/project/<id>/uploads/` path, fetchable anonymously. Allowlisting that prefix
would accept a stranger's upload as a firmware source. The package registry
needs at least the Developer role.

So each asset is uploaded and then linked:

```bash
glab api --method PUT --input <file> \
  "projects/<id>/packages/generic/firmware/<ver>/<url-encoded-file>"
glab api --method POST "projects/<id>/releases/<tag>/assets/links" \
  -f name="<file>" -f url="https://gitlab.com/api/v4/projects/<id>/packages/generic/firmware/<ver>/<file>"
```

Percent-encode the filename in the PUT path (`+` becomes `%2B`), but leave it
literal in the link URL. The frontend hands the device the link's `url`, never
its `direct_asset_url`.

### SHA256SUMS

Generate it over the finished assets in `sha256sum --binary` format, so that a
user who downloads them into one directory can run `sha256sum -c SHA256SUMS`:

```bash
cd <staging-dir>
sha256sum -b esp-miner*.bin www*.bin | LC_ALL=C sort -k2 > SHA256SUMS
```

Then upload and link it exactly like the binaries. Three things matter:

- **Generate it last, from the files you are about to upload.** A sums file
  built from an earlier build is worse than no sums file, because it looks
  authoritative and will fail verification for an image that is actually fine.
- **It goes in the package registry like everything else.** A `SHA256SUMS` in
  the project upload area is writable by any signed-in user (see above), which
  would defeat the point entirely.
- **`StayOpen-Miner-Firmware` uses the same format**, so one `sha256sum -c`
  habit works across the group.

The pages job reads this asset and verifies every factory image against it before
building the site. **It is required, not optional.** Every published release (1.11 and 1.12
here, and v0.1.10 and v0.1.11 in the Quad Miner project) was backfilled, so a release without a fetchable `SHA256SUMS` now fails the job instead
of deploying unverified images. Treating a fetch error as "no sums" would have meant
that a transient 5xx, or deleting just that one asset link, silently turned
verification off.

Be precise about what this buys. It catches corruption in transit and a stale-build
mix-up. It does **not** stop someone who can already write this registry, because the
sums file lives there too. And it says nothing about whether the binaries are what the
tag claims -- checksums prove bytes, not provenance. The job's separate identity check
covers that by requiring each image's ESP-IDF app descriptor -- the 32-byte version
field at `0x10030` -- to equal its own family's `version.txt` at that tag, exactly. (It
used to grep the whole image, which matched the version as a substring, so `1.1`
passed a `1.12` image.) Note that is deliberately **not** the tag itself: the two version files move
independently, so `SerpentX-DualPool-1.11` correctly ships BitAxe 1.10 and NerdAxe 1.7
binaries, and a tag test would reject it. What the check catches is an image built
before the version bump landed, which is the failure in section 1.

## 6. Refresh the web flasher

The flasher at <https://decentralized-mining.gitlab.io/Dual-Pool-Mining-NerdAxe-BitAxe/>
serves the factory images the **highest stable release** links, fetched from the
package registry by the `pages` job at build time. "Highest" is by version, not by
date: the job only considers tags of the form `SerpentX-DualPool-<n>.<n>...`, skips
upcoming releases, and picks the largest number, so a prerelease, a back-dated
release or a deleted-and-recreated older one is never served. Nothing is committed per release, and
the job rewrites each manifest's `version` to the release tag, so the page cannot
name a release it did not fetch.

One caveat on that. Pages sends `Cache-Control: max-age=600` and the manifest URL
is fixed, so for up to ten minutes after a deploy a returning browser can still hold
the previous manifest. The firmware is published under `firmware/<tag>/`, and only
the current tag's directory exists, so a stale manifest asks for files that are gone
and the flash fails visibly instead of installing the previous release; a
hard-refresh fixes it. That does not shorten the window. The one way the previous
release can still flash is a browser that itself downloaded the previous image
inside those ten minutes and flashes again before reloading.

**Two buttons per device.** A factory image covers the whole chip, settings
partition (nvs at `0x9000`) included, so flashing one resets WiFi, clocks and
pools whether or not the user ticks "erase". The `*-update` manifests write
only the app at `0x10000`, the web UI at `0x410000` and a blank (`0xFF`)
otadata at `0xF10000`, which makes the bootloader boot the new app instead of
an older OTA slot, and never touch nvs. The job fetches those parts from the
release, checks them against `SHA256SUMS`, and requires each to be
byte-identical to its factory image at that offset, so the release's
OTA assets must come from the same build as its factory image (already required, see section 3).

They set `new_install_prompt_erase`, because without it esp-web-tools erases
the whole chip first. The user then gets an "Erase device" checkbox,
unticked by default; the page tells them to leave it so. A BitAxe erased that way has no board profile and will not start until it gets a fresh install.

What the site contains is decided by the job, not by `docs/`: it copies
`index.html`, the manifest(s) and `vendor/` only, so design notes or anything else
placed in `docs/` never reach the flasher's origin.

The browser-side flasher, esp-web-tools, is vendored at `docs/vendor/esp-web-tools-<version>/`
and served from the site rather than loaded from a CDN, because it is the code that
drives the serial port. The job checks it against the `SHA256SUMS` committed beside
it. To update it, follow that directory's `PROVENANCE.md`, and test a real flash
before relying on the new version.

It does mean the site is a pipeline behind. Publishing a release does not start
one, and the version bump commit's pipeline ran *before* the release existed, so
it picked up the previous release. Trigger a pipeline once the release is up:

```bash
glab api --method POST "projects/<id>/pipeline" -f ref=main
```

The job accepts an asset only from
`https://gitlab.com/api/v4/projects/<id>/packages/generic/firmware/<ver>/<name>`, for
the same reason the device-side allowlist exists: Pages would otherwise serve a
stranger's upload from our own origin. A prefix test alone is **not** enough, because
curl resolves `../` before sending -- a link of the form
`.../firmware/../../../-/project/<id>/uploads/<hash>/x.bin` starts with the prefix and
still fetches from the uploads area. So the job requires the tail after the prefix to
be exactly `<numeric version>/<the asset name it asked for>`, rejects dot segments,
percent escapes, queries and fragments, and runs curl with `--path-as-is
--max-redirs 0` so neither the path nor the `JOB-TOKEN` header can be redirected
somewhere else.

It then verifies every image against the release's `SHA256SUMS`, and requires each
image's app descriptor to report its own family's `version.txt` value at that tag,
exactly. Any of these failing
fails the job rather than publishing a stale or untrusted site, and the previous
deploy stays up.

`Firmware-Binaries/` is no longer part of the site, and the README no longer sends
anyone there to download firmware -- it points at Releases and says plainly that the
directory holds the older 1.6/1.3 images. It stays in the tree for those, and the job
runs `rm -rf public/firmware` after copying `docs/`, so no stale copy is ever served.

## 7. Verify on hardware before calling it done

Flash a real device and check it mines, that both pools reconnect, and that
settings survived. On a same-version reinstall the version string cannot tell
you whether the flash took — use a behavioural fingerprint instead, such as
`runningPartition` flipping between `ota_0` and `ota_1`.

**After any NerdOS OTA, restart the device.** NerdAxe and NerdQAxe come back
from an OTA running roughly 15-25% slow and stay that way; the reboot the OTA
itself performs is not enough, an explicit restart is. Nothing in the API
reports this — the only tell is the hashrate — and a device was found sitting
slow for its entire 48-day uptime because of it. Compare against the known good
rate before and after.

**One restart is not always enough.** On 2026-12-01 `.144` was given the
explicit restart (confirmed via `lastResetReason`) and still sat flat at 74.8%
of nominal across 5 minutes; a second restart took it to 98%. Restart, then
**check the hashrate against nominal and restart again if it is still low**.
`chipsDetected` is the cheap check on a multi-chip board (4/4 vs 3/4 on the
Quad) but cannot discriminate on a single-ASIC NerdAxe, where a slow-but-present
chip still reads 1/1. Note also that `coreVoltageActual` swings ~35 mV sample to
sample, so a small difference across an update is ADC noise, not a changed
voltage path; power rising while hashrate falls is the droop signature.

**On BitAxe, restart after flashing `www.bin` too, or the dashboard will lie.**
`axeOSVersion` is read from `/version.txt` inside the www partition exactly once,
during startup (`main/system.c`). `OTAWWW` does not reboot, so a device flashed
firmware-then-www keeps serving the version string it read at boot — from the
*previous* web UI. The dashboard then shows "Firmware (…) and AxeOS (…) versions
do not match. Please make sure to update both www.bin and esp-miner.bin", which
looks exactly like a bad release and is not: the banner clears on restart with no
reflashing. This was briefly misread as a defective `www.bin` in the 1.7 release;
the asset was fine. Confirm by grepping the asset itself —
`grep -a SerpentX-DualPool www.bin` — before suspecting the build.
