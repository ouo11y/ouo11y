# 2026-12-04: inventory, GC plan, paid-beta checklist

## Done
- Inventory of what the post-MVP stack superseded: rum-api, the MVP plugin and the `grafana` image, the `ouoreplay` receiver / exporter, rum-api e2e and conformance suites, plugin-only quickstarts, MVP onboarding guides (`examples/fast-tracked`, `tiny-shop`), vendor capture harnesses, `docs/operations` bodies on rum-api, `mvp.md` / `roadmap.md`, dead `kb-archive` entries, 20 open PRs and 23 remote branches without an open PR.
- Found PR #208 (remove rum-api, the MVP plugin and the MVP replay path): open since 2026-11-15, all checks green, mergeable on today's main, no review, author session gone. Adopted as GC1 instead of redoing it; reviewer session `review-208` started.
- `project/tracker/checklist.md` rewritten as the paid-beta list: workstreams (clean-up, kit, demo, SDK releases per platform, website and docs, bridge, platform), GC1 to GC9 as the GC plan, open items kept with their ids, new items N93 to N118, a "Closed by this rewrite" section with the reason for each closure. The old file stays in git history (`git show 8cc1a3fc:project/tracker/checklist.md`). Business lines (prospects, pitch kit, contract templates) are not carried over.
- Founder decisions written to the shared notes folder (`beta-cleanup-gc-decisions.md`) and asked through the main session: client deployments on rum-api / plugin, closing 9 stale PRs, deleting branches, deleting the capture harnesses and MVP guides.

## Verified
- Each "done" in the closed list checked against `git log origin/main` (PR numbers) or the code (browser 0.4 `transport/retry.ts` retries only 429 and 502–504, so N88 is closed; consent in `sdk/browser/src`).
- Native `:4319/v1/replay/chunks` uploaders still in `sdk/ios` and `sdk/android` (grep): kept as N105, blocking those releases.
- lychee offline on the tree.

## Left
- GC1 review and the founder's merge; GC2 to GC9 after the founder's answers, one PR at a time.
- My checklist PR conflicts with #208's checklist hunk; whichever merges second is rebased (mine is mine to rebase; #208's checklist edits are already folded into this rewrite).

## Next agent must know
- Never delete published images, tags, releases or chart versions: deployments pin them.
- `claude/plugin-bff-player-3a00ee` and `claude/clearance-idp-groups-f56458` stay (ADR-0025 keeps them for the record).
