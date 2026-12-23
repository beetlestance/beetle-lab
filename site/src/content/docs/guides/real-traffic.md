---
title: Build a test from real traffic
description: Turn request counts from your monitoring into a suite with the right mix of requests, rate and data.
sidebar:
  order: 1.5
---

A test tells you most when it sends what your users send. You need a few figures from your
monitoring, such as Grafana, CloudWatch or your load balancer's logs. Beetle Lab does not connect
to them: you, or [your AI agent](/guides/ai-agents/), read the figures and write the suite.

## 1. Collect the figures

Choose a period that includes a normal peak, such as the last seven days, and note for each route:

- the number of requests, by method;
- the requests per second at the busiest minute, for the whole service;
- p95 latency and the share of errors;
- the query parameters and headers that change what the service does.

Some log queries are billed by the amount of data they read. Metrics are usually cheaper, and a
short period is often enough for logs.

## 2. Group the routes

Logs list real addresses, such as `/products/123`. Count them together as one route,
`/products/{id}`. Leave out health checks, static files, bots and scanners. Keep the routes that
make up about 95% of requests, then add any that are rare but heavy.

## 3. Turn counts into weights and a rate

Say the busiest minute had 6,000 requests:

| Route                | Requests | Share | `weight` |
| -------------------- | -------- | ----- | -------- |
| `GET /products/{id}` | 4,200    | 70%   | 70       |
| `GET /search`        | 1,500    | 25%   | 25       |
| `POST /cart`         | 300      | 5%    | 5        |

6,000 requests a minute is 100 a second. That is the `rate`, with `timeUnit` set to `1s`, for
`constant-arrival-rate`, which keeps the pace even when the service slows down. If production
runs four equal copies and you test one, use 25.

Start at the normal rate, then the peak, then use [`ramp-until`](/guides/load-shapes/) to find the
limit.

## 4. Use realistic data

Asking for one product again and again mostly tests your cache. Put a range of IDs in a
[dataset](/guides/datasets/), with popular and rare ones in about the proportion you see in
production, and check that they exist where you test.

Never copy tokens, cookies, email addresses or other personal data out of logs. Use test accounts,
and refer to credentials as [secrets](/reference/configuration/).

## 5. Decide about writes

A `POST`, `PUT`, `PATCH` or `DELETE` changes data and may send messages or charge money. Start with
reads only. Add writes as a separate suite, against an environment and test records meant for it.

## 6. Set the pass rules and record the source

Take the limits from what you measured. If p95 is 180 ms in production, a rule of 250 ms catches a
real slowdown without failing on noise. Add a rule for errors too.

Put where the figures came from in the suite's description, for example "Dashboard: API overview,
1–7 June, busiest minute". Traffic changes, and the next person can then check the mix.

## Check the test against production

Run it once and compare the request mix and p95 with your figures. A test that is much faster than
production usually has too few distinct IDs, an empty database or missing heavy routes. Then
[show the service's memory and CPU](/guides/service-health/) to see why it slows down.
