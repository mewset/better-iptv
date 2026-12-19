# scripts/

Build and CI tooling that a fresh clone needs. Everything here is tracked and used by the build, the
tests or GitHub Actions.

| File | Used by | What it does |
| --- | --- | --- |
| `ci-test-local.sh` | you, via `npm run ci:test` | Runs the checks from `.github/workflows/test.yml` locally |
| `app-version.mjs` | `vite.config.ts`, `vitest.config.ts` | Reads the version from `package.json` for `__APP_VERSION__` |
| `check-version-bump.mjs` | `.github/workflows/version-guard.yml` | Fails a pull request that changes the app version |
| `version-files.mjs` | `check-version-bump.mjs` | Reads the app version out of the four files that carry it |
| `version-files.test.mjs` | `npm run test:run` | Tests for `version-files.mjs` |

---

## ci-test-local.sh

Runs the same checks as the Test Build workflow, so a pull request does not go red on something you
could have caught locally.

```bash
npm run ci:test                  # every check except the Tauri build
npm run ci:test -- --with-build  # also the full Tauri build, as CI does
npm run ci:test -- --verbose     # stream each check's output as it runs
```

Run it from a bash shell (Linux, macOS, Git Bash or WSL on Windows), after `npm ci`.

```
Better IPTV local CI
Mirrors .github/workflows/test.yml, Rust with RUSTFLAGS="-D warnings"

Frontend
  [1/8] Lint (eslint)                      passed  15s
  [2/8] Formatting (prettier)              passed  12s
  [3/8] Tests (vitest)                     passed  1m 15s
  [4/8] Tests, TZ=Pacific/Auckland         passed  57s
  [5/8] Typecheck and build (tsc, vite)    passed  25s

Rust
  [6/8] Formatting (rustfmt)               passed  2s
  [7/8] Lint (clippy)                      passed  0s
  [8/8] Tests (cargo test)                 passed  21s

Summary  8 passed, 0 failed, 3m 27s
All checks passed. CI also runs the Tauri build: --with-build to include it.
```

A failed check prints the command, the last 25 lines of its output and the path to the full log,
and the summary lists every failed check with its log:

```
  [3/8] Tests (vitest)                     failed  1m 15s
    $ npm run test:run
    | ...
    full log: /tmp/better-iptv-ci.XXXXXX/3-Tests--vitest-.log
```

Each check's output goes to a log file and is shown only when the check fails. Every check runs
even if an earlier one fails. The logs are deleted when everything passes. Colour is off when the
output is not a terminal or `NO_COLOR` is set.

Exit status: `0` all checks passed, `1` at least one failed, `2` bad option or missing setup
(Node, npm, cargo or `node_modules`).

### What it runs

| Check | Command |
| --- | --- |
| Lint (eslint) | `npm run lint` |
| Formatting (prettier) | `npm run format:check` |
| Tests (vitest) | `npm run test:run` |
| Tests, TZ=Pacific/Auckland | `npm run test:tz` |
| Typecheck and build (tsc, vite) | `npm run build` |
| Formatting (rustfmt) | `cargo fmt --check` |
| Lint (clippy) | `cargo clippy --all-targets -- -D warnings -A dead_code` |
| Tests (cargo test) | `cargo test` |
| Tauri build (`--with-build` only) | `npm run tauri build -- --verbose` |

Two things that differ from running the commands by hand:

- **`RUSTFLAGS="-D warnings"`** is set for the Rust steps, because CI's Rust toolchain action sets
  it for the whole job. Any compiler warning, dead code in the non-test build included, fails
  `cargo test` in CI even though clippy runs with `-A dead_code`. Cargo rebuilds the dependencies
  the first time it sees the different flags, so the first run is slow.
- **The typecheck** happens in CI inside the Tauri build. Vitest does not typecheck, so the script
  runs `npm run build` on its own to catch type errors without the full build.

The Tauri build needs the system packages listed in `test.yml` (`libwebkit2gtk-4.1-dev` and friends
on Ubuntu).

---

## Version files

The app version lives in four files: `package.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`
and `src-tauri/tauri.conf.json`. The maintainer moves all four together at release time, so a pull
request should leave them alone (see Versioning in `CONTRIBUTING.md`).

`check-version-bump.mjs` enforces that in CI. It reads the resolved version from each file at both
commits instead of looking at the diff, since `Cargo.lock` has a `version` line for every dependency.
To run it yourself:

```bash
node scripts/check-version-bump.mjs <base-commit> HEAD
```

`app-version.mjs` is separate on purpose: the Vite and Vitest configs import it to inject the
version into the frontend, and keeping one copy stops the two configs from drifting apart.
