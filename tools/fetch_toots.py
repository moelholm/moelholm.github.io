#!/usr/bin/env python3
"""Refresh the tagged Mastodon collection from the public account statuses endpoint."""

import json
import os
import re
import shutil
import sys
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

import requests

if __package__:
    from .collection_utils import AtomicDirWriter, write_meta_file
else:
    from collection_utils import AtomicDirWriter, write_meta_file


def https_url(value):
    if not isinstance(value, str) or re.search(r'[\s\\\x00-\x1f\x7f]', value):
        return ""
    try:
        url = urlsplit(value)
        if url.scheme == "https" and url.hostname and url.username is None and url.password is None:
            return value
    except ValueError:
        pass
    return ""


class StatusText(HTMLParser):
    """Keep readable text and safe link targets, never remote markup."""

    def __init__(self):
        super().__init__()
        self.parts = []
        self.links = []

    def handle_starttag(self, tag, attrs):
        if tag in {"p", "br", "li", "div"}:
            self.parts.append("\n")
        elif tag == "a":
            href = https_url(dict(attrs).get("href"))
            if href and href not in self.links:
                self.links.append(href)
        elif tag == "img":
            self.parts.append(dict(attrs).get("alt") or "")

    def handle_data(self, data):
        self.parts.append(data)


def fetch_statuses(instance, user_id, tag, limit):
    response = requests.get(
        f"{instance}/api/v1/accounts/{user_id}/statuses",
        headers={"Accept": "application/json"},
        params={"limit": limit, "tagged": tag, "exclude_reblogs": "true"},
        timeout=30, allow_redirects=False,
    )
    if response.status_code != 200:
        raise RuntimeError(f"Mastodon statuses request failed: HTTP {response.status_code}")
    rows = response.json()
    if not isinstance(rows, list) or not all(isinstance(s, dict) for s in rows):
        raise ValueError("Invalid Mastodon statuses response")
    return rows


def status_record(status, tag):
    date = datetime.fromisoformat(status["created_at"].replace("Z", "+00:00"))
    if date.tzinfo is None:
        raise ValueError("Status date lacks timezone")
    parser = StatusText()
    parser.feed(status["content"])
    parser.close()
    text = "\n".join(line.strip() for line in "".join(parser.parts).splitlines() if line.strip())
    return {
        "status_id": status["id"],
        "visibility": "public",
        "date": date.astimezone(timezone.utc).isoformat(timespec="microseconds"),
        "tag": tag,
        "text": text,
        "remote_url": https_url(status.get("url")),
        "hashtags": [t["name"] for t in status.get("tags", []) if isinstance(t.get("name"), str)],
        "links": parser.links,
        "attachments": [
            {"url": url, "label": attachment.get("description") or "View attachment"}
            for attachment in status.get("media_attachments", [])
            if (url := https_url(attachment.get("url")))
        ],
        "favourites_count": int(status.get("favourites_count", 0)),
    }


def sync(site_root, instance, user_id, tags, limit, mode):
    if (not https_url(instance) or not re.fullmatch(r"[0-9]+", user_id)
            or not tags or limit < 1 or mode not in {"global", "per_tag"}):
        raise ValueError("Invalid Mastodon import configuration")

    records, withheld = {}, set()
    for tag in tags:
        for status in fetch_statuses(instance, user_id, tag, limit)[:limit]:
            sid = status.get("id")
            if not isinstance(sid, str) or not re.fullmatch(r"[0-9]+", sid):
                raise ValueError("Invalid Mastodon status ID")
            if (status.get("visibility") != "public" or status.get("reblog") is not None
                    or (status.get("account") or {}).get("id") != user_id):
                withheld.add(sid)
            elif sid not in records:
                records[sid] = status_record(status, tag)

    selected = sorted((r for i, r in records.items() if i not in withheld),
                      key=lambda r: r["date"], reverse=True)
    if mode == "global":
        selected = selected[:limit]
    writer = AtomicDirWriter("fetch_toots", "_toots", site_root)
    writer.prepare()
    try:
        for record in selected:
            # JSON is a YAML mapping. Only one physical line of front matter;
            # no status text ever enters the Jekyll document body.
            data = json.dumps(record, ensure_ascii=False)
            data = re.sub(r"[\x7f-\x9f\u2028\u2029]", lambda m: f"\\u{ord(m[0]):04x}", data)
            filename = f"{record['date'][:10]}-{record['status_id']}.md"
            (writer.tmp_dir / filename).write_text(f"---\n{data}\n---\n", encoding="utf-8")
            writer.increment()
        write_meta_file(writer)
        writer.finalize(allow_empty=True)
    finally:
        if writer.tmp_dir.exists():
            shutil.rmtree(writer.tmp_dir)


def main():
    sync(Path(__file__).resolve().parents[1] / "site",
         (os.getenv("MASTODON_INSTANCE") or "https://mastodon.social").rstrip("/"),
         os.getenv("MASTODON_USER_ID", ""),
         [t.strip() for t in os.getenv("MASTODON_TAGS", "running,ultrarunning,trailrunning").split(",") if t.strip()],
         int(os.getenv("MASTODON_LIMIT", "10")),
         os.getenv("MASTODON_MODE", "global").strip().lower())


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, RuntimeError) as error:
        print(f"Mastodon sync failed ({type(error).__name__}); not publishing.", file=sys.stderr)
        sys.exit(1)
