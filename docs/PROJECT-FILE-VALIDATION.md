# Portable project files

Magic Cut's `.magiccut` version-1 backup is a ZIP containing `project.json` and one `media/<id>` entry for each included original. Opening a backup assigns a new project ID rather than overwriting the existing edit. Media and timeline references remain local.

## Import checks

- Read a bounded central directory before extracting anything; reject incomplete, split, encrypted, duplicate, overlapping or unsupported entries.
- Support stored and DEFLATE entries, including the streaming data descriptors emitted by Magic Cut's writer. Verify extracted size and ZIP CRC-32 before committing. CRC detects accidental corruption; it is not authentication of an untrusted author.
- Limit metadata and directory data to 8 MiB each, entries to 10,000, and JSON nesting to 64 levels. Check metadata size before inflation and every emitted chunk before writing it.
- Validate core project settings, scene/track/clip shapes, unique IDs, finite parameters, nonnegative integer clip times and references to included media. Validate optional effect/mask collections and their parameter shapes, including text masks and freeform path points; absent or null collections remain compatible. Reject undeclared media and nonlocal library-audio references.
- Check the browser's storage-capacity estimate for temporary extraction plus a committed copy, using the existing storage reserve. This estimate can be unavailable or change; it is not a guarantee against quota or disk errors.
- Abort a failed writable stream, remove temporary import files and attempt to roll back committed media if the final project write fails.
- A committed import remains successful if temporary removal fails: open the imported project and show an explicit storage warning. A failed final commit attempts both media and project-record rollback, even when one cleanup rejects. Preserve the original failure and report cleanup limitations rather than replacing it with a secondary error.

The current writer uses classic 32-bit ZIP. Saves that would reach 4 GiB and ZIP64 inputs fail with a clear error instead of silently wrapping offsets. Split a larger edit into separate projects. Saving still assembles a complete Blob in memory; very large backups may exhaust browser memory even below the format limit.

## Verification

Run from `apps/local`:

```sh
node --test tests/project-file.test.mjs
npm run typecheck
```

The focused harness bundles the actual implementation and real `fflate`; only OPFS and the project-storage service are replaced with explicit in-memory adapters. It covers corruption, duplicate names, forged size claims, oversized compressed metadata, path rejection, missing references, quota refusal, writable abort, rollback, ZIP64 refusal, and both supported compression methods. This is not a substitute for browser/export testing.

Optional compatibility checks use retained owned backups without changing those files:

```sh
MAGIC_CUT_COMPAT_PROJECTS='../../examples/verification/MagicCut-thirty-seconds.magiccut:../../examples/verification/edgecases/edgecase-recovery.magiccut:../../examples/verification/offline-package-smoke/production-offline-captions.magiccut' node --test tests/project-file.test.mjs
```

At the 2026-12-02 check, all 20 focused tests and these three compatibility imports passed. The implementation SHA-256 was `d6fbbd74740e66742384e643a89587b7a44f74ea18418ca8cc3552e4e7dd86a0`. The retained receipt is `examples/verification/project-file-compatibility.txt`.

The separate bounded property audit runs with:

```sh
node --test tests/project-file-properties.audit.mjs
```

It uses deterministic seed `0x4d414749` and checks 96 generated stored/DEFLATE archives, 384 byte mutations and 128 tail truncations. Generated archives preserved their exact owned payloads. Of the mutations, 376 rejected without committing and eight accepted with unchanged media; not every unused ZIP-header bit is required to reject. All truncations rejected. The 24-test receipt, including the 20 focused tests, is `examples/verification/project-file-properties.txt`. This is bounded regression coverage, not a general-purpose fuzzer or proof that every malicious archive is handled safely.

### Repaired project-load failure

The pre-fix importer accepted `masks: {}`, `masks: [null]` and a text mask with `params: null`, committed the imported project and media, then failed in the actual project-load `getElementFontFamilies` function. The respective native `TypeError` messages were `object is not iterable`, `Cannot read properties of null (reading 'type')` and `Cannot read properties of null (reading 'fontFamily')`. The pre-fix receipt is preserved as `examples/verification/project-file-properties-before-mask-fix.txt`.

The guard now rejects these malformed structures after bounded metadata extraction/CRC/JSON checks, before media extraction or permanent OPFS/IndexedDB writes. Regression tests use the actual font-scanner function extracted from its TypeScript source, not a replacement implementation. They also preserve valid text/freeform masks, effects and optional null collections. Metadata temporary files are removed after rejection.

## Durability boundary

Import spans OPFS and IndexedDB; it is not a single cross-store transaction. A browser/process termination during import can leave temporary or orphaned media consuming storage. Ordinary caught failures attempt cleanup, but crash-time reclamation is not established by these tests. Keep a portable backup before clearing browser data. No claim of adversarial file-format completeness or security certification is made.

At 12:30 UTC, a native production fault proved that temporary-file removal after a successful commit incorrectly showed failure, stayed in the old editor and encouraged a duplicate import on retry. Before-fix evidence is retained in `examples/verification/archive-native-edges/`. The repaired importer returns the committed project ID plus an optional cleanup warning. Four additional red/green actual-module regressions cover successful commit with cleanup failure, pre-commit plus temporary-cleanup failure, both rollback attempts after a final commit failure, and primary-error preservation. All 27 focused tests and the separate 608 deterministic property cases pass. Repaired-package browser acceptance is recorded separately; these unit checks do not claim atomic storage or automatic orphan reclamation.

## Delete browser copies

Each project card has a separate Delete project button, not a button nested inside its open control. Cancel does not invoke deletion. Confirming Delete browser copies removes only that project's local media payloads/metadata and project record. Original source files and downloaded `.magiccut` backups are outside this operation. Deletion cannot be undone.

Project deletion is queued with the existing project lifecycle, waits for an active export to acknowledge cancellation and for pending autosave to finish, then pauses scene-driven save notifications while removing the active project's in-memory state. A clean unrelated active project is not rewritten just to delete another project. Storage failure rejects to the dialog instead of reporting success; both metadata/file cleanup promises drain before retry is available.

This is not an atomic deletion across OPFS and IndexedDB. Some media may already be removed when a later operation fails, and a crash can leave partial cleanup. The retained project card allows retry of remaining deletion, or restore from a downloaded backup. Empty browser database/directory containers may remain, and operating-system disk reclamation is not measured. Original-file preservation is not a recovery mechanism for unsaved edits, so keep backups before destructive changes.

The application requires an exclusive Web Lock before mounting project/editor components. Another tab in the same origin/profile is blocked rather than allowed to import/edit/delete concurrently; it can retry after the owning tab closes. Browsers without usable Web Locks cannot edit through this entry point. This protects cooperating Magic Cut application tabs, not manually modified scripts, old builds without the gate or arbitrary external storage access. The browser API and its lifetime semantics are described by the [Web Locks specification](https://www.w3.org/TR/web-locks/).

Focused deletion and lock checks run with:

```sh
node --test tests/project-switch.test.mjs tests/project-delete-storage.test.mjs tests/workspace-lock.test.mjs
MAGIC_CUT_TEST_URL=http://127.0.0.1:4186 node scripts/verify-project-delete.mjs
MAGIC_CUT_TEST_URL=http://127.0.0.1:4186 node scripts/verify-workspace-lock.mjs
```

The 25 focused unit checks pass, including actual manager/storage methods and lease cleanup/reacquisition. Source-stable development-browser verification also passes:

- `examples/verification/project-delete/dev/project-delete.json`, finished 2026-12-02 10:39:08 UTC: Cancel preserves every project record and OPFS payload hash. Confirm removes only the selected project's records and both visible/retained undo backing files; an unrelated project stays byte-identical. Reload does not resurrect the deleted project. A deliberately rejected OPFS removal leaves a visible failure dialog, retains the project record and permits successful retry. Both original fixture hashes and the downloaded backup hash remain unchanged.
- `examples/verification/workspace-lock/dev/workspace-lock.json`, finished 2026-12-02 10:37:50 UTC: The second same-profile tab has no edit/import/delete controls and makes zero project IndexedDB or OPFS calls while blocked. Close/retry and deliberate renderer-crash/retry restore the same committed project. Five actual React StrictMode mount/unmount cycles produce ten child-effect executions, exactly one held lock while mounted and none after each unmount. Missing Web Locks fails closed before storage. Relevant source hashes remain unchanged and no HMR, page errors or external requests are observed.

These are development-browser integration results. Production-package reruns remain separate; the receipts do not establish cross-platform coverage, atomic cleanup or operating-system disk reclamation.
