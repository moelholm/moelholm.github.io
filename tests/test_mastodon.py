import json
import os
import shlex
import shutil
import subprocess
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from tools import fetch_toots as toots


def status(sid, **updates):
    return {
        "id": str(sid), "visibility": "public", "account": {"id": "42"},
        "created_at": "2026-01-01T10:00:00Z", "content": "<p>Public update</p>",
        "url": f"https://social.example/@runner/{sid}", **updates,
    }


class PublicTootsTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).parent / f".mastodon-{uuid.uuid4().hex}"
        self.root.mkdir()
        self.addCleanup(shutil.rmtree, self.root)
        self.collection = self.root / "blog_collections/_toots"

    def sync(self, *pages, mode="global"):
        with patch.object(toots, "fetch_statuses", side_effect=pages):
            toots.sync(self.root, "https://social.example", "42",
                       [f"tag{i}" for i in range(len(pages))], 20, mode)

    def test_only_explicitly_public_own_statuses_even_across_tags(self):
        missing = status(1)
        del missing["visibility"]
        rows = [missing, status(2, visibility="private"), status(3, visibility="unlisted"),
                status(4, visibility="direct"), status(5, account={"id": "9"}),
                status(6, reblog={"id": "7"}), status(8), status(9)]
        for mode in ("per_tag", "global"):
            with self.subTest(mode=mode):
                self.sync(rows, [status(8, visibility="private"), status(9)], mode=mode)
                self.assertEqual(sorted(p.name for p in self.collection.iterdir()),
                                 ["2026-01-01-9.md", "meta.md"])

    def test_write_only_data_not_document_source_or_downloads(self):
        self.sync([status(1, content='<p>{{ site.title }} &amp; **text**</p>'
                          '<p><a href="https://example.org/a?x=1&amp;y=2">More</a></p>',
                          media_attachments=[{"url": "https://example.org/photo", "description": 'Photo "1"\n🏃'},
                                             {"url": "file:unavailable"}])])
        content = (self.collection / "2026-01-01-1.md").read_text().splitlines()
        self.assertEqual([content[0], *content[2:]], ["---", "---"])
        record = json.loads(content[1])
        self.assertEqual(record["text"], "{{ site.title }} & **text**\nMore")
        self.assertEqual(record["links"], ["https://example.org/a?x=1&y=2"])
        self.assertEqual(record["attachments"], [{"url": "https://example.org/photo", "label": 'Photo "1"\n🏃'}])
        self.assertFalse((self.root / "assets").exists())

    def test_failed_tag_preserves_snapshot_but_authoritative_empty_withdraws_it(self):
        self.sync([status(1)])
        before = {p.name: p.read_bytes() for p in self.collection.iterdir()}
        with self.assertRaises(RuntimeError):
            self.sync([status(2)], RuntimeError("unavailable"))
        self.assertEqual({p.name: p.read_bytes() for p in self.collection.iterdir()}, before)
        self.sync([], [status(1, visibility="private")])
        self.assertEqual([p.name for p in self.collection.iterdir()], ["meta.md"])

    def test_invalid_filenames_fail_before_publication(self):
        with self.assertRaises(ValueError):
            self.sync([status(2), status("not-a-numeric-id")])
        self.assertFalse(self.collection.exists())

    @unittest.skipUnless(os.environ.get("TEST_JEKYLL"), "requires bundled Jekyll")
    def test_jekyll_renders_public_status_as_literal_text_on_both_pages(self):
        source = Path(__file__).resolve().parents[1] / "site"
        self.sync([status(19, content='<p>{{ site.title }} &lt;sample&gt; **bold** 🏃</p>'
                          '<a href="https://example.org/a?x=1&amp;y=2">Details</a>')])
        for name in ("_config.yml", "index.md", "toots.html"):
            shutil.copyfile(source / name, self.root / name)
        with (self.root / "_config.yml").open("a") as config:
            config.write("\ntime: 2026-03-01 10:00:00 +0000\n")
        for year in (2026, 2027):
            (self.root / f"race_calendar_{year}.md").write_text("---\nraces: []\n---\n")
        shutil.copytree(source / "_includes", self.root / "_includes")
        # Exercise the actual templates and Markdown pipeline, without the
        # production dataset, network requests or unrelated platform includes.
        (self.root / "_includes/platform_data.html").write_text("")
        (self.root / "_layouts").mkdir()
        (self.root / "_layouts/default.html").write_text("{{ content }}")
        build = self.root / "_site"
        subprocess.run([*shlex.split(os.environ["TEST_JEKYLL"]), "build",
                        "--source", str(self.root), "--destination", str(build)],
                       cwd=source, check=True)
        for page in ("index.html", "toots/index.html"):
            html = (build / page).read_text()
            self.assertIn("{{ site.title }} &lt;sample&gt; **bold** 🏃", html)
            self.assertIn("toot-19", html)
        self.assertIn('href="https://example.org/a?x=1&amp;y=2"',
                      (build / "toots/index.html").read_text())
