# Draft: What a crawl audit should store

Status: draft for a later Medium post. Not published. No client is named because this repository does not contain a client engagement.

A consultancy that crawls several sites needs a record of what was requested, what came back, and which rule fired. A single score that claims to be a search engine's opinion is the wrong artifact. Northline keeps the page, the redirect chain, the observed robots directives, and the issue evidence. The score on the printable report is a capped count of those issues. The page says it is not a ranking.

The implementation split matters more than the palette. The website enqueues a job in PostgreSQL. A different process performs the fetch. Restarting the website does not restart the crawler. That is an operational fact, verified by leaving a run in `queued` when the worker is absent, not a slogan.

[PLACEHOLDER: Insert a real client crawl after one exists. Include the origin class, the page limit, the incomplete or completed state, and which rule the client acted on. Do not add traffic or ranking movement unless a connected Search Console property shows it.]

Search Console and analytics stay disconnected in this build. The integrations screen uses a fixture adapter that returns no properties and no metrics. Filling that screen with sample clicks would be a fabricated authorization.

Proposed title: "Store the response, not a pretend visibility score."
Proposed description: "How an SEO consultancy can separate the audit website from the crawler, and why partial crawls should stay visible."
