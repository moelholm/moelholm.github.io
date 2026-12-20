"""Build strength-session details from the public training cache, without touching it."""
import argparse
import hashlib
import json
import re
from pathlib import Path


MARKER = re.compile(r"logged\s+with\s+(?:https?://)?(?:www\.)?hevyapp\.com/?", re.I)
NUMBER = r"\d+(?:[.,]\d+)?"


def number(text):
    return float(text.replace(",", "."))


def parse_set(index, text):
    result = {"number": index}
    if tag := re.search(r"\s*\[(warm[- ]?up|drop|failure)\]$", text, re.I):
        label = tag[1].lower()
        result["type"] = "warm-up" if label.startswith("warm") else label
        text = text[:tag.start()].strip()
    if effort := re.search(rf"\s*@\s*({NUMBER})\s*rpe$", text, re.I):
        result["rpe"] = number(effort[1])
        if result["rpe"] > 10:
            return None
        text = text[:effort.start()].strip()
    weight = re.fullmatch(rf"(-?{NUMBER})\s*(kg|lbs?)\s*([x×-])\s*(.+)", text, re.I)
    if weight:
        result.update(weight=number(weight[1]), weightUnit=weight[2].lower().replace("lbs", "lb"))
        text = weight[4]
        if weight[3] != "-":
            reps = re.fullmatch(r"(\d+)(?:\s+reps?)?", text, re.I)
            return dict(result, reps=int(reps[1])) if reps else None
    if not weight and (reps := re.fullmatch(r"(\d+)\s*reps?", text, re.I)):
        return dict(result, reps=int(reps[1]))
    if dist := re.fullmatch(rf"({NUMBER})\s*(km|mi|m)(?:\s+in\s+(.+))?", text, re.I):
        result.update(distance=number(dist[1]), distanceUnit=dist[2].lower())
        if not dist[3]:
            return result
        text = dist[3]
    if duration := re.fullmatch(r"(\d+)\s*(s|sec|min)", text, re.I):
        return dict(result, seconds=int(duration[1]) * (60 if duration[2].lower() == "min" else 1))
    if clock := re.fullmatch(r"(\d+):([0-5]\d)(?::([0-5]\d))?", text):
        seconds = 0
        for part in clock.groups():
            if part is not None:
                seconds = 60 * seconds + int(part)
        return dict(result, seconds=seconds)
    return None


def parse(description):
    lines = [line.strip() for line in description.splitlines()]
    markers = [i for i, line in enumerate(lines) if MARKER.fullmatch(line)]
    if len(markers) > 1:
        return {"status": "unparsed", "exercises": []}
    start = markers[0] if markers else -1
    exercises = []
    candidate = None
    closing_quote = None
    parsed = unread = 0
    for line in lines[start + 1:]:
        if closing_quote:
            if line.endswith(closing_quote):
                closing_quote = None
            continue
        if line.startswith(('"', '“')):
            end = '”' if line[0] == '“' else '"'
            if not line[1:].endswith(end):
                closing_quote = end
            continue
        if not line:
            continue
        if not (prefix := re.match(r"set\s*(\d+)\b", line, re.I)):
            candidate = line
            continue
        index = int(prefix[1])
        if candidate and (not exercises or index == 1):
            exercises.append({"name": candidate, "sets": []})
        candidate = None
        value = re.fullmatch(r"\s*[:：]\s*(.*)", line[prefix.end():])
        entry = parse_set(index, value[1]) if value and exercises else None
        if exercises:
            exercises[-1]["sets"].append(entry or {"raw": line})
        if entry:
            parsed += 1
        else:
            unread += 1
    if not exercises and start == -1:
        return None
    return {"status": "unparsed" if not parsed else "partial" if unread else "parsed", "exercises": exercises}


def external_kg(name, s):
    if s.get("weight", 0) <= 0 or "reps" not in s or re.search(r"\bassisted\b", name, re.I):
        return None
    return s["weight"] * (0.45359237 if s["weightUnit"] == "lb" else 1)


def working_totals(workout):
    working = [(exercise["name"], s) for exercise in workout["exercises"]
               for s in exercise["sets"] if s.get("type") != "warm-up"]
    loads, lifts = [], {}
    for name, s in working:
        kg = external_kg(name, s)
        if kg is None:
            continue
        reps = s["reps"]
        loads.append(kg * reps)
        if reps < 1:
            continue
        values = {"weight": kg, "volume": kg * reps}
        if reps <= 10:
            values["estimate"] = kg if reps == 1 else kg * (1 + reps / 30)
        best = lifts.setdefault(name, {})
        for metric, value in values.items():
            if metric not in best or value > best[metric]["kg"]:
                best[metric] = {"kg": value, "set": s}
    return {"sets": len(working), "kg": sum(loads) if loads else None, "lifts": lifts}


def strength_digest(row):
    if row.get("public") is not True or row.get("sport") not in ("strength", "workout"):
        return None
    text = row.get("description") or row.get("text")
    if not text:
        return None
    # Ordinary Garmin notes can also describe planned sets.
    if row.get("source") == "garmin" and not any(MARKER.fullmatch(line.strip()) for line in text.splitlines()):
        return None
    return hashlib.sha256(text.encode()).hexdigest()


def build(source, destination, cache_path):
    # Invalidate derived results on any parser change, without a manual schema-version bump.
    version = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
    previous = cache.get("results", {}) if cache.get("version") == version else {}
    results, months, dates = {}, {}, {}
    for path in [source / "_data/training.json", *sorted((source / "training/history").glob("????-??.json"))]:
        for row in json.loads(path.read_text()):
            digest = strength_digest(row)
            if not digest:
                continue
            month = row["date"][:7]
            if not re.fullmatch(r"\d{4}-\d{2}", month):
                raise ValueError(f"Invalid activity month in {path}")
            entries = months.setdefault(month, {})
            if digest not in results:
                text = row.get("description") or row.get("text")
                results[digest] = previous[digest] if digest in previous else parse(text)
            if results[digest] is not None:
                dates[str(row["id"])] = row["date"]
                entries[str(row["id"])] = {"digest": digest, "workout": results[digest]}
    destination.mkdir(parents=True, exist_ok=True)
    summaries = destination / "summary"
    summaries.mkdir(exist_ok=True)
    records = {}
    for month, entries in months.items():
        (destination / f"{month}.json").write_text(json.dumps(entries, separators=(",", ":"), allow_nan=False))
        totals = {entry["digest"]: working_totals(entry["workout"]) for entry in entries.values()
                  if entry["workout"]["status"] == "parsed"}
        (summaries / f"{month}.json").write_text(json.dumps(totals, separators=(",", ":"), allow_nan=False))
        for activity, entry in entries.items():
            for lift, metrics in totals.get(entry["digest"], {}).get("lifts", {}).items():
                best = records.setdefault(lift, {})
                for metric, point in metrics.items():
                    if metric not in best or (point["kg"], dates[activity], activity) > (
                            best[metric]["kg"], best[metric]["date"], best[metric]["id"]):
                        best[metric] = dict(point, date=dates[activity], id=activity)
    (destination / "records.json").write_text(json.dumps(records, separators=(",", ":"), allow_nan=False))
    for stale in [*destination.glob("????-??.json"), *summaries.glob("????-??.json")]:
        if stale.stem not in months:
            stale.unlink()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = cache_path.with_suffix(".tmp")
    temporary.write_text(json.dumps({"version": version, "results": results}, allow_nan=False))
    temporary.replace(cache_path)
    print(f"Strength details: {sum(map(len, months.values()))} sessions; "
          f"{len(results.keys() - previous.keys())} new or changed descriptions parsed.")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("source", type=Path)
    cli.add_argument("destination", type=Path)
    cli.add_argument("cache", type=Path)
    args = cli.parse_args()
    build(args.source, args.destination, args.cache)
