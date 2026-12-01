"""Adapt one upstream mail hook without modifying the installed application.

Paperless has no domain correspondent source. This adapter is scoped to rule IDs
explicitly enabled by the operator. Recheck its integration test on upgrades.
"""

import inspect
import os

from django.apps import AppConfig


class DomainMailConfig(AppConfig):
    name = "domain_mail"

    def ready(self):
        from documents.models import Correspondent
        from paperless_mail.mail import MailAccountHandler
        from .routing import correspondence_domain

        rule_ids = {int(x) for x in os.environ.get("ST_PAPERLESS_DOMAIN_RULE_IDS", "").split(",") if x}
        if not rule_ids:
            return
        original = MailAccountHandler._get_correspondent
        if getattr(original, "_domain_mail_adapter", False):
            return
        if tuple(inspect.signature(original).parameters) != ("self", "message", "rule"):
            raise RuntimeError("Paperless mail hook changed; review domain_mail before upgrading")
        aliases = [x.strip() for x in os.environ.get("ST_PAPERLESS_OWN_ADDRESSES", "").split(",") if x.strip()]

        def get_correspondent(fetcher, message, rule):
            if rule.pk not in rule_ids:
                return original(fetcher, message, rule)
            domain = correspondence_domain(
                message.from_, message.to, message.cc,
                [rule.account.username, *aliases],
            )
            return Correspondent.objects.get_or_create(
                name=domain,
                defaults={"owner_id": rule.owner_id, "matching_algorithm": Correspondent.MATCH_NONE},
            )[0]

        get_correspondent._domain_mail_adapter = True
        MailAccountHandler._get_correspondent = get_correspondent
