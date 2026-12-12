---
name: site-build-validation
description: "Validate Jekyll site builds and pull-request previews, and handle PR review feedback. Use when testing the site, investigating a failed preview, verifying a pushed change, or after any push to a pull request."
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
   The build job runs Python publication checks, JavaScript unit tests, and Playwright on mobile and desktop. It uploads a static ZIP without deployment credentials. After that workflow succeeds, `.github/workflows/publish-preview.yml` on the default branch publishes the ZIP on a fresh runner. Check both jobs before reporting deployment success.
3. If a local Ruby version is incompatible with the locked gems, do not change `Gemfile.lock` just to make local validation pass. Prefer the PR action when the change is pushed. If immediate local build validation is useful, use an ephemeral Ruby 3.1 container, check `docker info` first, and mount the repository without changing dependency manifests.
4. When a user has asked to publish changes to an existing PR, push the requested branch update and wait for its PR preview check. Use `gh pr checks <number> --watch`; if no checks are reported yet, inspect `gh run list --branch <branch>` and retry after the workflow appears.
5. If the PR preview run ends as `action_required` (workflow approval), rerun it with `gh run rerun <run-id>` before judging the change.
6. Report build or deployment success only after the relevant command or PR check has completed successfully. If a check fails or remains pending, state that plainly and include the failing or pending check.
7. Handle PR feedback without being asked; see the next section.

## PR feedback

After every push to a PR you opened or updated, and before reporting a PR as ready, check for review feedback and act on it automatically. Never wait for the requester to point it out.

1. List the unresolved review threads, including those from automated reviewers:
   ```bash
   gh api graphql -f query='{repository(owner:"OWNER",name:"REPO"){pullRequest(number:N){reviewThreads(first:100){nodes{id isResolved comments(first:10){nodes{author{login} path line body}}}}}}}'
   ```
   Also read `gh pr view N --comments` for general comments and review summaries.
2. For each valid point, fix it on the PR branch, add or adjust a test that fails without the fix, run the relevant checks, and push.
3. Reply in the thread with the fixing commit and how it was verified, then resolve the thread (`resolveReviewThread`). If a point is not valid, reply with the reason instead of changing the code, and leave it for the requester.
4. Request a new review where available (`gh pr edit N --add-reviewer copilot-pull-request-reviewer`), and repeat until no unresolved valid threads remain and the checks are green.
5. Mention the handled feedback briefly when reporting the PR status.

## Local build and e2e pitfalls

- Local build in a container: `docker run --rm -v "$PWD":/src -w /src/site ruby:3.1 bash -c "bundle config set --local path vendor/bundle; bundle install; bundle exec jekyll build --drafts --future"`, then `git checkout site/Gemfile.lock` to drop the lockfile churn.
- The e2e server (Python `http.server`) cannot serve extensionless post URLs that GitHub Pages resolves, so e2e tests must not click through to blog posts. Font Awesome is not served, so icons are invisible in test screenshots.
- For one-off visual checks, write a temporary spec (for example `tests/e2e/zz-shots.spec.js`) that saves screenshots, and delete it afterwards.
- Add an e2e test for every bug fixed or feature added, and confirm the test fails without the change.

## Data refresh and previews

Use fixtures for PR checks. Production fetch jobs run only from `master`; never dispatch unmerged code with production credentials. After merge, verify the next scheduled sync and its generated-data PR.

## Git operations

For interactive feature development with a human developer, leave staging, commits, and pushes under their control unless explicitly asked. This restriction does not apply to trivial cloud-session tasks (such as blog-post additions) or tasks explicitly requesting PR development; manage Git operations as needed for those tasks. Use a focused commit and preserve the repository's required commit trailers.
