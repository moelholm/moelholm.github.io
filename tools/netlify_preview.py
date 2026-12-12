"""Publish a static ZIP to one PR alias, or remove that PR's deployments."""
import hashlib
import json
import os
import re
import sys
import time
from pathlib import PurePosixPath
from urllib.parse import quote
from urllib.request import Request, urlopen
from zipfile import ZipFile


def api(method, path, body=None, content_type="application/json"):
    request = Request("https://api.netlify.com/api/v1" + path, method=method, data=body,
                      headers={"Authorization": "Bearer " + os.environ["TOKEN"], "Content-Type": content_type})
    with urlopen(request, timeout=90) as response:
        data = response.read()
        return json.loads(data) if data else None


def owned(deploy, alias):
    title = deploy.get("title") or ""
    pr_title = f"PR #{alias[3:]}"
    return deploy.get("context") != "production" and (
        deploy.get("branch") == alias or title == pr_title or title.startswith(f"{pr_title} - "))


def deployments(site):
    result = []
    page = 1
    while True:
        batch = api("GET", f"{site}/deploys?per_page=100&page={page}")
        result.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    return result


def prune(site, alias, keep=None):
    ids = [d["id"] for d in deployments(site) if owned(d, alias) and d["id"] != keep]
    print(f"Removing {len(ids)} Netlify deployment(s) for {alias}", file=sys.stderr)
    for deploy_id in ids:
        api("DELETE", f"{site}/deploys/{quote(deploy_id, safe='')}")
    remaining = [d for d in deployments(site) if owned(d, alias) and d["id"] != keep]
    if remaining:
        raise RuntimeError(f"Netlify cleanup left {len(remaining)} deployment(s) for {alias}")


def publish(site, alias, archive):
    info = api("GET", site)
    if not re.fullmatch(r"[a-z0-9-]+", info["name"]) or (info.get("build_settings") or {}).get("repo_branch") == alias:
        raise ValueError("Invalid preview site or alias conflicts with production branch")
    with ZipFile(archive) as z:
        files, paths = {}, {}
        for entry in z.infolist():
            path = PurePosixPath(entry.filename)
            if entry.is_dir():
                continue
            if path.is_absolute() or ".." in path.parts or str(path) != entry.filename or "/" + str(path) in files:
                raise ValueError("Invalid or duplicate preview path")
            with z.open(entry) as stream:
                digest = hashlib.file_digest(stream, "sha1").hexdigest()
            files["/" + entry.filename] = digest
            paths[digest] = entry
        if "/index.html" not in files:
            raise ValueError("Missing site index")
        # Equivalent to `netlify deploy --alias`: branch and draft are JSON body fields.
        deploy = api("POST", f"{site}/deploys?title={alias}",
                     json.dumps({"branch": alias, "draft": False, "files": files}).encode())
        if not owned(deploy, alias):
            raise RuntimeError("Netlify did not return the requested preview alias")
        target = "/deploys/" + quote(deploy["id"], safe="")
        for digest in deploy["required"]:
            entry = paths[digest]
            api("PUT", target + "/files/" + quote(entry.filename), z.read(entry), "application/octet-stream")
    for _ in range(90):
        state = api("GET", target)["state"]
        if state == "ready":
            break
        if state == "error":
            raise RuntimeError("Netlify preview failed")
        time.sleep(2)
    else:
        raise TimeoutError("Preview did not become ready")
    prune(site, alias, keep=deploy["id"])
    return f"https://{alias}--{info['name']}.netlify.app"


if __name__ == "__main__":
    alias = os.environ["ALIAS"]
    if not re.fullmatch(r"pr-[1-9][0-9]*", alias):
        raise ValueError("Invalid PR alias")
    site = "/sites/" + quote(os.environ["SITE_ID"], safe="")
    if sys.argv[1:] == ["cleanup"]:
        prune(site, alias)
    elif len(sys.argv) == 3 and sys.argv[1] == "publish":
        print(publish(site, alias, sys.argv[2]))
    else:
        sys.exit("Expected cleanup or publish <static ZIP>")
