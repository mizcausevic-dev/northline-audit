# Activity events

Northline does not load Google Tag Manager or send these names to GA4. They are rows in `activity_log` for the organization. Adding a container later should reuse these names rather than invent new ones.

| Action | When it is written | Parameters in `detail` |
|---|---|---|
| `tool_complete` | The first time someone opens the issue list of a terminal run | `runId`, `content_type=issue_list` |
| `self_serve_cta_click` | CSV export or printable report | `cta_target` of `issues_csv`, `pages_csv`, or `printable_report`, plus `runId` |
| `content_engagement_click` | Page inspector or compare view | `cta_target` of `page_inspector` or `compare` |

Other rows (`project.created`, `crawl.queued`, `crawl.finished`, `project.domain_verified`, `issue.remediation_updated`) are operational history, not the canonical analytics dictionary.

Consent mode is not configured because no advertising or analytics tag is present. `/privacy` names the stored categories and says when `PRIVACY_CONTACT` is unset. Do not describe these rows as a GA4 property.
