# Code Review Plugin (GitHub)

Automated code review for GitHub pull requests using a high-effort, recall-biased multi-agent workflow that loads the repo's shiplink skills.

## Command

### `/code-review-github:code-review [owner/repo/pr_number]`

PR Tracker invokes it headless as `/code-review-github:code-review shiplink/shiplink/2043`.

1. Discovers the CLAUDE.md files and shiplink skills that govern the change and loads them as review criteria
2. Reads the PR with `gh pr view` / `gh pr diff` (`--repo owner/repo`, since the working directory is not a GitHub clone)
3. Sizes the diff and derives a finder budget (~`ceil(lines / 150)`, clamped 2–8)
4. Runs 8 independent finder angles (Opus, general-purpose agents), up to 6 candidates each
5. Verifies each candidate with a one-vote, recall-biased pass (CONFIRMED / PLAUSIBLE / REFUTED)
6. Posts the surviving findings (at most 10) as inline review comments via `gh api repos/{owner}/{repo}/pulls/{n}/comments --method POST -f … -F line=…` (one per finding, anchored with `commit_id` = head SHA, `path`, `line`, `side`), or one general "no issues" comment

Comment wording follows `skills/review-comment-style/SKILL.md`.

## Requirements

- `gh` CLI on `PATH`, authenticated through `GH_TOKEN` (PR Tracker passes `AI_REVIEW_GITHUB_TOKEN`, falling back to `GITHUB_TOKEN`)
- The token needs **Pull requests: Read and write** (to post comments), **Contents: Read** and **Metadata: Read** on the reviewed repository
- PR Tracker only allows `gh pr view N --repo owner/repo`, `gh pr diff N --repo owner/repo` and `gh api repos/owner/repo/pulls/N…` / `…/issues/N/comments` for the one PR under review; Edit/Write/Web tools are disallowed
