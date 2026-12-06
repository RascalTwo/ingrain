# Sign in with Cognito's managed login

Status: Accepted, 2026-12-06

## Context and Problem Statement

Signed-in learners keep their review history and decks on the server, and decks can hold real people's names and photos, so access must be per person, not per shared secret. r2-drill's old sync used a secret 32-hex "sync code" in the URL: whoever had the link was you, and decks never synced because a link wasn't good enough to guard them.

## Decision

Sign-in is an Amazon Cognito user pool (Essentials tier) in the home lab's AWS account, defined in OpenTofu in `infra/`: email sign-up with verification, Cognito's managed login page on a free prefix domain, and a public app client using the authorization-code flow with PKCE (no client secret). The page reads the client id and login domain from the server's `/config.json`; with no config it stays browser-only. The server verifies access tokens with `aws-jwt-verify` and keys every row by the token's `sub`, so no route accepts a user id from the request.

Signed out, progress stays in the browser (Export/Import still move it). The secret sync links are gone. The first time an account meets a deck in a browser that holds reviews it lacks, the page asks before adding them ("This browser has N reviews not in your account. Add them?"), since they may be someone else's.

Accepted trade-offs: a dependency on AWS for sign-in (pennies a month at this scale), Cognito's own look on the login page, and no account deletion in v1.

## Alternatives Considered

- Keep secret sync links: no accounts to run, but a link is a bearer credential that leaks through chat and history, and it can't guard decks.
- A self-hosted identity provider on the lab (Authelia, Keycloak, or passwords in the app): no AWS, but password storage, resets and email delivery become the lab's to run and secure.
- Social sign-in only (Google): no password at all, but ties every learner to one provider; can be added to the Cognito pool later.

## More Information

- Pool `us-east-2_HoSD2gFUl`, domain `https://ingrain-rascaltwo.auth.us-east-2.amazoncognito.com`. OpenTofu state is local and gitignored, as in the homelab repo; if lost, `tofu import` the pool, domain and client.
- Revisit if more than a handful of people sign up (Essentials pricing) or if account deletion becomes a requirement.
