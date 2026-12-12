import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from html.parser import HTMLParser

from sm_manager.home import external_url, service_cards, ui_config


class Links(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.links = []
        self.tags = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        if tag == "a":
            self.links.append(dict(attrs))


class HomeTests(unittest.TestCase):
    def test_audiobookshelf_uses_the_existing_server_and_one_console_page(self):
        url = "https://books.example:8443/audiobookshelf/"
        config = {"home_links": [
            {"name": "  AudioBookShelf ", "url": url, "category": "Media"},
            {"name": "Other", "url": "https://other.example/", "category": "Media"},
        ]}
        ui = ui_config(config)
        self.assertEqual(ui["audiobookshelf_url"], url)
        self.assertEqual(ui["services"][0]["url"], "/audiobookshelf")
        self.assertEqual(ui["services"][0]["category"], "Media")
        self.assertEqual(ui["services"][1]["url"], "https://other.example/")
        self.assertEqual(Links(service_cards(config)).links[0]["href"], url)

    def test_frame_destination_requires_a_named_https_origin(self):
        for url in ["https://*.example", "https://books.example;script-src", "https://books.example,",
                    "https://user:secret@books.example", "https://books.example:bad", "http://books.example"]:
            ui = ui_config({"home_links": [{"name": "Audiobookshelf", "url": url}]})
            self.assertNotIn("audiobookshelf_url", ui)
            self.assertNotIn("/audiobookshelf", [s["url"] for s in ui["services"]])

    def test_configured_services_and_optional_integrations(self):
        html = service_cards({"home_links": [{"name": "Books", "url": "https://books.example.com", "icon": "headphones", "tone": "amber"}], "printer_url": "https://print.example.com", "dave_port": 18647})
        links = Links(html).links
        self.assertEqual([link["href"] for link in links], ["https://books.example.com", "https://print.example.com", "/planner/tasks", "/#air-quality", "/#faceplate", "#overview"])
        for link in links[:2]:
            self.assertEqual(link["target"], "_blank")
            self.assertEqual(link["rel"], "noopener noreferrer")
            self.assertIn("opens in a new tab", link["aria-label"])
        self.assertTrue(all("target" not in link for link in links[2:]))
        self.assertEqual(len(Links(service_cards({})).links), 3)

    def test_console_directory_uses_public_deployment_urls_and_existing_links(self):
        with TemporaryDirectory() as tmp, patch("sm_manager.home.Path.home", return_value=Path(tmp)):
            root = Path(tmp) / ".config/stapp"
            root.mkdir(parents=True)
            photos = root / "immich-deployment.json"
            docs = root / "paperless-deployment.json"
            photos.write_text(json.dumps({"url": "https://photos.example", "library": "/private"}))
            docs.write_text(json.dumps({"url": "https://docs.example"}))
            items = ui_config({"ovis_enabled": True})["services"]
            by_name = {s["name"]: s["url"] for s in items}
            self.assertEqual(by_name["Immich"], "https://photos.example")
            self.assertEqual(by_name["Documents"], "https://docs.example")
            self.assertEqual(by_name["Notes"], "/notes")
            self.assertEqual(by_name["Artifacts"], "/artifacts")
            self.assertEqual(by_name["Shopping stats"], "/shopping-stats")
            self.assertEqual(by_name["Devices"], "/devices")
            self.assertEqual(by_name["Agents"], "/agents")
            self.assertNotIn("/private", json.dumps(items))
            items = ui_config({"home_links": [{"name": "Pictures", "url": "https://photos.example/"}]})["services"]
            self.assertIn("Pictures", [s["name"] for s in items])
            self.assertTrue({"Immich", "Agents"}.isdisjoint(s["name"] for s in items))
            photos.write_text("{")
            docs.write_text(json.dumps({"url": "javascript:alert(1)"}))
            self.assertTrue({"Immich", "Documents"}.isdisjoint(s["name"] for s in ui_config({})["services"]))

    def test_invalid_links_are_skipped_and_config_text_cannot_become_markup(self):
        invalid = [None, 42, "javascript:alert(1)", "//outside.example", "http://outside.example", "https://", "https://user:secret@example.com", "https://example.com:bad", "https://example.com:99999", "https://example.com\n/path", "https://example.com\\evil"]
        for url in invalid:
            self.assertFalse(external_url(url), url)
        html = service_cards({"home_links": [None, *[{"name": "Invalid", "url": url} for url in invalid], {"name": '<script>alert("bad")</script>', "url": 'https://example.com/?q="&a=1', "description": '<img src=x onerror="bad">', "category": "<b>Bad</b>", "tone": [], "icon": {}}]})
        parsed = Links(html)
        self.assertEqual(len(parsed.links), 4)
        self.assertEqual(parsed.links[0]["href"], 'https://example.com/?q="&a=1')
        self.assertNotIn("script", parsed.tags)
        self.assertNotIn("img", parsed.tags)
        self.assertIn('class="service-card service-slate"', html)
        self.assertEqual(len(Links(service_cards({"home_links": "invalid"})).links), 3)


if __name__ == "__main__":
    unittest.main()
