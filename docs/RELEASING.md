# Releasing Autark-Plus

Every release ships **Windows, Linux (x64 + arm64), macOS (arm64 + x64) and the signed Android APK**, each with SHA-256 checksums.

## One command (release PC)

```powershell
git tag autark-plus/vX.Y.Z <commit>     # local name, see "Tags" below
git push https://github.com/desquerteur/Autark-Plus.git refs/tags/autark-plus/vX.Y.Z:refs/tags/vX.Y.Z
                                        # before -Publish (gh --verify-tag needs the tag there)
pwsh scripts/release/release-all.ps1 -Tag vX.Y.Z -Publish
```

On the release PC without PowerShell 7, replace `pwsh` with `powershell.exe -NoProfile -ExecutionPolicy Bypass`.

It sets the version from the tag (desktop `package.json`, Android `versionName`/`versionCode`), then builds:

| Platform | Files | Built by |
|---|---|---|
| Windows x64 | `autark-windows-x64.exe` (+ `.blockmap`, `latest.yml`) | `npm run package -- --win --x64` |
| Linux x64 / arm64 | `autark-linux-<arch>.tar.gz` (what `scripts/install-headless.sh` downloads), `autark-linux-x64.AppImage`, `autark-linux-amd64.deb` / `autark-linux-arm64.deb` (deb names x64 `amd64`), `latest-linux.yml`, `latest-linux-arm64.yml` | `scripts/release/build-linux.sh` in WSL Ubuntu 24.04 |
| Android | `autark-android.apk`, `latest-android.json` | `apps/android/build.ps1 -Release` |
| macOS arm64 / x64 | `autark-mac-arm64.zip`, `autark-mac-x64.zip`, `latest-mac.yml` | `scripts/release/build-mac.sh` in WSL; ad-hoc signed, not notarized |

and writes `SHA256SUMS.txt` and `release.json` over all of them into `.local/release/<tag>/`. With `-Publish` it creates the
GitHub release (needs `gh` signed in or `GH_TOKEN`) and uploads everything. `-Skip windows|linux|mac|android` leaves a platform out.

Requirements on the release PC: Node 24, JDK 21, Android SDK (`%LOCALAPPDATA%\Android\Sdk`), WSL distro `Ubuntu-24.04`
with `scripts/release/wsl-setup.sh` run once as root, `gh`.

## Windows Codex selection: packaging and local approval

Both release-all and build-desktop check the Windows ASAR before collecting artifacts.
For a manual build or a downloaded installer, extract the actual payload and run the
same check from `apps/desktop` with dependencies installed (Node 24+):

```powershell
node scripts/windows-codex.mjs --package <path-to-app.asar>
```

Record its SHA-256. A failure blocks the package. This is a static check of both bundled
runtimes and desktop wiring, **not** proof of an installed route. Never ship
[the local selection](ACCOUNTS_AND_GEMINI.md), the CLI pair, a profile or smoke evidence.

**Local approval for a pinned Astra coding host is separate from distributing the app.**
Use the verifier from the reviewed release tree, not one supplied by an older candidate.
For each change of build or helper, retain the previous installer, selection and helper pair.
At an authorized switch, pause coding. Verify both a normal shortcut start and a real updater
relaunch into this same build (either order). Fully exit all companies between checks.
Do not simulate the updater with a flag. For each launch:

1. Record the new desktop PID and process creation time (Unix milliseconds). Confirm
   `AUTARK_CODEX_EXE` is absent from the actual desktop environment, including after update.
   Compare the installed ASAR hash to the extracted candidate and verify the spawned
   app-server path, CLI version and matching host against the trusted selection.
2. For each launch start a fresh brief split explicitly requesting `codex:gpt-6.3-astra`
   and `high` on the existing plan. Use a simple chat brief asking for READY only (no tools,
   one call, no retries or switches). Keep the parent split call and result in the journal.
   Check the reply, account and absence of rerouting or paid fallback. The gate compares
   each original split request with the completed run: `by=request` alone can mean effort only.
3. Save these observations outside the repo as UTF-8 JSON with two keys, `shortcut` and
   `updater`. Each holds `pid`, `startedAt`, `runId`, `asarSha256` (lowercase),
   `cliVersion` (x.y.z), `overridePresent`, `selectedPairVerified`, `ready` and `noFallback`.
   Use numbers for PID/time and booleans for the last four. Never guess missing observations.

```powershell
node scripts/windows-codex.mjs --approve <installed-app.asar> <workforce.db> <launches.json>
```

This checks the operator observations against the archive and two completed journal rows
(read-only). It does not attest to the provider or observe processes itself. Missing updater
evidence means update approval is pending. On mismatch stop coding; restore the retained
working build and selection at a coordinated switch and revalidate the route before resuming.
An older binary can silently ignore the file. Neither automatic discovery nor a saved policy
is proof of the route. Do not repair by modifying vendor caches.

## Tags

The local clone also carries teydra/OpenAutark's upstream tags (`v0.3.10`, `v0.3.11`, ...), which point to *their*
commits. A plain `git tag vX.Y.Z` / `git push <remote> vX.Y.Z` can therefore publish against the wrong commit. So:

- Tag locally as `autark-plus/vX.Y.Z` and push it explicitly as `refs/tags/vX.Y.Z` (command above). Never push a tag by
  its bare name from this clone, and never `git push --tags`.
- Fetch upstream without tags: `git config remote.upstream.tagOpt --no-tags` (set once per clone).
- Before publishing, check the remote tag: `git ls-remote https://github.com/desquerteur/Autark-Plus.git 'refs/tags/vX.Y.Z*'`
  must show the release commit (use the peeled `^{}` entry for an annotated tag).
- Desktop tags are `vX.Y.Z`; `android-vX.Y.Z` tags on Autark-Plus are older APK-only releases.

## CI

`.github/workflows/build-desktop.yml` builds the desktop packages on a pushed `v*` tag once GitHub Actions can run. Until then
the local command above is the release path, including macOS cross-builds in WSL. A real Mac is still required to
verify first launch; cross-build and signature checks alone do not prove that the app starts on macOS.

## Android signing

The APK is signed with a release key that lives **outside the repository**: `%USERPROFILE%\.autark-release\android`
(made once by `apps/android/new-release-key.ps1`, RSA 4096, 30 years, alias `autark`). A backup is in the team's secrets catalog
(`AUTARK_ANDROID_KEYSTORE_BASE64`, `AUTARK_ANDROID_KEYSTORE_PASSWORD`). Never replace it: phones with an installed APK only
accept updates signed with the same key. Windows and Linux packages are not code-signed (SHA-256 checksums only).

## Checks before publishing

Windows installer installs and starts; `build-linux.sh` itself fails on a package for the wrong CPU or without the
arm64 voice add-on; `scripts/release/test-headless-install.sh` passes as root on fresh Debian and Ubuntu (WSL distros with
systemd, files served by a local mirror via `AUTARK_DOWNLOAD_BASE`); the APK installs on an emulator or
phone (`adb install`). `docs/headless-linux.md` covers the server install.
