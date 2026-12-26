# Releasing the Windows beta

## Prepare public source

Use a fresh export when the development repository contains private history. Commit your changes first, because only committed files are exported:

```powershell
npm run export:public -- .release-private/public-source-review
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/scan-secrets.ps1 -Source .release-private/public-source-review -History
```

The exporter allows application source, build scripts, companion source and selected release documentation. It excludes Git history/tags, local agent instructions, historical planning documents, credentials, generated binaries and private audit files. It refuses existing destinations and linked files; use a new destination name for each export.

Before it writes anything, the exporter compares every file with what is private on your PC: the app's settings, calendar, tasks, automations, missions and bookmarks, the keys in the app folder, the names of your private repositories, your user folder, and the name and addresses of the PC. This needs the GitHub CLI (`gh`), signed in to your account, and at least one private repository on it. It also needs the app's data on this PC, saved within the last day, with at least one meeting or task and no error when the app last read the calendar and Asana. By their shape it finds IPv4 addresses, email addresses, user folders, keys, links with keys, order numbers, and pictures and data files that are new or changed. Keys in the Windows Credential Manager are not compared. If it finds something, it lists the places and exports nothing. Replace what is private with something made up. For the rest, use `public-export.json`, which stays in the private repository:

- `never` holds more words that must not go out, such as names from old meetings.
- `words` holds private words that are also ordinary ones, such as a section called "Later".
- `npm run export:public -- --approve` adds everything it listed as harmless. Look at each place first, and check the change with `git diff` before you commit it.

The check can't judge wording, and it knows your current calendar and tasks but not old ones. It doesn't compare names of one or two letters, or settings and repository names of up to four letters: put those that matter on the `never` list. It also skips a name that the code uses as an ordinary word, such as Mark, Max or Jan, a name in small letters inside a longer title, and a name inside a longer word, such as `isoldeTask`. Search the changes for those yourself. Inside a picture or another binary file it can miss titles, settings and words of the `never` list, and it never finds titles of one word or single names from your calendar and tasks there. So check the file name and what is stored in a picture as well, such as its author. Read the changes since the last release as well.

Review the complete export. Create a new Git repository from that directory with the public identity you intend to use (a GitHub noreply email avoids publishing a personal email). Keep the old repository private. **Making the original repository public still exposes its old commits, tags and existing release attachments**, even if its latest source is scrubbed. Replacing that history requires a separate reviewed rewrite and force-push procedure; this tooling never does it automatically.

The scanner is Gitleaks 8.30.1, downloaded from the official release and checked against its published checksum. Reports remain in .release-private and redact secret values. A passing pattern scan does not replace manual privacy review or prove that credentials were never exposed. Rotate any credential found in a shared history before removal.

## Update the public repository

Replace the files in a clone of the public repository with the export, so removed files go too. An ordinary commit shows your name, your email address, your time zone and the exact time, and none of them can be taken back. So set a public identity for this clone and commit with a round time in UTC:

```powershell
git -C ../cipher-manager-public config user.name '<your GitHub name>'
git -C ../cipher-manager-public config user.email '<your GitHub noreply address>'
git -C ../cipher-manager-public rm -rq .
Copy-Item .release-private/public-source-review/* ../cipher-manager-public -Recurse -Force
git -C ../cipher-manager-public add -A
$env:GIT_AUTHOR_DATE = $env:GIT_COMMITTER_DATE = '<date>T12:00:00Z'
git -C ../cipher-manager-public commit -m 'Update to <version>'
git -C ../cipher-manager-public show --stat
```

Read the whole change before you push it.

## Build and check

```powershell
npm ci
npm run check
npm run release
```

The preparation script rebuilds both frontend variants, compiles serve, stages its target-suffixed executable, then Tauri builds the application and NSIS installer. The beta targets x86_64-pc-windows-msvc only. Do not publish a build made from stale dist or dist-snapshot content.

The version is the same in the frontend/package lock, Cargo manifest/lock and Tauri configuration. Change them together for each release; check:release verifies the main metadata. package.json remains private:true to prevent accidental npm publication; that does not make a GitHub repository private.

## GitHub workflow

.github/workflows/release.yml runs Windows checks, prepares/scans source, builds the installer and uploads artifacts. Third-party actions are pinned to verified immutable commits. Pull requests receive no release-writing job. Manually run the workflow on main with create_draft enabled to create a **draft prerelease**, after the build succeeds. Publishing it remains a manual action.

Release artifacts include the installer, a clean source ZIP, MIT/third-party notices, release notes and SHA256SUMS.txt. The workflow does not upload scanner reports, local settings or the development repository's .git directory. GitHub's own automatically generated source archives still represent the tagged repository: use the clean public repository for release publication.

## Signing

Unsigned beta builds are supported. For signed releases, configure Windows signing using [Tauri's official instructions](https://v2.tauri.app/distribute/sign/windows/) and protected CI secrets. Never commit a certificate/private key/password. No signing key or updater private key is generated by these scripts. Automatic updates are deferred; download installers from Releases.

## Publication gate

Review the exported source, complete docs/testing-windows.md, verify the checksums and notes, then publish the draft. Repository visibility changes and force pushes are not part of the build workflow. The MIT license covers project code; optional engines/models retain their own terms.
