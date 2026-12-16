"""Audience checks and read quota tracking shared by Strava publication paths."""
import re

# Read requests kept free in the 15-minute window and for the rest of the day's syncs.
READ_RESERVE = (15, 150)


def record_quota(response, quota):
    """Keep the latest remaining (15-minute, daily) reads across the listing, routes and details."""
    if quota is None:
        return
    try:
        usage = [int(x) for x in response.headers["X-ReadRateLimit-Usage"].split(",")]
        limit = [int(x) for x in response.headers["X-ReadRateLimit-Limit"].split(",")]
        quota["left"] = (limit[0] - usage[0], limit[1] - usage[1])
        quota["window_limit"] = limit[0]
    except (KeyError, ValueError, IndexError, AttributeError, TypeError):
        # If a response omits rate headers, still account for this request.
        if "left" in quota:
            quota["left"] = tuple(n - 1 for n in quota["left"])


def is_public(item):
    # private=False alone also describes followers-only activities.
    return (isinstance(item, dict) and item.get("visibility") == "everyone"
            and item.get("private", False) is False)


def activity_id(item):
    value = str(item.get("id", ""))
    if not re.fullmatch(r"[1-9][0-9]*", value):
        raise ValueError("Invalid Strava activity id")
    return value
