---
name: Domain failover scope
description: User-approved constraints for integrating domain failover into PDF Genius AI.
---

Domain failover is an additional feature in the existing PDF Genius AI product, not a replacement for its domain-expiry monitor. Preserve the current account authentication and SQLite storage unless the user explicitly approves a storage migration.

**Why:** the user asked to integrate domain rotation as a feature while keeping the existing SaaS project, and did not authorize replacing its storage.

**How to apply:** keep expiry monitoring separate from failover management; do not migrate the database as part of routine feature work.

The earlier product request was automatic switching on country or internet-provider blocking, rather than manual disabling.

**Why:** the user said “remember this is supposed to rotate automatically when a domain is blocked” and clarified “Country or internet-provider block.”

**How to apply:** distinguish country/network blocking from the latest SEO page/post availability requirement below. Server reachability alone does not establish visitor availability, and an unreachable entry address cannot redirect visitors.

The user corrected the gambling-site answer and later clarified: “it will be use for SEO so i know the pages and posts that is not working so i need the automatic rotate.”

**Why:** the latest explicit request supersedes both the mistaken gambling-site selection and the earlier reporting-only selection.

**How to apply:** treat automatic failover for unavailable SEO pages/posts as the current goal, not reporting alone. Establish how failed page URLs map to configured destinations before implementing page-level rotation. Do not infer gambling use from the sample alert.

Telegram must be the main trigger: the user's bot checks for pages and posts that are not working.

**Why:** the user reiterated “let the telegram be the main point i use bot to check for pages and post not working.”

**How to apply:** consume trusted incoming bot reports as the primary automation signal; do not substitute server availability checks or regional probes for that workflow. Keep legacy domain-only reports distinct from precise page-status events.

The reported URL/domain is supplied by the user's checking bot, not manually entered in the Telegram message examples.

**Why:** the user clarified that the bot checks the internet and sends back the unreachable domain, so the URL does not need to be editable.

**How to apply:** keep the report address bot-supplied; only the example reasons need editing. Do not turn the Telegram report guide into a manual URL-entry workflow or confuse it with destination configuration.

This is the user's first setup; they have no actual page/post failure alert beyond the earlier domain-only sample.

**Why:** the user said “this will be the first time the sample i sent before was the only one i have.”

**How to apply:** define and document a first-setup message contract instead of repeatedly asking for unavailable samples or claiming compatibility with unknown bot output. Require explicit full-URL status reports for page automation; backups are the corresponding destinations configured in that group, not guessed paths.

The user describes the expected rotation workflow as receiving a Telegram message, checking whether the reported domain is in use, recording it as blocked with a reason, and rotating automatically.

**Why:** the user asked whether this was the original setting and where to add the bot or group ID.

**How to apply:** distinguish incoming block reports from outgoing Telegram alerts. Confirm the report format and trusted source before implementing message-triggered changes; do not substitute regional probes for this workflow without resolving the intended behavior.

The Telegram block-report source is a group and must be configurable so the user can change it later.

**Why:** the user selected a Telegram group and said settings should work with “any telegram i want just in case i want to change it.”

**How to apply:** do not hardcode a source group or assume the message sender is human; the user has not identified who posts the reports. Reconfigure trusted-source validation when changing groups.

Use a dedicated receiving bot rather than reusing the bot read by the original script.

**Why:** the user selected “Use a dedicated bot.”

**How to apply:** keep incoming-report bot setup separate from outgoing alerts and avoid competing readers on an existing bot.

The target countries are India, Indonesia, Vietnam and Malaysia, and countries must be selectable.

**Why:** the user named these four countries and said “make it country have to be selected.”

**How to apply:** provide explicit per-group country selection rather than assuming one global location. Do not present saved country preferences as active regional detection without real regional measurements.

Domain failover must not be available to Free-plan accounts. The demo is for previewing the Pro feature, not evidence that Free users should have access.

**Why:** the user explicitly corrected the Free-plan entitlement: “free plan should not have access.”

**How to apply:** enforce Pro access in the UI, management API, public-link owner eligibility, and scheduled checks. Keep administrator access and use a Pro demo account for preview.

The user wants visitors to enter through their own entry domain, not only the app's generated `/r/` link.

**Why:** the user selected “My own entry domain” when asked which entry address visitors should use.

**How to apply:** include custom entry-domain configuration and ownership verification in failover work; distinguish preview configuration from a live domain connection. Do not publish or change DNS without approval.

Leave the entry-domain setting blank by default so the user can enter it themselves.

**Why:** the user said “leave it blank i will do it on my own.”

**How to apply:** do not prefill or choose a hostname for them. A saved hostname is only draft configuration until ownership, hosting and DNS are connected.

The editable project was prepared as a clean copy without the original SQLite database or `.env`; the user approved removing the raw ZIP uploads. Existing accounts and data from those archives are intentionally not present.

**Why:** the user selected a sanitized project copy and approved removing both raw uploads.

**How to apply:** treat the current project as a fresh environment; do not attempt to restore account data or secrets from the removed archives.
