# Note to maintainers: lockfile guard

`package-lock.json` is already absent on `dev`, so there is nothing left to
remove for #625. This change adds the guard: `package-lock.json` and
`yarn.lock` are in `.gitignore`, and CI fails if either file exists.

## pnpm supply-chain hardening (#816)

`pnpm-workspace.yaml` now sets two supply-chain guards:

- **`minimumReleaseAge: 1440`** (1 day, in minutes). pnpm refuses to install
  any package version published less than 24 hours ago. Malicious releases are
  usually detected and unpublished within hours; this window keeps them out of
  our lockfile even if a compromised maintainer publishes a hijacked version.
- **`onlyBuiltDependencies`** — an explicit allowlist of packages permitted to
  run install scripts (`postinstall`, etc.). Every other dependency's lifecycle
  scripts are skipped. Install scripts are arbitrary code execution at install
  time, so the list should stay as small as possible and every entry should be
  justified.

This matters more here than in most projects: the app handles private keys in
the browser, so a hijacked dependency is the highest-impact threat we face.
A malicious `postinstall` script could exfiltrate keys or tamper with the
bundle before it ever reaches a user.

### Adding a dependency that needs install scripts

1. Add the package as usual (`pnpm add <pkg>`).
2. If pnpm reports that its build scripts were ignored, review what the script
   does (check the package's `package.json` `scripts` and any `binding.gyp` /
   native build steps).
3. If the script is genuinely required, add the package name to
   `onlyBuiltDependencies` in `pnpm-workspace.yaml` and note why in the PR
   description.
4. Run `pnpm install` to regenerate the lockfile and commit both files.

If the package was published within the last day, `pnpm install` will fail
with a `minimumReleaseAge` error. Wait for the window to pass rather than
bypassing the check — do not add `minimumReleaseAgeExclude` entries without a
strong reason and reviewer sign-off.

CI runs `pnpm install --frozen-lockfile`, which enforces both settings against
the committed lockfile.