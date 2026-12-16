#!/usr/bin/env python3
"""Reconcile training, races and race tracks from the public Strava activities."""
from __future__ import annotations

import os
import sys
import traceback
from pathlib import Path
from tempfile import TemporaryDirectory

if __package__:
    from .collection_utils import replace_paths
    from .strava_publication import is_public
    from .strava_routes import race_activity_ids, sync_routes
    from .strava_training import fetch_since, sync_training
else:
    from collection_utils import replace_paths
    from strava_publication import is_public
    from strava_routes import race_activity_ids, sync_routes
    from strava_training import fetch_since, sync_training

OUTPUTS = ("_data/training.json", "_data/training_history.json", "_data/races.json", "training/history",
           "assets/race-tracks", "_data/routes")


def sync(token, root, token_expires_at=None):
    # Exhaust pagination even across short pages. The same fresh audience snapshot
    # governs training, races and all GPS lookups.
    quota = {}
    activities = [a for a in fetch_since(token, 0, print, quota) if is_public(a)]
    with TemporaryDirectory(dir=root, prefix=".strava-sync-") as work:
        stage = Path(work)
        def refresh_routes():
            sync_routes(root, activities, token, output_root=stage, quota=quota)

        sync_training(token, stage, activities=activities, previous_site=root / "site",
                      race_ids=race_activity_ids(activities), token_expires_at=token_expires_at,
                      quota=quota, refresh_routes=refresh_routes)
        for directory in ("assets/race-tracks", "_data/routes"):
            (stage / "site" / directory / ".gitkeep").touch()
        replace_paths([(stage / "site" / p, root / "site" / p) for p in OUTPUTS], stage)


def main():
    token = os.environ.get("STRAVA_ACCESS_TOKEN")
    if not token:
        print("STRAVA_ACCESS_TOKEN is required", file=sys.stderr)
        return 2
    try:
        # Unix time the token expires; the detail sync stops before then so a long backfill keeps its progress.
        expires_at = int(os.environ.get("STRAVA_TOKEN_EXPIRES_AT") or 0) or None
        sync(token, Path(__file__).resolve().parents[1], expires_at)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
        # A CDN URL or provider response can contain identifying details.
        # Only the code location is logged, never the message.
        frame = traceback.extract_tb(error.__traceback__)[-1]
        print(f"Strava sync failed ({type(error).__name__} at {Path(frame.filename).name}:{frame.lineno}); not publishing.",
              file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
