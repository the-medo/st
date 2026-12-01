"""Pure email address handling shared by the importer and its verification."""

from email.utils import getaddresses
import re


def canonical_address(address):
    address = address.strip().lower()
    if "@" not in address:
        return address
    local, domain = address.rsplit("@", 1)
    if domain in {"gmail.com", "googlemail.com"}:
        return local.split("+", 1)[0].replace(".", "") + "@gmail.com"
    return address


def address_domain(address):
    if "@" not in address:
        return None
    try:
        domain = address.rsplit("@", 1)[1].rstrip(".").encode("idna").decode().lower()
    except UnicodeError:
        return None
    if len(domain) > 253 or "." not in domain:
        return None
    labels = domain.split(".")
    if any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", x) for x in labels):
        return None
    return domain


def correspondence_domain(sender, recipients, cc, own_addresses):
    """Incoming: From domain. Outgoing: first external To, then Cc domain.

    Domains are kept exact, including subdomains; never guess a public suffix.
    A message to multiple organizations uses its first external recipient.
    """
    own = {canonical_address(a) for a in own_addresses}
    parsed_sender = getaddresses([sender])
    sender = parsed_sender[0][1] if parsed_sender else sender
    if canonical_address(sender) in own:
        for _, address in getaddresses(list(recipients) + list(cc)):
            if canonical_address(address) not in own:
                domain = address_domain(address)
                if domain:
                    return domain
    return address_domain(sender) or "unknown-sender"
