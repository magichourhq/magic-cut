# Magic Cut licenses and offline package

Magic Cut by Magic Hour uses OpenCut Classic under MIT. The repository's original `LICENSE` is preserved. Separate libraries, models, fonts and assets retain their own licenses. This inventory records source evidence and distribution contents. It is not a patent clearance or legal opinion.

## Included notices and source

The generated directory `apps/local/public/licenses/` travels with the app when Vite copies `public/` into `dist/`:

| Component | Version or source | License evidence |
| --- | --- | --- |
| OpenCut Classic editor source | `cf5e79e919144200294fb9fed22a222592a0aeea` | MIT. Original root notice is preserved as `OpenCut-Classic-LICENSE.txt`. |
| Magic Cut local application and upstream modifications | Current working source in `source/magic-cut-source.tar.gz` | Retains the upstream MIT notice and project license. Includes local adapters, authored scripts/tests, current editor changes and per-file hashes, not only a pristine upstream checkout. See `UPSTREAM-CHANGES.md`. |
| Published `opencut-wasm` binary | npm `0.2.10`; npm `gitHead` `56ca09692a308b22455420d11376ff8d41244c47` | MIT notice from that exact source commit. Its revision differs from the Classic editor source. The corresponding Cargo lockfile and 154 registry source archives are retained. |
| React, UI packages, Mediabunny and other JavaScript dependencies | Exact installed versions in `licenses/manifest.json`; installation is locked by `apps/local/package-lock.json` | Original package license files and package metadata are retained under `licenses/packages/`. The generated manifest records actual installed package records conservatively, including development dependencies; distribution sourcemaps identify browser-bundle dependencies separately. Counts change with the lock/build and are not a claim that every installed dependency is distributed. |
| `@mediabunny/aac-encoder` | `1.66.5`; npm `gitHead` `52ca0157194bad6ae3f2a4238cf7cffaa7b8449a` | MPL-2.0. Full license and package notices are retained. Its complete shipped `src/`, including `bridge.c`, and its build instructions are in `licenses/sources/aac-encoder/`. Magic Cut does not modify this package. |
| FFmpeg inside the AAC encoder | `60a2818f76dcd1fee3155b1791304af104a0fc1b` | LGPL-2.1-or-later according to the encoder's retained provenance. The exact source archive, LGPL text and original FFmpeg license notes are bundled. Upstream reports that this build enables no GPL, version 3 or nonfree components. |
| SoundTouchJS | `0.3.0`; npm `gitHead` `36b161bb7d69d801b6a81674ad0fc0c42082729f` | Package metadata says `LGPL-2.1`; the distributed source header permits 2.1 or later. Both are preserved, together with the exact complete upstream source archive. Magic Cut does not modify the library. |
| Transformers.js | `@huggingface/transformers@3.8.1` | Apache-2.0. Full package license is preserved. |
| ONNX Runtime Web | `1.22.0-dev.20250409-89f8206ba4`; source `89f8206ba4f1c22c39e0297fb55272e8ce8cd7d0` | MIT and full upstream third-party notices. The npm tarball omits these files. Their commit-pinned copies were retrieved through the jsDelivr GitHub mirror after direct GitHub requests returned 404. Exact URLs, bytes and SHA-256 hashes are recorded in `SOURCE-INPUTS.json`. |
| Offline transcription conversion | `onnx-community/whisper-tiny.en@794207fec2761281fe63a23a94b7e9f53a4efbc1` | The pinned model card declares Apache-2.0. The original card, complete Apache terms, preprocessing/tokenizer settings and per-file hashes are retained. |
| Original Whisper attribution | `openai/whisper-tiny.en`; OpenAI Whisper license snapshot at `86098128c0b4f24f0e2aa2994de830614b474227` | OpenAI MIT notice is also preserved as `licenses/models/OpenAI-Whisper-MIT.txt`. The conversion card does not record the original weight revision. This license snapshot does not establish that missing provenance. |
| Liberation Sans | Unmodified Regular, Bold, Italic and BoldItalic files from installed Debian `fonts-liberation` `1:2.1.5-3` | SIL-OFL-1.1 according to the actual `/usr/share/doc/fonts-liberation/copyright` copied with these files. The entire copyright document is preserved. Its separate Debian packaging GPL stanza is retained without treating the font files as Debian packaging code. Original and copied TTF hashes match. |
| Original example media | Source: `examples/owned-sources/provenance.json`; package: `example/OWNED-ASSETS.json` | CC0-1.0. The bundled `example/MagicCut-thirty-seconds.magiccut` includes original procedural clips, synthesized tones and narration. The retained fixture script generates the source assets. No customer media or third-party stock footage is included. The full CC0 text is retained. FFmpeg and eSpeak NG are fixture-generation tools, not bundled app executables. |
| Original effect-preview JPEG | `apps/local/public/effects/preview.jpg`; SHA-256 `206757bd0e9c974a8f031a3d366bf2dd20487203dd567e8212b82af719959ace` | CC0-1.0, derived locally from frame 4 s of owned `clip-1.mp4`, scaled to 360×640. `apps/local/public/effects/README.txt` retains the source/FFmpeg command. JPEG and provenance are in the source archive and package hashes; this is not reused upstream website art. The static asset is served locally, not fetched from a third party. |
| Node runtime, if included | Node `v24.21.0`, Linux ARM64 or Darwin ARM64, identified per package | Preserve its entire upstream `LICENSE`, including notices for embedded components. Linux ARM64 execution is verified. Darwin ARM64 cross-package runtime bytes, CPU/header and full license are verified against the retained official archive; the foreign runtime is not executed. Native Mac launch, browser behavior and export remain untested. Each inventory records actual platform/architecture, executable/archive hashes and execution/provenance status. |

Some npm tarballs declare MIT but omit a standalone full license file. The manifest identifies the exact fallback provenance. WorkOS/Radix notices come from an installed package in the same repository. Hugeicons' vendor MIT text and Anton Korzunov's MIT text are preserved alongside the affected original package metadata. These fallbacks are recorded explicitly rather than presented as files supplied by the affected tarball.

## Source availability for the codec libraries

Each package also contains `source/magic-cut-source.tar.gz`, `source/SOURCE-PROVENANCE.json` and `source/SOURCE-README.md`. The source archive includes exact current application/editor source, tests, lockfiles and owned procedural fixtures, with a per-file `SOURCE-FILES.json` hash manifest and explicit upstream revision. It excludes dependencies/build caches, private environment files, vendor runtimes and unused upstream website art under `apps/web/public`. Runtime model/font/ORT/license assets are not duplicated in that archive; restore them from adjacent `dist` using the supplied instructions. Rebuilding JavaScript dependencies requires internet or a prepared npm cache, separately from offline app use. Corresponding third-party source archives and notices remain in `dist/licenses`.

The offline source pack contains the unmodified FFmpeg and SoundTouchJS archives, the AAC extension's original source, complete license texts, and the encoder's exact build commands. See `licenses/SOURCE-INPUTS.json` for pinned URLs and checksums. The AAC README identifies Emscripten `4.0.21` and its FFmpeg source commit. It also documents rebuilding the WASM encoder with a modified FFmpeg. A developer can rebuild Magic Cut with a replacement package using the retained application source and lockfile.

Relevant original sources are [Mediabunny AAC encoder](https://github.com/Vanilagy/mediabunny/tree/52ca0157194bad6ae3f2a4238cf7cffaa7b8449a/packages/aac-encoder), [FFmpeg](https://github.com/FFmpeg/FFmpeg/tree/60a2818f76dcd1fee3155b1791304af104a0fc1b) and [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS/tree/36b161bb7d69d801b6a81674ad0fc0c42082729f). Local archive paths accompany every source receipt. Source is supplied with this package; the app does not contact these URLs during editing.

Browser-native H.264 encoding and decoding use the installed browser and operating system. The software-license inventory does not assess codec patent rights or jurisdiction-specific distribution requirements. No codec patent clearance is claimed.

## Reproduce the inventory

From `apps/local`, after dependency installation and a build:

```sh
node scripts/licenses.mjs --strict
```

This uses retained local sources and performs no fetches. To restore a missing pinned source archive or notice explicitly:

```sh
node scripts/licenses.mjs --fetch --strict
```

Previously recorded source hashes are verified before reuse or replacement. Rust `.crate` archives are checked against the source commit's Cargo lockfile checksums. The source pack's compressed archives total approximately 41.64 MiB at the initial audit. The generator copies all actual package notices and inventories both the notices and shipped assets with SHA-256.

If bundling Node, pass its installation root, which must contain `bin/node` and the full `LICENSE`:

```sh
node scripts/licenses.mjs --strict --node-runtime /path/to/node-installation
```

For a foreign-platform runtime, retain its official `download.tar.xz` and `PROVENANCE.json` in that installation directory. The inventory checks the archive against the recorded SHA-256, inspects the executable format/CPU and compares both `bin/node` and `LICENSE` with archive members. It records `executed: false` and `versionSource: "provenance"`; no foreign executable or native Mac test is run. A matching-host runtime records its actual `--version` result as `versionSource: "execution"`. Archive consistency does not constitute a newly performed signature verification.

Each platform's package must retain its own generated runtime inventory/notices. Native-runtime generation removes stale foreign `node-runtime/PROVENANCE.json` rather than leaving Darwin provenance in a Linux notice tree. A static JPEG MIME correction changes serving metadata, not the owned image's copyright/provenance. These source-level packaging cleanups require fresh package hashes; earlier workflow acceptance is bound to its recorded candidate, not every later archive.

Run the generator again after the final build. When an unpacked release directory exists, measure that exact tree:

```sh
node scripts/licenses.mjs --strict --node-runtime /path/to/node-installation --ship-root /path/to/unpacked-magic-cut
```

The resulting `licenses/inventory.json` records file counts, exact bytes and SHA-256 hashes. Without `--ship-root`, `public` and `dist` are separate snapshots and must not be added together as an install-size claim. Copy the newly generated `licenses/` into the final package at `noticesRelativePath` from the inventory after this measurement. The default is `dist/licenses` for a package containing `dist/index.html`, or `licenses` for a static-only tree. Override it with `--license-prefix <relative-path>` when needed. Re-hash the final archive separately after packaging.

For a source-tree inventory, verify from `apps/local` with `sha256sum -c public/licenses/SHA256SUMS`. For a package inventory, run `sha256sum -c <noticesRelativePath>/SHA256SUMS` from the unpacked package root. The checksum list deliberately omits itself to avoid a circular hash.

## Offline checks and remaining limits

The runtime is intended to use the loopback server, bundled fonts, local media, local WASM and the checksummed model pack. The server's content security policy and the caption worker's disabled remote models are implementation controls. They do not independently prove that all workflows completed offline.

To verify a package, start it with a fresh browser profile, disable the internet connection while retaining loopback access, inspect the browser Network panel with its log preserved, and complete import/edit/export, caption editing/SRT and project reopen/revision/export. Record failed and blocked external requests as well as successful ones. Editing still makes local HTTP requests to `127.0.0.1`; those are distinct from internet calls. Preserve the tested package hashes and browser/hardware details with the result. A model download or source-restoration command is a separate preparation step and must never run implicitly while editing.

The published OpenCut WASM binary was not rebuilt during this audit. Its Rust compiler version, standard-library inputs and exact feature-pruned binary dependency closure remain unverified. The retained 154-crate source set is a conservative lockfile closure, including possible platform branches. It is not a reproducible-build assertion. The original OpenAI weight revision is also missing from the conversion snapshot. No CapCut model parity or workflow parity follows from this license inventory.
