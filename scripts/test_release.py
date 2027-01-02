"""Offline checks of release guards. No provider account or credential required."""

import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import parse_qsl, urlsplit

from public_api import Service, read, verify_prediction
from publish import deploy_api, hook_url, previous, verify_main
from release import REPO, digest, extract, target

ENV = dict(
    GITHUB_REPOSITORY=REPO,
    GITHUB_EVENT_NAME="workflow_dispatch",
    GITHUB_REF="refs/heads/main",
    GITHUB_RUN_ID="123",
    GITHUB_RUN_ATTEMPT="1",
    GITHUB_SHA="b" * 40,
    M06_FREE_SHA="b" * 40,
    PUBLISH="true",
    HF_SPACE="rdherimanana/serpentlab-ai",
    SPACE_ORIGIN="https://rdherimanana-serpentlab-ai.static.hf.space",
    SPACE_PARENT="247d301b08caa7ab73a8e6f5ced866f00a39b74f",
    API_ORIGIN="https://serpentlab-api-91vi.onrender.com",
    RENDER_SERVICE_ID="srv-dcqbnqrl550s73b949n0",
    M06_MODE="paired",
)


class PublicationTests(unittest.TestCase):
    def test_exact_public_main_ref(self):
        sha = ENV["GITHUB_SHA"]
        current = f"{sha}\trefs/heads/main\n"
        with patch("publish.subprocess.run") as run:
            run.return_value.stdout = current
            verify_main(sha)
            command = run.call_args.args[0]
            self.assertEqual(
                command[-2:], ["https://github.com/" + REPO, ENV["GITHUB_REF"]]
            )
            self.assertEqual(
                set(run.call_args.kwargs["env"]), {"PATH", "GIT_TERMINAL_PROMPT"}
            )
            self.assertTrue(run.call_args.kwargs["check"])
            for wrong in [
                "",
                current * 2,
                current.replace("heads", "tags"),
                current.replace(sha, "c" * 40),
            ]:
                run.return_value.stdout = wrong
                with self.assertRaises(ValueError):
                    verify_main(sha)
            run.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                verify_main(sha)

    def test_guards(self):
        self.assertEqual(target(ENV)["api"], ENV["API_ORIGIN"])
        for key, bad in [
            ("GITHUB_EVENT_NAME", "push"),
            ("GITHUB_EVENT_NAME", "pull_request"),
            ("GITHUB_REF", "refs/heads/topic"),
            ("PUBLISH", "false"),
            ("GITHUB_REPOSITORY", "example/fork"),
            ("GITHUB_RUN_ATTEMPT", "2"),
            (
                "SPACE_ORIGIN",
                "https://rdherimanana-serpentlab-ai.static.hf.space.invalid",
            ),
            ("API_ORIGIN", "http://localhost"),
            ("M06_FREE_SHA", "c" * 40),
            ("M06_MODE", "standalone"),
            ("SPACE_PARENT", ""),
        ]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                target({**ENV, key: bad})
        offline = dict(ENV, M06_MODE="standalone", RENDER_SERVICE_ID="", API_ORIGIN="")
        with self.assertRaises(ValueError):
            target(offline)

    def test_workflow(self):
        import yaml

        workflow = yaml.load(
            Path(".github/workflows/ci.yml").read_text(), Loader=yaml.BaseLoader
        )
        jobs = workflow["jobs"]
        deploy = jobs["publish"]
        self.assertEqual(
            workflow["on"]["workflow_dispatch"]["inputs"]["publish"]["default"], "false"
        )
        self.assertEqual(
            set(deploy["needs"]), {"python", "web", "image", "browser", "integration"}
        )
        self.assertEqual([j for j in jobs if "environment" in jobs[j]], ["publish"])
        self.assertEqual(deploy["environment"], "production")
        for guard in (
            "success()",
            "refs/heads/main",
            "workflow_dispatch",
            "inputs.publish == true",
        ):
            self.assertIn(guard, deploy["if"])
        for job in deploy["needs"]:
            self.assertNotIn("secrets.", str(jobs[job]))

    def test_reference_preserves_query(self):
        # Construct a nonfunctional placeholder in memory only.
        parsed = urlsplit("https://api.render.com")._replace(
            path="/deploy/srv-dcqbnqrl550s73b949n0",
            query="other=%2f&key=sample&other=3",
        )
        result = hook_url(parsed.geturl(), ENV["RENDER_SERVICE_ID"], ENV["GITHUB_SHA"])
        self.assertEqual(result, parsed.geturl() + "&ref=" + ENV["GITHUB_SHA"])
        self.assertEqual(
            parse_qsl(urlsplit(result).query),
            [*parse_qsl(parsed.query), ("ref", ENV["GITHUB_SHA"])],
        )
        for change in [
            dict(netloc="example.invalid"),
            dict(path="/deploy/srv-other"),
            dict(query=parsed.query + "&ref=old"),
            dict(query=""),
        ]:
            with self.assertRaises(ValueError):
                hook_url(
                    parsed._replace(**change).geturl(),
                    ENV["RENDER_SERVICE_ID"],
                    ENV["GITHUB_SHA"],
                )

    def test_archive_rejected_before_extraction(self):
        with tempfile.TemporaryDirectory() as folder:
            archive = Path(folder) / "site.tar.gz"
            dst = Path(folder) / "out"
            for name, kind in [
                ("../escape", tarfile.REGTYPE),
                ("/etc/test", tarfile.REGTYPE),
                ("config.js", tarfile.SYMTYPE),
                ("config.js", tarfile.LNKTYPE),
                (".env", tarfile.REGTYPE),
                ("assets/a.js", tarfile.REGTYPE),
            ]:
                with tarfile.open(archive, "w:gz") as bundle:
                    info = tarfile.TarInfo(name)
                    info.type = kind
                    info.size = 1
                    bundle.addfile(info, io.BytesIO(b"x"))
                for checksum in [digest(archive), "0" * 64]:
                    with self.assertRaises(ValueError):
                        extract(archive, dst, dict(ENV, SITE_SHA=checksum))
                    self.assertFalse(dst.exists())

    def test_no_overwrite(self):
        api = Mock()
        info = SimpleNamespace(
            id=ENV["HF_SPACE"],
            private=False,
            sdk="static",
            disabled=False,
            host=ENV["SPACE_ORIGIN"],
            sha=ENV["SPACE_PARENT"],
            siblings=[],
        )
        api.space_info.return_value = info
        api.get_space_runtime.return_value = SimpleNamespace(
            hardware=None, requested_hardware=None
        )
        with self.assertRaises(ValueError):
            previous(api, ENV)
        info.siblings = [SimpleNamespace(rfilename="index.html")]
        with self.assertRaises(ValueError):
            previous(api, ENV)
        info.siblings = []
        info.sha = "c" * 40
        with self.assertRaises(ValueError):
            previous(api, ENV)
        api.create_commit.assert_not_called()

    def test_old_revision_even_when_healthy(self):
        service = Service(ENV["API_ORIGIN"], ENV["SPACE_ORIGIN"], ENV["GITHUB_SHA"])
        for rev in [None, "c" * 40, ENV["GITHUB_SHA"]]:
            health = dict(
                status="ok",
                rules_version=read("catalogue")["rules_version"],
                revision=rev,
            )
            with patch("public_api.fetch", return_value=(200, {}, json.dumps(health))):
                self.assertEqual(service.ready(), rev == ENV["GITHUB_SHA"])

    def test_no_retry_of_hook(self):
        service = Mock()
        with (
            patch(
                "publish.fetch", return_value=(200, {}, b'{"deploy":{"id":"dep-unit"}}')
            ) as sent,
            patch("publish.save"),
            patch("publish.wait_for", side_effect=TimeoutError),
        ):
            with self.assertRaises(TimeoutError):
                deploy_api("", service, {})
        sent.assert_called_once()
        service.validate.assert_not_called()

    def test_reference(self):
        answer = dict(
            read("prediction"),
            sha256=read("catalogue")["models"]["best-11000"]["standard"]["sha256"],
            observation_version=read("catalogue")["observation_version"],
        )
        verify_prediction(answer)
        for change in [
            dict(sha256=""),
            dict(action=1),
            dict(q_values=[0, 0, 0]),
            dict(observation_version="old"),
        ]:
            with self.assertRaises(ValueError):
                verify_prediction({**answer, **change})

    def test_wrong_destination_and_concurrent_change(self):
        from publish import unchanged

        for change in [
            dict(HF_SPACE="other/serpentlab-ai"),
            dict(SPACE_ORIGIN="https://other.static.hf.space"),
            dict(RENDER_SERVICE_ID="srv-other"),
            dict(API_ORIGIN="https://other.onrender.com"),
            dict(SPACE_PARENT="a" * 40),
        ]:
            with self.assertRaises(ValueError):
                target({**ENV, **change})
        api = Mock()
        api.space_info.return_value.sha = "c" * 40
        with self.assertRaises(ValueError):
            unchanged(api, ENV)
        api.create_commit.assert_not_called()

    def test_decision_gate(self):
        from gate_v2 import compare

        expected = dict(action=2, plan="21", q_values=[0, 1, 2])
        compare(dict(expected, q_values=[0, 1, 2.000001]), expected)
        for diff in [dict(plan="22"), dict(action=0), dict(q_values=[0, 1, 2.01])]:
            with self.assertRaises(ValueError):
                compare({**expected, **diff}, expected)

    def test_new_service_failure(self):
        service = Mock()
        with (
            patch(
                "publish.fetch", return_value=(200, {}, b'{"id":"dep-unit"}')
            ) as post,
            patch("publish.wait_for"),
            patch("publish.save"),
            patch("publish.qualify", side_effect=ValueError("disagreement")),
        ):
            with self.assertRaises(ValueError):
                deploy_api("", service, {})
        post.assert_called_once()
        service.validate.assert_called_once()
