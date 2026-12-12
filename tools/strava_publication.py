"""Audience checks shared by every Strava publication path."""
import re


def is_public(item):
    # private=False alone also describes followers-only activities.
    return (isinstance(item, dict) and item.get("visibility") == "everyone"
            and item.get("private", False) is False)


def activity_id(item):
    value = str(item.get("id", ""))
    if not re.fullmatch(r"[1-9][0-9]*", value):
        raise ValueError("Invalid Strava activity id")
    return value
