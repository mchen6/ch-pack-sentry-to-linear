# @countinghouse/ch-pack-sentry-to-linear

Two tools for a Sentry organization's unresolved errors: sentry_to_linear_lookup says which are filed in Linear and who could look at them, and writes nothing; sentry_to_linear comments on open Linear matches and drafts the rest, or, given the short ids the user names, writes only for those. It reads Sentry through ch-access-sentry and Linear through ch-access-linear, and writes only through ch-access-linear's write tools, one at a time and within their limits. Every free-text field Sentry gives, and the name of each failed CI job GitHub gives, is cleaned by ch-step-log-clean and ch-step-redact before it is shown or written; a field that can't be cleaned safely is withheld. Anything it doesn't write is listed in the answer with the reason, and a new issue or comment it doesn't write is returned as a draft.

## What it does

Two tools: `sentry_to_linear`, which drafts Sentry issues for Linear and files the ones you name, and `sentry_to_linear_lookup`, which only looks.

Reads the unresolved Sentry issues seen in the last 1, 7, 14 or 30 days (7 if not given) in 1 to 3 projects of the organization the sentryOrg setting names, or the only one your Sentry key can see, at most 10 a run in all, most frequent first. It matches each to Linear in the team the linearTeam setting names, and adds a comment to an open matched issue, unless the file input is given and doesn't name it. Every new issue is drafted, and created only when its short id is in the file input. That input is for the issues this run lists that the user names after seeing the look's answer or the drafts: a caller gives no id the user didn't name. A named issue with a possible match is created saying it may be the same. A match to a closed Linear issue stays a draft even when named. The exception is a completed one Sentry has seen again since: named, it gets a new issue that names the closed one. A write stopped by a limit or the run's time limit isn't made, and its draft is in the answer. The answer is the report of the issues, the summary, and six lists: written, written by an earlier run in about the last day, failed (and why), may have been made (to check in Linear before adding it by hand), drafted (and why), and not filed (an issue named that this run didn't list, read or decide, and why). A new issue's draft also names the last commit it finds for each of the first 3 files in the stack trace it shows, on the repository's default branch and dated in the year up to when the issue was first seen, with its author only when the repository came from the githubRepos setting. When it names none, the draft or the summary says why. It doesn't say which commit caused the issue. The new issue also says who the error is assigned to in Sentry, but only when Sentry gives that as one plain word, such as a login, never an email address. When the release of the issue's latest event is a full commit sha, the draft also says in one line what CI found on that commit, unless a run is still going and none has failed or been cancelled: which jobs failed, that no failed job could be named, that a run was cancelled or did not finish, that no CI job failed on it in the repository's last 100 runs, that no run for the commit is among the repository's last 100, that the commit isn't one of the repository's, or that CI couldn't be checked. The githubRepo input gives a repository, used only when exactly one project has none in that setting. Input it can't take is refused, naming what was wrong. It comments where Linear already has the issue, and creates only the issues named in the file input; given that input, it writes only for the issues named there, comments included. To look without writing, use `sentry_to_linear_lookup`. With a read-only Linear key, nothing is written and the run returns drafts.

`sentry_to_linear_lookup` only reads: it never writes to Linear or Sentry. Give it 1 to 10 Sentry short ids, in any project of the organization and any status, or 1 to 3 projects and a window as above, for their 10 most frequent unresolved issues together. For each issue it says whether it is already filed in Linear (yes, possibly or no, with the Linear issue), its status when Sentry marks it other than unresolved, who could look at it (its assignee in Sentry, and who last changed the files in its stack, found as above; never who caused it), and whether a write from this machine for it isn't known to have finished. An issue whose filing it couldn't tell, or that it couldn't check, is listed with why. It gives no counts for issues given by short id. The look-only tool shows a Sentry assignee's name, made plain and cut to 80 characters; the filing tool writes only a one-word name into Linear, where people without Sentry access read it. Neither shows anything with an @.

## Setup

Needs countinghouse 9.0.0 or later. On an earlier countinghouse the access modules it calls don't load, so this pack serves no tool and does nothing.

This pack calls ch-access-sentry and ch-access-linear: their READMEs say which key each needs and how narrow it can be. Name the team in linearTeam, and the organization in sentryOrg unless your Sentry key can see only one.

To name those commits and read CI on a release's commit, this pack also calls ch-access-github, which is optional: its README says which token it needs. Give each Sentry project's repository in the githubRepos setting, for example `acme-api=acme-example/api; web=acme-example/web:src`. A file whose path in the stack trace starts with a slash, such as `/app/src/x.js`, can't be looked up on GitHub, so no commit is named for it; Node.js and Go services often send such paths. A folder given after the `:` is put in front of the path, so it doesn't help there. The CI check doesn't depend on these paths. Without a GitHub token, or when no GitHub key is allowed for its calls (none is set up for them, or the one set up is for something else), this pack still runs and no commit or CI is checked. The summary usually says which when the run had something to look up on GitHub.

A GitHub repository named like an IP address (such as `acme-example/10.0.0.1`) can't be named in a Linear issue, so a new issue that would name it is refused until another repository is given for its Sentry project.

## Limits

- This pack reads sentry.io organizations in the US region; an EU-region or self-hosted Sentry is not supported.
- This pack only reads from Sentry.
- The narrowest Linear key this pack can use can also update issues; the pack itself only creates issues and adds comments.
- It handles at most 10 Sentry issues a run: the most frequent unresolved ones last seen in its window, across all its projects. Only those can be filed in that run. Fewer projects or a shorter window may list others; an issue no run lists, such as a resolved one, can't be filed by this pack.
- An issue someone wrote in Linear without the Sentry link may not be recognised: the look then says it isn't filed, and the filing tool drafts it as new. Check Linear before you name such a draft to be filed.
- The filing tool creates a new issue only when its short id is given in the file input, and then writes only for the issues named there, comments included. Without it, a run only adds comments and drafts the rest.
- If some failed CI jobs' names are withheld and only one or two are left, the new issue lists those without saying that others failed.
- This pack creates at most 20 new issues a team for each Sentry organization, and at most 60 a team from each machine, in any 24 hours, and adds at most one comment an issue every 23 hours (so a daily run comments once a day), none from the machine that created the issue in the issue's first 23 hours, and, from each machine, at most 50 comments a team in any 24 hours. For its first 24 hours of keeping records on a machine, such as a fresh CI runner, it drafts comments instead of adding them; new issues are still created. Here a machine is one ch-access-linear data folder, where these records are kept: two countinghouse homes on one computer each have their own and count apart. These checks look at Linear just before each write. When two machines run this pack for the same team and their runs overlap, both can pass them: an issue or a comment can then be written twice, and the limit of 20 new issues can be passed by a few. Run it from one machine, or set the runs several minutes apart.
- A run of this pack can take longer than 30 seconds, so it needs a request time limit of 60 seconds, ch-local's default. With a lower limit, a run can be cut off before it answers; countinghouse started on its own defaults to 30 seconds, so raise it there. The next run within a day lists what the cut-off run wrote or may have written.

## Development

```
npm ci
npm test
npm run validate   # packs the module and runs countinghouse-validate on the tarball
```

## Publishing

Releases are published by `.github/workflows/publish.yml` under npm
trusted publishing: a `v<version>` tag on a `main` commit whose
package.json carries that version. No npm token exists anywhere and no 2FA
code is typed for a release. One-time setup on npmjs.com, by the
maintainer: the package is first published by hand, as a placeholder: in an empty
directory, a package.json holding only name, version "0.0.1-placeholder.0"
and description "Placeholder for the first release; not for use. Install a
released version.", then `npm publish --access public --tag placeholder`
(2FA). The one-time placeholder publish uses a throwaway pre-release
version (e.g. 0.0.1-placeholder.0) under a dist-tag other than latest
(e.g. `--tag placeholder`), never the release's version; deprecate it once
the real version is out. Then check `npm dist-tag ls <package>`: if
`latest` names the placeholder, `npm install <package>` installs it until
the real version is published (publishing the real version without
`--tag` moves `latest` to it), so publish the real version before the
package's name is given to anyone. Then **Settings → Trusted publishing → GitHub
Actions** with owner `mchen6`, repository `ch-pack-sentry-to-linear`, workflow
`publish.yml`, environment `npm-release`, allowing `npm publish` as well as
`npm stage publish`;
then **Settings → Publishing access → Require two-factor authentication
and disallow tokens**. A new trusted-publisher configuration must publish
once within two days or it expires. The publish job runs in the
repository's `npm-release` environment and waits there for the
maintainer's approval before it publishes.

## License

Apache-2.0.
