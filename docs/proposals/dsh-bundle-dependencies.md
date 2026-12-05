# PR proposal: profile bundles cannot depend on other bundles

Status: draft for upstream (@deepseek-ai/dsh). Not a change to this repository.

## Summary

A bundle that needs another bundle (most of my plugins need `dsh-better-sidebar`) has no
way to say so. Declaring it in `dependencies` makes pnpm install it, but as a
*transitive* package the profile never activates; declaring it in `peerDependencies`
does not help either. The plugin installs successfully and is silently inactive.

Proposed change: when `dsh plugin add` installs a package, promote that package's
bundle-shaped dependencies to top-level profile dependencies, so the existing
reconcile step activates them. No new manifest field.

## Current behaviour (verified against 0.2.2-rc.5)

- `dsh-plugin-manager` `installBundle(spec)` runs one `pnpm add <spec>`.
- `dsh-app-boot` `readProfilePlugins()` reads only the profile manifest's top-level
  `dependencies`; `reconcileProfilePlugins()` appends every *new* dependency whose
  manifest declares `dsh.bundle.patch` to `dsh.profile.bundles`.
- `loadProfileDirectory()` resolves each `bundles` entry with `resolveBundleDir()`,
  which anchors on the dsh installation and the profile directory only.
- A transitive package lives in `<profile>/node_modules/.pnpm/<pkg>@<ver>/node_modules/<pkg>`.
  `resolveBundleDir()` never looks there, so it is never loaded.
- Client bundles are derived from enabled Loader entries, so the missing bundle also
  means the client service (`betterSidebar`) never registers and
  `dsh.client.inject: ["betterSidebar"]` leaves the plugin unapplied.

Reproduction:

1. `pnpm pack` a plugin whose `dependencies` list `dsh-better-sidebar`.
2. `pnpm add <that tarball>` into an empty project.
3. `dsh-better-sidebar@0.33.0` lands in `node_modules/.pnpm/@scope+plugin@…/node_modules/`;
   the project's top level and `package.json` gain nothing.
4. In a real profile: the plugin is installed, `dsh.profile.bundles` is unchanged,
   and the plugin never runs.

Two further facts that matter for the design:

- `dependencies` and `peerDependencies` cannot both declare the same package:
  with `peerDependenciesMeta[<pkg>].optional = true` pnpm resolves it as an optional
  peer and **installs nothing at all** (verified: `node_modules/dsh-better-sidebar`
  absent, no error).
- Promoting the dependency afterwards is cheap: `pnpm add 'dsh-better-sidebar@>=0.12.0'`
  on a tree that already holds 0.33.0 reused it (86 reused, 0 downloaded) and moved it
  to the top level as `^0.33.0`. No second copy, no version jump.

## Proposed change

In `@deepseek-ai/dsh-plugin-manager` `installBundle()`, after the first pnpm run
succeeds:

1. Resolve the installed package directory and read its manifest.
2. For every name in its `dependencies`, resolve `<name>/package.json` from that
   package directory and keep the names whose manifest has `dsh.bundle.patch`.
3. Drop names already present in the profile's `dependencies` and names the
   installation supplies.
4. If any remain, run one more `pnpm add` with those names at the ranges the
   installed package declares. pnpm reuses the versions it just resolved.
5. Let the existing `reconcileProfilePlugins()` activate them: they are top-level
   dependencies now.
6. Report the promoted names in the install result and show them in the install
   confirmation/log ("also installs: dsh-better-sidebar").
7. The existing rollback (restore `package.json` + `pnpm-lock.yaml`) already covers
   a failure in step 4.

Uninstall keeps today's policy: removing the plugin does not remove a dependency the
user could have installed for another plugin. That should be stated in the docs
rather than implemented as a reference count.

## Why not a new `dsh.bundle.requires` field

The relation already exists in the npm dependency graph. A second declaration would
be a second source of truth that authors must keep in sync, and it would need its own
resolution, validation and version-range semantics. Reusing `dependencies` plus a
`dsh.bundle` check keeps the manifest honest: if another program installs the plugin
with plain pnpm, the dependency is still there.

## Alternative considered and rejected

Letting the bundle's patch reach into the dependency's patch file
(`"patch": ["./cordis.patch.yml", "node_modules/dsh-better-sidebar/cordis.patch.yml"]`).
`bundlePatchPaths()` joins without containment checks, so it would load, but:
the same rows are inserted twice when the user also enables the bundle normally,
calling it twice is not idempotent, and pnpm's internal layout is not a contract.
It works by accident, not by design.

## Risks and open questions

- Silent privilege gain: promotion executes another package's config layer.
  The confirmation step must list what will be installed; a bundle pulled in this way
  should be visible in the plugin manager afterwards.
- Version skew: the profile may already hold an older `dsh-better-sidebar`. Promotion
  must not downgrade it. pnpm keeps the top-level version when the range matches;
  a test should pin this.
- Conflicting ranges between two plugins stay a normal resolver error.
- Should promotion recurse (bundle A depends on bundle B that depends on C)?
  Proposal: one level, matching what `dependencies` of a published bundle can be
  reasoned about; recursion is a follow-up if a real case appears.

## Tests

- unit: collect bundle-shaped dependency names from a fixture manifest.
- integration: empty profile + plugin with a bundle-shaped dependency → both names in
  `dsh.profile.bundles`, both loadable, client bundle graph includes both.
- regression: plugin without bundle-shaped dependencies behaves as today; a dependency
  already installed at top level is untouched; a failing second pnpm run restores both
  files and leaves the profile unchanged.
