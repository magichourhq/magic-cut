# Dependency security audit

## Recorded baseline

On 2026-12-02, `npm audit --json --workspaces=false --ignore-scripts --fetch-timeout=30000 --fetch-retries=0` reported 12 affected package records: 6 high, 5 moderate and 1 low. The raw pre-remediation response is retained at `examples/verification/npm-audit-2026-12-02.json`. This is a dependency-database result, not a count of exploitable browser vulnerabilities. Prettier 3.8.3 itself is not among the findings.

The review inspected installed source, the actual Vite configuration, distribution sourcemaps, the package builder and the shipped launcher. Baseline lockfile SHA-256: `d1678ab8cf417d16a5fb6a3842f5a4d582f18799d49e116bdb311c55eab9c9bc`. The packaged Node server uses Node built-ins only; it does not run Vite or load installed `node_modules`. Node-only/dev dependencies' metadata and notices can appear in the attribution pack without their implementation executing in the application.

## Reachability and narrow remediation

| Package at baseline | Audit severity | Actual path and scope | Recommendation |
| --- | --- | --- | --- |
| `fflate@0.8.2` | Moderate | Browser bundle uses `Zip`, `ZipPassThrough`, `Inflate` and UTF-8 helpers. Project import uses its own bounded central-directory parser and rejects ZIP64; it does not call the affected `unzipSync` helper. | Exact patch `0.8.3`, then project-file corruption/round-trip tests and browser backup reopen. |
| `nanoid@5.1.5` | High | No imports in the local/upstream application source and no current dist sourcemap entry. Editor IDs use `crypto.randomUUID` or `crypto.getRandomValues`, not a user-controlled Nano ID size. | Remove the unused local direct dependency, or exact patch `5.1.16` if retaining it. Do not describe the current app as exposed to the size-parameter flaws. |
| `zod@4.3.6` | High | Source imports are confined to excluded Next.js environment/API files; no current dist sourcemap entry. Portable project import does not use Zod. | Remove the unused local direct dependency, or same-major minor `4.6.7` if retaining it. This is not a patch-only update from `4.3.6`; run typecheck/build. |
| `@huggingface/transformers@3.8.1` | High, inherited | Its browser export is shipped in the transcription worker. The audit inheritance is from its Node-only `sharp` dependency, not a Transformers browser advisory. | Keep the tested model/runtime version; do not make a major upgrade solely to clear inherited audit metadata. |
| `sharp@0.34.5` | High | Node image-processing dependency. Browser export/sourcemap does not include Sharp; the application and shipped server do not invoke it. | Fixed native dependency release is `0.35.5`, outside Transformers' declared `^0.34.1` range. No unsupported override or major Transformers upgrade is recommended for this browser release. Retain the source-install/toolchain warning. |
| `tar@7.5.24` | High | Dependency of `onnxruntime-node`; used by its optional CUDA installation script, not by the browser/server. The inspected script exits by default on this Linux ARM64 host and uses `tar.t` with explicit file basenames if CUDA installation is forced. | Do not claim Node source installations are generally unaffected. Some advisories concern parsing rather than only extraction. Keep install scripts disabled for this browser-only build; do not force a breaking `tar@8` override to clear a counter. |
| `vite@7.3.1` | High | Development server/build tool, absent from shipped runtime. Config binds `127.0.0.1`; the reviewed no-Origin WebSocket advisory specifically requires network exposure. | Exact same-major patch `7.3.8`; rerun build, typecheck, tests and offline package smoke. Do not infer that loopback makes every development-server issue impossible. |
| `esbuild@0.27.7` | Low | Vite build transform and isolated test bundler; its affected Windows `servedir` server is not the Linux/macOS packaged server. | Exact `0.28.1`, permitted by Vite 7.3.8's `^0.27.0 || ^0.28.0` range. Verify transform/build tests. |
| `@tailwindcss/typography@0.5.19` | Moderate, inherited | Build-time plugin processing repository-owned CSS selectors, absent from browser JS. | Retain plugin; override its exact parser dependency to compatible `6.1.5`, then rebuild and inspect UI. |
| `postcss-selector-parser@6.0.10` | Moderate | Typography calls `astSync` on build-time selectors. The primary advisory distinguishes untrusted synchronous parsing from ordinary trusted-source builds. | Same-major patch `6.1.5`; no plugin downgrade. |
| `vite-plugin-top-level-await@1.6.0` | Moderate, inherited | Installed but not imported by the actual Vite config. The ES2022 target already supports top-level await. | Remove unused dev dependency, rather than accepting npm's suggested downgrade. |
| `uuid@10.0.0` | Moderate | Only inspected caller is the unused top-level-await plugin. Its `v5` calls do not supply the vulnerable caller-provided output-buffer/offset parameters. | Removed transitively with the unused plugin; do not force a major UUID override. |

Sourcemap absence is supporting evidence, not a general proof of unreachability. Source entry points, package export selection and server imports were also inspected. This audit does not cover vulnerabilities in the installed browser/OS, unknown advisories or malicious modifications of the release.

Independent source-map review of the baseline found zero generated mappings to `fflate`'s vulnerable `unzipSync` lines 2625–2663; the mapped runtime stopped at line 2527. Transformers' selected web distribution explicitly replaces `sharp` with an ignored-module stub (lines 54–64), and its worker image branch uses Canvas. These findings apply to the inspected distribution, not every possible build of these dependencies.

## Primary evidence

- [fflate ZIP64 loop and patched 0.8.3](https://github.com/advisories/GHSA-px8p-9vwx-vf98).
- Nano ID: [negative non-secure sizes](https://github.com/advisories/GHSA-28wg-ghj8-5hjv), [zero-sized custom generators](https://github.com/advisories/GHSA-2v37-7h3g-55p8), [Node random-pool overflow](https://github.com/advisories/GHSA-xwg4-73v4-xw9w).
- [Zod collection issue accumulation, fixed in 4.6.6](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
- Sharp native dependencies: [libvips](https://github.com/advisories/GHSA-f88m-g3jw-g9cj), [librsvg](https://github.com/advisories/GHSA-wq5f-xc86-pv6w). The raw audit also retains the libheif advisory and each affected range.
- [Vite WebSocket file read and exposure prerequisites](https://github.com/advisories/GHSA-p9ff-h696-f583), [esbuild Windows development-server issue](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr), [selector-parser complexity and trusted-source distinction](https://github.com/advisories/GHSA-rj75-hqrm-r3gf), [UUID caller-provided buffer issue](https://github.com/advisories/GHSA-w5hq-g745-h8pq).

## Applied update and remaining findings

The narrowly scoped update retains exact pins `fflate@0.8.3`, `nanoid@5.1.16`, `zod@4.6.7` and `vite@7.3.8`. Scoped overrides select Vite's compatible `esbuild@0.28.1` and Typography's `postcss-selector-parser@6.1.5`. The unused top-level-await plugin and its UUID dependency are removed from the declared/locked dependency graph. Installed package metadata and lock entries match the six updated versions. No Transformers, Sharp or tar major-version override was made.

The existing development `node_modules` still contains extraneous copies of the removed plugin and UUID, as confirmed by `npm ls`; they are not in the application entry point or the current distribution. The notice collector conservatively inventories actual installed packages, including such leftovers. A clean lockfile install or verified development-dependency cleanup removes those stale copies; removing a lock entry is not itself a filesystem-cleanup receipt.

A fresh audit at **2026-12-02T09:49:20Z** reports **3 high, 0 moderate, 0 low** affected package records. Raw response: `examples/verification/npm-audit-patched-2026-12-02.json`. Updated lockfile SHA-256: `28f1dcef59aeccf0346351d4166e162267dc4be242e20882434618c306718800`. Audit exits with status 1 because findings remain; this is not a zero-vulnerability or security-certification claim.

The three records are `sharp`, its inheriting parent `@huggingface/transformers`, and Node install-time `tar`. The browser/package reachability distinctions in the baseline table still apply. Their actual native/installer advisories remain unresolved in the source dependency tree; do not run those Node paths on untrusted input or describe them as fixed merely because this release uses browser inference.

Typecheck and a rebuilt production bundle pass after the pin update. The default unit suite reports 39 passed and one intentionally skipped browser-AAC test; retained receipt: `examples/verification/dependency-patch-unit-tests.txt`. AAC has separate actual browser verification; the skip must not be presented as another encoding pass. Final package/license inventory regeneration and offline UI/export revalidation are separate release steps.

No blanket `npm audit fix`, unsupported dependency override, remote media transfer or package publication is part of this audit.
