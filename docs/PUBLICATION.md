# Pre-release verification and provenance

Magic Cut by Magic Hour. Cut, caption, and export your videos locally, for free.

## What passed

The application was built and tested on Linux ARM64 using Chromium 155, a shared two-CPU lane, software-rendered WebGL (SwiftShader), and a 5 GiB test memory limit. Three fresh-storage workflows completed with OS networking disabled except loopback: import/trim/split/reorder/export; voice/music/local captions/proofreading/style/export; and portable reopen/revise/export. All 17 acceptance checks passed, with no outside application requests, CSP connection violations, or page errors recorded.

| Automated workflow | Edit/assertion time before export | MP4 export | Whole measured phase |
| --- | ---: | ---: | ---: |
| First vertical edit | 30.275 s | 699.198 s | 731.271 s |
| Voice, music and captions | 19.580 s | 599.209 s | 621.498 s |
| Reopen and revise | 6.921 s | 597.114 s | 607.708 s |

These include automation assertions and waits. They are not human editing times or minimum click counts. Local Tiny English transcription took 11.226 seconds within workflow two. Its actual transcript error was corrected through the UI. All three outputs decoded 900 H.264 frames at 1080 by 1920, 30 fps, 30 seconds. The voice waveform correlation was 0.996963 at zero measured offset; this is not human lip-sync evidence.

The source lane passed typechecking, build, 187 tests with one explicit browser-AAC test skip, and 31 portable-archive property tests covering 608 deterministic cases. Separate real-browser MP4 exports exercised AAC. A cached offline source install/rebuild passed, but no offline development dependency kit is supplied. The published `opencut-wasm` binary was not rebuilt.

On December 3, 2026, before publication, both immutable release archive hashes were rechecked. Every declared shipped-file hash passed: 1,396 Linux files and 1,399 Mac files. All 935 archived source files matched the retained tested source. These publication checks reuse the applicable runtime test evidence, not a claim of a new browser run or native Mac execution.

## Remaining limitations

- Preview stalls remain observable on the tested software-rendered host. Pause timekeeping was repaired; real-time preview performance is not established.
- Apple Silicon macOS launch, Gatekeeper, browser compatibility and export remain untested. The Mac archive is cross-packaged, not signed or notarized.
- Real phone footage and broad input-codec, GPU and device coverage remain untested. Existing variable-rate, rotated and mixed-audio tests use owned synthetic inputs.
- Captions preserve manual line breaks but do not automatically wrap to the portrait frame. Picture fades dip into the background, not a true cross-dissolve.
- Portable projects use classic ZIP below 4 GiB and assemble a whole Blob in RAM. Browser storage can be evicted; cross-store writes are not crash-atomic. Keep original media and downloaded backups.
- A compatible Chromium browser must already be installed. The release does not include a browser.
- Three high-severity source-install-only npm advisories remain documented in `DEPENDENCY-AUDIT.md`. No vulnerability-free claim is made.

## Comparison status

| Requested comparison | Status | Reason |
| --- | --- | --- |
| Import, trim, split, reorder and export against CapCut | blocked | No accessible authorized desktop reference installation/control route |
| Voice/music, captions, timing and style against CapCut | blocked | Same reference access gap; checkpoint/settings unknown |
| Reopen, revise and export against CapCut | blocked | Same reference access gap |
| One-minute side-by-side recording | blocked | Only the genuine Magic Cut recording exists |
| Native Apple Silicon execution | untested | Cross-package byte verification is not execution |

No comparative **matches** or **differs** result is justified. No CapCut code, branding, proprietary binaries or leaked weights are included. The one-minute release video is silent and shows Magic Cut only. It retains a brief dark playback sample and is not real-time performance proof or a completed long-export recording.

## Source and publication scope

OpenCut Classic is pinned at `cf5e79e919144200294fb9fed22a222592a0aeea`. Its MIT notice remains in the root `LICENSE`; modifications are described in `UPSTREAM-CHANGES.md`. The separately published WASM source revision, exact model conversion pin, missing original weight revision, codecs, fonts, notices and corresponding third-party sources are documented in `LICENSE-MANIFEST.md` and `apps/local/public/licenses`.

The release's original 935-file source manifest has compact-array SHA-256 `e116f98e6b065f4af3875309b51a7fcce48b48eb3186433ed60550da7eba50cc`. The Git snapshot preserves all runtime app source bytes from that tested snapshot. Publication-only changes replace the root README, expand ignore rules, omit nine upstream GitHub workflow/support files, normalize build-host paths in two owned-fixture provenance files and the loose license inventory, repair that inventory's corresponding hashes/counts, and add this document, a security-reporting route, runtime assets and finished examples. The archive and its original source/provenance bytes are unchanged. This is not a byte-reproducible build claim.

The copied license inventory and its checksum list are build provenance with package-relative `dist/...` paths, not a manifest of this Git checkout. Their assets come from the final Linux package; the published copies account for the omitted personal runtime path. Use each release archive's own unmodified `SHA256SUMS` to verify the delivered package.

Inherited CI is deliberately omitted because it builds the legacy website, not this local application. Publishing this repository does not deploy an app or activate cloud services. Historical `WORKFLOW-VERIFICATION.md` references retained internal proof paths that are not included here; it is a dated ledger, not a promise that those files exist in this Git checkout. Browser profiles, private checkpoints and raw host logs are not published.

The finished example is procedural CC0 media, synthesized narration and original music. The editable `.magiccut` file embeds its original inputs. No customer media or production logs are included.

## Immutable release identities

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `magic-cut-linux-arm64.tar.gz` | 146704702 | `00b5eaea0edf2e13b043d68aed0508f8cdc3af3b91e41badfb54014529c6845c` |
| `magic-cut-darwin-arm64.tar.gz` | 141750611 | `3c3ac01d9ce490f70c19c4e6075b9fc3be5dd1c216154e9a65e6df5f597b1e6f` |
| `MagicCut-thirty-seconds.mp4` | 5656241 | `9fedbd3c64f586cf4b0af64a4710ba4eff49e0323d7382b4f1b8c9903a82a2f2` |
| `MagicCut-thirty-seconds.magiccut` | 7668712 | `9aa616b2a0daa6f7ede1e21c01238ae08c0e1d7785654b93e842c17a5f6d2b6c` |
| `MagicCut-thirty-seconds.srt` | 1076 | `209c371e5e6ac06983684f5c2def63b89ee47d86aefdec17cf9bed70c6c42184` |
| `Magic-Cut-one-minute.mp4` | 1728648 | `e2e58f36a1bd20c9ba205427c5bde5f5ee99ab313fedf9e5d1456ea248d65584` |

Install sizes are about 301 MiB Linux and 300 MiB Mac, excluding the browser, imported media, browser storage and exports. The 41.5 MiB local model pack is already included. Verify archive sidecar checksums before extracting, then `SHA256SUMS` inside the package. The README describes source builds, offline checks and preserving project backups.
