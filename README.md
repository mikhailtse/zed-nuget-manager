# Zed NuGet Manager

NuGet package manager for .NET solutions that you open from Zed.

## Why it's not a panel inside Zed

Zed extensions run as WebAssembly. They can add languages, themes, slash commands, MCP servers and debuggers, but **not** panels, views or webviews. A package manager UI therefore can't live inside Zed's window today.

This project does the next best thing. A Zed task starts a small local server for the folder you have open and opens the UI in a chromeless browser window, which feels like an IDE tool window. Running the task again brings the window back. The server stops on its own after an hour without use.

## What it does

- **Detects .NET.** It looks for `.sln`, `.slnx`, `.csproj`, `.fsproj` and `.vbproj` in the folder you opened, and a few levels above it. If there are none, it shows *"No .NET solution or project here"* instead of the manager. When there are several solutions, you can pick one.
- **Feeds.** Feeds come from the NuGet.Config hierarchy (`dotnet nuget list source`). All enabled feeds are selected by default, and you can pick any combination. The selection is remembered per folder. Each folder gets a fixed local port, so the setting survives restarts.
- **Search.** Searches the selected feeds with `dotnet package search`, so NuGet's own credentials and credential providers apply. Results come in three groups:
  - **Installed** (green): referenced directly by a project.
  - **Implicitly installed** (purple, version in brackets): pulled in through another package or a project reference.
  - **Not installed — found in feeds** (grey).

  The latest version is shown on the right and turns blue when it's newer than what you use.
- **Package details**:
  - A version dropdown that marks the latest, installed and implicit versions.
  - **Upgrade/Downgrade all** for every project that installs the package directly.
  - **Remove all**.
  - **Info** and **Frameworks and Dependencies** sections. Both are collapsed by default; when collapsed, the second shows only the target frameworks. Click a dependency to open it.
  - **Projects**, in order: direct references first, then implicit `(x.y.z)`, then projects that don't use it. Hover an implicit version to see the dependency chain(s), for example `App → Lib → Serilog.Sinks.Console 5.0.0 → Serilog 3.1.0`.
  - Each project row has an action for the selected version: **↑ upgrade** (green), **↓ downgrade** (orange), **+ install** (blue) or **✓ current**. On hover you also get **− remove**.
- **Central Package Management** (`Directory.Packages.props`):
  - *Update all* moves the central `PackageVersion` and drops any `VersionOverride`.
  - A per-project change moves the central version when no other project depends on it. Otherwise it writes a `VersionOverride` and tells you so.
  - A new install adds both the `PackageVersion` and the `PackageReference`.
- **Edits are minimal.** Project files are edited as text, so formatting, comments, attribute order and CRLF line endings survive. All edits in one action are applied together or not at all. One `dotnet restore` runs afterwards, and its output goes to the **Log** tab.

## Requirements

- Node.js 20 or newer. It has no npm dependencies.
- The .NET SDK 8.0.2xx or newer, for `dotnet package search`.
- Chrome, Edge, Brave or Chromium for the app-style window. Without one, it opens your default browser.

## Set it up in Zed

```bash
node scripts/install-zed.js --keymap cmd-alt-n
```

This adds a **NuGet: Manage Packages** task to `~/.config/zed/tasks.json` and binds it to `cmd-alt-n`. The binding is optional; leave out `--keymap` to skip it. A `.bak` copy of each file is kept. If a file contains comments, the script leaves it alone and prints the snippet for you to paste.

In Zed, press the key, or open the command palette and run `task: spawn` → *NuGet: Manage Packages*.

To add the task by hand:

```json
{
  "label": "NuGet: Manage Packages",
  "command": "node",
  "args": ["/path/to/zed-nuget-manager/bin/zed-nuget.js", "--root", "$ZED_WORKTREE_ROOT"],
  "allow_concurrent_runs": true,
  "reveal": "never",
  "hide": "on_success"
}
```

## Run it without Zed

```bash
node bin/zed-nuget.js --root /path/to/solution-folder
```

Options:

- `--browser app|default|none` (default `app`)
- `--port <n>` (default: random)
- `--idle-minutes <n>` (default `60`; `0` keeps it running)

## Security

The server listens on `127.0.0.1` only. It checks the `Host` header, and every API call needs a random per-launch token that is passed in the URL. The UI's Content Security Policy allows only its own scripts. Feed credentials are never read or logged by this tool; they stay with the `dotnet` CLI.

## Limits

- Implicit references come from `obj/project.assets.json`, so a project has to be restored first. The UI offers a **Restore** button when one isn't.
- A version set through an MSBuild property (`Version="$(Foo)"`) isn't rewritten; you get an error telling you to change the property.
- Installing a package directly at a version *lower* than the one a project already gets through its dependencies makes restore fail with NU1605. The UI asks for confirmation first, and the Log tab shows the restore error.
- Dependencies come from the local package cache, the feed's `.nuspec`, or, for feeds like GitLab that don't serve `.nuspec` files, the feed's registration metadata.
- A package declared in `Directory.Build.props` is updated there. Removing it from a single project is refused, because that would affect every project.

## Development

```bash
npm test
```

The tests use Node's built-in test runner. They cover version ordering and the project-file edits.
