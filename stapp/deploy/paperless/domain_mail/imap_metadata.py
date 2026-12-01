"""Read attachment metadata in batches over Paperless's existing IMAP connection."""

from email import message_from_bytes
from pathlib import Path
import sys


def _mime_header(name, value, parameters):
    header = name + b": " + value
    for key, val in zip((parameters or ())[::2], (parameters or ())[1::2]):
        if isinstance(key, bytes) and isinstance(val, bytes):
            val = val.replace(b"\\", b"\\\\").replace(b'"', b'\\"')
            header += b"; " + key + b'="' + val + b'"'
    return header + b"\r\n"


def body_attachments(body):
    from imap_tools.message import MailAttachment
    if not body:
        return
    if isinstance(body[0], list):
        for part in body[0]:
            yield from body_attachments(part)
        return
    kind, subtype = body[0].upper(), body[1].upper()
    disposition_index = 9 if kind == b"TEXT" else 8
    if kind == b"MESSAGE" and subtype == b"RFC822":
        disposition_index = 11
    disposition = body[disposition_index] if len(body) > disposition_index else None
    if disposition and disposition[0].upper() == b"ATTACHMENT":
        raw = _mime_header(b"Content-Type", body[0] + b"/" + body[1], body[2])
        raw += _mime_header(b"Content-Disposition", disposition[0], disposition[1])
        # Use exactly the attachment filename decoder used by Paperless.
        attachment = MailAttachment(message_from_bytes(raw + b"\r\n"))
        if attachment.filename:
            yield {"filename": attachment.filename,
                   "headers": [{"name": "Content-Disposition", "value": "attachment"}]}
    if kind == b"MESSAGE" and subtype == b"RFC822" and len(body) > 8:
        from imapclient.response_types import BodyData
        yield from body_attachments(BodyData.create(body[8]))


def messages(account, query, expected_ids, label_id, folder, progress):
    tools_dir = Path("/usr/src/paperless/data/mail-tools")
    sys.path.insert(0, str(tools_dir))
    from imapclient.response_parser import parse_fetch_response
    from imap_tools import MailMessage
    from paperless_mail.mail import get_mailbox, mailbox_login

    with get_mailbox(account.imap_server, account.imap_port, account.imap_security) as mailbox:
        mailbox_login(mailbox, account)
        all_mail = next(f.name for f in mailbox.folder.list() if "\\All" in f.flags)
        mailbox.folder.set(all_mail, readonly=True)
        uids = mailbox.uids('X-GM-RAW "' + query.replace('"', '\\"') + '"')
        seen = set()
        for offset in range(0, len(uids), 50):
            status, raw = mailbox.client.uid("FETCH", ",".join(uids[offset:offset + 50]),
                "(UID X-GM-MSGID X-GM-LABELS BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO CC)])")
            if status != "OK":
                raise RuntimeError("IMAP metadata fetch failed")
            for result in parse_fetch_response(raw).values():
                mid = format(result[b"X-GM-MSGID"], "x")
                if mid not in expected_ids:
                    continue
                seen.add(mid)
                header = result[b"BODY[HEADER.FIELDS (FROM TO CC)]"]
                message = MailMessage.from_bytes(header)
                labels = result.get(b"X-GM-LABELS", ())
                yield {"id": mid, "labelIds": [label_id] if folder.encode() in labels else [],
                       "payload": {"headers": [
                           {"name": "From", "value": message.from_},
                           {"name": "To", "value": ", ".join(message.to)},
                           {"name": "Cc", "value": ", ".join(message.cc)}],
                           "parts": list(body_attachments(result[b"BODYSTRUCTURE"]))}}
            progress(len(seen), len(expected_ids))
        if seen != expected_ids:
            raise RuntimeError(f"IMAP scan missing {len(expected_ids - seen)} Gmail messages; rescan before labeling")
