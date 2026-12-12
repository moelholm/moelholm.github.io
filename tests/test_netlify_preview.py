import hashlib
import io
import json
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from tools import netlify_preview as preview


class PreviewTest(unittest.TestCase):
    def test_alias_is_updated_before_previous_versions_are_removed(self):
        archive = io.BytesIO()
        with ZipFile(archive, "w") as out:
            out.writestr("index.html", "page")
        deploy = {"branch": "pr-42", "title": "pr-42", "id": "new", "context": "branch-deploy"}
        legacy = {"branch": "feat/example", "title": "PR #42", "id": "legacy", "context": "branch-deploy"}
        digest = hashlib.sha1(b"page").hexdigest()
        with patch.object(preview, "api", side_effect=[
            {"name": "same-site"}, {**deploy, "required": [digest]}, {}, {"state": "ready"},
            [deploy, {**deploy, "title": "PR #42 - Original title", "id": "old"}, legacy,
             {**deploy, "branch": "pr-420"}, {**deploy, "context": "production"}],
            None, None, [deploy, {**deploy, "branch": "pr-420"}, {**deploy, "context": "production"}]
        ]) as api:
            self.assertEqual(preview.publish("/sites/site", "pr-42", archive),
                             "https://pr-42--same-site.netlify.app")
            self.assertEqual(json.loads(api.call_args_list[1].args[2]),
                             {"branch": "pr-42", "draft": False, "files": {"/index.html": digest}})
            self.assertEqual(api.call_args_list[2].args, ("PUT", "/deploys/new/files/index.html", b"page", "application/octet-stream"))
            self.assertEqual([c.args for c in api.call_args_list if c.args[0] == "DELETE"],
                             [("DELETE", "/sites/site/deploys/old"), ("DELETE", "/sites/site/deploys/legacy")])

    def test_close_removes_current_and_older_owned_deploys_only(self):
        own = {"branch": "pr-7", "title": "pr-7"}
        legacy = {"branch": "feat/example", "title": "PR #7", "context": "branch-deploy", "id": "legacy"}
        other = {"branch": "pr-70", "title": "pr-70", "id": "other"}
        production = {"branch": "pr-7", "title": "pr-7", "context": "production", "id": "production"}
        with patch.object(preview, "api", side_effect=[
            [{**own, "id": "a"}, {**own, "id": "b"}, legacy, other, production],
            None, None, None, [{**own, "id": "other", "branch": "pr-70"}, production]
        ]) as api:
            preview.prune("/sites/site", "pr-7")
            self.assertEqual([c.args[1] for c in api.call_args_list if c.args[0] == "DELETE"],
                             ["/sites/site/deploys/a", "/sites/site/deploys/b", "/sites/site/deploys/legacy"])

    def test_close_fails_if_a_matching_deployment_remains(self):
        deploy = {"branch": "pr-7", "title": "PR #7", "id": "stale"}
        with patch.object(preview, "api", side_effect=[[deploy], None, [deploy]]):
            with self.assertRaisesRegex(RuntimeError, "cleanup left 1 deployment"):
                preview.prune("/sites/site", "pr-7")
