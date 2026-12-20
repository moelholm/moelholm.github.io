"""Write the site's provider-independent training, history and race files."""
import json
from datetime import date, timedelta

TRAINING_DAYS = 183


def write_training(site, rows, races, today, log=print, *, pending_removals=None, activity_aliases=None):
    recent_from = today - timedelta(days=TRAINING_DAYS - 1)
    target = site / "_data" / "training.json"
    history = site / "training" / "history"
    entries, months = [], {}
    for row in rows:
        day = date.fromisoformat(row["date"])
        if day >= recent_from:
            entries.append(row)
        else:
            months.setdefault(day.strftime("%Y-%m"), []).append(row)

    def write(path, data):
        path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n",
                        encoding="utf-8")

    history.mkdir(parents=True, exist_ok=True)
    for path in history.glob("????-??.json"):
        if path.stem not in months:
            path.unlink()
    for month, activities in months.items():
        write(history / f"{month}.json", activities)
    archive = {"through": (recent_from - timedelta(days=1)).isoformat(), "months": list(months),
               "by_id": {r["id"]: month for month, activities in months.items() for r in activities}}
    if pending_removals:
        archive["pending_removals"] = pending_removals
    if activity_aliases:
        archive["activity_aliases"] = activity_aliases
    target.parent.mkdir(parents=True, exist_ok=True)
    write(target.with_name("training_history.json"), archive)
    write(target.with_name("races.json"), races)
    target.write_text(json.dumps(entries, indent=1, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
    log(f"wrote {len(entries)} recent and {len(rows) - len(entries)} archived training activities")
    return len(rows)
