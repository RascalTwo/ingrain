# Host Ingrain on the home lab

Status: Accepted, 2026-12-06

## Context and Problem Statement

The player (then r2-drill) was a static page on GitHub Pages, and its optional history sync was a Lambda + DynamoDB stack in a Source Allies AWS account. Joseph wanted nothing personal on Source Allies infrastructure, so the stack was deleted (it held only 12 test rows) and the page went browser-only. The app then needed a new home for a backend that keeps each learner's review log and, newly, their decks, behind a login.

## Decision

Ingrain is one full-stack app on the home lab: a Node 24 server (Hono + `@hono/zod-openapi`) that serves the built page and the API, in one public image on ghcr.io, run by the NAS's compose apps behind Lightsail front (Caddy) over Tailscale at `ingrain.rascaltwo.com`. Data is one SQLite file (`node:sqlite`, so no native module) in the app's ZFS dataset, covered by the lab's daily snapshots. CI builds the image, moves `:latest` only after the checks pass, and sends the lab's signed deploy notice.

Accepted trade-offs: the app is down when the home lab is (no SLA, one disk, no offsite backup in v1), and its upkeep (image updates, monitors) is the lab's. Only Cognito lives in AWS.

## Alternatives Considered

- GitHub Pages + a serverless backend in Joseph's personal AWS account (Lambda, DynamoDB, ~$0.05/month): nothing to keep running, but two deploy targets, two stacks of infrastructure code, and no reuse of the lab's existing deploy path. Rejected for the lab's $0 extra cost and one place to look.
- Keep the page browser-only, with Export/Import as the only way to move history: no backend at all, but no sign-in, no history on a second device without files, and nowhere to keep decks.

## More Information

- Cost research: personal AWS serverless ~$0.05/month; home lab $0 extra since Lightsail front already exists.
- Lab side (compose app, deployer case, Caddy block, Uptime Kuma monitors) lives in the homelab repo under `nas-apps/ingrain`.
- Revisit if the lab's uptime becomes a problem for learners other than Joseph, or if decks need offsite backup.
