---
"@namzu/sdk": patch
---

Fix cron weekday steps that start at or reach `7` so they match Sunday. For example, `0 0 * * 7/1` now runs every Sunday at midnight in the schedule's time zone.
