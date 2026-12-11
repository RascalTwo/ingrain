# Trace LLM calls to Phoenix

Status: Accepted, 2026-12-11

## Context and Problem Statement

With the AI judge, Ingrain calls language models in production. Joseph wants every app on the home lab that calls an LLM to report its calls in one place, to debug them and to track usage and cost per app, user and session (for local models, time on the GPU), so he can later decide limits. He does not want that tool to be an app's database or run evals.

## Decision

Ingrain sends OpenTelemetry traces with OpenInference attributes to a self-hosted Arize Phoenix on the NAS, over OTLP/HTTP protobuf (`PHOENIX_URL/v1/traces`; Phoenix does not take JSON). Each judge task is a CHAIN span tagged `session.id`, `user.id` and `metadata.app = "ingrain"`; each model call under it is an LLM span with model name, token counts and, for Claude, cost. Spans are batched and sent in the background, so Phoenix being down loses traces but never a judgement. Without `PHOENIX_URL` nothing is traced; `PHOENIX_API_KEY` is sent as a bearer token when Phoenix has auth on, as it does by default. Ingrain's own data (suggested versus picked rating) stays in Ingrain's database.

## Alternatives Considered

- Langfuse: ready-made per-user cost dashboards, but a heavier stack to run on the NAS. Both read the same OpenTelemetry traces, so moving later changes the URL, not the instrumentation.
- Phoenix hosted by Arize: nothing to run, but learners' cards and answers would leave the lab.
- A judgements table only: answers "which step judged, how fast" for Ingrain alone, with no shared view across apps.

## More Information

- Dependencies: `@opentelemetry/api`, `sdk-trace`, `resources`, `exporter-trace-otlp-proto` (the 3.x line, which renamed `sdk-trace-base` to `sdk-trace`).
- Phoenix's compose app is in the homelab repo; it is reachable on the tailnet only.
