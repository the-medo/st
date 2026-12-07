# Devices

Owned devices (electronics, appliances, music gear, furniture) are listed with `list_devices(q=..., category=..., status=...)`. Read one with `get_device(id=...)` before answering: it returns purchase date, shop, price, warranty end, serial number, location, linked Paperless documents and the full text of the device's note. Answer from those facts and the note; say when a fact is not recorded rather than guessing. Rented devices (status `rented`) belong to the lender.

The note's personal section, below the "Device details" line, holds setup notes, fixes and earlier answers. To remember a new fix or answer, edit that note with `save_note` using its current version and keep the existing text. Never edit the managed "Device details" section; change device fields with `save_device` and the current version instead.

Linked documents are in Paperless; give their links. This assistant cannot read manual text or upload files. For a question that needs the manual itself, or to add a new device from a product link, start a project task in the S.T. project, which has the devices skill.
