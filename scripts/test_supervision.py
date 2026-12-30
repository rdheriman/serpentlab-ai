"""Synthetic checks only. The public run is never invoked by automated tests."""

import json
import subprocess
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from unittest.mock import Mock, patch

from monitor_data import (
    API,
    BAD,
    BEST,
    DOWN,
    GIT,
    HUB,
    LIVE,
    MODEL,
    NA,
    OK,
    ORIGIN,
    REPO,
    REVIEW,
    RUN,
    SPACE,
    Check,
    compare,
    figures,
    latency,
    parity,
    revision,
    verdict,
)
from monitor_live import api_checks, browser_checks, health
from monitor_main import REVIEWED, main_check, scope
from monitor_report import render
from public_api import read
from supervision import collect


def check(status, name="Contrôle"):
    return Check(LIVE, name, "valeur", "résultat", "fixture", status)


def case(model=BEST):
    cat = read("catalogue")
    return {
        "id": model,
        "web": {"action": 1, "q": [1, 3, -2]},
        "render": {
            "model_id": model,
            "action": 1,
            "q_values": [1, 3, -2],
            "sha256": cat["models"][model]["standard"]["sha256"],
            "rules_version": cat["rules_version"],
            "observation_version": cat["observation_version"],
        },
    }


TIP = "a" * 40


def change(name, blob="b" * 40, mode="100644", status="A"):
    old = "000000" if status == "A" else "100644"
    source = "0" * 40 if status == "A" else "c" * 40
    return f":{old} {mode} {source} {blob} {status}\0{name}\0".encode()


class PublicationTests(unittest.TestCase):
    def test_exact_and_verified_descendant(self):
        with patch("monitor_main.subprocess.run") as git:
            self.assertEqual(main_check(GIT).verdict, OK)
            self.assertEqual(main_check(None).verdict, NA)
            self.assertEqual(main_check("malformed").verdict, NA)
            git.assert_not_called()
            delta = (
                change("README.md", status="M")
                + change("docs/notice.md")
                + change("web/scripts/delivery.mjs")
                + change("scripts/monitor_main.py")
                + change(
                    "scripts/release.py", REVIEWED["scripts/release.py"], status="M"
                )
            )
            git.side_effect = [Mock(stdout=b""), Mock(stdout=delta)]
            row = main_check(TIP)
            self.assertEqual(row.verdict, OK)
            self.assertIn(GIT, row.expected)
            self.assertIn(TIP, row.result)
            self.assertIn("documentation", row.result)
            ancestor, diff = [c.args[0] for c in git.call_args_list]
            self.assertEqual(ancestor[-4:], ["merge-base", "--is-ancestor", GIT, TIP])
            self.assertEqual(diff[-3:], [GIT, TIP, "--"])
            self.assertIn("--no-renames", diff)
            self.assertIn("-z", diff)

    def test_unknown_or_incomplete_history(self):
        for exc in (
            subprocess.CalledProcessError(1, "git"),
            subprocess.CalledProcessError(128, "git"),
            subprocess.TimeoutExpired("git", 10),
        ):
            with patch("monitor_main.subprocess.run", side_effect=exc) as git:
                row = main_check(TIP)
                self.assertEqual(row.verdict, NA)
                self.assertIn(TIP, row.result)
                self.assertEqual(git.call_count, 1)
        with patch("monitor_main.changes_since", return_value=b"partial"):
            self.assertEqual(main_check(TIP).verdict, NA)

    def test_mixed_scope_and_renames(self):
        document = change("docs/guide.md")
        for entry in (
            change("src/serpentlab/api/app.py", "0" * 40, "000000", "D"),
            change("web/src/engine.ts"),
            change("web/space.md"),
            change("artifacts/m03/v1.sha256"),
            change("scripts/release.py", status="M"),
            change("scripts/publish.py"),
            change(".github/workflows/ci.yml"),
            change("docs/guide.md", mode="120000"),
            change("docs/guide.md\nsrc/app.py"),
        ):
            with self.subTest(entry=entry):
                self.assertEqual(scope(document + entry), (2, 1))

    def report(self, delta, *, site=GIT, model=MODEL, hub=HUB, api=GIT):
        manifest = {
            "space": SPACE,
            "origin": ORIGIN,
            "config": {"api": API, "repository": REPO, "pipeline": RUN},
            "files": {"m03/models/best-11000.onnx": model},
            "commit": site,
        }
        service = {"revision": api, "rules_version": read("catalogue")["rules_version"]}

        # Keep real version checks, replace all I/O with isolated fixtures.
        def versions_only(rows, facts):
            if api != GIT:
                with patch("monitor_live.health", return_value=service):
                    return api_checks(rows, facts)
            rows.append(check(OK, "API"))
            return True

        with (
            patch(
                "supervision.local_checks",
                side_effect=lambda rows, _: rows.append(
                    Check("archive", "test", "", "", "", OK)
                ),
            ),
            patch("monitor_live.repository", return_value=TIP),
            patch("monitor_main.changes_since", return_value=delta),
            patch("monitor_live.hub", return_value=hub),
            patch("monitor_live.surface", return_value=manifest),
            patch("supervision.api_checks", side_effect=versions_only),
            patch("supervision.browser_checks"),
            patch("monitor_live.Service.call", side_effect=AssertionError),
            patch("monitor_live.fetch", side_effect=AssertionError),
        ):
            return collect(True, Path("."))

    def test_application_change_is_visible_without_rollback(self):
        report = self.report(change("web/src/engine.ts"))
        self.assertEqual(report["main"], TIP)
        self.assertEqual(report["reference"]["git"], GIT)
        self.assertEqual(report["verdict"], REVIEW)
        self.assertEqual(report["deployment"], OK)
        self.assertIn("non publié", render(report))
        self.assertNotIn("restauration", report["advice"])

    def test_real_deployment_mismatch_still_blocks(self):
        doc = change("docs/guide.md")
        self.assertEqual(self.report(doc)["verdict"], OK)
        for mismatch in (
            dict(site=TIP),
            dict(hub=TIP),
            dict(model="d" * 64),
            dict(api=TIP),
        ):
            with self.subTest(mismatch=mismatch):
                report = self.report(doc, **mismatch)
                self.assertEqual(report["deployment"], BAD)
                self.assertEqual(report["verdict"], BAD)
        self.assertEqual(self.report(change("src/app.py"), site=TIP)["verdict"], BAD)


class SupervisionTests(unittest.TestCase):
    def test_states(self):
        valid = check(OK, "Parcours autonome")
        self.assertEqual(verdict([valid]), OK)
        self.assertEqual(verdict([valid, check(DOWN)]), DOWN)
        self.assertEqual(verdict([valid, check(DOWN), check(BAD)]), BAD)
        self.assertEqual(verdict([check(DOWN)]), NA)
        self.assertEqual(verdict([valid, check(NA)]), NA)
        self.assertEqual(verdict([]), NA)

    def test_archives_are_offline(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            patch("supervision.public_versions", side_effect=AssertionError),
            patch("supervision.api_checks", side_effect=AssertionError),
            patch("supervision.browser_checks", side_effect=AssertionError),
            patch("monitor_data.M06", Path(folder)),
        ):
            report = collect(False, Path(folder))
            self.assertEqual(report["verdict"], NA)
            self.assertEqual(report["public"], NA)
            self.assertEqual(report["archives"], NA)

    def test_retry_budget(self):
        probe = Mock(side_effect=TimeoutError)
        self.assertIsNone(health(probe))
        self.assertEqual(probe.call_count, 2)
        self.assertLessEqual(
            sum(c.kwargs["timeout"] for c in probe.call_args_list), 120
        )
        resumed = Mock(side_effect=[(503, {}, b""), (200, {}, b'{"status":"ok"}')])
        self.assertEqual(health(resumed), {"status": "ok"})

    def test_incomplete_reference_never_runs_live(self):
        with (
            tempfile.TemporaryDirectory() as folder,
            patch("monitor_data.DATA", Path(folder) / "v1"),
            patch("supervision.public_versions", side_effect=AssertionError),
        ):
            report = collect(True, Path(folder))
        self.assertEqual(report["public"], NA)
        self.assertNotEqual(report["verdict"], OK)

    def test_browser_process_timeout_or_missing(self):
        for error, state in [
            (subprocess.TimeoutExpired("node", 350), BAD),
            (FileNotFoundError(), NA),
        ]:
            rows = []
            with patch("monitor_live.subprocess.run", side_effect=error):
                browser_checks(rows, {}, Path("."), True)
            self.assertEqual(verdict(rows), state)
            self.assertTrue(all(row.verdict == NA for row in rows[1:]))

    def test_invalid_or_unavailable_endpoint(self):
        ready = {"revision": GIT, "rules_version": read("catalogue")["rules_version"]}
        for problem, expected in [(TimeoutError(), DOWN), (ValueError(), BAD)]:
            rows = [check(OK, "Parcours autonome")]
            with (
                patch("monitor_live.health", return_value=ready),
                patch("monitor_live.Service.call", side_effect=problem) as call,
            ):
                self.assertFalse(api_checks(rows, {}))
                self.assertEqual(call.call_count, 10 if expected == DOWN else 5)
            self.assertEqual(verdict(rows), expected)

    def test_malformed(self):
        for raw in [b'{"status":', b"[]", b"null", b'{"state":"ok"}']:
            with self.assertRaises(ValueError):
                health(Mock(return_value=(200, {}, raw)))

    def test_health_version_and_unavailability(self):
        for data, expected in [
            (
                dict(
                    revision="c" * 40, rules_version=read("catalogue")["rules_version"]
                ),
                BAD,
            ),
            (dict(revision=GIT, rules_version="other"), BAD),
            (None, DOWN),
        ]:
            rows = [check(OK, "Parcours autonome")]
            with patch("monitor_live.health", return_value=data):
                self.assertFalse(api_checks(rows, {}))
            self.assertEqual(verdict(rows), expected)

    def test_q_and_identity(self):
        cat = read("catalogue")
        for change in (
            {"action": 0},
            {"model_id": "g0"},
            {"sha256": "bad"},
            {"rules_version": "bad"},
            {"observation_version": "bad"},
            {"q_values": [1, 3.001, -2]},
        ):
            row = case()
            row["render"].update(change)
            self.assertFalse(compare(row, cat)[0])
        row = case()
        row["web"]["q"][1] += 3e-5
        self.assertTrue(compare(row, cat)[0])
        for invalid in [
            [1, 2],
            [True, 2, 3],
            [1, float("nan"), 2],
            [1, float("inf"), 2],
        ]:
            row["web"]["q"] = invalid
            with self.assertRaises(ValueError):
                compare(row, cat)

    def test_coverage(self):
        cat = read("catalogue")
        groups = [[case(k) for k in cat["models"]] for _ in range(2)]
        self.assertEqual(parity(groups, cat), (0, 0))
        groups[1][0]["render"]["q_values"][2] = 1
        self.assertEqual(parity(groups, cat), (1, 3))
        groups[1][0] = groups[1][1]
        with self.assertRaises(ValueError):
            parity(groups, cat)

    def test_browser_failure_or_not_run(self):
        for payload, state in [
            ({"error": "timeout"}, BAD),
            ({"error": "failure"}, BAD),
            ({"embedded": True, "direct": True, "controls": True}, DOWN),
        ]:
            rows = [check(DOWN)]
            with (
                tempfile.TemporaryDirectory() as folder,
                patch(
                    "monitor_live.subprocess.run",
                    return_value=Mock(stdout=json.dumps(payload)),
                ),
            ):
                browser_checks(rows, {}, Path(folder), False)
            self.assertEqual(verdict(rows), state)

    def test_percentile_and_counts(self):
        raw = {
            "sha": GIT,
            "service": API,
            "origin": ORIGIN,
            "response": {"revision": GIT, "status": "ok"},
            "n": 20,
            "errors": [],
            "warm_ms": [1500, 1350] + [573] * 18,
            "first_ms": 976,
            "health_ms": 22880,
            "health": [[200, 22880]],
            "median_ms": 573,
            "p95_ms": 1350,
        }
        self.assertEqual(latency(raw)["p95_ms"], 1350)
        for change in [{"sha": "c" * 40}, {"n": 19}, {"errors": [1]}, {"p95_ms": 1500}]:
            with self.assertRaises(ValueError):
                latency(raw | change)

    def test_text_and_privacy(self):
        html = render(
            {
                "mode": "archives",
                "verdict": NA,
                "generated_utc": "",
                "advice": "",
                "facts": {},
                "checks": [asdict(check(NA, "<script>&"))],
            }
        )
        self.assertIn("&lt;script&gt;&amp;", html)
        self.assertNotIn("<script>", html)
        self.assertNotIn("private", revision("private"))
        rows = []
        with patch("monitor_live.health", side_effect=ValueError("private")):
            api_checks(rows, {})
        self.assertNotIn("private", str(rows))
        self.assertEqual(verdict(rows), BAD)

    def test_frozen_aggregates(self):
        result = figures()
        self.assertEqual(result["collisions"], 258)
        self.assertEqual(result["episodes"], 12002)
        self.assertAlmostEqual(result["difference"], 535 / 300)
