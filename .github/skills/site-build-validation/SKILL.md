---
name: site-build-validation
description: "Validate Jekyll site builds and pull-request previews. Use when testing the site, investigating a failed preview, or verifying a pushed change."
argument-hint: "Specify the changed area or pull request to validate"
---

# Site Build and PR Validation

Use this skill when validating changes to the site or its pull-request preview.

When updating this skill, use roles rather than names or account handles. Omit personal details and language preferences; keep commands, paths, and pass/fail criteria specific enough to use in a fresh checkout.

## Validation workflow

1. Inspect the changed files and choose the smallest relevant checks first (for example, `node --check` for JavaScript and `git diff --check` for whitespace).
2. The canonical PR build is defined in `.github/workflows/pr-preview.yml`. It uses Ruby 3.1 and runs:
   ```bash
   cd site
   bundle install
   bundle exec jekyll build --drafts --future
   ```
   Before the build it runs `npm ci && npm test` (unit tests in `tests/unit/`); after the build it runs `npm run test:e2e` (Playwright, mobile and desktop, against `site/_site` with CDN libraries served from `node_modules`, using the system Chrome). The workflow then deploys a Netlify preview and updates the PR comment with its URL.
3. If a local Ruby version is incompatible with the locked gems, do not change `Gemfile.lock` just to make local validation pass. Prefer the PR action when the change is pushed. If immediate local build validation is useful, use an ephemeral Ruby 3.1 container, check `docker info` first, and mount the repository without changing dependency manifests.
4. When a user has asked to publish changes to an existing PR, push the requested branch update and wait for its PR preview check. Use `gh pr checks <number> --watch`; if no checks are reported yet, inspect `gh run list --branch <branch>` and retry after the workflow appears.
5. If the PR preview run ends as `action_required` (workflow approval), rerun it with `gh run rerun <run-id>` before judging the change.
6. Report build or deployment success only after the relevant command or PR check has completed successfully. If a check fails or remains pending, state that plainly and include the failing or pending check.

## Local build and e2e pitfalls

- Local build in a container: `docker run --rm -v "$PWD":/src -w /src/site ruby:3.1 bash -c "bundle config set --local path vendor/bundle; bundle install; bundle exec jekyll build --drafts --future"`, then `git checkout site/Gemfile.lock` to drop the lockfile churn.
- The e2e server (Python `http.server`) cannot serve extensionless post URLs that GitHub Pages resolves, so e2e tests must not click through to blog posts. Font Awesome is not served, so icons are invisible in test screenshots.
- For one-off visual checks, write a temporary spec (for example `tests/e2e/zz-shots.spec.js`) that saves screenshots, and delete it afterwards.
- Add an e2e test for every bug fixed or feature added, and confirm the test fails without the change.

## Data refresh on a feature branch

Strava data is fetched by scheduled bots that open PRs into the target branch. Pushes can be rejected after a bot PR merges, so rebase first: `git fetch origin <branch> && git rebase FETCH_HEAD && git push origin HEAD:<branch>`. When a fetch tool gains a new field, dispatch the fetch on the feature branch (`gh workflow run fetch-activities.yml --ref <branch>`) and squash-merge the resulting bot PR, so the preview shows real data.

## Git operations

For interactive feature development with a human developer, leave staging, commits, and pushes under their control unless explicitly asked. This restriction does not apply to trivial cloud-session tasks (such as blog-post additions) or tasks explicitly requesting PR development; manage Git operations as needed for those tasks. Use a focused commit and preserve the repository's required commit trailers.
