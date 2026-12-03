# Magic Cut by Magic Hour

Cut, caption, and export your videos locally, for free.

**Pre-release:** Linux ARM64 workflow-tested. Apple Silicon macOS is cross-packaged, with native testing still pending. This is not a production-readiness or comparative-parity claim.

![Magic Cut editor with editable captions](examples/finished/MagicCut-editor.png)

Download the app from the [v0.1.0 pre-release](https://github.com/magichourhq/magic-cut/releases/tag/v0.1.0). It includes a finished 30-second MP4, editable project, subtitles, and a genuine one-minute Magic Cut-only recording. See [publication checks and limitations](docs/PUBLICATION.md) before relying on it for important work.

This is a local browser editor built on the MIT-licensed OpenCut Classic revision `cf5e79e919144200294fb9fed22a222592a0aeea`. It uses the existing timeline, Rust/WASM composition, WebGL preview, and Mediabunny export. There is no account, watermark, billing service, cloud inference, or paid fallback.

## Run the offline package

The browser app is packaged with Node for **Linux ARM64** and cross-packaged for **Apple Silicon macOS**. Only Linux ARM64 is hardware-verified here; the macOS runtime is the checksummed official Node Mach-O ARM64 binary, not a claimed native Mac test. Each package includes the app, fonts, AAC encoder, local Whisper model, notices, and corresponding third-party source archives. It does not bundle a browser. Use an installed Chromium-based browser with WebCodecs, WebGL2, IndexedDB and OPFS enabled. Safari, Mac browser/export behavior, and CapCut comparison remain untested without access to that machine.

```sh
sha256sum -c magic-cut-linux-arm64.tar.gz.sha256
tar -xzf magic-cut-linux-arm64.tar.gz
cd magic-cut-linux-arm64
sha256sum -c SHA256SUMS
./MagicCut
```

On an Apple Silicon Mac, use `magic-cut-darwin-arm64.tar.gz` instead. Verify using `shasum -a 256 -c magic-cut-darwin-arm64.tar.gz.sha256`, extract it, and run `./MagicCut` from Terminal (or open `MagicCut.command`). This is a local pre-release package, not a signed/notarized `.app` installer. Mac launch/Gatekeeper behavior has not been exercised on this Linux host.

Open `http://127.0.0.1:4173` in your browser. Stop the local server with Ctrl+C. To choose another port, run `MAGIC_CUT_PORT=4174 ./MagicCut`. Keep the same browser profile and origin/port to reopen its saved projects. Changing the port creates a different browser storage namespace; your `.magiccut` backup can be imported there.

To explore a real editable project, choose **Open project** and select `example/MagicCut-thirty-seconds.magiccut` from the extracted package. It embeds the original procedural clips, synthesized narration, original music and editable captions. `example/OWNED-ASSETS.json` records their CC0 provenance; no stock/customer media is bundled.

Projects and imported source copies live in your browser storage, not beside the app. **Save project file** downloads a portable `.magiccut` ZIP containing the non-destructive timeline and original source bytes. Use this before clearing browser data or moving computers. **Open project** imports a separate copy, never overwrites an existing project. The app is not a substitute for backups; browser storage can be cleared or evicted by the browser/OS.

### Offline size

| Package             | Compressed download | Extracted files |
| ------------------- | ------------------- | --------------- |
| Linux ARM64         | About 140 MiB       | About 301 MiB   |
| Apple Silicon macOS | About 135 MiB       | About 300 MiB   |

Both packages already include the approximately 41.5 MiB transcription pack, fonts, runtime and corresponding third-party source archives. An installed compatible browser, imported media, browser project storage and exported files are additional. Exact release byte counts and archive hashes are recorded in the adjacent package receipts; these rounded sizes are not a storage quota.

Removing an asset keeps its browser source bytes available for Undo. These hidden copies are not included in portable backups and are reclaimed when you confirm **Delete project** in the project library. Project deletion removes all of that project's browser media copies, including hidden Undo sources, but never your original files or downloaded backups.

## First edit

1. Create a vertical project (1080 × 1920), then use **Import** for your own clips, narration, and music.
2. Add clips to the timeline using their plus buttons, or drag them. Select an element to inspect its trim, transform, text, or audio properties.
3. Use Space/K for playback, J/L for one-second seeks, arrows for frame seeks, S to split, Q/W to trim to the playhead, N for snapping, and Ctrl+Z/Ctrl+Shift+Z for undo/redo (Command on macOS).
4. Use **Fit frame** or **Fill / crop** and the transform inspector to reframe. **Fade picture** adds opacity fades into the project background; adjacent fades over a black background give a simple dip-to-black, not a cross-dissolve. **Sound in / out** adds volume fades. These actions are undoable.
5. In **Captions**, add/edit manual cues, import SRT, or transcribe selected local audio with the bundled Tiny English model. Edit cue text, start/end, font size, and color. Export SRT separately; normal MP4 export burns visible text/captions into video.
6. Use **Save project file**, then **Export** → MP4. The actual encoder runs locally. Rendering speed and supported input codecs depend on your browser/hardware; leave the tab open until the download finishes.

Automatic captions use redistributable **Whisper Tiny English**, not a claimed CapCut checkpoint. Cues are derived from model segment timestamps and split into short chunks; this is not word-level alignment. Proofread the transcript and timing before posting. Manual captions require no model. The model manifest and SHA256 sums are under `dist/models`; the UI verifies model bytes before inference. There is no download-on-demand or remote fallback.

Caption/text edits preserve explicit line breaks but do not automatically wrap long lines to the portrait frame. Add a line break or reduce the font size when lengthening a cue, and check the preview before export. The bundled example uses short, proofread cues.

### Pre-release limitations

On the tested shared Linux ARM64 host with two CPU cores and software-rendered WebGL, individual 30-second exports took about 8–12 minutes in the retained workflows, with variable shared-host load. A short keyboard-playback trial also exposed a preview stall. The final repair advances and publishes the paused playhead correctly, but does not eliminate the observed during-playback stall. Half-resolution preview helps reduce rendering work, but this is not a realtime-performance guarantee. Native Apple Silicon playback/export performance is untested.

Portable project files use classic ZIP below 4 GiB and are assembled in memory. Keep original media and regular project-file backups; browser storage can be evicted, and interrupted cross-store writes are not guaranteed atomic. Detailed dated results, retained failures and the blocked CapCut comparison are in `docs/WORKFLOW-VERIFICATION.md`.

## Build from source

This repository includes the editor source, lockfiles, tests, owned fixtures, and the redistributable model/font/ORT/license assets under `apps/local/public`. Use the commands below in a clean checkout. Each offline package separately includes the original tested 935-file snapshot in `source/magic-cut-source.tar.gz`, with per-file hashes and an explicit upstream pin. When using that archive rather than this Git checkout, follow `source/SOURCE-README.md` to restore assets from the adjacent `dist`. The published Rust/WASM binary was not rebuilt. Publication-only documentation and provenance changes are listed in [PUBLICATION.md](docs/PUBLICATION.md).

Use Node 22.12+ and npm. These steps fetch dependencies during setup; subsequent app use is offline. The checked-in/public fonts, model pack, and notices must be present (do not silently substitute downloads).

The source verification tests also require FFmpeg/FFprobe and `tar` with XZ support for owned media/runtime fixtures. Browser verification additionally uses an installed compatible Chromium and the pinned Playwright test tools. These are development-test prerequisites, not dependencies of the offline app or its MP4 export.

```sh
cd apps/local
npm ci --workspaces=false
cd ../..
ln -s apps/local/node_modules node_modules
cd apps/local
node scripts/prepare-assets.mjs
npm run typecheck
npm test
npm run build
npm start
```

If the root `node_modules` already exists, do not overwrite it: use the dedicated checkout, or resolve dependencies with the same paths in an isolated checkout. Development: `npm run dev -- --port 4173`. The host ARM64 bundle is produced with `node scripts/package.mjs` after a successful build. Its bundled Node is copied from the executing Node installation; its complete license is included. Cross-packaging requires an explicit runtime directory: `node scripts/package.mjs --platform darwin --arch arm64 --runtime vendor/node-darwin-arm64 --runtime-version v24.21.0`. The retained runtime provenance records its exact official URL and archive hash; provide its extracted `bin/node` and `LICENSE`. Other platforms can use their own Node with `npm start`; they are not claimed verified until their browser workflows pass.

For cross-packaging, retain `vendor/node-darwin-arm64/download.tar.xz` and `PROVENANCE.json` beside those extracted files. The provenance must contain the exact `version`, `platform`, `arch`, official archive `url`, `archiveSha256`, and `verifiedArchiveChecksum: true`. Packaging rechecks the archive hash, executable format/CPU, and that `bin/node` and the complete `LICENSE` match the archive. It never executes a foreign runtime: inventory records `executed: false` and `versionSource: "provenance"`. This verifies retained bytes, not a native Mac launch or a newly performed signature check. A matching-host runtime is executed only for `--version` and recorded separately as `versionSource: "execution"`.

Packaging creates a fresh staging tree so obsolete hashed assets do not accumulate. Stop any server or test using the existing destination before rebuilding it with `--replace`; the previous directory is retired only after the staged build and archive have been verified. The dependency audit documents remaining source-install-only advisories rather than forcing incompatible model/runtime upgrades to hide them.

## Verify offline behavior

The production server listens only on loopback and serves static files. Its CSP limits connections to this origin and local blobs; no external network service is required. Inspect the browser Network panel while editing, or disable networking at the OS/container boundary and repeat import → edit → captions → save → reopen → export. Do not use browser DevTools' global Offline toggle: it also blocks the local app server. For the retained Docker `--network none` verification harness, use `bash scripts/run-offline-test.sh /absolute/extracted-package` from `apps/local`; it requires the documented local test tools/image and records actual routes and a failed external connection probe.

See `docs/LICENSE-MANIFEST.md` for exact dependency/model/codec/font notices, source provenance and residual unknowns; `docs/UPSTREAM-CHANGES.md` for changes from upstream. The package's `SHA256SUMS` covers the shipped files, and the archive's adjacent `.sha256` covers the archive itself. Exact installation sizes and workflow results are recorded in the retained verification receipts. No CapCut parity is asserted by this README.
