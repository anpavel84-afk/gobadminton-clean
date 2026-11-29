#!/usr/bin/env python3
"""Proportionate deterministic tests for Lean Mode B (OD-017/OD-018).

Exercises the real run_once controller with mocked external adapters — not a
parallel demo. Covers: two eligible Project-style tasks auto-next; stale/park/OFF
exclusion; QA FAIL→repair→new SHA; distinct candidate/merge SHA; duplicate events;
concurrent writer; UNKNOWN no replay; CI repairable FAIL→author findings; wake
deadline resume; Project queue_unavailable zero calls; live default binding
presence via mock subprocess boundary (no live calls); parser; quota; landlock
fixtures with injected temp auth path (never probe host /srv); host request gates;
frozen worktree/base once; author-attempt evidence; HTTPS FF publish fields.
"""
from __future__ import annotations

import json
import os
import sys
from contextlib import contextmanager
import tempfile
import textwrap
import time
import unittest
from pathlib import Path
from unittest import mock
from unittest.mock import patch

import base64
import hashlib
import inspect

_TRAIN_DIR = Path(__file__).resolve().parent
# Generic Lean import names also exist in legacy actions_train. Restore the
# complete import cache and path after discovery and after this module's tests.
_LEAN_NAMES = {p.stem for p in _TRAIN_DIR.glob('*.py')
               if not p.stem.startswith('test') and p.stem != '__init__'}


@contextmanager
def _lean_import_scope(modules=None):
    with patch.dict(sys.modules), patch.object(sys, 'path', [str(_TRAIN_DIR), *sys.path]):
        for name in list(sys.modules):
            if name.split('.')[0] in _LEAN_NAMES:
                sys.modules.pop(name)
        sys.modules.update(modules or {})
        yield


with _lean_import_scope():
    import providers
    import run as lean_run
    import host as lean_host
    import client as lean_client
    import monitor as lean_mon
    import live as lean_live
    import install as lean_install
    _LEAN_MODULES = {name: sys.modules[name] for name in _LEAN_NAMES if name in sys.modules}


def setUpModule():
    # Methods under test use absolute imports lazily as well as at load time.
    scope = _lean_import_scope(_LEAN_MODULES)
    scope.__enter__()
    unittest.addModuleCleanup(scope.__exit__, None, None, None)




OWNER = 318610566
ACTIONS_BOT = 41898282
REPO_ID = 1416250340
REPO = 'anpavel84-afk/gobadminton-clean'


def owner_task_comment(issue=337, **overrides):
    task = {
        'repo': REPO,
        'target': 'dev',
        'issue': issue,
        'goal': 'bounded product fix',
        'acceptance': ['DEV ACCEPTED', 'CI 7/7'],
        'allowed_paths': ['apps/web/src/x.ts'],
        'dependencies': [],
        'priority': 10,
        'authorroute': ['cursor_auto'],
        'qaroute': ['codex_sol_medium'],
        'independentfallback': ['codex_sol_medium'],
    }
    task.update(overrides)
    body = 'GOBADMINTON_LEAN_TASK_V1\n' + json.dumps(task)
    return {
        'id': 900000 + int(issue),
        'body': body,
        'user': {'id': OWNER, 'login': 'anpavel84-afk'},
        'created_at': '2026-10-28T12:00:00Z',
        'updated_at': '2026-10-28T12:00:00Z',
    }, task


def _sha(n):
    return format(n, 'x').zfill(40)[-40:]


class FakeRegistry:
    """Minimal one-writer lease for unit tests (no live slots.py / host locks)."""

    busy = False

    def __init__(self, lock_dir, registry_lock):
        self.lock_dir = lock_dir
        self._held = False

    def acquire(self, slot, record):
        if FakeRegistry.busy:
            return False
        FakeRegistry.busy = True
        self._held = True
        return True

    def release(self):
        if self._held:
            FakeRegistry.busy = False
            self._held = False


def make_flow_adapters(td, *, fail_qa_once=False, distinct_merge=False, shas=None,
                       ci_fail_once=False, wait_ci_once=False, frozen_base=None):
    """Mocked adapters exercising the real execute_claim path.

    Injects temp lock_dir + integration_lock under td — never host-protected paths.
    Tracks worktree create vs reuse and evidence paths for OD018 seam regressions.
    """
    shas = list(shas or [_sha(1), _sha(2), _sha(3)])
    base_sha = frozen_base or _sha(100)
    state = {
        'author_i': 0, 'qa_calls': 0, 'author_calls': 0, 'publish_calls': 0,
        'merge_calls': 0, 'ci_calls': 0, 'author_findings': [],
        'worktree_calls': 0, 'validate_calls': 0, 'frozen_base': base_sha,
        'heads': {}, 'preqa_bases': [], 'preqa_worktrees': [],
        'qa_worktrees': [], 'qa_bases': [], 'qa_evidence_dirs': [],
        'author_evidence_dirs': [], 'publish_payloads': [],
    }
    integ = Path(td) / 'integration.lock'
    integ.write_text('test')
    locks = Path(td) / 'locks'
    locks.mkdir(exist_ok=True)

    def worktree(task):
        state['worktree_calls'] += 1
        path = str(Path(td) / 'wt' / str(task['issue']))
        Path(path).mkdir(parents=True, exist_ok=True)
        state['heads'].setdefault(path, state['frozen_base'])
        return path

    def read_head(wt):
        return state['heads'].get(str(wt), state['frozen_base'])

    def validate_worktree(work, *, expected_head=None):
        state['validate_calls'] += 1
        head = state['heads'].get(str(work), state['frozen_base'])
        if expected_head and head != expected_head:
            raise lean_run.LeanError('worktree_unexpected_head_hold',
                                     f'{head}!={expected_head}')
        return head

    def author(**kwargs):
        state['author_calls'] += 1
        task = kwargs.get('task') or {}
        state['author_findings'].append(list(task.get('repair_findings') or []))
        ev = kwargs.get('evidence_dir')
        if ev:
            state['author_evidence_dirs'].append(str(ev))
            Path(ev).mkdir(parents=True, exist_ok=True)
            # Simulate exclusive raw create (stream.jsonl xb semantics).
            raw = Path(ev) / 'stream.jsonl'
            if raw.exists():
                raise FileExistsError(str(raw))
            raw.write_text('{"type":"test"}\n')
            (Path(ev) / 'author-intent.json').write_text('{"phase":"completed"}\n')
        i = min(state['author_i'], len(shas) - 1)
        sha = shas[i]
        state['author_i'] += 1
        wt = str(kwargs.get('worktree') or '')
        if wt:
            state['heads'][wt] = sha
        return {'candidate_sha': sha, 'changed_paths': ['apps/web/src/x.ts']}

    def qa(claim):
        state['qa_calls'] += 1
        sha = claim['candidate_sha']
        state['qa_worktrees'].append(claim.get('worktree'))
        state['qa_bases'].append(claim.get('base_sha'))
        state['qa_evidence_dirs'].append(claim.get('evidence_dir'))
        if fail_qa_once and state['qa_calls'] == 1:
            return {'verdict': 'FAIL', 'findings': ['missing test for X'],
                    'reviewed_sha': sha, 'charge': 'charged'}
        return {'verdict': 'PASS', 'findings': [], 'reviewed_sha': sha, 'charge': 'charged'}

    def publish(kind=None, payload=None, intent_path=None, **_):
        state['publish_calls'] += 1
        state['publish_payloads'].append(dict(payload or {}))
        if kind == 'merge_dev':
            return merge(kind=kind, payload=payload)
        branch = (payload or {}).get('publication_branch') or (
            f"automation/issue-{(payload or {}).get('issue')}")
        return {'pr': int((payload or {}).get('existing_pr') or (1000 + int(payload['issue']))),
                'head_sha': payload['sha'], 'branch': branch}

    def merge(kind=None, payload=None, intent_path=None, **_):
        state['merge_calls'] += 1
        candidate = payload['sha']
        if distinct_merge:
            # Normal GitHub merge creates a NEW commit SHA.
            merged = _sha(int(candidate[-4:], 16) ^ 0xABC)
            return {
                'merged_sha': merged, 'merge_sha': merged,
                'candidate_sha': candidate, 'pr': payload.get('pr'),
                'parents': [candidate, 'd' * 40],
            }
        return {'merged_sha': candidate, 'merge_sha': candidate,
                'candidate_sha': candidate, 'pr': payload.get('pr')}

    def wait_ci(claim):
        state['ci_calls'] += 1
        if wait_ci_once and state['ci_calls'] == 1:
            return {'ok': False, 'waiting': True, 'head_sha': claim['candidate_sha']}
        if ci_fail_once and state['ci_calls'] == 1:
            return {
                'ok': False, 'repairable': True, 'head_sha': claim['candidate_sha'],
                'findings': ['CI job failed: source (web) (run 1/1)'],
            }
        return {'ok': True, 'head_sha': claim['candidate_sha'], 'checks': 7}

    def deploy(claim):
        return {'accepted': True, 'live_sha': claim['merged_sha'],
                'receipt': {'status': 'ACCEPTED', 'line': 'ACCEPTED'}}

    def preqa(worktree, allowed, base):
        state['preqa_bases'].append(base)
        state['preqa_worktrees'].append(str(worktree))
        return {'ok': True, 'head': shas[min(state['author_i'] - 1, len(shas) - 1)],
                'changed': list(allowed), 'illegal': [], 'base': base}

    FakeRegistry.busy = False
    return lean_run.Adapters(
        author=author,
        qa=qa,
        publish=publish,
        merge=merge,
        wait_ci=wait_ci,
        deploy=deploy,
        worktree=worktree,
        read_head=read_head,
        validate_worktree=validate_worktree,
        preqa_diff=preqa,
        lock_registry=FakeRegistry,
        lock_dir=str(locks),
        integration_lock=str(integ),
        evidence_dir=str(Path(td) / 'evidence'),
    ), state


class AdmissionTests(unittest.TestCase):
    def test_owner_admission_ok(self):
        comment, task = owner_task_comment()
        adm = lean_run.admit_comment(comment, {'number': 337, 'state': 'open'}, {'id': REPO_ID})
        self.assertEqual(adm['issue'], 337)
        self.assertEqual(len(adm['revision']), 64)

    def test_outsider_comment_denied(self):
        comment, _ = owner_task_comment()
        comment['user'] = {'id': 1, 'login': 'outsider'}
        with self.assertRaises(lean_run.LeanError) as ctx:
            lean_run.admit_comment(comment, {'number': 337, 'state': 'open'}, {'id': REPO_ID})
        self.assertEqual(ctx.exception.code, 'outsider_comment_denied')

    def test_182_old_admission_still_held(self):
        """Old #182 admissions without OD018 signed prospective release stay held."""
        comment, _ = owner_task_comment(issue=182)
        with self.assertRaises(lean_run.LeanError) as ctx:
            lean_run.admit_comment(comment, {'number': 182, 'state': 'open'}, {'id': REPO_ID})
        self.assertEqual(ctx.exception.code, 'admission_hold')
        self.assertEqual(ctx.exception.detail, 'issue_182_hard_hold')

    def test_182_od018_old_machine_held_new_admits(self):
        """Same signed OD018 context: old machine comment held; new id admits."""
        signed = {
            'id': lean_run.OD018_SIGNED_COMMENT_ID,
            'body': (
                '# OWNER DIRECT · SOCIAL GAMES RESTART & DEV ADMISSION · OD-017\n'
                'Supersedes the former Owner HOLD/OFF comment PROSPECTIVELY, '
                'only for the following bounded DEV rollout. '
                'This is not permission for PROD.\n'
            ),
            'user': {'id': OWNER, 'login': 'anpavel84-afk'},
            'created_at': '2026-10-28T23:09:33Z',
            'updated_at': '2026-10-28T23:09:33Z',
        }
        old_comment, _ = owner_task_comment(
            issue=182, owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID)
        # Old machine admission id stays held even with new Owner release present.
        with self.assertRaises(lean_run.LeanError) as ctx:
            lean_run.admit_comment(
                old_comment, {'number': 182, 'state': 'open'}, {'id': REPO_ID},
                all_comments=[signed, old_comment])
        self.assertEqual(ctx.exception.code, 'admission_hold')
        self.assertEqual(ctx.exception.detail, 'issue_182_stale_machine_comment')
        # NEW machine admission (id > signed) + owner_authority_comment binding.
        new_comment, _ = owner_task_comment(
            issue=182, owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID)
        new_comment['id'] = lean_run.OD018_SIGNED_COMMENT_ID + 100
        adm = lean_run.admit_comment(
            new_comment, {'number': 182, 'state': 'open'}, {'id': REPO_ID},
            all_comments=[signed, new_comment])
        self.assertEqual(adm['issue'], 182)
        self.assertEqual(adm['comment_id'], lean_run.OD018_SIGNED_COMMENT_ID + 100)
        self.assertEqual(adm['owner_id'], OWNER)
        # Unrelated issue must not use OD018 as a global 182 allow path.
        held, why = lean_run.od018_prospective_release(
            {'number': 701, 'state': 'open'}, [signed])
        self.assertFalse(held)
        self.assertEqual(why, 'not_182')

    def test_closed_issue_denied(self):
        comment, _ = owner_task_comment()
        with self.assertRaises(lean_run.LeanError) as ctx:
            lean_run.admit_comment(comment, {'number': 337, 'state': 'closed'}, {'id': REPO_ID})
        self.assertEqual(ctx.exception.code, 'admission_hold')


class FiniteFlowTests(unittest.TestCase):
    def test_two_eligible_tasks_autonext(self):
        """Two eligible Project-style tasks auto-next — NOT hardcoded 365→94.

        #94 PARK remains excluded from residual scope; 365 is UAT-delivered.
        """
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(td, shas=[_sha(11), _sha(22)])
            admissions = []
            # Synthetic eligible residual Issues (not 365/94/182/UAT-delivered).
            for issue, prio in ((701, 20), (702, 10)):
                comment, task = owner_task_comment(issue=issue, priority=prio)
                adm = lean_run.admit_comment(
                    comment, {'number': issue, 'state': 'open'}, {'id': REPO_ID})
                admissions.append(adm)
            adapters.fetch_admissions = lambda: admissions
            out = lean_run.run_once(
                {'event_name': 'schedule'}, adapters=adapters, results_root=td, limit=2)
            self.assertEqual(out['status'], 'advanced')
            self.assertEqual(len(out['results']), 2)
            self.assertEqual(out['results'][0]['claim']['issue'], 701)
            self.assertEqual(out['results'][1]['claim']['issue'], 702)
            for r in out['results']:
                self.assertEqual(r['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
                self.assertEqual(r['claim']['uat'], 'NOT_TESTED')
            self.assertEqual(state['author_calls'], 2)
            self.assertEqual(state['qa_calls'], 2)

    def test_park_and_uat_delivered_excluded(self):
        self.assertFalse(lean_live.item_eligible(
            {'issue': 94, 'status': 'Ready', 'state': 'OPEN'})[0])
        self.assertFalse(lean_live.item_eligible(
            {'issue': 365, 'status': 'Ready', 'state': 'OPEN'})[0])
        # #182 is Project-eligible under OD018; admission still requires signed release.
        self.assertTrue(lean_live.item_eligible(
            {'issue': 182, 'status': 'Ready', 'state': 'OPEN'})[0])
        self.assertFalse(lean_live.item_eligible(
            {'issue': 701, 'status': 'Park', 'state': 'OPEN'})[0])
        self.assertTrue(lean_live.item_eligible(
            {'issue': 701, 'status': 'Ready', 'state': 'OPEN'})[0])

    def test_qa_fail_then_cursor_repair_new_sha(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(
                td, fail_qa_once=True, shas=[_sha(1), _sha(2)])
            comment, _ = owner_task_comment(issue=501)
            adm = lean_run.admit_comment(
                comment, {'number': 501, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertEqual(state['author_calls'], 2)
            self.assertEqual(state['qa_calls'], 2)
            self.assertEqual(out['claim']['candidate_sha'], _sha(2))
            self.assertEqual(out['claim']['last_qa']['verdict'], 'PASS')
            self.assertEqual(out['claim']['last_qa']['reviewed_sha'], _sha(2))
            # Exact findings propagated into repair author prompt.
            self.assertEqual(state['author_findings'][1], ['missing test for X'])

    def test_distinct_candidate_and_merge_sha(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(
                td, distinct_merge=True, shas=[_sha(5)])
            comment, _ = owner_task_comment(issue=510)
            adm = lean_run.admit_comment(
                comment, {'number': 510, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            claim = out['claim']
            self.assertEqual(claim['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertEqual(claim['candidate_sha'], _sha(5))
            self.assertEqual(claim['reviewed_candidate_sha'], _sha(5))
            self.assertNotEqual(claim['merged_sha'], claim['candidate_sha'])
            self.assertEqual(claim['dev']['live_sha'], claim['merged_sha'])

    def test_ci_fail_returns_author_findings_not_blocked(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(
                td, ci_fail_once=True, shas=[_sha(1), _sha(2)])
            comment, _ = owner_task_comment(issue=511)
            adm = lean_run.admit_comment(
                comment, {'number': 511, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertGreaterEqual(state['author_calls'], 2)
            self.assertTrue(any('CI job failed' in f for fs in state['author_findings'] for f in fs))

    def test_waiting_ci_resumes_without_unknown(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(
                td, wait_ci_once=True, shas=[_sha(9)])
            comment, _ = owner_task_comment(issue=512)
            adm = lean_run.admit_comment(
                comment, {'number': 512, 'state': 'open'}, {'id': REPO_ID})
            out1 = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out1['status'], 'wake_resume')
            self.assertEqual(out1['claim']['phase'], 'WAITING_CI')
            out2 = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out2['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertEqual(state['author_calls'], 1)

    def test_no_numeric_repair_ceiling_eight(self):
        """OD-016: live default must not bind an arbitrary productive ceiling."""
        import inspect
        sig = inspect.signature(lean_run.execute_claim)
        self.assertIsNone(sig.parameters['max_repair'].default)

    def test_duplicate_event_no_second_call(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(td, shas=[_sha(7)])
            comment, _ = owner_task_comment(issue=502)
            event = {
                'event_name': 'issue_comment',
                'comment': comment,
                'issue': {'number': 502, 'state': 'open'},
                'repository': {'id': REPO_ID},
                'execute': True,
            }
            out1 = lean_run.run_once(event, adapters=adapters, results_root=td)
            self.assertEqual(out1['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            calls = state['author_calls']
            out2 = lean_run.run_once(event, adapters=adapters, results_root=td)
            self.assertIn(out2['status'], ('duplicate_ignored', 'already_terminal'))
            self.assertEqual(state['author_calls'], calls)

    def test_concurrent_writer_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            FakeRegistry.busy = True
            lease = lean_run.WriterLease(
                1, ['apps/web/src/x.ts'], registry=FakeRegistry,
                lock_dir=str(Path(td) / 'locks'),
                integration_lock=str(Path(td) / 'integration.lock'))
            with self.assertRaises(lean_run.LeanError) as ctx:
                lease.acquire()
            self.assertEqual(ctx.exception.code, 'source_writer_busy')
            FakeRegistry.busy = False

    def test_writer_lease_does_not_open_host_integration_lock(self):
        """Fixtures must never probe /var/lib/.../integration.lock."""
        with tempfile.TemporaryDirectory() as td:
            FakeRegistry.busy = False
            lease = lean_run.WriterLease(
                1, ['apps/web/src/x.ts'], registry=FakeRegistry,
                lock_dir=str(Path(td) / 'locks'))
            lease.acquire()
            lease.release()

    def test_stale_qa_result_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            claim = {
                'candidate_sha': _sha(1),
                'findings_fingerprints': [],
                'task': {},
            }
            path = Path(td) / 'claim.json'
            with self.assertRaises(lean_run.LeanError) as ctx:
                lean_run.apply_qa_result(
                    claim,
                    {'verdict': 'PASS', 'findings': [], 'reviewed_sha': _sha(9)},
                    claim_path=path)
            self.assertEqual(ctx.exception.code, 'stale_sha_verdict')

    def test_unknown_no_replay(self):
        with tempfile.TemporaryDirectory() as td:
            comment, _ = owner_task_comment(issue=503)
            adm = lean_run.admit_comment(
                comment, {'number': 503, 'state': 'open'}, {'id': REPO_ID})
            claim = lean_run.claim_admission(adm, results_root=td)
            path = lean_run.claim_path_for(adm, td)
            lean_run.mark_phase(path, 'UNKNOWN')
            adapters, _ = make_flow_adapters(td)
            with self.assertRaises(lean_run.LeanError) as ctx:
                lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(ctx.exception.code, 'no_automatic_paid_replay')
            out = lean_run.run_once({'event_name': 'schedule'}, adapters=adapters, results_root=td)
            self.assertEqual(out['status'], 'schedule_reconcile')
            self.assertTrue(out['holds'])


class ProjectQueueTests(unittest.TestCase):
    def test_project_access_not_verified_zero_calls(self):
        with mock.patch.object(lean_live, 'gh_graphql',
                               side_effect=lean_live.LiveError('PROJECT_ACCESS_NOT_VERIFIED', 'auth')):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['status'], 'queue_unavailable')
        self.assertEqual(result['code'], 'PROJECT_ACCESS_NOT_VERIFIED')
        self.assertEqual(result['calls'], 0)
        self.assertEqual(result['admissions'], [])

    def test_insufficient_scopes_zero_calls(self):
        with mock.patch.object(lean_live, 'gh_graphql',
                               side_effect=lean_live.LiveError('INSUFFICIENT_SCOPES', 'scope')):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['code'], 'INSUFFICIENT_SCOPES')
        self.assertEqual(result['calls'], 0)

    def test_advance_queue_unavailable_no_open_issues_fallback(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, _ = make_flow_adapters(td)

            def boom():
                raise lean_run.LeanError('queue_unavailable', 'PROJECT_ACCESS_NOT_VERIFIED')

            adapters.fetch_admissions = boom
            out = lean_run.advance_queue(adapters, results_root=td, limit=2)
            self.assertEqual(out['status'], 'queue_unavailable')
            self.assertEqual(out['calls'], 0)

    def test_fetch_admissions_scans_past_stale_182_to_latest_valid(self):
        """Old pre-OD018 machine comment must not hide a later valid admission."""
        old, _ = owner_task_comment(
            issue=182, owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID)
        new, _ = owner_task_comment(
            issue=182, owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID)
        new['id'] = lean_run.OD018_SIGNED_COMMENT_ID + 100
        signed = {
            'id': lean_run.OD018_SIGNED_COMMENT_ID,
            'user': {'id': lean_live.OWNER_ID},
            'body': 'OD-018 Supersedes old OFF for guarded DEV; no PROD',
        }
        projection = {
            'items': [{'issue': 182, 'status': 'ready', 'state': 'OPEN', 'priority': 300}],
            'holds': [],
        }
        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', return_value=[old, signed, new]):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(len(result['admissions']), 1)
        self.assertEqual(result['admissions'][0]['comment_id'], new['id'])
        stale_holds = [
            h for h in result['holds']
            if 'issue_182_stale_machine_comment' in str(h.get('reason'))]
        self.assertTrue(stale_holds)
        # Same new admission alone still admits.
        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', return_value=[signed, new]):
            alone = lean_live.fetch_project_admissions()
        self.assertEqual(len(alone['admissions']), 1)

    def test_fetch_admissions_wrong_owner_hold_or_only_stale_zero_eligible(self):
        projection = {
            'items': [{'issue': 182, 'status': 'ready', 'state': 'OPEN', 'priority': 300}],
            'holds': [],
        }
        signed = {
            'id': lean_run.OD018_SIGNED_COMMENT_ID,
            'user': {'id': lean_live.OWNER_ID},
            'body': 'OD-018 Supersedes old OFF for guarded DEV; no PROD',
        }
        # Only stale machine comment → zero eligible (history retained via holds).
        old, _ = owner_task_comment(
            issue=182, owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID)
        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', return_value=[old, signed]):
            only_stale = lean_live.fetch_project_admissions()
        self.assertEqual(only_stale['admissions'], [])
        # Wrong Owner user id on machine marker → skipped; zero eligible.
        wrong, _ = owner_task_comment(
            issue=182, owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID)
        wrong['id'] = lean_run.OD018_SIGNED_COMMENT_ID + 100
        wrong['user'] = {'id': 1, 'login': 'not-owner'}
        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', return_value=[signed, wrong]):
            bad_owner = lean_live.fetch_project_admissions()
        self.assertEqual(bad_owner['admissions'], [])
        # Real Owner HOLD marker blocks even a fresh-looking admission id.
        hold_cmt = {
            'id': lean_run.OD018_SIGNED_COMMENT_ID + 50,
            'user': {'id': lean_live.OWNER_ID},
            'body': 'GOBADMINTON_LEAN_HOLD owner stop',
        }
        fresh, _ = owner_task_comment(
            issue=182, owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID)
        fresh['id'] = lean_run.OD018_SIGNED_COMMENT_ID + 200
        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api',
                                  return_value=[signed, hold_cmt, fresh]):
            held = lean_live.fetch_project_admissions()
        self.assertEqual(held['admissions'], [])

    def test_fetch_admissions_short_comment_list_single_page(self):
        """Normal short histories still admit on a single page (mock return_value)."""
        projection = {
            'items': [{'issue': 400, 'status': 'ready', 'state': 'OPEN', 'priority': 50}],
            'holds': [],
        }
        comment, _ = owner_task_comment(issue=400)
        calls = []

        def fake_gh(path, **_kwargs):
            calls.append(path)
            self.assertIn('/issues/400/comments?', path)
            self.assertIn('per_page=100', path)
            self.assertIn('page=1', path)
            return [comment]

        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(len(result['admissions']), 1)
        self.assertEqual(result['admissions'][0]['comment_id'], comment['id'])
        self.assertEqual(len(calls), 1)

    def test_fetch_admissions_later_page_admission(self):
        """Valid Owner admission past page 1 must still be seen (#522-scale history)."""
        projection = {
            'items': [{'issue': 522, 'status': 'ready', 'state': 'OPEN', 'priority': 100}],
            'holds': [],
        }
        late, _ = owner_task_comment(issue=522)
        late['id'] = 5220001
        page1 = [
            {'id': i, 'user': {'id': 1}, 'body': f'noise {i}'}
            for i in range(lean_live.COMMENTS_PER_PAGE)
        ]
        page2 = [late]

        def fake_gh(path, **_kwargs):
            self.assertIn('/issues/522/comments?', path)
            if 'page=2' in path:
                return page2
            self.assertIn('page=1', path)
            return page1

        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(len(result['admissions']), 1)
        self.assertEqual(result['admissions'][0]['comment_id'], late['id'])
        self.assertEqual(result['admissions'][0]['issue'], 522)

    def test_fetch_admissions_later_page_owner_hold(self):
        """Owner HOLD on a later page must fail closed over an earlier admission."""
        projection = {
            'items': [{'issue': 522, 'status': 'ready', 'state': 'OPEN', 'priority': 100}],
            'holds': [],
        }
        early, _ = owner_task_comment(issue=522)
        early['id'] = 5220100
        hold_cmt = {
            'id': 5220200,
            'user': {'id': lean_live.OWNER_ID},
            'body': 'GOBADMINTON_LEAN_HOLD owner stop after page 1',
        }
        page1 = [
            {'id': i, 'user': {'id': 1}, 'body': f'noise {i}'}
            for i in range(lean_live.COMMENTS_PER_PAGE - 1)
        ] + [early]
        page2 = [hold_cmt]

        def fake_gh(path, **_kwargs):
            if 'page=2' in path:
                return page2
            return page1

        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['admissions'], [])
        hold_reasons = [str(h.get('reason')) for h in result['holds'] if h.get('issue') == 522]
        self.assertTrue(any('owner_hold_marker' in r for r in hold_reasons))

    def test_fetch_admissions_later_page_error_fail_closed(self):
        """Failed later page must not admit from partial page-1 history."""
        projection = {
            'items': [{'issue': 522, 'status': 'ready', 'state': 'OPEN', 'priority': 100}],
            'holds': [],
        }
        early, _ = owner_task_comment(issue=522)
        early['id'] = 5220300
        page1 = [
            {'id': i, 'user': {'id': 1}, 'body': f'noise {i}'}
            for i in range(lean_live.COMMENTS_PER_PAGE - 1)
        ] + [early]

        def fake_gh(path, **_kwargs):
            if 'page=2' in path:
                raise lean_live.LiveError('gh_api_failed', 'page2 boom')
            return page1

        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['admissions'], [])
        hold_reasons = [str(h.get('reason')) for h in result['holds'] if h.get('issue') == 522]
        self.assertTrue(any(r.startswith('comments_unreadable:') for r in hold_reasons))

    def test_fetch_admissions_later_page_malformed_fail_closed(self):
        """Malformed later page must fail closed (zero admission for the issue)."""
        projection = {
            'items': [{'issue': 522, 'status': 'ready', 'state': 'OPEN', 'priority': 100}],
            'holds': [],
        }
        early, _ = owner_task_comment(issue=522)
        early['id'] = 5220400
        page1 = [
            {'id': i, 'user': {'id': 1}, 'body': f'noise {i}'}
            for i in range(lean_live.COMMENTS_PER_PAGE - 1)
        ] + [early]

        def fake_gh(path, **_kwargs):
            if 'page=2' in path:
                return {'not': 'a-list'}
            return page1

        with mock.patch.object(lean_live, 'read_canonical_project', return_value=projection), \
                mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh):
            result = lean_live.fetch_project_admissions()
        self.assertEqual(result['admissions'], [])
        hold_reasons = [str(h.get('reason')) for h in result['holds'] if h.get('issue') == 522]
        self.assertIn('comments_invalid', hold_reasons)


class ParserQuotaTests(unittest.TestCase):
    def test_stale_sha_verdict_rejected(self):
        raw = json.dumps({'verdict': 'PASS', 'findings': [], 'reviewed_sha': 'b' * 40})
        with self.assertRaises(providers.ProviderError) as ctx:
            providers.parse_qa_verdict(raw, 'a' * 40, provider='codex_sol_medium')
        self.assertEqual(ctx.exception.code, 'stale_sha_verdict')

    def test_codex_exact_json_no_charge_on_replay(self):
        sha = 'c' * 40
        raw = json.dumps({'verdict': 'FAIL', 'findings': ['x'], 'reviewed_sha': sha})
        result = providers.parse_codex_final(raw, sha)
        self.assertEqual(result['verdict'], 'FAIL')
        self.assertEqual(result['charge'], 'none')

    def test_agy_native_invalid_no_regex_fallback(self):
        sha = 'a' * 40
        raw = b'{"event":"init"}\n{"event":"result"}\n'
        class Boom(Exception):
            pass
        fake = mock.Mock()
        fake.parse_stream.side_effect = Boom('native invalid')
        with mock.patch.object(providers, '_import_native', return_value=fake):
            with self.assertRaises(providers.ProviderError) as ctx:
                providers.parse_qa_verdict(raw, sha, provider='agy_qa')
        self.assertEqual(ctx.exception.code, 'agy_native_invalid_stream')

    def test_agy_parse_stream_tuple(self):
        sha = 'd' * 40
        fake = mock.Mock()
        fake.parse_stream.return_value = (
            {'verdict': 'PASS', 'findings': [], 'reviewed_sha': sha},
            {'event_count': 3},
        )
        with mock.patch.object(providers, '_import_native', return_value=fake):
            result = providers.parse_agy_stream(b'{"event":"init"}', sha)
        self.assertEqual(result['verdict'], 'PASS')
        self.assertEqual(result['evidence']['event_count'], 3)

    def test_quota_and_unknown_retained(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for i in range(5):
                providers.record_agy_charge(368, {'id': f'r{i}'}, charge='charged',
                                            day_utc='2026-10-28', results_root=root)
            # OD-020: no artificial day/5 cap by default.
            with mock.patch.object(providers, 'RESULTS_ROOT', root):
                avail, why, rec = providers.agy_quota_available(368, day_utc='2026-10-28')
            self.assertTrue(avail)
            self.assertEqual(why, 'ok')
            self.assertTrue(rec.get('od020_no_artificial_cap'))
            # Historical explicit limit still exhausts when tests pass limit=5.
            with mock.patch.object(providers, 'RESULTS_ROOT', root):
                avail, why, _ = providers.agy_quota_available(
                    368, limit=5, day_utc='2026-10-28')
            self.assertFalse(avail)
            self.assertEqual(why, 'agy_quota_exhausted')
            providers.record_agy_charge(2, {'id': 'u'}, charge='unknown',
                                        day_utc='2026-10-28', results_root=root)
            with mock.patch.object(providers, 'RESULTS_ROOT', root):
                avail, why, rec = providers.agy_quota_available(2, day_utc='2026-10-28')
            self.assertFalse(avail)
            self.assertEqual(why, 'agy_quota_unknown_pending_reconcile')
            self.assertGreaterEqual(rec['unknown_calls'], 1)

    def test_landlock_roots_inject_temp_auth_never_probe_srv(self):
        with tempfile.TemporaryDirectory() as td:
            home = Path(td) / 'home'
            scratch = Path(td) / 'scratch'
            auth = Path(td) / 'auth' / 'token'
            auth.parent.mkdir(parents=True)
            auth.write_text('x')
            home.mkdir(); scratch.mkdir()
            # Force host AGY_AUTH.parent.exists to PermissionError if probed.
            real_exists = Path.exists

            def boom(self):
                if str(self).startswith('/srv'):
                    raise PermissionError(13, 'Permission denied', str(self))
                return real_exists(self)

            with mock.patch.object(Path, 'exists', boom):
                ro, wr, ex = providers.build_agy_landlock_roots(
                    td, home, scratch, auth_path=auth)
            self.assertTrue(all(Path(p) != Path('/tmp') for p in wr))
            self.assertIn(home, wr)
            self.assertIn(scratch, wr)
            self.assertIn(auth.parent, ro)

    def test_progress_halt_two_same_fingerprints(self):
        findings = ['missing test for X']
        fp_list = []
        halt, fp = lean_run.progress_halt(fp_list, findings)
        self.assertFalse(halt)
        fp_list.append(fp)
        halt, fp = lean_run.progress_halt(fp_list, findings)
        self.assertFalse(halt)
        fp_list.append(fp)
        halt, fp = lean_run.progress_halt(fp_list, findings)
        self.assertTrue(halt)

    def test_ready_marker_requires_bindings(self):
        """Incomplete lean marker stays not-ready; isolate real native role proof."""
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / 'agy-qa-ready.json'
            path.write_text(json.dumps({
                'schema': 'GB_LEAN_ROLE_READY_V1', 'phase': 'ready', 'role': 'agy_qa',
            }))
            # Negative case: real host product_role_ready must not leak into this unit.
            fake_native = mock.Mock()
            fake_native.product_role_ready.return_value = False
            with mock.patch.object(providers, 'AGY_QA_READY', path), \
                    mock.patch.object(providers, '_import_native', return_value=fake_native):
                ok, reason = providers.role_ready('agy_qa')
            self.assertFalse(ok)
            fake_native.product_role_ready.assert_called()


def _git_repo(path, *, branch='dev'):
    """Minimal temp git repo for deterministic worktree/base regressions."""
    path = Path(path)
    path.mkdir(parents=True, exist_ok=True)
    env = {
        'PATH': '/usr/bin:/bin', 'HOME': str(path / '.home'),
        'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_SYSTEM': '/dev/null',
        'GIT_OPTIONAL_LOCKS': '0', 'GIT_TERMINAL_PROMPT': '0',
    }
    (path / '.home').mkdir(exist_ok=True)

    def g(*args):
        import subprocess
        return subprocess.run(
            ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', *args],
            cwd=str(path), env=env, text=True, capture_output=True, check=True, timeout=30,
        )

    g('init', '-b', branch)
    g('config', 'user.name', 'test')
    g('config', 'user.email', 'test@localhost')
    (path / 'README').write_text('base\n')
    g('add', 'README')
    g('commit', '-m', 'base')
    head = g('rev-parse', 'HEAD').stdout.strip()
    return head, g, env


class Od018LifecycleSeamTests(unittest.TestCase):
    """Addressed regressions for confirmed Mode B controller/live seams."""

    def test_frozen_base_worktree_reaches_preqa_qa_without_second_create(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(td, shas=[_sha(1)])
            comment, _ = owner_task_comment(issue=801)
            adm = lean_run.admit_comment(
                comment, {'number': 801, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertEqual(state['worktree_calls'], 1)
            self.assertEqual(out['claim']['base_sha'], state['frozen_base'])
            self.assertEqual(state['preqa_bases'], [state['frozen_base']])
            self.assertEqual(state['qa_bases'], [state['frozen_base']])
            self.assertEqual(state['preqa_worktrees'], [out['claim']['worktree']])
            self.assertEqual(state['qa_worktrees'], [out['claim']['worktree']])
            self.assertNotEqual(out['claim']['base_sha'], '0' * 40)

    def test_qa_fail_repair_preserves_first_raw_and_same_base(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(
                td, fail_qa_once=True, shas=[_sha(1), _sha(2)])
            comment, _ = owner_task_comment(issue=802)
            adm = lean_run.admit_comment(
                comment, {'number': 802, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertEqual(state['author_calls'], 2)
            self.assertEqual(state['worktree_calls'], 1)
            self.assertEqual(out['claim']['base_sha'], state['frozen_base'])
            self.assertEqual(state['preqa_bases'], [state['frozen_base'], state['frozen_base']])
            self.assertEqual(len(state['author_evidence_dirs']), 2)
            self.assertNotEqual(state['author_evidence_dirs'][0], state['author_evidence_dirs'][1])
            first = Path(state['author_evidence_dirs'][0])
            second = Path(state['author_evidence_dirs'][1])
            self.assertTrue((first / 'stream.jsonl').is_file())
            self.assertTrue((second / 'stream.jsonl').is_file())
            self.assertIn('author-attempt-1', str(first))
            self.assertIn('author-attempt-2', str(second))
            # First raw preserved (not overwritten by repair).
            self.assertEqual((first / 'stream.jsonl').read_text(), '{"type":"test"}\n')

    def test_second_issue_after_dev_merge_resolves_fresh_base(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(td, shas=[_sha(11), _sha(22)])
            # First issue completes DEV; second must resolve its own worktree once.
            for issue, prio in ((811, 20), (812, 10)):
                comment, _ = owner_task_comment(issue=issue, priority=prio)
                adm = lean_run.admit_comment(
                    comment, {'number': issue, 'state': 'open'}, {'id': REPO_ID})
                out = lean_run.execute_claim(adm, adapters, results_root=td)
                self.assertEqual(out['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertEqual(state['worktree_calls'], 2)
            self.assertEqual(state['author_calls'], 2)
            bases = state['preqa_bases']
            self.assertEqual(len(bases), 2)
            self.assertTrue(all(b == state['frozen_base'] for b in bases))

    def test_temp_git_create_once_candidate_head_reused(self):
        """Real temp git: create at origin/dev, author moves HEAD, preqa reuses."""
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / 'repo'
            wt_root = Path(td) / 'wt'
            base, g, env = _git_repo(repo)
            # Simulate origin/dev for create_task_worktree fetch/rev-parse path.
            g('remote', 'add', 'origin', str(repo))
            g('update-ref', 'refs/remotes/origin/dev', base)

            # create from missing task.base → origin/dev.
            with mock.patch.object(lean_live, 'git') as git_mock:
                def git_side(cwd, *args, **kwargs):
                    import subprocess
                    proc = subprocess.run(
                        ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                         '-c', 'core.fsmonitor=false', *args],
                        cwd=str(cwd), env=env, text=True, capture_output=True,
                        check=True, timeout=30)
                    return (proc.stdout or '').strip()

                git_mock.side_effect = git_side
                real_run = lean_live.run_argv

                def run_side(argv, **kwargs):
                    if argv and argv[0] == '/usr/bin/git':
                        # Drop UID may fail in unit env — run without preexec.
                        kwargs = dict(kwargs)
                        kwargs['drop_uid'] = False
                        if kwargs.get('env'):
                            e = dict(kwargs['env'])
                            e['HOME'] = str(repo / '.home')
                            kwargs['env'] = e
                    return real_run(argv, **kwargs)

                with mock.patch.object(lean_live, 'run_argv', side_effect=run_side), \
                        mock.patch.object(lean_live, 'require_executor_uid', return_value=0), \
                        mock.patch.object(lean_live.os, 'geteuid', return_value=1002):
                    wt = lean_live.create_task_worktree(
                        {'issue': 901}, repo=repo, root=wt_root)
                    head1 = lean_live.git(wt, 'rev-parse', 'HEAD')
                    self.assertEqual(head1, base)
                    # Author commit advances HEAD past base.
                    f = Path(wt) / 'apps' / 'x.ts'
                    f.parent.mkdir(parents=True, exist_ok=True)
                    f.write_text('x\n')
                    lean_live.git(wt, 'add', '--', 'apps/x.ts')
                    lean_live.git(
                        wt, '-c', 'user.name=t', '-c', 'user.email=t@localhost',
                        '-c', 'commit.gpgsign=false', 'commit', '-m', 'cand')
                    cand = lean_live.git(wt, 'rev-parse', 'HEAD')
                    self.assertNotEqual(cand, base)
                    # Reuse with expected candidate — must NOT hold / recreate.
                    wt2 = lean_live.create_task_worktree(
                        {'issue': 901, 'base': base, 'expected_head': cand,
                         'candidate_sha': cand},
                        repo=repo, root=wt_root)
                    self.assertEqual(wt2, wt)
                    self.assertEqual(lean_live.git(wt2, 'rev-parse', 'HEAD'), cand)
                    # Wrong expected head still HOLDs.
                    with self.assertRaises(lean_live.LiveError) as ctx:
                        lean_live.create_task_worktree(
                            {'issue': 901, 'base': base}, repo=repo, root=wt_root)
                    self.assertEqual(ctx.exception.code, 'worktree_unexpected_head_hold')

    def test_publish_propagates_publication_branch_and_existing_pr(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(td, shas=[_sha(7)])
            comment, task = owner_task_comment(
                issue=182,
                owner_authority_comment=lean_run.OD018_SIGNED_COMMENT_ID,
                publication_branch='mode-a/182-friend-recommendations',
                existing_pr=367,
            )
            signed = {
                'id': lean_run.OD018_SIGNED_COMMENT_ID,
                'body': (
                    '# OWNER DIRECT · SOCIAL GAMES RESTART & DEV ADMISSION · OD-017\n'
                    'Supersedes the former Owner HOLD/OFF comment PROSPECTIVELY, '
                    'only for the following bounded DEV rollout. '
                    'This is not permission for PROD.\n'
                ),
                'user': {'id': OWNER, 'login': 'anpavel84-afk'},
                'created_at': '2026-10-28T23:09:33Z',
                'updated_at': '2026-10-28T23:09:33Z',
            }
            comment['id'] = lean_run.OD018_SIGNED_COMMENT_ID + 50
            adm = lean_run.admit_comment(
                comment, {'number': 182, 'state': 'open'}, {'id': REPO_ID},
                all_comments=[signed, comment])
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertTrue(state['publish_payloads'])
            pub = state['publish_payloads'][0]
            self.assertEqual(pub.get('publication_branch'),
                             'mode-a/182-friend-recommendations')
            self.assertEqual(int(pub.get('existing_pr')), 367)
            self.assertEqual(out['claim'].get('publication_branch'),
                             'mode-a/182-friend-recommendations')

    def test_publish_push_pr_no_force_uses_https_helper(self):
        import inspect
        src = inspect.getsource(lean_live.publish_push_pr)
        helper = inspect.getsource(lean_live._git_https_argv)
        # Body must not invoke force/reset (ignore prose in docstring).
        body = src.split('"""', 2)[-1]
        self.assertNotIn('--force-with-lease', body)
        self.assertNotIn("checkout', '-B'", body)
        self.assertNotIn('checkout", "-B"', body)
        self.assertIn('gh auth git-credential', helper)
        self.assertIn('_git_https_argv', src)
        self.assertIn('publication_branch', src)
        self.assertIn('existing_pr', src)
        self.assertIn('remote_branch_unexpected_sha_hold', src)
        self.assertIn('https://github.com/', inspect.getsource(lean_live._https_origin_url))
        # No permanent Issue→branch hardcode table.
        self.assertNotIn('mode-a/182-friend-recommendations', src)

    def test_publish_push_pr_own_repo_head_query_and_empty_readback(self):
        """Own-repo PR list uses plain --head branch; empty post-create is HOLD."""
        sha = '54c7b2a6b529300cd26dfc0c35154c2c9032cc02'
        branch = 'automation/issue-375'
        calls = []

        def fake_run(argv, **kwargs):
            calls.append(list(argv))
            # git rev-parse / ls-remote / push paths
            if argv[:1] == ['/usr/bin/gh'] and argv[1:3] == ['pr', 'list']:
                self.assertIn('--head', argv)
                self.assertEqual(argv[argv.index('--head') + 1], branch)
                self.assertNotIn(f'{lean_live.OWNER_LOGIN}:{branch}', argv)
                return mock.Mock(returncode=0, stdout='[]\n', stderr='')
            if argv[:1] == ['/usr/bin/gh'] and argv[1:3] == ['pr', 'create']:
                return mock.Mock(returncode=0, stdout='https://example/pull/391\n', stderr='')
            if 'ls-remote' in argv:
                return mock.Mock(returncode=0, stdout=f'{sha}\trefs/heads/{branch}\n', stderr='')
            if 'rev-parse' in argv:
                return mock.Mock(returncode=0, stdout=sha + '\n', stderr='')
            if 'remote' in argv and 'get-url' in argv:
                return mock.Mock(returncode=0, stdout=lean_live._https_origin_url() + '\n', stderr='')
            if 'push' in argv:
                return mock.Mock(returncode=0, stdout='', stderr='')
            return mock.Mock(returncode=0, stdout='', stderr='')

        with mock.patch.object(lean_live, 'run_argv', side_effect=fake_run), \
                mock.patch.object(lean_live, 'git', return_value=sha), \
                mock.patch.object(lean_live, 'uid1002_env', return_value={}), \
                mock.patch.object(lean_live, 'gh_api', side_effect=AssertionError('no recreate')):
            with self.assertRaises(lean_live.LiveError) as ctx:
                lean_live.publish_push_pr(
                    kind='publish',
                    payload={'issue': 375, 'sha': sha, 'publication_branch': branch,
                             'worktree': '/tmp/gb-publish-readback-fixture'})
        self.assertEqual(ctx.exception.code, 'pr_readback_hold')
        self.assertEqual(ctx.exception.detail, 'empty_post_create_list')
        list_heads = [c[c.index('--head') + 1] for c in calls
                      if c[:3] == ['/usr/bin/gh', 'pr', 'list']]
        self.assertEqual(list_heads, [branch, branch])
        self.assertEqual(sum(1 for c in calls if c[:3] == ['/usr/bin/gh', 'pr', 'create']), 1)

    def test_preqa_uses_live_git_not_root_subprocess(self):
        import inspect
        src = inspect.getsource(lean_run.deterministic_preqa_diff)
        body = src.split('"""', 2)[-1]
        self.assertIn('lean_live.git', src)
        self.assertNotIn('subprocess.run', body)
        self.assertNotIn('safe.directory', body)
        self.assertIn('preqa_base_sha_required', src)


class LiveBindingsTests(unittest.TestCase):
    def test_live_module_exposes_required_functions(self):
        for name in (
            'cursor_author_live', 'agy_author_live', 'codex_qa_live', 'agy_qa_live',
            'publish_push_pr', 'wait_product_ci', 'merge_pr_live',
            'wait_dev_deploy', 'fetch_project_admissions', 'create_task_worktree',
            'build_live_adapters', 'uid1002_preexec', 'validate_frozen_worktree',
            'resolve_task_worktree', 'evaluate_agy_author_qualification_gates',
            'owner_safe_atomic_import',
        ):
            self.assertTrue(callable(getattr(lean_live, name)))

    def test_host_entry_default_uses_live_adapters_mock_boundary(self):
        """Deterministic mock subprocess boundary — no live model/gh calls."""
        with tempfile.TemporaryDirectory() as td:
            host_sha = _sha(100)  # Synthetic installed identity, same as fixture base.
            adapters, state = make_flow_adapters(td, shas=[_sha(3)], frozen_base=host_sha)
            admissions = []
            comment, _ = owner_task_comment(issue=720, priority=5)
            adm = lean_run.admit_comment(
                comment, {'number': 720, 'state': 'open'}, {'id': REPO_ID})
            admissions.append(adm)
            adapters.fetch_admissions = lambda: admissions
            with mock.patch.object(lean_run, 'default_live_adapters', return_value=adapters), \
                    mock.patch.object(lean_host, 'read_config', return_value={}), \
                    mock.patch.object(lean_host, 'installed_release_sha', return_value=host_sha):
                # wake_budget must cover AUTHOR_TIMEOUT+margin and QA_TIMEOUT+margin
                out = lean_run.run_once(
                    {'event_name': 'schedule', 'wake_budget_s': 2400},
                    results_root=td, limit=1, use_live_defaults=True)
            self.assertEqual(out['status'], 'advanced')
            self.assertEqual(out['results'][0]['claim']['issue'], 720)
            self.assertEqual(state['author_calls'], 1)

    def test_main_self_check_reports_live_defaults(self):
        code = lean_run.main(['--self-check'])
        self.assertEqual(code, 0)

    def test_run_argv_drop_uid_before_provider(self):
        """Trusted Root path must attach UID1002/NNP preexec; HOME alone is insufficient."""
        seen = {}

        def fake_run(*args, **kwargs):
            seen['preexec_fn'] = kwargs.get('preexec_fn')
            seen['env'] = kwargs.get('env')
            return mock.Mock(returncode=0, stdout='ok\n', stderr='')

        with mock.patch.object(lean_live.os, 'geteuid', return_value=0), \
                mock.patch.object(lean_live.subprocess, 'run', side_effect=fake_run):
            lean_live.run_argv(['/usr/bin/true'], env=lean_live.uid1002_env())
        self.assertTrue(callable(seen.get('preexec_fn')))
        self.assertEqual(seen['env'].get('HOME'), '/home/agentagency-dev')
        # preexec source must drop groups/gid/uid before provider/Git/GH.
        import inspect
        src = inspect.getsource(lean_live.uid1002_preexec)
        self.assertIn('setgroups', src)
        self.assertIn('setuid', src)
        self.assertIn('CURSOR_UID', src)
        self.assertIn('prctl', src)

    def test_dirty_worktree_preserved_hold(self):
        """Existing dirty/unexpected worktree => specific HOLD; no force-remove."""
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / 'repo'
            root = Path(td) / 'wt'
            work = root / 'issue-182'
            work.mkdir(parents=True)
            calls = []

            def fake_git(cwd, *args, **kwargs):
                calls.append((str(cwd), list(args)))
                if args and args[0] == 'rev-parse' and 'HEAD' in args:
                    return 'a' * 40
                if args and args[0] == 'status':
                    return ' M apps/web/src/x.ts'
                raise AssertionError('unexpected git ' + str(args))

            removed = []

            def fake_run_argv(argv, **kwargs):
                if 'worktree' in argv and 'remove' in argv:
                    removed.append(list(argv))
                return mock.Mock(returncode=0, stdout='', stderr='')

            with mock.patch.object(lean_live, 'git', side_effect=fake_git), \
                    mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv):
                with self.assertRaises(lean_live.LiveError) as ctx:
                    lean_live.create_task_worktree(
                        {'issue': 182, 'base': 'a' * 40}, repo=repo, root=root)
            self.assertEqual(ctx.exception.code, 'worktree_dirty_hold')
            self.assertEqual(removed, [])
            self.assertTrue(work.is_dir())

    def test_unexpected_head_worktree_hold_no_force_remove(self):
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / 'repo'
            root = Path(td) / 'wt'
            work = root / 'issue-182'
            work.mkdir(parents=True)

            def fake_git(cwd, *args, **kwargs):
                if args and args[0] == 'rev-parse' and 'HEAD' in args:
                    return 'b' * 40
                if args and args[0] == 'status':
                    return ''
                raise AssertionError(str(args))

            removed = []

            def fake_run_argv(argv, **kwargs):
                if 'remove' in argv:
                    removed.append(list(argv))
                return mock.Mock(returncode=0, stdout='', stderr='')

            with mock.patch.object(lean_live, 'git', side_effect=fake_git), \
                    mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv):
                with self.assertRaises(lean_live.LiveError) as ctx:
                    lean_live.create_task_worktree(
                        {'issue': 182, 'base': 'a' * 40}, repo=repo, root=root)
            self.assertEqual(ctx.exception.code, 'worktree_unexpected_head_hold')
            self.assertEqual(removed, [])

    def test_agy_not_ready_falls_back_before_charge_no_bare_cli(self):
        """AGY CANARY/HOLD: not READY => Codex fallback; never bare [agy,--model]."""
        # Isolate real qualified native proof — negative unit must not see host READY.
        fake_native = mock.Mock()
        fake_native.product_role_ready.return_value = False
        with mock.patch.object(providers, '_import_native', return_value=fake_native), \
                mock.patch.object(providers, 'AGY_QA_READY', Path('/no/such/agy-qa-ready.json')):
            provider, reason, _ = providers.select_qa_provider(
                {'qaroute': ['agy_qa']}, issue=182)
        self.assertEqual(provider, 'codex_sol_medium')
        self.assertEqual(reason, 'agy_not_ready_fallback')
        # live.agy_qa_live binds native.invoke(product=True); never product_run_qa/bare CLI.
        src = inspect.getsource(lean_live.agy_qa_live)
        self.assertIn('agy_not_ready_fallback', src)
        self.assertIn('native_invoke_product', src)
        self.assertIn('product=True', inspect.getsource(lean_live._agy_product_invoke))
        self.assertNotIn('native.product_run_qa', src)
        self.assertNotIn('product_run_qa(', src)
        self.assertNotIn("[AGY_CLI, '--model', AGY_MODEL]", src)
        self.assertNotIn('[AGY_CLI, "--model", AGY_MODEL]', src)
        inv = inspect.getsource(lean_live._agy_product_invoke)
        self.assertNotIn('pickle.load', inv)
        self.assertNotIn('pickle.dump', inv)
        self.assertIn('_agy_ipc_pack', inv)
        self.assertIn('_agy_materialize_qa_snapshot', src)

    def test_codex_completion_requires_exit_and_turn_completed(self):
        """Exact QA completion: exit0 + turn.completed + SHA; timeout => no replay."""
        self.assertFalse(lean_live._codex_turn_completed(Path('/no/such/events.jsonl')))
        with tempfile.TemporaryDirectory() as td:
            events = Path(td) / 'events.jsonl'
            events.write_text('{"type":"thread.started"}\n')
            self.assertFalse(lean_live._codex_turn_completed(events))
            # Negative: malformed / alias / nested strings must not qualify even
            # with a PASS-looking final line in the same stream.
            events.write_text(
                '{"type":"thread.started"}\n'
                'PREFIX turn.completed SUFFIX not-json\n'
                '{"type":"turn_completed"}\n'
                '{"event":"turn.completed"}\n'
                '{"type":"foo.turn.completed"}\n'
                '{"item":{"type":"turn.completed"}}\n'
                '{"verdict":"PASS","findings":[],"reviewed_sha":"' + ('a' * 40) + '"}\n')
            self.assertFalse(lean_live._codex_turn_completed(events))
            # Positive: genuine JSON event type exactly turn.completed.
            events.write_text(
                '{"type":"thread.started"}\n'
                '{"type":"turn.completed","usage":{"input_tokens":1}}\n')
            self.assertTrue(lean_live._codex_turn_completed(events))
        # Timeout path marks UNKNOWN / no blind replay in source.
        import inspect
        src = inspect.getsource(lean_live.codex_qa_live)
        self.assertIn('no_blind_replay', src)
        self.assertIn('_kill_owned_process_group', src)
        self.assertIn('turn_completed', src)
        self.assertIn('gpt-6.1-sol', src)
        self.assertIn('qa_head_mismatch', src)
        self.assertNotIn("checkout', '--detach'", src)
        self.assertIn("HOME': str(AGENT_HOME)", src)
        self.assertIn('NATIVE_CODEX_HOME', src)
        factory = inspect.getsource(lean_live._qa_launch)
        self.assertIn("str(NATIVE_CODEX_HOME): 'deny'", factory)
        self.assertIn("str(AGENT_HOME / '.ssh'): 'deny'", factory)
        self.assertIn('_qa_launch(source, tmpdir, qa_model, qa_effort)', src)
        self.assertIn('codex_qa_live(', inspect.getsource(lean_live.codex_qa_probe_live))
        with patch.object(lean_live, '_git_common_dir', return_value=None), \
                patch.object(lean_live, 'load_short_rules', return_value=('', '', Path('/rules'))), \
                patch.object(lean_live, '_qa_native_binary', return_value=Path('/codex')):
            _, permissions = lean_live._qa_launch('/source', '/private', 'gpt-6-sol', 'medium')
        self.assertEqual(permissions[str(lean_live.NATIVE_CODEX_HOME)], 'deny')
        self.assertEqual(permissions[str(lean_live.AGENT_HOME / '.ssh')], 'deny')
        # umask 077 Root evidence: CLI -o final under private 1002 TMPDIR, parent collects.
        self.assertIn('final_private', src)
        self.assertIn("tmpdir / 'final.txt'", src)
        self.assertNotIn("'-o', str(evidence / 'final.txt')", src)
        self.assertEqual(lean_live.MODE_A_RULES, lean_live.PACKAGE_ROOT / 'AGENTS.md')
        self.assertIn('parents[2]', inspect.getsource(lean_live))
        rules_src = inspect.getsource(lean_live.load_short_rules)
        self.assertIn('AGENTS.md', rules_src)
        self.assertIn('mode_a_rules_absent', rules_src)
        self.assertIn('load_short_rules', inspect.getsource(lean_live.cursor_author_live))

    def test_codex_child_env_path_includes_qualified_node24(self):
        """ENVIRONMENT_PATH_NO_CALL fix: child PATH must resolve #!/usr/bin/env node."""
        src = inspect.getsource(lean_live.codex_qa_live)
        node_bin = lean_live.AGENT_HOME / '.local' / 'node-v24.21.0' / 'bin'
        self.assertIn("AGENT_HOME / '.local' / 'node-v24.21.0' / 'bin'", src)
        # Global uid1002_env / GH transport PATH must stay untouched.
        gh_path = lean_live.uid1002_env()['PATH']
        self.assertNotIn('node-v24.21.0', gh_path)
        # Optional no-model --version under constructed child PATH (may be invisible
        # in author namespace — do not invent workarounds; parent host probe covers).
        import subprocess
        child_path = (
            str(node_bin) + ':/usr/bin:/bin:'
            + str(lean_live.AGENT_HOME / '.local' / 'bin')
        )
        node = node_bin / 'node'
        if node.is_file():
            proc = subprocess.run(
                [str(node), '--version'],
                env={'PATH': child_path, 'LANG': 'C.UTF-8', 'HOME': str(lean_live.AGENT_HOME)},
                capture_output=True, text=True, timeout=10, check=False)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn('v24.21', proc.stdout)

    def test_qa_candidate_dir_codex_attempt_fresh_path_agy_unchanged(self):
        """Codex attempt-N dirs; same attempt intent exclusive; AGY/None compat."""
        with tempfile.TemporaryDirectory() as td:
            sha = 'f' * 40
            legacy = lean_run._qa_candidate_dir(td, sha, provider='codex')
            self.assertEqual(legacy.name, f'qa-codex-{sha[:12]}')
            a1 = lean_run._qa_candidate_dir(td, sha, provider='codex', attempt=1)
            a2 = lean_run._qa_candidate_dir(td, sha, provider='codex', attempt=2)
            self.assertEqual(a1.name, f'qa-codex-{sha[:12]}-attempt-1')
            self.assertEqual(a2.name, f'qa-codex-{sha[:12]}-attempt-2')
            self.assertNotEqual(legacy, a1)
            self.assertNotEqual(a1, a2)
            agy = lean_run._qa_candidate_dir(td, sha, provider='agy')
            self.assertEqual(agy.name, f'qa-agy-{sha[:12]}')
            self.assertNotIn('attempt', agy.name)
            task = {'issue': 182, 'revision': 'rev', 'worktree': '/tmp/wt'}
            providers.prepare_qa_intent(task, sha, 'codex_sol_medium', a1)
            with self.assertRaises(providers.ProviderError) as ctx:
                providers.prepare_qa_intent(task, sha, 'codex_sol_medium', a1)
            self.assertEqual(ctx.exception.code, 'qa_intent_exists_no_overwrite')
            providers.prepare_qa_intent(task, sha, 'codex_sol_medium', a2)
            self.assertTrue((a2 / 'qa-intent-codex_sol_medium.json').is_file())


class HostRequestTests(unittest.TestCase):
    def _base(self):
        return {
            'action': 'lean', 'run_id': 1, 'run_attempt': 1,
            'repository': REPO, 'repository_id': REPO_ID,
            'actor_id': OWNER, 'ref': 'refs/heads/main',
            'event_name': 'workflow_dispatch',
            'workflow_sha': 'a' * 64, 'client_sha': 'b' * 40, 'status': 'queued',
            'dispatch_action': 'status',
        }

    def _run_payload(self, **overrides):
        payload = {
            'id': 1, 'run_attempt': 1, 'path': lean_host.WORKFLOW_PATH,
            'status': 'in_progress', 'event': 'workflow_dispatch',
            'repository': {'id': REPO_ID}, 'head_repository': {'id': REPO_ID},
            'actor': {'id': OWNER}, 'head_sha': 'b' * 40, 'head_branch': 'main',
        }
        payload.update(overrides)
        return payload

    def test_rejects_shell_and_arbitrary_paths(self):
        base = self._base()
        with self.assertRaises(lean_host.HostRefused):
            lean_host.validate_request(dict(base, command='id'))
        with self.assertRaises(lean_host.HostRefused):
            lean_host.validate_request(dict(base, source_path='/tmp/x'))
        lean_host.validate_request(base)

    def test_client_sha_required(self):
        base = self._base()
        del base['client_sha']
        with self.assertRaises(lean_host.HostRefused):
            lean_host.validate_request(base)

    def test_commissioning_field_refused(self):
        base = self._base()
        with self.assertRaises(lean_host.HostRefused):
            lean_host.validate_request(dict(base, commissioning=True))

    def test_verify_github_run_rejects_absent(self):
        base = self._base()
        with self.assertRaises(lean_host.HostRefused):
            lean_host.verify_github_run(base, api_fetch=None)

    def test_verify_github_run_fresh_fields(self):
        base = self._base()

        def api(path):
            self.assertIn('/actions/runs/', path)
            return self._run_payload()

        verified = lean_host.verify_github_run(base, api_fetch=api)
        self.assertTrue(verified['verified'])
        self.assertEqual(verified['run']['path'], lean_host.WORKFLOW_PATH)
        self.assertEqual(verified['run']['ref'], 'main')
        self.assertEqual(verified['run']['head_sha'], 'b' * 40)

    def test_verify_rejects_wrong_workflow_path(self):
        base = self._base()

        def api(path):
            return self._run_payload(path='.github/workflows/other.yml')

        with self.assertRaises(lean_host.HostRefused):
            lean_host.verify_github_run(base, api_fetch=api)

    def test_default_gh_api_fetch_uses_uid1002_drop(self):
        """Trusted live.gh_api/uid1002 path — never Root HOME gh profile."""
        src = inspect.getsource(lean_host.default_gh_api_fetch)
        self.assertIn('ensure_same_release_train_import', src)
        self.assertIn('gh_api', src)
        self.assertIn('sys.path.insert', inspect.getsource(lean_host.ensure_same_release_train_import))
        seen = {}

        def fake_gh(path, **kwargs):
            seen['path'] = path
            seen['env'] = lean_live.uid1002_env()
            return {'ok': True, 'id': 9}

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh):
            out = lean_host.default_gh_api_fetch('repos/x')
        self.assertEqual(out['id'], 9)
        self.assertEqual(seen['path'], 'repos/x')
        self.assertEqual(seen['env']['HOME'], '/home/agentagency-dev')
        self.assertEqual(seen['env']['GH_CONFIG_DIR'], '/home/agentagency-dev/.config/gh')
        self.assertNotIn('GITHUB_TOKEN', seen['env'])
        drop_src = inspect.getsource(lean_live.uid1002_preexec)
        self.assertIn('65042', drop_src)
        self.assertIn('setuid', drop_src)

    def test_forged_actor_event_ref_workflow_refused(self):
        base = self._base()

        def bad_actor(path):
            return self._run_payload(actor={'id': 1})

        with self.assertRaises(lean_host.HostRefused):
            lean_host.verify_github_run(base, api_fetch=bad_actor)

        def actor_or_fallback_trap(path):
            # Wrong actual actor must fail even if request.actor_id is trusted.
            return self._run_payload(actor={'id': ACTIONS_BOT})

        with self.assertRaises(lean_host.HostRefused):
            lean_host.verify_github_run(base, api_fetch=actor_or_fallback_trap)

        def bad_event(path):
            return self._run_payload(event='schedule')

        with self.assertRaises(lean_host.HostRefused):
            lean_host.verify_github_run(base, api_fetch=bad_event)

        def bad_ref(path):
            return self._run_payload(head_branch='feature/x')

        with self.assertRaises(lean_host.HostRefused):
            lean_host.verify_github_run(base, api_fetch=bad_ref)

        def completed_replay(path):
            return self._run_payload(status='completed')

        with self.assertRaises(lean_host.HostRefused):
            lean_host.verify_github_run(base, api_fetch=completed_replay)

        workflow_bytes = b'name: lean-delivery\non: workflow_dispatch\n'
        good_hash = hashlib.sha256(workflow_bytes).hexdigest()
        release = 'b' * 40
        req = dict(base, workflow_sha=good_hash, client_sha=release)

        def contents_api(path):
            if '/contents/' in path:
                self.assertIn('ref=' + ('c' * 40), path)
                self.assertIn(lean_host.WORKFLOW_PATH, path)
                return {
                    'encoding': 'base64',
                    'content': base64.b64encode(workflow_bytes).decode(),
                }
            raise AssertionError(path)

        with mock.patch.object(lean_host, 'installed_workflow_blob_sha256',
                               return_value=(good_hash, Path('/installed/wf'))), \
                mock.patch.object(lean_host, 'installed_release_sha', return_value=release), \
                mock.patch.object(lean_host, 'read_config', return_value={
                    'schema': 'GB_LEAN_CONFIG_V1', 'enabled': False}), \
                mock.patch.object(lean_host, 'resolved_code_root',
                                  return_value=Path('/installed')):
            meta = lean_host.verify_workflow_matches_install(
                req, api_fetch=contents_api, head_sha='c' * 40)
            self.assertEqual(meta['workflow_git_sha256'], good_hash)

        forged = base64.b64encode(b'name: forged\n').decode()

        def forged_contents(path):
            return {'encoding': 'base64', 'content': forged}

        with mock.patch.object(lean_host, 'installed_workflow_blob_sha256',
                               return_value=(good_hash, Path('/installed/wf'))), \
                mock.patch.object(lean_host, 'installed_release_sha', return_value=release), \
                mock.patch.object(lean_host, 'read_config', return_value={
                    'schema': 'GB_LEAN_CONFIG_V1', 'enabled': False}), \
                mock.patch.object(lean_host, 'resolved_code_root',
                                  return_value=Path('/installed')):
            with self.assertRaises(lean_host.HostRefused):
                lean_host.verify_workflow_matches_install(
                    req, api_fetch=forged_contents, head_sha='c' * 40)
            with self.assertRaises(lean_host.HostRefused):
                lean_host.verify_workflow_matches_install(
                    dict(req, client_sha='d' * 40),
                    api_fetch=contents_api, head_sha='c' * 40)

    def test_status_dispatch_no_advance_and_schedule_transport(self):
        """Manual default status; schedule/comment advance; keepalive preserves fields."""
        self.assertEqual(
            lean_client.resolve_dispatch_action('workflow_dispatch', {'inputs': {}}),
            'status')
        self.assertEqual(
            lean_client.resolve_dispatch_action(
                'workflow_dispatch', {'inputs': {'action': 'advance'}}),
            'advance')
        self.assertEqual(lean_client.resolve_dispatch_action('schedule'), 'advance')
        self.assertEqual(lean_client.resolve_dispatch_action('issue_comment'), 'advance')

        base = self._base()
        lean_host.validate_request(base)
        with self.assertRaises(lean_host.HostRefused):
            lean_host.validate_request(dict(base, dispatch_action='run-models'))
        with self.assertRaises(lean_host.HostRefused):
            lean_host.validate_request(dict(
                base, event_name='schedule', dispatch_action='status'))

        env = {
            'GITHUB_RUN_ID': '42',
            'GITHUB_RUN_ATTEMPT': '1',
            'GITHUB_ACTOR_ID': str(OWNER),
            'GITHUB_REF': 'refs/heads/main',
        }
        with mock.patch.dict(os.environ, env, clear=False):
            manual = lean_client.lean_request(
                'workflow_dispatch', 'a' * 64, 'b' * 40, event={'inputs': {}})
            self.assertEqual(manual['dispatch_action'], 'status')
            sched = lean_client.lean_request('schedule', 'a' * 64, 'b' * 40)
            self.assertEqual(sched['dispatch_action'], 'advance')
            self.assertEqual(sched['event_name'], 'schedule')

        captured = {}

        def fake_run(argv, **kwargs):
            event_path = Path(argv[-1])
            captured['event'] = json.loads(event_path.read_text())
            return mock.Mock(returncode=0, stdout='{"status":"ok"}\n', stderr='')

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            run_py = root / 'tools/train/run.py'
            run_py.parent.mkdir(parents=True)
            run_py.write_text('#!/usr/bin/env python3\n')
            meta = {
                'config': {
                    'schema': 'GB_LEAN_CONFIG_V1', 'enabled': True, 'wake_budget_s': 300,
                },
                'code_root': str(root),
                'installed_sha': 'b' * 40,
                'enabled': True,
                'github': {'run': {'event': 'workflow_dispatch'}},
            }
            req = dict(self._base(), dispatch_action='status')
            with mock.patch.object(lean_host, 'RESULTS', root / 'results'), \
                    mock.patch.object(lean_host.subprocess, 'run', side_effect=fake_run):
                out = lean_host.dispatch_controller(req, meta)
            self.assertEqual(out['dispatch_action'], 'status')
            self.assertEqual(captured['event']['inputs']['action'], 'status')
            self.assertEqual(captured['event']['event_name'], 'workflow_dispatch')

            captured.clear()
            meta['github'] = {'run': {'event': 'schedule'}}
            req_sched = dict(self._base(), event_name='schedule',
                             dispatch_action='advance', actor_id=ACTIONS_BOT)
            with mock.patch.object(lean_host, 'RESULTS', root / 'results'), \
                    mock.patch.object(lean_host.subprocess, 'run', side_effect=fake_run):
                out2 = lean_host.dispatch_controller(req_sched, meta)
            self.assertEqual(out2['dispatch_action'], 'advance')
            self.assertEqual(captured['event']['inputs']['action'], 'advance')
            self.assertEqual(captured['event']['event_name'], 'schedule')

            disabled = lean_host.dispatch_controller(req, dict(meta, config={
                'schema': 'GB_LEAN_CONFIG_V1', 'enabled': False}))
            self.assertEqual(disabled['status'], 'disabled')

        polls = []

        class FakeSSH:
            def __call__(self, req, timeout=None):
                polls.append(dict(req))
                if len(polls) == 1:
                    return {'status': 'running'}
                return {'status': 'ok'}

        with mock.patch.object(lean_client.time, 'sleep', return_value=None):
            result = lean_client.wait_with_keepalive(
                FakeSSH(),
                {
                    'action': 'lean', 'run_id': 7, 'run_attempt': 1,
                    'actor_id': OWNER, 'ref': 'refs/heads/main',
                    'event_name': 'schedule', 'workflow_sha': 'a' * 64,
                    'client_sha': 'b' * 40, 'dispatch_action': 'advance',
                },
                deadline_s=100, poll_s=0,
            )
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(polls[1]['event_name'], 'schedule')
        self.assertEqual(polls[1]['dispatch_action'], 'advance')
        self.assertEqual(lean_client.DEFAULT_SSH_TIMEOUT_S, 2520)
        self.assertGreater(lean_client.DEFAULT_SSH_TIMEOUT_S, 2400)


class RuntimeUpgradeTests(unittest.TestCase):
    def test_runtime_upgrade_preserves_config_and_refuses_busy_admission(self):
        from contextlib import nullcontext
        with tempfile.TemporaryDirectory() as td:
            root=Path(td);current=root/'current';config=root/'config.json'
            current.write_text('a'*40+'\n');config.write_bytes(b'{"enabled":true,"keep":"unchanged"}\n')
            original=config.read_bytes();dest=root/'release';dest.mkdir()
            target=dest/'tools/train/live.py';target.parent.mkdir(parents=True)
            target.write_bytes(b'reviewed runtime')
            blobs={'tools/train/live.py':{'data':target.read_bytes()}}
            def read(path):
                if str(path)=='/etc/gobadminton-actions-train/policy.json':
                    return b'{"mode":"disabled"}',{}
                return Path(path).read_bytes(),{}
            with mock.patch.multiple(lean_install,CURRENT=current,CONFIG=config,STATE_ROOT=root), \
                    mock.patch.object(lean_install.os,'geteuid',return_value=0), \
                    mock.patch.object(lean_install.os,'chown'), \
                    mock.patch.object(lean_install,'_regular_root_bytes',side_effect=read), \
                    mock.patch.object(lean_install,'collect_blobs',return_value=blobs), \
                    mock.patch.object(lean_install,'write_release',return_value=(dest,True)), \
                    mock.patch.object(lean_install,'runtime_upgrade_fences',side_effect=BlockingIOError):
                with self.assertRaises(BlockingIOError):
                    lean_install.upgrade_runtime(root,'b'*40)
                self.assertEqual(current.read_text(),'a'*40+'\n')
                self.assertEqual(config.read_bytes(),original)
                self.assertFalse((root/'state').exists())
            with mock.patch.multiple(lean_install,CURRENT=current,CONFIG=config,STATE_ROOT=root), \
                    mock.patch.object(lean_install.os,'geteuid',return_value=0), \
                    mock.patch.object(lean_install.os,'chown'), \
                    mock.patch.object(lean_install,'_regular_root_bytes',side_effect=read), \
                    mock.patch.object(lean_install,'collect_blobs',return_value=blobs), \
                    mock.patch.object(lean_install,'write_release',return_value=(dest,True)), \
                    mock.patch.object(lean_install,'runtime_upgrade_fences',return_value=nullcontext()):
                result=lean_install.upgrade_runtime(root,'b'*40)
            self.assertEqual(current.read_text(),'b'*40+'\n')
            self.assertEqual(config.read_bytes(),original)
            self.assertEqual(result['previous_sha'],'a'*40)
            self.assertEqual(result['phase'],'accepted')
            self.assertFalse(result['services_restarted'])


class InstallPointerTests(unittest.TestCase):
    def test_point_current_regular_file_not_symlink(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            releases = root / 'releases'
            sha = 'a' * 40
            dest = releases / sha
            host = dest / 'tools/train/host.py'
            host.parent.mkdir(parents=True)
            host.write_text('#!/usr/bin/env python3\n')
            current = root / 'current'
            current.write_text(sha + '\n')
            self.assertTrue(current.is_file())
            self.assertFalse(current.is_symlink())
            self.assertEqual(current.read_text().strip(), sha)
            resolved = releases / sha / 'tools/train/host.py'
            self.assertTrue(resolved.is_file())
            self.assertFalse(resolved.is_symlink())

    def test_live_py_in_install_files(self):
        import install as lean_inst
        self.assertIn('tools/train/live.py', lean_inst.INSTALL_FILES)
        self.assertIn('AGENTS.md', lean_inst.INSTALL_FILES)
        # git_blob drops to UID1002; no Root Git / safe.directory / chown repo.
        import inspect
        blob_src = inspect.getsource(lean_inst.git_blob)
        self.assertIn('setuid', blob_src)
        self.assertIn('65042', blob_src)
        self.assertIn('--no-replace-objects', blob_src)
        self.assertIn('core.hooksPath=/dev/null', blob_src)
        self.assertNotIn('safe.directory', blob_src)
        cfg_src = inspect.getsource(lean_inst.write_config)
        self.assertIn('OD018_PROSPECTIVE_DEV', cfg_src)
        self.assertNotIn("'issue_182': 'OFF'", cfg_src)
        self.assertIn('mode_b_active', cfg_src)
        # Import refuses symlink parents before atomic replace.
        import_src = inspect.getsource(lean_live.cursor_author_live)
        self.assertIn('symlink_import_refused', import_src)
        self.assertIn('is_symlink()', import_src)


class MonitorTests(unittest.TestCase):
    def test_dead_worker_not_running(self):
        proj = lean_mon.build_projection(
            claim={'phase': 'RUNNING', 'issue': 1, 'stage': 'author'},
            worker={'pid': 999999, 'alive': False},
            config={'enabled': True, 'commissioning': True, 'mode_b_active': False},
        )
        self.assertEqual(proj['phase'], 'WORKER_DEAD_RUNNING')
        self.assertFalse(proj['worker']['alive'])
        self.assertFalse(proj['mode_b_active'])
        self.assertIn('ordered_backlog', proj)

    def test_write_projection_refuses_unrelated_path(self):
        with tempfile.TemporaryDirectory() as td:
            out = lean_mon.write_projection(Path(td) / 'pma-private.json', claim=None)
            self.assertEqual(out['status'], 'refused')


class NextReadyTests(unittest.TestCase):
    def test_continues_independent_while_uat_pending(self):
        a = {'issue': 1, 'task': {'dependencies': [], 'priority': 1}}
        b = {'issue': 2, 'task': {'dependencies': [], 'priority': 5}}
        nxt = lean_run.pick_next_ready([a, b], uat_pending={1})
        self.assertEqual(nxt['issue'], 2)

    def test_unmet_dependency_not_ready_without_done_evidence(self):
        """Non-empty deps require done_issues; unstarted/absent ≠ done."""
        dependent = {'issue': 375, 'task': {'priority': 200, 'dependencies': [372]}}
        self.assertIsNone(
            lean_run.pick_next_ready([dependent], done_issues=set(), blocked_issues=set()))
        self.assertIsNone(
            lean_run.pick_next_ready([dependent], done_issues={999}, blocked_issues=set()))
        # Independent ready still selected while a dependent stays unmet.
        independent = {'issue': 370, 'task': {'priority': 50, 'dependencies': []}}
        nxt = lean_run.pick_next_ready(
            [dependent, independent], done_issues=set(), blocked_issues={371})
        self.assertEqual(nxt['issue'], 370)

    def test_completed_uat_pending_prereq_satisfies_dependency(self):
        """Technical DEV accepted (UAT pending) counts as done for deps."""
        dependent = {'issue': 375, 'task': {'priority': 200, 'dependencies': [372]}}
        nxt = lean_run.pick_next_ready(
            [dependent], done_issues={372}, blocked_issues=set(), uat_pending={372})
        self.assertEqual(nxt['issue'], 375)
        # Priority/order among ready independents preserved when another is blocked.
        a = {'issue': 10, 'task': {'dependencies': [], 'priority': 1}}
        b = {'issue': 11, 'task': {'dependencies': [], 'priority': 9}}
        nxt2 = lean_run.pick_next_ready([a, b], blocked_issues={10}, done_issues=set())
        self.assertEqual(nxt2['issue'], 11)


class AuthorClaimsTests(unittest.TestCase):
    def test_author_pass_claims_one_launch_not_ready(self):
        self.assertFalse(providers.AUTHOR_PASS_CLAIMS['agy_qa_ready'])
        self.assertFalse(providers.AUTHOR_PASS_CLAIMS['agy_author_ready'])
        self.assertFalse(providers.AUTHOR_PASS_CLAIMS['mode_b_active'])
        self.assertEqual(providers.AUTHOR_PASS_CLAIMS['cursor_author_launches'], 1)
        self.assertEqual(providers.AUTHOR_PASS_CLAIMS['nested_agy_codex_model_calls'], 0)
        self.assertEqual(providers.AUTHOR_PASS_CLAIMS['model_calls'], 1)


class DeployAcceptanceTests(unittest.TestCase):
    def test_accepted_receipt_not_stdout(self):
        with self.assertRaises(lean_run.LeanError):
            lean_run.recover_publication('deploy', deploy_run=1, receipt=None, live_sha='a' * 40)
        ok = lean_run.recover_publication(
            'deploy', deploy_run=99,
            receipt={'status': 'ACCEPTED', 'line': 'ACCEPTED'},
            live_sha='a' * 40)
        self.assertTrue(ok['accepted'])


class WaitDevDeployGitShaTests(unittest.TestCase):
    """Real /v1/meta shape uses gitSha; exact merged SHA required."""

    def _claim(self, merge_sha):
        return {'merged_sha': merge_sha, 'merge_sha': merge_sha}

    def test_real_shape_gitSha_pass(self):
        merge = 'a' * 40
        meta = json.dumps({'gitSha': merge, 'env': 'dev'}).encode()

        def fake_gh(path, **kwargs):
            return {'workflow_runs': [{
                'id': 1, 'status': 'completed', 'conclusion': 'success',
                'head_sha': merge, 'run_attempt': 1,
            }]}

        def fake_run_argv(argv, **kwargs):
            return mock.Mock(returncode=0, stdout=meta.decode(), stderr='')

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv), \
                mock.patch.object(lean_live, 'readable_present', return_value=False), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_dev_deploy(self._claim(merge), budget_s=1, poll_s=0)
        self.assertTrue(out['accepted'])
        self.assertEqual(out['live_sha'], merge)

    def test_mismatched_gitSha_rejected(self):
        merge = 'a' * 40
        other = 'b' * 40
        meta = json.dumps({'gitSha': other}).encode()

        def fake_gh(path, **kwargs):
            return {'workflow_runs': [{
                'id': 2, 'status': 'completed', 'conclusion': 'success',
                'head_sha': merge, 'run_attempt': 1,
            }]}

        def fake_run_argv(argv, **kwargs):
            return mock.Mock(returncode=0, stdout=meta.decode(), stderr='')

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv), \
                mock.patch.object(lean_live, 'readable_present', return_value=False), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_dev_deploy(self._claim(merge), budget_s=1, poll_s=0)
        self.assertFalse(out['accepted'])
        self.assertEqual(out['live_sha'], other)
        self.assertEqual(out.get('reason'), 'live_sha_mismatch')

    def test_legacy_sha_field_not_accepted(self):
        """Wrong meta keys (sha/git_sha/commit) must not satisfy exact gitSha."""
        merge = 'c' * 40
        meta = json.dumps({'sha': merge, 'git_sha': merge, 'commit': merge}).encode()

        def fake_gh(path, **kwargs):
            return {'workflow_runs': [{
                'id': 3, 'status': 'completed', 'conclusion': 'success',
                'head_sha': merge, 'run_attempt': 1,
            }]}

        def fake_run_argv(argv, **kwargs):
            return mock.Mock(returncode=0, stdout=meta.decode(), stderr='')

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv), \
                mock.patch.object(lean_live, 'readable_present', return_value=False), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_dev_deploy(self._claim(merge), budget_s=1, poll_s=0)
        self.assertFalse(out.get('accepted'))
        self.assertIsNone(out.get('live_sha'))


class WaitProductCiTests(unittest.TestCase):
    """Product CI poll: PR+push events, foreign ignore, bounded FAIL logs."""

    SHA = '9116a5088ce0f3d09e39e646206181c0de772c12'
    BRANCH = 'mode-a/182-friend-recommendations'
    AUTO_BRANCH = 'automation/issue-182'

    def _jobs(self, *, failed=None, head_sha=None):
        failed = set(failed or [])
        head_sha = head_sha or self.SHA
        out = []
        for i, name in enumerate(sorted(lean_live.CI_JOBS)):
            conc = 'failure' if name in failed else 'success'
            out.append({
                'id': 5000 + i, 'name': name, 'conclusion': conc,
                'status': 'completed', 'head_sha': head_sha,
            })
        return out

    def _pr_run(self, *, run_id=40830799956, attempt=1, conclusion='success',
                sha=None, branch=None, pr=367, event='pull_request', path=None,
                foreign_pr=False):
        sha = sha or self.SHA
        branch = branch or self.BRANCH
        path = lean_live.CI_WORKFLOW_PATH if path is None else path
        prs = [{
            'number': 999 if foreign_pr else pr,
            'head': {'sha': sha, 'ref': branch},
            'base': {'ref': 'dev', 'sha': 'd' * 40},
        }]
        return {
            'id': run_id, 'run_attempt': attempt, 'name': 'Product CI',
            'head_sha': sha, 'head_branch': branch, 'event': event,
            'path': path, 'status': 'completed', 'conclusion': conclusion,
            'pull_requests': prs,
        }

    def _push_run(self, *, run_id=11, attempt=1, conclusion='success',
                  sha=None, branch=None):
        sha = sha or self.SHA
        branch = branch or self.AUTO_BRANCH
        return {
            'id': run_id, 'run_attempt': attempt, 'name': 'Product CI',
            'head_sha': sha, 'head_branch': branch, 'event': 'push',
            'path': lean_live.CI_WORKFLOW_PATH, 'status': 'completed',
            'conclusion': conclusion, 'pull_requests': [],
        }

    def _claim(self, **extra):
        claim = {
            'candidate_sha': self.SHA,
            'issue': 182,
            'publication_branch': self.BRANCH,
            'pr': 367,
        }
        claim.update(extra)
        return claim

    def test_pr_event_exact_metadata_pass(self):
        run = self._pr_run()
        jobs = self._jobs()
        seen = []

        def fake_gh(path, **kwargs):
            seen.append(path)
            if 'workflows/ci.yml/runs' in path:
                self.assertIn(f'head_sha={self.SHA}', path)
                self.assertNotIn('event=push', path)
                return {'workflow_runs': [
                    run,
                    self._pr_run(run_id=1, sha='b' * 40, branch='other', pr=1),
                    {**run, 'id': 2, 'event': 'workflow_dispatch', 'conclusion': 'success'},
                    {**run, 'id': 3, 'head_branch': 'foreign-branch'},
                    {**run, 'id': 4, 'name': 'Other'},
                ]}
            if '/jobs' in path:
                return {'jobs': jobs}
            raise AssertionError(path)

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(self._claim(), budget_s=1, poll_s=0)
        self.assertTrue(out['ok'])
        self.assertEqual(out['checks'], 7)
        self.assertEqual(out['run_id'], 40830799956)
        self.assertEqual(out.get('event'), 'pull_request')
        self.assertTrue(any('workflows/ci.yml/runs?head_sha=' in p for p in seen))
        self.assertFalse(any('event=push' in p for p in seen))

    def test_push_automation_branch_still_supported(self):
        run = self._push_run()
        jobs = self._jobs()

        def fake_gh(path, **kwargs):
            if 'workflows/ci.yml/runs' in path:
                self.assertNotIn('event=push', path)
                return {'workflow_runs': [run]}
            if '/jobs' in path:
                return {'jobs': jobs}
            raise AssertionError(path)

        claim = self._claim(
            publication_branch=self.AUTO_BRANCH, pr=None)
        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(claim, budget_s=1, poll_s=0)
        self.assertTrue(out['ok'])
        self.assertEqual(out.get('event'), 'push')

    def test_foreign_head_branch_pr_and_dispatch_ignored(self):
        good = self._pr_run(run_id=50, conclusion='success')
        noise = [
            self._pr_run(run_id=99, sha='c' * 40, conclusion='success'),
            self._pr_run(run_id=98, branch='mode-a/other', conclusion='success'),
            self._pr_run(run_id=97, foreign_pr=True, conclusion='success'),
            self._pr_run(run_id=96, event='workflow_dispatch', conclusion='success'),
            self._push_run(run_id=95, branch=self.BRANCH),  # push on non-automation
            {**good, 'id': 94, 'path': '.github/workflows/other.yml'},
        ]

        def fake_gh(path, **kwargs):
            if 'workflows/ci.yml/runs' in path:
                return {'workflow_runs': noise + [good]}
            if '/jobs' in path:
                self.assertIn('/50/', path)
                return {'jobs': self._jobs()}
            raise AssertionError(path)

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(self._claim(), budget_s=1, poll_s=0)
        self.assertTrue(out['ok'])
        self.assertEqual(out['run_id'], 50)

    def test_latest_failure_not_greened_by_older_pass(self):
        older_pass = self._pr_run(run_id=10, attempt=1, conclusion='success')
        newer_fail = self._pr_run(run_id=40830799956, attempt=1, conclusion='failure')

        def fake_gh(path, **kwargs):
            if 'workflows/ci.yml/runs' in path:
                return {'workflow_runs': [older_pass, newer_fail]}
            if '/jobs' in path:
                self.assertIn('40830799956', path)
                return {'jobs': self._jobs(failed={'database'})}
            raise AssertionError(path)

        def fake_run_argv(argv, **kwargs):
            return mock.Mock(returncode=1, stdout='', stderr='log gone')

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(self._claim(), budget_s=1, poll_s=0)
        self.assertFalse(out['ok'])
        self.assertTrue(out.get('repairable'))
        self.assertEqual(out['run_id'], 40830799956)
        self.assertTrue(any('database' in f for f in out['findings']))

    def test_seven_job_gate_rejects_partial_success(self):
        run = self._pr_run(conclusion='success')
        partial = [j for j in self._jobs() if j['name'] != 'receiver']

        def fake_gh(path, **kwargs):
            if 'workflows/ci.yml/runs' in path:
                return {'workflow_runs': [run]}
            if '/jobs' in path:
                return {'jobs': partial}
            raise AssertionError(path)

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(self._claim(), budget_s=1, poll_s=0)
        self.assertFalse(out['ok'])
        self.assertNotEqual(out.get('checks'), 7)

    def test_fail_bounded_log_includes_assertion_context(self):
        run = self._pr_run(conclusion='failure')
        # Shape from real CI40830799956 database FAIL (friends-s1 line 354).
        log_body = (
            '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯\n'
            ' FAIL   integration  test/integration/friends-s1.disposable.test.ts'
            ' > Friends S1 API\n'
            'AssertionError: expected { friends: true, …(3) }'
            ' to deeply equal { friends: true, …(3) }\n'
            '- Expected\n+ Received\n'
            '  {\n'
            '    "friends": true,\n'
            '    "gameAttention": false,\n'
            '-   "gameRecommendations": false,\n'
            '+   "gameRecommendations": true,\n'
            '    "socialPush": false,\n'
            '  }\n'
            ' ❯ test/integration/friends-s1.disposable.test.ts:354:64\n'
            '    354|     expect((await get(a,"/v1/me/social-capabilities"))'
            '.json()).toEqual…\n'
            ' Test Files  1 failed (1)\n'
        )

        def fake_gh(path, **kwargs):
            if 'workflows/ci.yml/runs' in path:
                return {'workflow_runs': [run]}
            if '/jobs' in path:
                return {'jobs': self._jobs(failed={'database'})}
            raise AssertionError(path)

        def fake_run_argv(argv, **kwargs):
            self.assertEqual(argv[0], '/usr/bin/gh')
            self.assertEqual(argv[1], 'api')
            self.assertIn('/actions/jobs/', argv[2])
            self.assertTrue(argv[2].endswith('/logs'))
            return mock.Mock(returncode=0, stdout=log_body, stderr='')

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(self._claim(), budget_s=1, poll_s=0)
        self.assertFalse(out['ok'])
        self.assertTrue(out.get('repairable'))
        blob = '\n'.join(out['findings'])
        self.assertIn('friends-s1.disposable.test.ts', blob)
        self.assertIn('354', blob)
        self.assertIn('gameRecommendations', blob)
        self.assertIn('false', blob)
        self.assertIn('true', blob)
        self.assertIn('untrusted CI diagnostic', blob)
        self.assertLessEqual(
            max(len(f) for f in out['findings']), lean_live.CI_LOG_EXCERPT_MAX)

    def test_log_unavailable_stays_fail_never_pass(self):
        run = self._pr_run(conclusion='failure')

        def fake_gh(path, **kwargs):
            if 'workflows/ci.yml/runs' in path:
                return {'workflow_runs': [run]}
            if '/jobs' in path:
                return {'jobs': self._jobs(failed={'database'})}
            raise AssertionError(path)

        def fake_run_argv(argv, **kwargs):
            return mock.Mock(returncode=1, stdout='', stderr='HTTP 404')

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(self._claim(), budget_s=1, poll_s=0)
        self.assertFalse(out['ok'])
        self.assertTrue(out.get('repairable'))
        self.assertTrue(any('log unavailable' in f for f in out['findings']))
        self.assertTrue(any('40830799956' in f for f in out['findings']))

    def test_log_fetch_timeout_stays_fail_repairable(self):
        """TimeoutExpired on job-log fetch must not escape wait_product_ci."""
        run = self._pr_run(conclusion='failure')
        jobs = self._jobs(failed={'database'})

        def fake_gh(path, **kwargs):
            if 'workflows/ci.yml/runs' in path:
                return {'workflow_runs': [run]}
            if '/jobs' in path:
                self.assertIn('40830799956', path)
                return {'jobs': jobs}
            raise AssertionError(path)

        def fake_run_argv(argv, **kwargs):
            self.assertEqual(argv[0], '/usr/bin/gh')
            self.assertEqual(argv[1], 'api')
            self.assertIn('/actions/jobs/', argv[2])
            self.assertTrue(argv[2].endswith('/logs'))
            raise lean_live.subprocess.TimeoutExpired(
                cmd=argv, timeout=kwargs.get('timeout', 90))

        with mock.patch.object(lean_live, 'gh_api', side_effect=fake_gh), \
                mock.patch.object(lean_live, 'run_argv', side_effect=fake_run_argv), \
                mock.patch.object(lean_live.time, 'sleep', return_value=None):
            out = lean_live.wait_product_ci(self._claim(), budget_s=1, poll_s=0)
        self.assertFalse(out['ok'])
        self.assertTrue(out.get('repairable'))
        self.assertEqual(out['run_id'], 40830799956)
        self.assertEqual(out['checks'], 7)
        self.assertTrue(any('database' in f for f in out['findings']))
        self.assertTrue(any('log unavailable' in f for f in out['findings']))
        self.assertTrue(any('40830799956' in f for f in out['findings']))


class HostIssueCommentAdvanceTests(unittest.TestCase):
    def _base(self):
        return {
            'action': 'lean', 'run_id': 11, 'run_attempt': 1,
            'actor_id': OWNER, 'ref': 'refs/heads/main',
            'event_name': 'issue_comment', 'workflow_sha': 'a' * 64,
            'client_sha': 'b' * 40, 'dispatch_action': 'advance',
            'repository': REPO, 'repository_id': REPO_ID,
        }

    def test_issue_comment_advance_maps_to_advance_queue_event(self):
        captured = {}

        def fake_run(argv, **kwargs):
            event_path = Path(argv[-1])
            captured['event'] = json.loads(event_path.read_text())
            intent_dir = event_path.parent
            captured['verified_wake'] = json.loads(
                (intent_dir / 'verified_wake.json').read_text())
            # Simulate run.py advance_queue success (not admit_comment).
            return mock.Mock(
                returncode=0,
                stdout='{"status":"ok","projection":{"mode":"lean_mode_b"}}\n',
                stderr='')

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            run_py = root / 'tools/train/run.py'
            run_py.parent.mkdir(parents=True)
            run_py.write_text('#!/usr/bin/env python3\n')
            meta = {
                'config': {
                    'schema': 'GB_LEAN_CONFIG_V1', 'enabled': True, 'wake_budget_s': 300,
                },
                'code_root': str(root),
                'installed_sha': 'b' * 40,
                'enabled': True,
                'github': {'run': {'event': 'issue_comment'}},
            }
            req = self._base()
            with mock.patch.object(lean_host, 'RESULTS', root / 'results'), \
                    mock.patch.object(lean_host.subprocess, 'run', side_effect=fake_run):
                out = lean_host.dispatch_controller(req, meta)
            self.assertEqual(out['status'], 'ok')
            self.assertEqual(captured['event']['event_name'], 'workflow_dispatch')
            self.assertEqual(captured['event']['inputs']['action'], 'advance')
            self.assertNotIn('comment', captured['event'])
            self.assertNotIn('issue', captured['event'])
            self.assertEqual(captured['verified_wake']['event_name'], 'issue_comment')
            self.assertEqual(captured['verified_wake']['dispatch_action'], 'advance')

    def test_host_issue_comment_event_reaches_run_advance(self):
        """Real host→run.py path: mapped event advances queue, not admit_comment."""
        with tempfile.TemporaryDirectory() as td:
            adapters, _state = make_flow_adapters(td, shas=[_sha(3)])
            adapters.fetch_admissions = lambda: []
            event = {
                'event_name': 'workflow_dispatch',
                'inputs': {'action': 'advance'},
                'repository': {'id': REPO_ID, 'full_name': REPO},
                'verified_wake': {
                    'event_name': 'issue_comment', 'dispatch_action': 'advance',
                },
            }
            out = lean_run.run_once(event, adapters=adapters, results_root=td)
            self.assertIn(
                out.get('status'),
                ('ok', 'advanced', 'queue_unavailable', 'hold', 'empty',
                 'no_admissions_source', 'schedule_reconcile'))
            self.assertNotEqual(out.get('status'), 'denied')
            self.assertNotEqual(out.get('code'), 'invalid_issue')


class AgyNativeTransportTests(unittest.TestCase):
    def test_agy_invoke_product_mock_one_charge_no_unknown_replay(self):
        sha = 'e' * 40
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            evidence = Path(td) / 'qa-agy-deadbeef'
            evidence.mkdir()
            task = {
                'issue': 29, 'worktree': str(work), 'revision': 'r' * 64,
                'attempt': 8, 'runtime_base_sha': 'f' * 40,
                'goal': 'commission', 'acceptance': ['DEV'],
            }
            raw = (
                b'{"event":"init","init":{"model":"x","agent":"qa","tools":'
                b'["run_command","view_file","finish"],"permission_mode":"default",'
                b'"json_schema":{}}}\n'
                b'{"event":"result","result":{"status":"SUCCESS"}}\n'
            )
            charges = {'n': 0}

            class FakeBudget:
                def remaining(self, *a, **k):
                    return float('inf')

                def charge(self, *a, **k):
                    charges['n'] += 1

            def fake_invoke(**kwargs):
                (evidence / 'stream.raw').write_bytes(raw)
                return raw, {
                    'protocol': {
                        'tool_names': ['run_command', 'view_file', 'finish'],
                        'finish_done': True,
                    }
                }

            with mock.patch.object(lean_live, 'git', side_effect=lambda *a, **k: (
                    sha if 'HEAD' in a else '')), \
                    mock.patch.object(lean_live, 'load_short_rules',
                                      return_value=('RULES', 'r' * 64, Path('/tmp/r'))), \
                    mock.patch.object(lean_live, 'shared_agy_budget',
                                      return_value=FakeBudget()), \
                    mock.patch.object(lean_live, '_load_native') as load_n, \
                    mock.patch.object(providers, 'role_ready',
                                      return_value=(True, {'source': 'native'})), \
                    mock.patch.object(providers, 'agy_quota_available',
                                      return_value=(True, 'ok', {})), \
                    mock.patch.object(providers, 'record_agy_charge',
                                      return_value={}), \
                    mock.patch.object(providers, 'parse_agy_stream', return_value={
                        'verdict': 'PASS', 'findings': [], 'reviewed_sha': sha,
                        'evidence': {'tool_names': ['run_command', 'view_file'],
                                     'finish_done': True},
                    }):
                fake_native = mock.Mock()
                fake_native.invoke = mock.Mock()
                fake_native.parse_stream = mock.Mock(return_value=(
                    {'verdict': 'PASS', 'findings': [], 'reviewed_sha': sha},
                    {'tool_names': ['run_command', 'view_file'], 'finish_done': True},
                ))
                load_n.return_value = fake_native
                out = lean_live.agy_qa_live(
                    task=task, candidate_sha=sha, evidence_dir=evidence,
                    _invoke=fake_invoke)
            self.assertEqual(out['verdict'], 'PASS')
            self.assertEqual(out['findings'], [])
            self.assertEqual(out['reviewed_sha'], sha)
            self.assertEqual(charges['n'], 1)
            self.assertTrue((evidence / 'stream.raw').is_file())
            # UNKNOWN never replayed: second call with unknown private ledger refuses.
            with mock.patch.object(providers, 'role_ready',
                                   return_value=(True, {'source': 'native'})), \
                    mock.patch.object(providers, 'agy_quota_available', return_value=(
                        False, 'agy_quota_unknown_pending_reconcile', {'unknown_calls': 1})):
                with self.assertRaises(providers.ProviderError) as ctx:
                    lean_live.agy_qa_live(
                        task=dict(task, attempt=9), candidate_sha=sha,
                        evidence_dir=Path(td) / 'qa-agy-2')
                self.assertEqual(ctx.exception.code, 'agy_quota_unknown_pending_reconcile')

    def test_role_ready_binds_product_role_ready(self):
        fake = mock.Mock()
        fake.product_role_ready.return_value = True
        with mock.patch.object(providers, '_import_native', return_value=fake):
            ok, meta = providers.role_ready('agy_qa')
        self.assertTrue(ok)
        self.assertEqual(meta['source'], 'native_product_role_ready')

    def test_agy_author_role_ready_and_canary_denied(self):
        fake = mock.Mock()
        fake.product_role_ready.return_value = True
        with mock.patch.object(providers, '_import_native', return_value=fake):
            ok, meta = providers.role_ready('agy_author')
        self.assertTrue(ok)
        self.assertEqual(meta['role'], 'agy_author')
        self.assertEqual(meta['source'], 'native_product_role_ready')
        # Lean marker (even FAIL / wrong UID/model) must not independently grant READY.
        lean_fail = {
            'schema': 'GB_LEAN_ROLE_READY_V1', 'phase': 'ready', 'role': 'agy_author',
            'model': 'wrong-model', 'cli': 'x', 'cli_sha256': 'a' * 64, 'adapter': 'x',
            'executor_uid': 1, 'credential_identity': 'x',
            'verified_terminal_verdict': 'FAIL',
        }
        with mock.patch.object(providers, '_import_native',
                               side_effect=providers.ProviderError('native_missing')), \
                mock.patch.object(providers, 'read_ready_marker', return_value=lean_fail):
            ok2, reason2 = providers.role_ready('agy_author')
        self.assertFalse(ok2)
        self.assertIn('native', reason2)
        # Native returns False — lean marker still cannot establish READY.
        fake_denied = mock.Mock()
        fake_denied.product_role_ready.return_value = False
        with mock.patch.object(providers, '_import_native', return_value=fake_denied), \
                mock.patch.object(providers, 'read_ready_marker', return_value=lean_fail):
            ok3, reason3 = providers.role_ready('agy_author')
        self.assertFalse(ok3)
        self.assertIn('native', reason3)
        # Absent native proof => not READY (CANARY install alone insufficient).
        with mock.patch.object(providers, '_import_native',
                               side_effect=providers.ProviderError('native_missing')), \
                mock.patch.object(providers, 'read_ready_marker', return_value=None):
            ok4, reason4 = providers.role_ready('agy_author')
        self.assertFalse(ok4)
        self.assertIn('absent', reason4)

    def test_select_author_provider_agy_or_prelaunch_fallback(self):
        task = {'issue': 29, 'author_route': ['agy_author', 'cursor_auto']}
        with mock.patch.object(providers, 'role_ready', return_value=(True, {'source': 'native'})), \
                mock.patch.object(providers, 'agy_quota_available',
                                  return_value=(True, 'ok', {})):
            prov, reason, _ = providers.select_author_provider(task, issue=29)
        self.assertEqual(prov, 'agy_author')
        self.assertEqual(reason, 'agy_author_selected')
        with mock.patch.object(providers, 'role_ready',
                               return_value=(False, 'not ready')), \
                mock.patch.object(providers, 'agy_author_canary_admitted',
                                  return_value=(False, 'no canary')):
            prov2, reason2, _ = providers.select_author_provider(task, issue=29)
        self.assertEqual(prov2, 'cursor_auto')
        self.assertEqual(reason2, 'agy_author_not_ready_fallback')
        # UNKNOWN private quota must HOLD — never Cursor fallback on either branch.
        with mock.patch.object(providers, 'role_ready',
                               return_value=(True, {'source': 'native'})), \
                mock.patch.object(providers, 'agy_quota_available', return_value=(
                    False, 'agy_quota_unknown_pending_reconcile', {'unknown_calls': 1})):
            with self.assertRaises(providers.ProviderError) as ctx:
                providers.select_author_provider(task, issue=29)
            self.assertEqual(ctx.exception.code, 'agy_quota_unknown_pending_reconcile')
            self.assertEqual(ctx.exception.charge, 'none')
        with mock.patch.object(providers, 'role_ready',
                               return_value=(False, 'not ready')), \
                mock.patch.object(providers, 'agy_author_canary_admitted',
                                  return_value=(True, {'phase': 'canary'})), \
                mock.patch.object(providers, 'agy_quota_available', return_value=(
                    False, 'agy_quota_unknown_pending_reconcile', {'unknown_calls': 2})):
            with self.assertRaises(providers.ProviderError) as ctx2:
                providers.select_author_provider(task, issue=29)
            self.assertEqual(ctx2.exception.code, 'agy_quota_unknown_pending_reconcile')
        # Known precharge unavailability still falls back Cursor.
        with mock.patch.object(providers, 'role_ready',
                               return_value=(True, {'source': 'native'})), \
                mock.patch.object(providers, 'agy_quota_available', return_value=(
                    False, 'agy_quota_exhausted', {'charged_calls': 5})):
            prov_u, reason_u, why_u = providers.select_author_provider(task, issue=29)
        self.assertEqual(prov_u, 'cursor_auto')
        self.assertEqual(reason_u, 'agy_author_unavailable_fallback')
        self.assertEqual(why_u, 'agy_quota_exhausted')
        # Codex author never selected / never faked READY.
        task_codex = {'author_route': ['codex_author', 'cursor_auto']}
        prov3, reason3, _ = providers.select_author_provider(task_codex)
        self.assertEqual(prov3, 'cursor_auto')
        self.assertEqual(reason3, 'default_cursor')
        # Default cursor.
        prov4, reason4, _ = providers.select_author_provider({'issue': 1})
        self.assertEqual(prov4, 'cursor_auto')
        self.assertEqual(reason4, 'default_cursor')

    def test_explicit_agy_only_never_falls_back_to_cursor(self):
        task = {'issue': 199, 'authorroute': ['agy_author']}
        for ready, canary, quota in ((False, False, True), (True, False, False),
                                     (False, True, False)):
            with self.subTest(ready=ready, canary=canary, quota=quota), \
                    mock.patch.object(providers, 'role_ready', return_value=(ready, 'ready')), \
                    mock.patch.object(providers, 'agy_author_canary_admitted',
                                      return_value=(canary, {})), \
                    mock.patch.object(providers, 'agy_quota_available',
                                      return_value=(quota, 'exhausted', {})):
                with self.assertRaises(providers.ProviderError) as error:
                    providers.select_author_provider(task, issue=199)
                self.assertEqual(error.exception.code, 'agy_author_unavailable_no_fallback')
                self.assertEqual(error.exception.charge, 'none')
        for routes in ([], ['unknown'], ['codex_author']):
            with self.assertRaises(providers.ProviderError):
                providers.select_author_provider({'authorroute': routes})
        with tempfile.TemporaryDirectory() as td, \
                mock.patch.object(lean_live, 'require_executor_uid', return_value=1002), \
                mock.patch.object(providers, 'role_ready', return_value=(False, 'no')), \
                mock.patch.object(providers, 'agy_author_canary_admitted', return_value=(False, {})), \
                mock.patch.object(lean_live, 'cursor_author_live') as cursor:
            with self.assertRaises(providers.ProviderError):
                lean_live.agy_author_live(task=task, worktree=Path(td),
                                          evidence_dir=Path(td) / 'evidence')
            cursor.assert_not_called()
            intent = json.loads((Path(td) / 'evidence' / 'author-intent.json').read_text())
            self.assertEqual(intent['phase'], 'HOLD_no_authorized_fallback')
            self.assertIsNone(intent['fallback_provider'])

    def test_agy_author_live_prelaunch_fallback_no_charge(self):
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            ev = Path(td) / 'author-1'
            ev.mkdir()
            task = {'issue': 29, 'attempt': 1, 'allowed_paths': ['a.py'],
                    'author_route': ['agy_author', 'cursor_auto']}
            calls = {'cursor': 0, 'charge': 0}

            def fake_cursor(**kwargs):
                calls['cursor'] += 1
                return {'candidate_sha': 'c' * 40, 'changed_paths': ['a.py'],
                        'provider': 'cursor_auto', 'model_launch': 1}

            with mock.patch.object(lean_live, 'require_executor_uid', return_value=1002), \
                    mock.patch.object(providers, 'role_ready',
                                   return_value=(False, 'not ready')), \
                    mock.patch.object(providers, 'agy_author_canary_admitted',
                                      return_value=(False, 'no canary')), \
                    mock.patch.object(lean_live, 'cursor_author_live',
                                      side_effect=fake_cursor), \
                    mock.patch.object(providers, 'record_agy_charge',
                                      side_effect=lambda *a, **k: calls.__setitem__(
                                          'charge', calls['charge'] + 1)):
                out = lean_live.agy_author_live(
                    task=task, worktree=work, evidence_dir=ev)
            self.assertEqual(out['provider'], 'cursor_auto')
            self.assertEqual(calls['cursor'], 1)
            self.assertEqual(calls['charge'], 0)

    def test_agy_author_live_injected_success_imports_and_commits(self):
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            # Minimal git repo as UID-current for commit path.
            import subprocess as sp
            sp.run(['git', 'init'], cwd=work, check=True, capture_output=True)
            sp.run(['git', 'config', 'user.email', 't@t'], cwd=work, check=True)
            sp.run(['git', 'config', 'user.name', 't'], cwd=work, check=True)
            (work / 'a.py').write_text('old\n')
            sp.run(['git', 'add', 'a.py'], cwd=work, check=True, capture_output=True)
            sp.run(['git', 'commit', '-m', 'base'], cwd=work, check=True, capture_output=True)
            base = sp.run(['git', 'rev-parse', 'HEAD'], cwd=work, check=True,
                          capture_output=True, text=True).stdout.strip()
            ev = Path(td) / 'author-2'
            ev.mkdir()
            task = {
                'issue': 29, 'attempt': 1, 'allowed_paths': ['a.py'],
                'runtime_base_sha': base,
                'author_route': ['agy_author', 'cursor_auto'],
            }
            receipt = {
                'phase': 'imported', 'changed_paths': ['a.py'],
                'transcript_sha256': 'd' * 64,
            }

            def fake_invoke(**kwargs):
                return {
                    'changed_paths': ['a.py'],
                    'payloads': {'a.py': b'new\n'},
                    'native_receipt': receipt,
                }

            class FakeBudget:
                def remaining(self, *a):
                    return float('inf')

                def charge(self, *a):
                    return None

            (Path(td) / 'staging').mkdir()
            (Path(td) / 'input').mkdir()
            commits = {'n': 0}

            def git_side(cwd, *args, **k):
                if args[:2] == ('rev-parse', 'HEAD'):
                    return base if commits['n'] == 0 else 'f' * 40
                if args[:1] == ('status',):
                    return ''
                if args[0] == 'add':
                    return ''
                if args[0] == '-c' or (args and 'commit' in args):
                    commits['n'] += 1
                    return ''
                return ''

            with mock.patch.object(providers, 'role_ready',
                                   return_value=(True, {'source': 'native'})), \
                    mock.patch.object(providers, 'agy_quota_available',
                                      return_value=(True, 'ok', {})), \
                    mock.patch.object(lean_live, '_load_native', return_value=mock.Mock()), \
                    mock.patch.object(lean_live, 'shared_agy_budget',
                                      return_value=FakeBudget()), \
                    mock.patch.object(lean_live, '_agy_materialize_qa_snapshot',
                                      return_value={
                                          'qa_work': Path(td) / 'staging',
                                          'input_dir': Path(td) / 'input',
                                          'ref': 'refs/lean-qa/29/x',
                                      }), \
                    mock.patch.object(lean_live, 'load_short_rules',
                                      return_value=('RULES', 'e' * 64, Path('AGENTS.md'))), \
                    mock.patch.object(lean_live, 'materialize_inputs', return_value=[]), \
                    mock.patch.object(providers, 'record_agy_charge', return_value={}), \
                    mock.patch.object(lean_live.os, 'geteuid', return_value=1002), \
                    mock.patch.object(lean_live, 'git', side_effect=git_side):
                out = lean_live.agy_author_live(
                    task=task, worktree=work, evidence_dir=ev, _invoke=fake_invoke)
            self.assertEqual(out['provider'], 'agy_author')
            self.assertEqual(out['candidate_sha'], 'f' * 40)
            self.assertEqual((work / 'a.py').read_bytes(), b'new\n')

    def test_agy_author_qualification_gates_and_fake_ready_denial(self):
        cand = 'c' * 40
        receipt = {'phase': 'imported', 'changed_paths': ['x.py'],
                   'transcript_sha256': 'b' * 64}
        # Bare merged_sha + caller qa_verdict=PASS is insufficient (no QA identity/SHA).
        ok0, why0 = lean_live.evaluate_agy_author_qualification_gates(
            claim={'merged_sha': 'a' * 40},
            native_receipt=receipt,
            candidate_sha=cand, qa_verdict='PASS', ci_ok=True,
            deploy_accepted=True, live_sha='a' * 40)
        self.assertFalse(ok0)
        self.assertEqual(why0, 'qa_record_absent')
        # Actual Root claim shape (issue 182): qa_provider + last_qa + routes.qa.
        real_claim = {
            'merged_sha': 'a' * 40,
            'qa_provider': 'codex_sol_medium',
            'routes': {'qa': 'codex_sol_medium'},
            'last_qa': {
                'verdict': 'PASS', 'reviewed_sha': cand, 'charge': 'charged',
                'findings': [],
            },
        }
        ok, why = lean_live.evaluate_agy_author_qualification_gates(
            claim=real_claim, native_receipt=receipt,
            candidate_sha=cand, qa_verdict='PASS', ci_ok=True,
            deploy_accepted=True, live_sha='a' * 40)
        self.assertTrue(ok)
        self.assertEqual(why, 'gates_satisfied')
        # Missing independent QA provider identity fails closed.
        ok_id, why_id = lean_live.evaluate_agy_author_qualification_gates(
            claim={'merged_sha': 'a' * 40,
                   'last_qa': {'verdict': 'PASS', 'reviewed_sha': cand,
                               'charge': 'charged', 'findings': []}},
            native_receipt=receipt,
            candidate_sha=cand, qa_verdict='PASS', ci_ok=True,
            deploy_accepted=True, live_sha='a' * 40)
        self.assertFalse(ok_id)
        self.assertEqual(why_id, 'qa_provider_missing')
        # Missing reviewed SHA fails closed.
        ok_sha, why_sha = lean_live.evaluate_agy_author_qualification_gates(
            claim={'merged_sha': 'a' * 40, 'qa_provider': 'codex_sol_medium',
                   'last_qa': {'verdict': 'PASS', 'charge': 'charged', 'findings': []}},
            native_receipt=receipt,
            candidate_sha=cand, qa_verdict='PASS', ci_ok=True,
            deploy_accepted=True, live_sha='a' * 40)
        self.assertFalse(ok_sha)
        self.assertEqual(why_sha, 'qa_reviewed_sha_missing')
        # Incomplete native / canary-style receipt denied.
        ok2, why2 = lean_live.evaluate_agy_author_qualification_gates(
            claim=real_claim, native_receipt={'phase': 'validated', 'changed_paths': ['x.py'],
                                              'transcript_sha256': 'b' * 64},
            candidate_sha=cand, qa_verdict='PASS', ci_ok=True,
            deploy_accepted=True, live_sha=cand)
        self.assertFalse(ok2)
        self.assertEqual(why2, 'native_not_imported')
        ok3, why3 = lean_live.evaluate_agy_author_qualification_gates(
            claim=real_claim, native_receipt=receipt,
            candidate_sha=cand, qa_verdict='FAIL', ci_ok=True,
            deploy_accepted=True, live_sha=cand)
        self.assertFalse(ok3)
        self.assertEqual(why3, 'qa_not_pass')
        # Different reviewed candidate must not PASS gates.
        ok4, why4 = lean_live.evaluate_agy_author_qualification_gates(
            claim={'merged_sha': cand, 'qa_provider': 'codex_sol_medium',
                   'last_qa': {'verdict': 'PASS', 'reviewed_sha': 'd' * 40,
                               'charge': 'charged', 'findings': []}},
            native_receipt=receipt,
            candidate_sha=cand, qa_verdict='PASS', ci_ok=True,
            deploy_accepted=True, live_sha=cand)
        self.assertFalse(ok4)
        self.assertEqual(why4, 'qa_candidate_mismatch')

    def test_agy_author_canary_exact_vs_wrong_precharge(self):
        """Exact CANARY digest selects AGY; mismatch falls back Cursor before charge."""
        task = {
            'issue': 29, 'revision': 'a' * 64, 'goal': 'canary',
            'allowed_paths': ['a.py'], 'author_route': ['agy_author', 'cursor_auto'],
            'worktree': '/tmp/runtime-wt', 'runtime_base_sha': 'b' * 40,
            'author_attempt': 3, 'attempt': 3,
        }
        canary_meta = {
            'phase': 'canary', 'task_sha256': 'c' * 64,
            'model': providers.AGY_MODEL, 'source': 'native_qualification_canary',
        }
        with mock.patch.object(providers, 'role_ready',
                               return_value=(False, 'not ready')), \
                mock.patch.object(providers, 'agy_author_canary_admitted',
                                  return_value=(True, canary_meta)), \
                mock.patch.object(providers, 'agy_quota_available',
                                  return_value=(True, 'ok', {})):
            prov, reason, meta = providers.select_author_provider(task, issue=29)
        self.assertEqual(prov, 'agy_author')
        self.assertEqual(reason, 'agy_author_canary_selected')
        self.assertEqual(meta.get('phase'), 'canary')
        # role_ready stays false for canary.
        with mock.patch.object(providers, '_import_native',
                               side_effect=providers.ProviderError('native_missing')), \
                mock.patch.object(providers, 'read_ready_marker', return_value=None):
            ready, _ = providers.role_ready('agy_author')
        self.assertFalse(ready)
        with mock.patch.object(providers, 'role_ready',
                               return_value=(False, 'not ready')), \
                mock.patch.object(providers, 'agy_author_canary_admitted',
                                  return_value=(False, 'mismatch')):
            prov2, reason2, _ = providers.select_author_provider(task, issue=29)
        self.assertEqual(prov2, 'cursor_auto')
        self.assertEqual(reason2, 'agy_author_not_ready_fallback')

    def test_agy_author_prompt_cwd_and_material_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            mat = Path(td) / 'AGENTS.md'
            mat.write_text('TRUSTED RULES BODY\n' + ('x' * 100), encoding='utf-8')
            materials = [{
                'kind': 'text', 'delivered_path': str(mat),
                'bytes': mat.stat().st_size,
                'sha256': hashlib.sha256(mat.read_bytes()).hexdigest(),
            }]
            prompt = lean_live._agy_author_prompt(
                {'issue': 29, 'allowed_paths': ['a.py'], 'revision': 'r' * 64},
                rules_text='RULES\n', materials=materials)
            self.assertIn('private export cwd', prompt)
            self.assertNotIn(str(td), prompt.split('ACTUAL INPUT MATERIALS')[0])
            self.assertIn('TRUSTED RULES BODY', prompt)
            self.assertIn('x' * 100, prompt)
            # Full text retained (no 20k truncate).
            self.assertIn(('x' * 100), prompt)
            # Missing material fails closed (no silent omit).
            with self.assertRaises(lean_live.LiveError) as ctx:
                lean_live._agy_author_prompt(
                    {'issue': 29, 'allowed_paths': ['a.py']},
                    rules_text='RULES\n',
                    materials=[{'kind': 'text', 'delivered_path': str(Path(td) / 'missing.md')}])
            self.assertEqual(ctx.exception.code, 'author_material_unreadable')
            # Unsupported image kind fails closed before prompt/charge — no silent skip.
            img = Path(td) / 'mock.png'
            img.write_bytes(b'\x89PNG\r\n')
            with self.assertRaises(lean_live.LiveError) as ctx_img:
                lean_live._agy_author_prompt(
                    {'issue': 29, 'allowed_paths': ['a.py']},
                    rules_text='RULES\n',
                    materials=[{
                        'kind': 'image', 'delivered_path': str(img),
                        'bytes': img.stat().st_size,
                        'sha256': hashlib.sha256(img.read_bytes()).hexdigest(),
                    }])
            self.assertEqual(ctx_img.exception.code, 'unsupported_material_kind')
            self.assertEqual(ctx_img.exception.detail, 'image')
        # Source must not use pickle Queue for AGY author IPC.
        src = inspect.getsource(lean_live.agy_author_live)
        self.assertNotIn('multiprocessing', src)
        self.assertNotIn('Queue(', src)
        self.assertIn('_agy_ipc_pack', src)
        self.assertIn('os.fork()', src)

    def test_agy_author_repair_head_keeps_base_and_attempt(self):
        """Repair HEAD!=frozen base is allowed; attempt enters fingerprint."""
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            import subprocess as sp
            sp.run(['git', 'init'], cwd=work, check=True, capture_output=True)
            sp.run(['git', 'config', 'user.email', 't@t'], cwd=work, check=True)
            sp.run(['git', 'config', 'user.name', 't'], cwd=work, check=True)
            (work / 'a.py').write_text('old\n')
            sp.run(['git', 'add', 'a.py'], cwd=work, check=True, capture_output=True)
            sp.run(['git', 'commit', '-m', 'base'], cwd=work, check=True, capture_output=True)
            base = sp.run(['git', 'rev-parse', 'HEAD'], cwd=work, check=True,
                          capture_output=True, text=True).stdout.strip()
            (work / 'a.py').write_text('cand\n')
            sp.run(['git', 'add', 'a.py'], cwd=work, check=True, capture_output=True)
            sp.run(['git', 'commit', '-m', 'prior'], cwd=work, check=True, capture_output=True)
            head = sp.run(['git', 'rev-parse', 'HEAD'], cwd=work, check=True,
                          capture_output=True, text=True).stdout.strip()
            self.assertNotEqual(base, head)
            ev = Path(td) / 'author-repair'
            ev.mkdir()
            task = {
                'issue': 29, 'author_attempt': 2, 'allowed_paths': ['a.py'],
                'runtime_base_sha': base, 'revision': 'r' * 64,
                'author_route': ['agy_author', 'cursor_auto'],
            }
            receipt = {
                'phase': 'imported', 'changed_paths': ['a.py'],
                'transcript_sha256': 'd' * 64,
            }
            seen = {}

            def fake_invoke(**kwargs):
                return {
                    'changed_paths': ['a.py'],
                    'payloads': {'a.py': b'repaired\n'},
                    'native_receipt': receipt,
                }

            class FakeBudget:
                def remaining(self, *a):
                    return float('inf')

                def charge(self, *a):
                    return None

            (Path(td) / 'staging').mkdir()
            (Path(td) / 'input').mkdir()
            commits = {'n': 0}

            def git_side(cwd, *args, **k):
                if args[:2] == ('rev-parse', 'HEAD'):
                    return head if commits['n'] == 0 else 'e' * 40
                if args[:1] == ('status',):
                    return ''
                if args[0] == 'add':
                    return ''
                if args[0] == '-c' or (args and 'commit' in args):
                    commits['n'] += 1
                    return ''
                return ''

            def snap(**kwargs):
                seen['candidate_sha'] = kwargs.get('candidate_sha')
                seen['base_sha'] = kwargs.get('base_sha')
                return {
                    'qa_work': Path(td) / 'staging',
                    'input_dir': Path(td) / 'input',
                    'ref': 'refs/lean-qa/29/y',
                }

            with mock.patch.object(providers, 'role_ready',
                                   return_value=(True, {'source': 'native'})), \
                    mock.patch.object(providers, 'agy_quota_available',
                                      return_value=(True, 'ok', {})), \
                    mock.patch.object(lean_live, '_load_native', return_value=mock.Mock()), \
                    mock.patch.object(lean_live, 'shared_agy_budget',
                                      return_value=FakeBudget()), \
                    mock.patch.object(lean_live, '_agy_materialize_qa_snapshot',
                                      side_effect=snap), \
                    mock.patch.object(lean_live, 'load_short_rules',
                                      return_value=('RULES', 'e' * 64, Path('AGENTS.md'))), \
                    mock.patch.object(lean_live, 'materialize_inputs', return_value=[]), \
                    mock.patch.object(providers, 'record_agy_charge', return_value={}), \
                    mock.patch.object(lean_live.os, 'geteuid', return_value=1002), \
                    mock.patch.object(lean_live, 'git', side_effect=git_side):
                out = lean_live.agy_author_live(
                    task=task, worktree=work, evidence_dir=ev, _invoke=fake_invoke)
            self.assertEqual(seen['candidate_sha'], head)
            self.assertEqual(seen['base_sha'], base)
            self.assertEqual(out['author_attempt'], 2)
            self.assertEqual(out['head_before'], head)
            self.assertEqual(out['base_sha'], base)
            fp = lean_live._agy_author_operation_fingerprint(task, base, 2)
            self.assertEqual(out['operation_fingerprint'], fp)

    def test_wrong_task_sha_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            task = {'issue': 29, 'worktree': str(work), 'attempt': 1}
            with mock.patch.object(providers, 'role_ready',
                                   return_value=(True, {'source': 'native'})), \
                    mock.patch.object(providers, 'agy_quota_available',
                                      return_value=(True, 'ok', {})), \
                    mock.patch.object(lean_live, '_load_native', return_value=mock.Mock(
                        invoke=mock.Mock(), parse_stream=mock.Mock())), \
                    mock.patch.object(lean_live, 'git',
                                      side_effect=lambda *a, **k: 'a' * 40):
                with self.assertRaises(providers.ProviderError) as ctx:
                    lean_live.agy_qa_live(
                        task=task, candidate_sha='b' * 40,
                        evidence_dir=Path(td) / 'qa')
            self.assertEqual(ctx.exception.code, 'qa_head_mismatch')


class Od020InstallPairTests(unittest.TestCase):
    def test_remove_agy_per_issue_daily_only(self):
        policy = {
            'schema': 1,
            'providers': {
                'agy': {'qa': 'unlimited', 'per_issue_daily': 5},
                'codex': {'qa': 3},
            },
            'slots': {'slot2': {'agy': {'qa': 'unlimited'}}},
        }
        cleaned = lean_install.remove_agy_per_issue_daily(policy)
        self.assertNotIn('per_issue_daily', cleaned['providers']['agy'])
        self.assertEqual(cleaned['providers']['agy']['qa'], 'unlimited')
        self.assertEqual(cleaned['providers']['codex']['qa'], 3)
        self.assertEqual(policy['providers']['agy']['per_issue_daily'], 5)

    def test_budget_left_eligible_float_inf_and_rejects(self):
        # Default / product QA: positive finite + inf.
        self.assertTrue(lean_live.budget_left_eligible(float('inf')))
        self.assertTrue(lean_live.budget_left_eligible(2.5))
        self.assertTrue(lean_live.budget_left_eligible(1))
        self.assertFalse(lean_live.budget_left_eligible(0))
        self.assertFalse(lean_live.budget_left_eligible(-1))
        self.assertFalse(lean_live.budget_left_eligible(float('-inf')))
        self.assertFalse(lean_live.budget_left_eligible(True))
        self.assertFalse(lean_live.budget_left_eligible(None))
        self.assertFalse(lean_live.budget_left_eligible(float('nan')))
        # Successor (restored): positive finite + inf (not exact-1-only).
        self.assertTrue(lean_live.budget_left_eligible(3, successor=True))
        self.assertTrue(lean_live.budget_left_eligible(1, successor=True))
        self.assertTrue(lean_live.budget_left_eligible(float('inf'), successor=True))
        self.assertFalse(lean_live.budget_left_eligible(0, successor=True))
        # Legacy exact_one: finite==1 + OD-020 inf; 2 refused.
        self.assertTrue(lean_live.budget_left_eligible(1, exact_one=True))
        self.assertFalse(lean_live.budget_left_eligible(2, exact_one=True))
        self.assertTrue(lean_live.budget_left_eligible(float('inf'), exact_one=True))

    def test_od020_busy_writer_zero_changes(self):
        """LockRegistry writer busy ⇒ refuse with zero filesystem writes."""
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / 'repo'
            repo.mkdir()
            fake_reg = mock.Mock()
            fake_reg.acquire.return_value = False
            fake_reg.release = mock.Mock()
            writes = []

            def track_atomic(path, data, mode=0o644, uid=0, gid=0):
                writes.append(str(path))
                raise AssertionError('atomic_write must not run when writer busy')

            with mock.patch.object(lean_install, 'git_blob', return_value=b'x'), \
                    mock.patch.object(lean_install, '_agy_executor_quiet'), \
                    mock.patch('os.geteuid', return_value=0), \
                    mock.patch('os.open', return_value=3), \
                    mock.patch('fcntl.flock'), \
                    mock.patch('os.close'), \
                    mock.patch.dict('sys.modules', {
                        'slots': mock.Mock(
                            LockRegistry=mock.Mock(return_value=fake_reg),
                            task_record=lambda *a, **k: {'issue': 29, 'writer': True},
                        ),
                    }), \
                    mock.patch.object(lean_install, 'atomic_write', side_effect=track_atomic):
                # Force import path used inside apply
                with mock.patch.object(lean_install, 'ACTIONS_TRAIN_INSTALL', Path(td)), \
                        mock.patch.object(lean_install, 'BUDGETS_POLICY', Path(td) / 'budgets.json'), \
                        mock.patch.object(lean_install, 'CONTROLLER_LOCK', Path(td) / 'c.lock'), \
                        mock.patch.object(lean_install, 'INTEGRATION_LOCK', Path(td) / 'i.lock'), \
                        mock.patch.object(lean_install, 'WRITER_REGISTRY_LOCK', Path(td) / 'r.lock'), \
                        mock.patch.object(lean_install, 'STATE_ROOT', Path(td)):
                    (Path(td) / 'c.lock').write_text('')
                    (Path(td) / 'i.lock').write_text('')
                    (Path(td) / 'r.lock').write_text('')
                    with self.assertRaises(lean_install.InstallError) as ctx:
                        lean_install.apply_od020_paired(repo, 'a' * 40, dry_run=False)
            self.assertIn('writer busy', str(ctx.exception).lower())
            self.assertEqual(writes, [])

    def test_od020_midwrite_rollback_preserves_history(self):
        """Mid-write failure restores saved-before bytes; history untouched."""
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            recv = td / 'receiver.py'
            slots = td / 'live' / 'slots.py'
            slots.parent.mkdir(parents=True)
            budgets = td / 'budgets.json'
            hist = td / 'slot1.json'
            recv.write_bytes(b'OLD_RECV')
            slots.write_bytes(b'OLD_SLOTS')
            budgets.write_text(json.dumps({
                'schema': 1,
                'providers': {'agy': {'qa': 'unlimited', 'per_issue_daily': 5}},
                'slots': {},
            }) + '\n')
            hist_raw = b'{"history":true}'
            hist.write_bytes(hist_raw)
            # root-owned regular meta stub via _regular_root_bytes mock
            meta = {'sha256': '', 'uid': 0, 'gid': 0, 'mode': 0o644, 'size': 0}

            def fake_regular(path):
                raw = Path(path).read_bytes()
                return raw, dict(meta, sha256=lean_install.sha256_bytes(raw), size=len(raw))

            blobs = {
                'scripts/chatops/actions_train/receiver.py': b'NEW_RECV',
                'scripts/chatops/actions_train/live/slots.py': b'NEW_SLOTS',
            }
            calls = {'n': 0}

            def fake_atomic(path, data, mode=0o644, uid=0, gid=0):
                path = Path(path)
                # Fail on second real target write (after backups+receipt).
                if path.name in ('receiver.py', 'slots.py', 'budgets.json'):
                    calls['n'] += 1
                    if calls['n'] == 2:
                        path.write_bytes(data if isinstance(data, bytes) else data.encode())
                        raise lean_install.InstallError('simulated mid-write fail')
                raw = data if isinstance(data, bytes) else data.encode()
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(raw)

            fake_reg = mock.Mock()
            fake_reg.acquire.return_value = True
            fake_reg.release = mock.Mock()
            with mock.patch.object(lean_install, 'git_blob',
                                   side_effect=lambda r, s, rel: blobs[rel]), \
                    mock.patch.object(lean_install, '_agy_executor_quiet'), \
                    mock.patch.object(lean_install, '_regular_root_bytes',
                                      side_effect=fake_regular), \
                    mock.patch.object(lean_install, 'atomic_write', side_effect=fake_atomic), \
                    mock.patch.object(lean_install, 'write_config'), \
                    mock.patch('os.geteuid', return_value=0), \
                    mock.patch('os.open', return_value=3), \
                    mock.patch('fcntl.flock'), \
                    mock.patch('os.close'), \
                    mock.patch.dict('sys.modules', {
                        'slots': mock.Mock(
                            LockRegistry=mock.Mock(return_value=fake_reg),
                            task_record=lambda *a, **k: {'issue': 29, 'writer': True},
                        ),
                    }), \
                    mock.patch.object(lean_install, 'ACTIONS_TRAIN_INSTALL', td), \
                    mock.patch.object(lean_install, 'BUDGETS_POLICY', budgets), \
                    mock.patch.object(lean_install, 'CONTROLLER_LOCK', td / 'c.lock'), \
                    mock.patch.object(lean_install, 'INTEGRATION_LOCK', td / 'i.lock'), \
                    mock.patch.object(lean_install, 'WRITER_REGISTRY_LOCK', td / 'r.lock'), \
                    mock.patch.object(lean_install, 'STATE_ROOT', td):
                (td / 'c.lock').write_text('')
                (td / 'i.lock').write_text('')
                (td / 'r.lock').write_text('')
                with self.assertRaises(lean_install.InstallError):
                    lean_install.apply_od020_paired(td / 'repo', 'b' * 40, dry_run=False)
            self.assertEqual(recv.read_bytes(), b'OLD_RECV')
            self.assertEqual(slots.read_bytes(), b'OLD_SLOTS')
            self.assertEqual(hist.read_bytes(), hist_raw)


class WakeBudgetStageTests(unittest.TestCase):
    def test_wake_budget_author_insufficient_no_deadline_ok(self):
        adapters = lean_run.Adapters(deadline=None)
        self.assertFalse(lean_run._wake_budget_exhausted(adapters, 'author'))
        self.assertFalse(lean_run._wake_budget_exhausted(adapters, 'qa'))

    def test_wake_budget_author_rem50_exhausted(self):
        adapters = lean_run.Adapters(deadline=time.monotonic() + 50)
        self.assertTrue(lean_run._wake_budget_exhausted(adapters, 'author'))
        self.assertTrue(lean_run._wake_budget_exhausted(adapters, 'repair'))
        self.assertTrue(lean_run._wake_budget_exhausted(adapters, 'qa'))

    def test_wake_budget_enough_window_proceeds(self):
        # AUTHOR need=1260, QA need=1860
        adapters = lean_run.Adapters(deadline=time.monotonic() + 2000)
        self.assertFalse(lean_run._wake_budget_exhausted(adapters, 'author'))
        self.assertFalse(lean_run._wake_budget_exhausted(adapters, 'qa'))
        adapters_mid = lean_run.Adapters(deadline=time.monotonic() + 1300)
        self.assertFalse(lean_run._wake_budget_exhausted(adapters_mid, 'author'))
        self.assertTrue(lean_run._wake_budget_exhausted(adapters_mid, 'qa'))
        adapters2 = lean_run.Adapters(deadline=time.monotonic() + 1900)
        self.assertFalse(lean_run._wake_budget_exhausted(adapters2, 'qa'))

    def test_wake_resume_preserves_stage_attempts(self):
        with tempfile.TemporaryDirectory() as td:
            adapters, state = make_flow_adapters(td, shas=[_sha(1)])
            adapters.deadline = time.monotonic() + 30
            comment, _ = owner_task_comment(issue=910)
            adm = lean_run.admit_comment(
                comment, {'number': 910, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['status'], 'wake_resume')
            self.assertEqual(out['claim']['phase'], 'WAKE_RESUME')
            self.assertEqual(state['author_calls'], 0)
            self.assertEqual(int((out['claim'].get('attempts') or {}).get('author') or 0), 0)


class Od018TransportSeamTests(unittest.TestCase):
    def test_agy_bundle_create_head_and_fetch_exact_candidate(self):
        """Real local git: bundle create HEAD (not bare SHA) + fetch tip == candidate."""
        import subprocess
        mat = inspect.getsource(lean_live._agy_materialize_qa_snapshot)
        self.assertIn("'HEAD'", mat)
        self.assertIn('chown(tmp_bundle', mat)
        self.assertNotIn(
            "bundle', 'create', str(tmp_path), candidate_sha", mat)
        # Proven recipe: named ref required; bare SHA → empty bundle refused.
        with tempfile.TemporaryDirectory() as td:
            td = Path(td)
            repo = td / 'author'
            repo.mkdir()
            env = {
                'PATH': '/usr/bin:/bin', 'HOME': str(td),
                'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
                'GIT_CONFIG_SYSTEM': '/dev/null',
            }
            def g(*args):
                return subprocess.run(
                    ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', *args],
                    cwd=repo, env=env, capture_output=True, text=True, check=True)
            g('init')
            g('config', 'user.email', 't@example.com')
            g('config', 'user.name', 't')
            (repo / 'f.txt').write_text('x\n')
            g('add', 'f.txt')
            g('commit', '-m', 'c1')
            head = g('rev-parse', 'HEAD').stdout.strip()
            self.assertEqual(len(head), 40)
            empty = td / 'empty.bundle'
            bad = subprocess.run(
                ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                 'bundle', 'create', str(empty), head],
                cwd=repo, env=env, capture_output=True, text=True)
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn('empty bundle', (bad.stderr or bad.stdout or '').lower())
            good = td / 'ok.bundle'
            g('bundle', 'create', str(good), 'HEAD')
            dest = td / 'dest'
            dest.mkdir()
            subprocess.run(
                ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', 'init'],
                cwd=dest, env=env, check=True, capture_output=True)
            subprocess.run(
                ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                 'fetch', '--no-tags', str(good), f'{head}:refs/lean-qa/t'],
                cwd=dest, env=env, check=True, capture_output=True)
            tip = subprocess.run(
                ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                 'rev-parse', 'refs/lean-qa/t'],
                cwd=dest, env=env, capture_output=True, text=True, check=True
            ).stdout.strip()
            self.assertEqual(tip, head)
            # Ownership drop order: chown fresh tmpdir before bundle Git drop.
            order = []
            real_chown = os.chown

            def track_chown(path, uid, gid):
                order.append(('chown', str(path), uid, gid))
                try:
                    real_chown(path, uid, gid)
                except OSError:
                    pass

            with mock.patch.object(lean_live, 'AGY_QA_GIT_BASE', dest), \
                    mock.patch.object(lean_live, 'AGY_QA_WORKTREES', td / 'wt'), \
                    mock.patch.object(lean_live, 'AGY_QA_INPUTS', td / 'inputs'), \
                    mock.patch.object(lean_live, 'git', side_effect=lambda cwd, *a, **k: (
                        head if 'HEAD' in a else (
                            '' if a and a[0] == 'status' else head))), \
                    mock.patch.object(lean_live, '_agy_plain_git') as plain, \
                    mock.patch('os.chown', side_effect=track_chown), \
                    mock.patch('os.geteuid', return_value=0):
                (td / 'wt').mkdir(exist_ok=True)
                (td / 'inputs').mkdir(exist_ok=True)

                def fake_plain(cwd, *args, home='/nonexistent', drop=None, timeout=120):
                    order.append(('git', list(args), drop))
                    if args[:2] == ('bundle', 'create'):
                        self.assertEqual(args[3], 'HEAD')
                        Path(args[2]).write_bytes(good.read_bytes())
                        return ''
                    if args and args[0] == 'rev-parse' and 'refs/lean-qa' in str(args):
                        raise lean_live.LiveError('agy_plain_git_failed', 'missing')
                    if args and args[0] == 'fetch':
                        return ''
                    if args[:2] == ('worktree', 'add'):
                        qa = Path(args[3])
                        qa.mkdir(parents=True, exist_ok=True)
                        return ''
                    if args and args[0] == 'rev-parse' and 'HEAD' in args:
                        return head
                    if args and args[0] == 'status':
                        return ''
                    return head

                plain.side_effect = fake_plain
                out = lean_live._agy_materialize_qa_snapshot(
                    author_source=repo, candidate_sha=head, base_sha=head,
                    issue=29, operation='abc123')
            self.assertEqual(out['candidate_sha'], head)
            chowns_before_bundle = [
                e for e in order
                if e[0] == 'chown' and 'gb-agy-bundle-' in e[1]
            ]
            bundle_git = [
                e for e in order
                if e[0] == 'git' and e[1][:2] == ['bundle', 'create']
            ]
            self.assertTrue(chowns_before_bundle)
            self.assertTrue(bundle_git)
            self.assertLess(
                order.index(chowns_before_bundle[0]),
                order.index(bundle_git[0]))
            self.assertEqual(chowns_before_bundle[0][2], lean_live.CURSOR_UID)

    def test_agy_prompt_diff_source_and_native_evidence_under_input(self):
        prompt_src = inspect.getsource(lean_live._agy_build_prompt)
        self.assertIn('diff_source', prompt_src)
        live_src = inspect.getsource(lean_live.agy_qa_live)
        self.assertIn('diff_source=author_source', live_src)
        self.assertIn("native-evidence", live_src)
        inv = inspect.getsource(lean_live._agy_product_invoke)
        self.assertIn('native_evidence', inv)
        self.assertIn('_agy_collect_native_evidence', inv)

    def test_wake_resume_qa_restores_ci_pass_capacity_two_wake(self):
        """Wake1: Codex capacity defer, no AGY/merge/deploy. Wake2: AGY only + DEV."""
        with tempfile.TemporaryDirectory() as td:
            cand = _sha(42)
            adapters, state = make_flow_adapters(td, shas=[cand])
            state['codex_calls'] = 0
            state['agy_calls'] = 0

            def qa(claim):
                state['qa_calls'] += 1
                sha = claim['candidate_sha']
                state['qa_worktrees'].append(claim.get('worktree'))
                state['qa_bases'].append(claim.get('base_sha'))
                state['qa_evidence_dirs'].append(claim.get('evidence_dir'))
                resume = claim.get('resume_provider') or claim.get('qa_provider')
                if resume == 'agy_qa':
                    state['agy_calls'] += 1
                    return {
                        'verdict': 'PASS', 'findings': [], 'reviewed_sha': sha,
                        'charge': 'charged', 'provider': 'agy_qa',
                    }
                state['codex_calls'] += 1
                if state['codex_calls'] == 1:
                    raise providers.ProviderError(
                        'wake_defer_capacity_fallback', 'remaining<1860',
                        charge='charged')
                self.fail('Codex must not rerun on capacity-fallback resume')

            adapters.qa = qa
            # Deploy must not be accepted until real server ACCEPTED on second wake.
            deploy_calls = {'n': 0}

            def deploy(claim):
                deploy_calls['n'] += 1
                return {
                    'accepted': True, 'live_sha': claim['merged_sha'],
                    'receipt': {'status': 'ACCEPTED', 'line': 'ACCEPTED'},
                }

            adapters.deploy = deploy
            comment, _ = owner_task_comment(
                issue=911,
                independentfallback=['agy_qa'],
                qaroute=['codex_sol_medium'],
            )
            adm = lean_run.admit_comment(
                comment, {'number': 911, 'state': 'open'}, {'id': REPO_ID})
            out1 = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out1['status'], 'wake_resume')
            self.assertEqual(out1['claim']['phase'], 'WAKE_RESUME')
            self.assertEqual(out1['claim'].get('stage'), 'qa')
            self.assertEqual(out1['claim'].get('resume_provider'), 'agy_qa')
            self.assertEqual(out1['claim'].get('wake'), 'capacity_fallback_budget')
            self.assertEqual(state['codex_calls'], 1)
            self.assertEqual(state['agy_calls'], 0)
            self.assertEqual(state['merge_calls'], 0)
            self.assertEqual(deploy_calls['n'], 0)
            # Negative: must not report DEV accepted before server ACCEPTED.
            self.assertNotEqual(out1['status'], 'dev_accepted_uat_pending')
            self.assertNotEqual(
                out1['claim'].get('phase'), 'DEV_ACCEPTED_UAT_PENDING')
            self.assertNotEqual(out1['claim'].get('phase'), 'DEV_ACCEPTED')

            out2 = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out2['status'], 'dev_accepted_uat_pending')
            self.assertEqual(out2['claim']['phase'], 'DEV_ACCEPTED_UAT_PENDING')
            self.assertEqual(state['codex_calls'], 1)
            self.assertEqual(state['agy_calls'], 1)
            self.assertEqual(state['qa_calls'], 2)
            self.assertEqual(state['merge_calls'], 1)
            self.assertEqual(deploy_calls['n'], 1)
            self.assertNotIn('resume_provider', out2['claim'] or {})

    def test_capacity_agy_resume_shared_budget_zero_never_calls_codex(self):
        """After Codex capacity, exhausted AGY shared budget must not launch Codex."""
        from types import SimpleNamespace
        task = {
            'issue': 375, 'worktree': '/unused/frozen',
            'runtime_base_sha': 'a' * 40, 'independentfallback': ['agy_qa'],
        }
        claim = {
            'issue': 375, 'candidate_sha': 'b' * 40, 'task': task,
            'resume_provider': 'agy_qa',
        }
        with tempfile.TemporaryDirectory() as td:
            ev = Path(td)
            with mock.patch.object(providers, 'role_ready', return_value=(True, {})), \
                    mock.patch.object(providers, 'agy_quota_available',
                                      return_value=(True, 'ok', {})), \
                    mock.patch.object(lean_live, '_load_native',
                                      return_value=SimpleNamespace(
                                          invoke=lambda: None, parse_stream=lambda: None)), \
                    mock.patch.object(lean_live, 'git', side_effect=['b' * 40, '']), \
                    mock.patch.object(lean_live, 'load_short_rules',
                                      return_value=('rules', 'hash', Path('/unused/rules'))), \
                    mock.patch.object(lean_live, 'shared_agy_budget',
                                      return_value=SimpleNamespace(
                                          remaining=lambda *a: 0)), \
                    mock.patch.object(lean_live, 'codex_qa_live',
                                      return_value={'unexpected': 'second Codex call'}) as codex:
                with self.assertRaises(providers.ProviderError) as ctx:
                    lean_live._qa_resume_agy_capacity(claim, task, ev)
                self.assertEqual(ctx.exception.code, 'qa_capacity_control_unsupported')
                self.assertEqual(ctx.exception.charge, 'none')
                self.assertEqual(codex.call_count, 0)

    def test_capacity_agy_ineligible_wake_preserves_pending_not_dev_accepted(self):
        """Known no-call AGY capacity HOLD must not become false DEV accepted."""
        with tempfile.TemporaryDirectory() as td:
            cand = _sha(77)
            adapters, state = make_flow_adapters(td, shas=[cand])
            state['codex_calls'] = 0

            def qa(claim):
                state['qa_calls'] += 1
                resume = claim.get('resume_provider') or claim.get('qa_provider')
                if resume == 'agy_qa':
                    raise providers.ProviderError(
                        'agy_capacity_alternative_ineligible',
                        'shared_budget_ineligible', charge='none')
                state['codex_calls'] += 1
                raise providers.ProviderError(
                    'wake_defer_capacity_fallback', 'remaining<1860', charge='charged')

            adapters.qa = qa
            comment, _ = owner_task_comment(
                issue=912, independentfallback=['agy_qa'], qaroute=['codex_sol_medium'])
            adm = lean_run.admit_comment(
                comment, {'number': 912, 'state': 'open'}, {'id': REPO_ID})
            out1 = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out1['status'], 'wake_resume')
            self.assertEqual(out1['claim'].get('resume_provider'), 'agy_qa')
            out2 = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out2['status'], 'wake_resume')
            self.assertEqual(out2['claim']['phase'], 'WAKE_RESUME')
            self.assertEqual(out2['claim'].get('resume_provider'), 'agy_qa')
            self.assertNotEqual(out2['status'], 'dev_accepted_uat_pending')
            self.assertEqual(state['codex_calls'], 1)
            self.assertEqual(state['merge_calls'], 0)


class LeanDeliveryWorkflowTransportTests(unittest.TestCase):
    """Static gates for main→dev forwarder after env:dev PERMISSION_DENIED on main."""

    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parents[2]
        cls.path = root / lean_client.WORKFLOW_PATH
        cls.text = cls.path.read_text()
        cls.wake = cls.text.split('\n  wake:')[1].split('\n  lean:')[0]
        cls.lean = cls.text.split('\n  lean:')[1].split('\n  continuation:')[0]
        cls.continuation = cls.text.split('\n  continuation:')[1]
        mark = cls.text.index('# LEAN_DECIDE_CONTINUE_BEGIN')
        begin = cls.text.rfind('\n', 0, mark) + 1
        end = cls.text.rfind('\n', 0, cls.text.index('# LEAN_DECIDE_CONTINUE_END'))
        ns = {}
        exec(textwrap.dedent(cls.text[begin:end]), ns)  # noqa: S102 — workflow source
        cls.decide_continue = staticmethod(ns['decide_continue'])

    def test_main_schedule_comment_manual_forward_to_fixed_dev(self):
        self.assertIn('  wake:', self.text)
        self.assertIn("github.ref == 'refs/heads/main'", self.wake)
        self.assertIn("github.event_name == 'schedule'", self.wake)
        self.assertIn("github.event_name == 'issue_comment'", self.wake)
        self.assertIn("github.event_name == 'workflow_dispatch'", self.wake)
        self.assertIn('GOBADMINTON_LEAN_TASK_V1', self.wake)
        self.assertIn("inputs['action'] = 'advance'", self.wake)
        self.assertIn("action = raw.get('action') or 'status'", self.wake)
        self.assertIn("'ref': REF", self.wake)
        self.assertIn("REF = 'dev'", self.wake)
        self.assertIn("WORKFLOW = 'lean-delivery.yml'", self.wake)
        self.assertIn("REPO = 'anpavel84-afk/gobadminton-clean'", self.wake)
        self.assertIn("--input', '-'", self.wake)
        # End after POST — no watch/poll of the queued env:dev worker (deadlock).
        self.assertNotIn('gh run watch', self.wake)
        self.assertNotIn('run watch', self.wake)
        self.assertNotIn('actions/runs/', self.wake)

    def test_dev_dispatch_executor_no_extra_forward_hop(self):
        self.assertIn("github.event_name == 'workflow_dispatch'", self.lean)
        self.assertIn("github.ref == 'refs/heads/dev'", self.lean)
        self.assertIn("github.actor == 'github-actions[bot]'", self.lean)
        self.assertIn('github.actor_id == 318610566', self.lean)
        self.assertNotIn("github.event_name == 'schedule'", self.lean)
        self.assertNotIn('issue_comment', self.lean)
        self.assertNotIn('/dispatches', self.lean)
        self.assertNotIn("REF = 'dev'", self.lean)
        # Wake must not re-fire on the forwarded dev dispatch.
        self.assertIn("github.ref == 'refs/heads/main'", self.wake)
        self.assertNotIn("github.ref == 'refs/heads/dev'", self.wake)

    def test_manual_default_status_and_closed_recovery_inputs(self):
        self.assertIn('default: status', self.text)
        self.assertIn('options: [status, recover, advance]', self.text)
        for name in ('recover_kind', 'remote_head', 'merged_sha', 'deploy_run', 'live_sha'):
            self.assertIn(name + ':', self.text.split('workflow_dispatch:')[1].split('permissions:')[0])
        self.assertIn("ACTIONS = frozenset({'status', 'advance', 'recover'})", self.wake)
        self.assertIn('unexpected action', self.wake)
        self.assertIn("'recover_kind', 'remote_head', 'merged_sha',", self.wake)
        self.assertIn("'deploy_run', 'live_sha'", self.wake)
        self.assertIn('CLOSED[1:]', self.wake)

    def test_actions_write_only_secret_free_forwarder_env_dev_only_worker(self):
        self.assertIn('actions: write', self.wake)
        self.assertNotIn('actions: write', self.lean)
        self.assertIn('actions: read', self.lean)
        self.assertNotIn('environment:', self.wake)
        self.assertIn('environment: dev', self.lean)
        for secret in ('DEPLOY_HOST', 'DEPLOY_SSH_KEY', 'DEPLOY_KNOWN_HOSTS', 'DEPLOY_PORT'):
            self.assertNotIn(secret, self.wake)
            self.assertIn(secret, self.lean)
        self.assertNotIn('actions/checkout', self.wake)
        self.assertIn('group: gobadminton-lean-delivery', self.text)

    def test_no_raw_issue_injection_or_moving_client_sha_fallback(self):
        # Marker gate only; comment body never enters dispatch JSON / shell argv.
        self.assertIn("assert 'GOBADMINTON_LEAN_TASK_V1' in body", self.wake)
        comment_branch = self.wake.split("elif kind == 'issue_comment':")[1].split(
            "elif kind == 'workflow_dispatch':")[0]
        self.assertIn("inputs['action'] = 'advance'", comment_branch)
        self.assertNotIn('body', comment_branch.split("assert 'GOBADMINTON_LEAN_TASK_V1' in body")[1])
        self.assertNotIn('${{ github.event.comment.body }}', self.text)
        self.assertNotIn('ref: ${{ github.sha }}', self.text)
        self.assertIn('ref: ${{ vars.LEAN_CLIENT_SHA }}', self.lean)
        self.assertIn("vars.LEAN_CLIENT_SHA != ''", self.wake)
        self.assertIn("vars.LEAN_CLIENT_SHA != ''", self.lean)
        self.assertIn('github.repository_id == 1416250340', self.wake)
        self.assertIn('github.repository_id == 1416250340', self.lean)

    def _wake_doc(self, **overrides):
        """Actual Root wake_resume shape (projection.enabled false is placeholder)."""
        doc = {
            'status': 'ok',
            'exit': 0,
            'dispatch_action': 'advance',
            'controller': {
                'status': 'advanced',
                'projection': {'enabled': False},
                'results': [{
                    'status': 'wake_resume',
                    'reason': 'deadline',
                    'claim': {
                        'phase': 'WAKE_RESUME',
                        'stage': 'qa',
                        'wake': 'deadline',
                        'candidate_sha': '152a30e7fb5c5f4bc0fd403f6b7d43f5bda13c17',
                        'revision': 'f7eeeaa165468babe2f270c47b2994052dab9800550a72b89b6b4889dec37ff2',
                    },
                }],
            },
        }
        doc.update(overrides)
        return doc

    def test_decide_continue_actual_wake_shape_ignores_projection_enabled(self):
        doc = self._wake_doc()
        self.assertFalse(doc['controller']['projection']['enabled'])
        self.assertTrue(self.decide_continue(doc))
        doc['controller']['projection']['enabled'] = True
        self.assertTrue(self.decide_continue(doc))

    def test_decide_continue_waiting_ci_deploy_and_accepted_batch(self):
        for reason, phase in (
                ('waiting_ci', 'WAITING_CI'),
                ('waiting_deploy', 'WAITING_DEPLOY')):
            doc = self._wake_doc()
            doc['controller']['results'][0]['reason'] = reason
            doc['controller']['results'][0]['claim']['phase'] = phase
            doc['controller']['results'][0]['claim']['wake'] = reason
            self.assertTrue(self.decide_continue(doc), reason)
        accepted = self._wake_doc()
        accepted['controller']['results'] = [{
            'status': 'dev_accepted_uat_pending',
            'claim': {'phase': 'DEV_ACCEPTED_UAT_PENDING', 'uat': 'NOT_TESTED'},
        }]
        self.assertTrue(self.decide_continue(accepted))
        # Finite batch filled → still one more advance so next ready is not stranded.
        accepted['controller']['results'].append({
            'status': 'done',
            'claim': {'phase': 'DONE'},
        })
        self.assertTrue(self.decide_continue(accepted))
        # Stale historical capacity wake on completed accepted entry is not a stop.
        hist = self._wake_doc()
        hist['controller']['results'] = [{
            'status': 'dev_accepted_uat_pending',
            'claim': {
                'phase': 'DEV_ACCEPTED_UAT_PENDING',
                'wake': 'capacity_fallback_budget',
                'uat': 'NOT_TESTED',
            },
        }]
        self.assertTrue(self.decide_continue(hist))
        # Known BLOCKED may coexist with independent accepted progress.
        blocked_ok = self._wake_doc()
        blocked_ok['controller']['results'] = [
            {'status': 'blocked', 'reason': 'blocked',
             'claim': {'phase': 'BLOCKED'}},
            {'status': 'dev_accepted_uat_pending',
             'claim': {'phase': 'DEV_ACCEPTED_UAT_PENDING', 'uat': 'NOT_TESTED'}},
        ]
        self.assertTrue(self.decide_continue(blocked_ok))
        # Idle / empty queue stops — no dispatch loop.
        idle = self._wake_doc()
        idle['controller']['results'] = []
        self.assertFalse(self.decide_continue(idle))

    def test_decide_continue_fail_closed_malformed_manual_unsafe(self):
        self.assertFalse(self.decide_continue(None))
        self.assertFalse(self.decide_continue('x'))
        self.assertFalse(self.decide_continue({}))
        bad_exit = self._wake_doc(exit=1)
        self.assertFalse(self.decide_continue(bad_exit))
        bad_status = self._wake_doc(status='error')
        self.assertFalse(self.decide_continue(bad_status))
        for action in ('status', 'recover'):
            self.assertFalse(self.decide_continue(self._wake_doc(dispatch_action=action)))
        hold = self._wake_doc()
        hold['controller']['status'] = 'schedule_reconcile'
        self.assertFalse(self.decide_continue(hold))
        no_adm = self._wake_doc()
        no_adm['controller']['status'] = 'no_admissions_source'
        self.assertFalse(self.decide_continue(no_adm))
        for status in ('strategy_halt', 'blocked', 'unknown', 'running'):
            doc = self._wake_doc()
            doc['controller']['results'][0]['status'] = status
            self.assertFalse(self.decide_continue(doc), status)
        budget = self._wake_doc()
        budget['controller']['results'][0]['reason'] = 'capacity_fallback_budget'
        budget['controller']['results'][0]['claim']['wake'] = 'capacity_fallback_budget'
        self.assertFalse(self.decide_continue(budget))
        # Accepted earlier in batch does not authorize unsafe capacity resume loop.
        mixed = self._wake_doc()
        mixed['controller']['results'] = [
            {'status': 'dev_accepted_uat_pending',
             'claim': {'phase': 'DEV_ACCEPTED_UAT_PENDING'}},
            {'status': 'wake_resume', 'reason': 'capacity_fallback_budget',
             'claim': {'phase': 'WAKE_RESUME', 'wake': 'capacity_fallback_budget'}},
        ]
        self.assertFalse(self.decide_continue(mixed))
        agy = self._wake_doc()
        agy['controller']['results'][0]['reason'] = 'agy_ineligible'
        self.assertFalse(self.decide_continue(agy))
        phase_run = self._wake_doc()
        phase_run['controller']['results'][0]['claim']['phase'] = 'RUNNING'
        self.assertFalse(self.decide_continue(phase_run))
        mismatched = self._wake_doc()
        mismatched['controller']['results'] = [
            {'status': 'blocked', 'claim': {'phase': 'UNKNOWN'}},
            {'status': 'dev_accepted_uat_pending',
             'claim': {'phase': 'DEV_ACCEPTED_UAT_PENDING'}},
        ]
        self.assertFalse(self.decide_continue(mismatched))
        unknown_reason = self._wake_doc()
        unknown_reason['controller']['results'][0]['reason'] = 'mystery'
        self.assertFalse(self.decide_continue(unknown_reason))

    def test_continuation_job_secret_free_fixed_dispatch_no_wait(self):
        self.assertIn('needs: lean', self.continuation)
        self.assertIn("needs.lean.result == 'success'", self.continuation)
        self.assertIn("needs.lean.outputs.continue == 'true'", self.continuation)
        self.assertIn('github.repository_id == 1416250340', self.continuation)
        self.assertIn("github.ref == 'refs/heads/dev'", self.continuation)
        self.assertIn("github.event_name == 'workflow_dispatch'", self.continuation)
        self.assertIn('github.actor_id == 318610566', self.continuation)
        self.assertIn("github.actor == 'github-actions[bot]'", self.continuation)
        self.assertIn('actions: write', self.continuation)
        self.assertIn('contents: read', self.continuation)
        self.assertNotIn('environment:', self.continuation)
        self.assertNotIn('actions/checkout', self.continuation)
        for secret in ('DEPLOY_HOST', 'DEPLOY_SSH_KEY', 'DEPLOY_KNOWN_HOSTS', 'DEPLOY_PORT'):
            self.assertNotIn(secret, self.continuation)
        self.assertIn("WORKFLOW = 'lean-delivery.yml'", self.continuation)
        self.assertIn("REF = 'dev'", self.continuation)
        self.assertIn("inputs['action'] = 'advance'", self.continuation)
        self.assertIn('/dispatches', self.continuation)
        self.assertNotIn('gh run watch', self.continuation)
        self.assertNotIn('run watch', self.continuation)
        self.assertNotIn('workflow_run', self.text)
        self.assertIn('cancel-in-progress: false', self.text)
        self.assertIn('group: gobadminton-lean-delivery', self.text)
        # Executor stays readonly; only wake+continuation get actions:write.
        self.assertNotIn('actions: write', self.lean)
        self.assertIn('continue: ${{ steps.decision.outputs.continue }}', self.lean)
        self.assertIn('evidence/lean-result.json', self.lean)


class NativeImportPreflightTests(unittest.TestCase):
    """python -I native loader path + known NO_CALL preflight (OD-018 author13)."""

    def _isolate_sys_path(self, train_dir):
        saved_path = sys.path[:]
        saved_modules = {k: sys.modules.get(k) for k in ('core', 'native_guard', 'native_cursor')}
        sys.path[:] = [train_dir]
        for k in ('core', 'native_guard', 'native_cursor'):
            sys.modules.pop(k, None)
        return saved_path, saved_modules

    def _restore_sys_path(self, saved_path, saved_modules):
        sys.path[:] = saved_path
        for k, v in saved_modules.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v
        # Drop lean_live_* / lean_native_* stub modules from this fixture.
        for k in list(sys.modules):
            if k.startswith('lean_live_native_') or k.startswith('lean_native_native_'):
                sys.modules.pop(k, None)

    def test_load_native_python_I_transitive_core_no_shadow(self):
        """Stub native_cursor+core under protected-dir-like temp; works without prior path."""
        with tempfile.TemporaryDirectory() as td:
            native_dir = Path(td) / 'gb-actions-train'
            native_dir.mkdir()
            shadow = Path(td) / 'project-shadow'
            shadow.mkdir()
            (shadow / 'core.py').write_text('VALUE = "shadow-project"\n', encoding='utf-8')
            (native_dir / 'core.py').write_text(
                'VALUE = "from-protected-native"\n'
                'def need(x):\n'
                '    return x\n',
                encoding='utf-8',
            )
            (native_dir / 'native_cursor.py').write_text(
                'from core import VALUE, need\n'
                'LOADED = VALUE\n'
                'def late():\n'
                '    from core import VALUE as V\n'
                '    return need(V)\n',
                encoding='utf-8',
            )
            train_dir = str(Path(lean_live.__file__).resolve().parent)
            saved_path, saved_modules = self._isolate_sys_path(train_dir)
            try:
                with mock.patch.object(lean_live, 'NATIVE_TRAIN', native_dir):
                    mod = lean_live._load_native('native_cursor')
                self.assertEqual(mod.LOADED, 'from-protected-native')
                self.assertEqual(mod.late(), 'from-protected-native')
                # Mode B live binding preserved (native live/ package must not win).
                self.assertEqual(
                    Path(lean_live.__file__).resolve(),
                    Path(__import__('live').__file__).resolve())
                # Native dir on path after tools/train — not prepended ahead of it.
                self.assertEqual(sys.path[0], train_dir)
                self.assertIn(str(native_dir.resolve()), sys.path)
                self.assertLess(
                    sys.path.index(train_dir),
                    sys.path.index(str(native_dir.resolve())))
                # Project shadow never consulted.
                self.assertNotIn(str(shadow.resolve()), sys.path)
                self.assertEqual(sys.modules['core'].VALUE, 'from-protected-native')
            finally:
                self._restore_sys_path(saved_path, saved_modules)

    def test_import_native_python_I_same_path_contract(self):
        with tempfile.TemporaryDirectory() as td:
            native_dir = Path(td) / 'gb-actions-train'
            native_dir.mkdir()
            (native_dir / 'core.py').write_text('X = 1\n', encoding='utf-8')
            (native_dir / 'native_guard.py').write_text(
                'from core import X\nFLAG = X\n', encoding='utf-8')
            train_dir = str(Path(providers.__file__).resolve().parent)
            saved_path, saved_modules = self._isolate_sys_path(train_dir)
            try:
                with mock.patch.object(providers, 'NATIVE_TRAIN', native_dir):
                    mod = providers._import_native('native_guard')
                self.assertEqual(mod.FLAG, 1)
                self.assertEqual(sys.path[0], train_dir)
                self.assertIn(str(native_dir.resolve()), sys.path)
            finally:
                self._restore_sys_path(saved_path, saved_modules)

    def test_loader_import_error_preflight_no_call_zero_popen(self):
        """Missing transitive dep → preflight_no_call; no Popen; original error kept."""
        with tempfile.TemporaryDirectory() as td:
            native_dir = Path(td) / 'gb-actions-train'
            native_dir.mkdir()
            (native_dir / 'native_cursor.py').write_text(
                'from core import need, digest, loads\n', encoding='utf-8')
            work = Path(td) / 'work'
            work.mkdir()
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            task = {
                'issue': 182, 'allowed_paths': ['apps/web/src/x.ts'],
                'revision': 'a' * 64, 'runtime_base_sha': 'b' * 40,
            }
            train_dir = str(Path(lean_live.__file__).resolve().parent)
            saved_path, saved_modules = self._isolate_sys_path(train_dir)
            popen = mock.Mock(side_effect=AssertionError('Popen must not run'))
            try:
                with mock.patch.object(lean_live, 'NATIVE_TRAIN', native_dir), \
                        mock.patch.object(lean_live, 'require_executor_uid'), \
                        mock.patch.object(lean_live.subprocess, 'Popen', popen), \
                        mock.patch.object(lean_live.tempfile, 'mkdtemp',
                                          side_effect=AssertionError('tempdir before load')):
                    with self.assertRaises(providers.ProviderError) as ctx:
                        lean_live.cursor_author_live(
                            task=task, worktree=work, evidence_dir=evidence)
                self.assertEqual(ctx.exception.code, 'preflight_no_call')
                self.assertEqual(ctx.exception.charge, 'none')
                self.assertIn('ModuleNotFoundError', ctx.exception.detail)
                self.assertIn('core', ctx.exception.detail)
                intent = json.loads((evidence / 'author-intent.json').read_text())
                self.assertEqual(intent['phase'], 'preflight_no_call')
                self.assertEqual(intent['error_type'], 'ModuleNotFoundError')
                self.assertTrue(intent.get('no_model_launched'))
                self.assertEqual(popen.call_count, 0)
            finally:
                self._restore_sys_path(saved_path, saved_modules)

    def test_execute_claim_preflight_no_call_blocked_not_running(self):
        """Known NO_CALL marks BLOCKED with attempts preserved; not DONE/RUNNING/UNKNOWN."""
        with tempfile.TemporaryDirectory() as td:
            adapters, _state = make_flow_adapters(td)

            def boom_author(**kwargs):
                raise providers.ProviderError(
                    'preflight_no_call', 'ModuleNotFoundError:No module named \'core\'',
                    charge='none')

            adapters.author = boom_author
            comment, _ = owner_task_comment(issue=913)
            adm = lean_run.admit_comment(
                comment, {'number': 913, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['status'], 'blocked')
            self.assertEqual(out.get('reason'), 'author')
            claim = out['claim']
            self.assertEqual(claim['phase'], 'BLOCKED')
            self.assertEqual(claim.get('error'), 'preflight_no_call')
            self.assertTrue(claim.get('no_model_launched'))
            self.assertEqual(int((claim.get('attempts') or {}).get('author') or 0), 1)
            self.assertNotEqual(claim['phase'], 'RUNNING')
            self.assertNotEqual(claim['phase'], 'UNKNOWN')
            self.assertNotEqual(claim['phase'], 'AUTHOR_DONE')

    def test_post_spawn_timeout_unknown_not_treated_as_no_call(self):
        """Later timeout/unknown stays UNKNOWN intent — not preflight_no_call / no_model."""
        src = inspect.getsource(lean_run.execute_claim)
        preflight_at = src.index("err.code == 'preflight_no_call'")
        unknown_at = src.index("err.charge == 'unknown'")
        self.assertLess(preflight_at, unknown_at)
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            task = {
                'issue': 183, 'allowed_paths': ['apps/web/src/x.ts'],
                'revision': 'c' * 64, 'runtime_base_sha': 'd' * 40,
            }

            def late_timeout(**kwargs):
                raise TimeoutError('post-spawn timeout')

            with self.assertRaises(providers.ProviderError) as ctx:
                providers.invoke_cursor_author(
                    task=task, worktree=work, evidence_dir=evidence,
                    launcher=late_timeout, parent_lease=True)
            self.assertEqual(ctx.exception.code, 'cursor_timeout_unknown')
            self.assertEqual(ctx.exception.charge, 'unknown')
            intent = json.loads((evidence / 'author-intent.json').read_text())
            self.assertEqual(intent['phase'], 'UNKNOWN')
            self.assertNotEqual(intent['phase'], 'preflight_no_call')
            self.assertFalse(intent.get('no_model_launched'))


class CursorNamespaceUid1002Tests(unittest.TestCase):
    """OD-018 author14: native guard under real 1002 boundary; prefix/mode/IPC."""

    def _private_base(self, prefix='gb-cursor-211-'):
        base = Path(tempfile.mkdtemp(prefix=prefix, dir='/tmp'))
        for name in lean_live.CURSOR_PRIVATE_DIRS:
            (base / name).mkdir(mode=0o700)
        return base

    def _synthetic_argv(self, base, cmd, *, bwrap='/usr/bin/gb-bwrap-test'):
        argv = [bwrap, '--unshare-all', '--share-net']
        for name in lean_live.CURSOR_PRIVATE_DIRS:
            p = str(base / name)
            argv.extend(['--bind', p, p])
        argv.extend(['--chdir', str(base / 'work'), '--', *cmd])
        return argv

    def test_source_uses_211_prefix_and_uid1002_builder_not_root_guard(self):
        src = inspect.getsource(lean_live.cursor_author_live)
        self.assertIn("prefix='gb-cursor-211-'", src)
        self.assertNotIn("prefix='gb-cursor-lean-'", src)
        self.assertIn('_cursor_namespace_argv_uid1002', src)
        self.assertIn('_ensure_cursor_private_root', src)
        self.assertIn('preflight_no_call', src)
        self.assertNotIn('pickle', inspect.getsource(lean_live._cursor_namespace_argv_uid1002))
        # Root must not call native builder in-process.
        builder = inspect.getsource(lean_live._cursor_namespace_argv_uid1002)
        self.assertIn('os.fork()', builder)
        self.assertIn('_cursor_drop_to_author', builder)
        self.assertIn('CURSOR_UID', builder)

    def test_native_guard_real_uid_prefix_private_mode(self):
        """Actual native_guard import: UID / prefix / private mode (no model)."""
        guard = lean_live._load_native('native_guard')
        self.assertTrue(hasattr(guard, 'cursor_namespace_argv'))
        self.assertTrue(hasattr(guard, 'GuardError'))
        # Live Root parent calling builder directly must fail slot UID first.
        base = self._private_base()
        try:
            cmd = [str(guard.CURSOR_PIN / 'node'), '-e', 'process.exit(0)']
            with mock.patch.object(os, 'geteuid', return_value=0), \
                    self.assertRaises(guard.GuardError) as ctx:
                guard.cursor_namespace_argv(base, cmd)
            self.assertIn('exact GoBadminton slot UID', str(ctx.exception))
            # Wrong prefix with mocked slot euid — fails before ownership/pin.
            wrong = self._private_base(prefix='gb-cursor-lean-')
            try:
                with mock.patch.object(os, 'geteuid', return_value=1002):
                    with self.assertRaises(guard.GuardError) as pctx:
                        guard.cursor_namespace_argv(wrong, cmd)
                self.assertIn('unqualified Cursor private root', str(pctx.exception))
            finally:
                import shutil
                shutil.rmtree(wrong, ignore_errors=True)
            # Correct prefix but group-readable → private-root failure (uid mocked).
            os.chmod(base / 'work', 0o750)
            real_stat = os.stat

            def stat_as_1002(path, *args, **kwargs):
                st = real_stat(path, *args, **kwargs)
                return os.stat_result((
                    st.st_mode, st.st_ino, st.st_dev, st.st_nlink,
                    1002, 1002, st.st_size,
                    st.st_atime, st.st_mtime, st.st_ctime,
                ))

            with mock.patch.object(os, 'geteuid', return_value=1002), \
                    mock.patch.object(os, 'stat', side_effect=stat_as_1002):
                with self.assertRaises(guard.GuardError) as mctx:
                    guard.cursor_namespace_argv(base, cmd)
            self.assertIn('Cursor root must be private', str(mctx.exception))
        finally:
            import shutil
            shutil.rmtree(base, ignore_errors=True)

    def test_ensure_private_root_restores_0700(self):
        base = self._private_base()
        try:
            os.chmod(base / 'work', 0o755)
            os.chmod(base / 'config', 0o775)
            real_stat = os.stat

            def stat_slot(path, *args, **kwargs):
                st = real_stat(path, *args, **kwargs)
                return os.stat_result((
                    st.st_mode, st.st_ino, st.st_dev, st.st_nlink,
                    lean_live.CURSOR_UID, lean_live.CURSOR_GID, st.st_size,
                    st.st_atime, st.st_mtime, st.st_ctime,
                ))

            with mock.patch.object(os, 'geteuid', return_value=0), \
                    mock.patch.object(os, 'chown') as chown, \
                    mock.patch.object(os, 'stat', side_effect=stat_slot):
                lean_live._ensure_cursor_private_root(base)
            self.assertEqual(oct((base / 'work').stat().st_mode & 0o777), '0o700')
            self.assertEqual(oct((base / 'config').stat().st_mode & 0o777), '0o700')
            self.assertEqual(oct(base.stat().st_mode & 0o777), '0o700')
            self.assertEqual(chown.call_count, 1 + len(lean_live.CURSOR_PRIVATE_DIRS))
        finally:
            import shutil
            shutil.rmtree(base, ignore_errors=True)

    def test_ipc_pack_unpack_malicious_oversized_error(self):
        good = lean_live._cursor_ns_ipc_pack({
            'ok': True, 'argv': ['/bin/bwrap', '--', '/bin/true'],
            'geteuid': 1002,
        })
        self.assertEqual(lean_live._cursor_ns_ipc_unpack(good)['geteuid'], 1002)
        with self.assertRaises(lean_live.LiveError) as ctx:
            lean_live._cursor_ns_ipc_unpack(b'{"ok":true,"evil":1}')
        self.assertEqual(ctx.exception.code, 'cursor_ns_ipc_failed')
        self.assertIn('unexpected_fields', ctx.exception.detail)
        huge = lean_live._cursor_ns_ipc_pack({
            'ok': True, 'argv': ['x' * (lean_live.CURSOR_NS_IPC_MAX)], 'geteuid': 1002,
        })
        self.assertIn(b'ipc_too_large', huge)
        unpacked = lean_live._cursor_ns_ipc_unpack(huge)
        self.assertFalse(unpacked.get('ok'))
        with self.assertRaises(lean_live.LiveError):
            lean_live._cursor_ns_ipc_unpack(b'x' * (lean_live.CURSOR_NS_IPC_MAX + 1))
        bad_argv = lean_live._cursor_ns_ipc_pack({'ok': True, 'argv': [1, 2], 'geteuid': 1002})
        self.assertIn(b'ipc_bad_argv', bad_argv)

    def test_validate_argv_requires_fixed_cli_and_binds(self):
        base = self._private_base()
        try:
            cmd = ['/opt/pin/node', '/opt/pin/index.js', '--workspace', str(base / 'work')]
            bwrap = '/usr/bin/gb-bwrap-test'
            ok = self._synthetic_argv(base, cmd, bwrap=bwrap)
            self.assertEqual(
                lean_live._validate_cursor_namespace_argv(ok, base, cmd, bwrap=bwrap), ok)
            evil = list(ok)
            evil[evil.index('--') + 1] = '/tmp/evil'
            with self.assertRaises(lean_live.LiveError) as ctx:
                lean_live._validate_cursor_namespace_argv(evil, base, cmd, bwrap=bwrap)
            self.assertEqual(ctx.exception.detail, 'cmd_mismatch')
            missing = [x for x in ok if x != str(base / 'home')]
            with self.assertRaises(lean_live.LiveError) as mctx:
                lean_live._validate_cursor_namespace_argv(missing, base, cmd, bwrap=bwrap)
            self.assertIn('missing_bind', mctx.exception.detail)
        finally:
            import shutil
            shutil.rmtree(base, ignore_errors=True)

    def test_uid1002_direct_path_reports_real_geteuid_via_guard(self):
        """Already-1002 path invokes native builder; child geteuid is real 1002."""
        base = self._private_base()
        try:
            pin = Path('/opt/pin')
            cmd = [str(pin / 'node'), 'index.js', '--workspace', str(base / 'work')]
            bwrap = str(pin / 'gb-bwrap')
            seen = {}

            def fake_builder(b, c):
                seen['geteuid'] = os.geteuid()
                seen['base'] = str(b)
                return self._synthetic_argv(b, c, bwrap=bwrap)

            guard = mock.Mock()
            guard.CURSOR_PIN = pin
            guard.cursor_namespace_argv.side_effect = fake_builder
            with mock.patch.object(os, 'geteuid', return_value=1002):
                argv = lean_live._cursor_namespace_argv_uid1002(guard, base, cmd)
            self.assertEqual(seen['geteuid'], 1002)
            self.assertEqual(argv[-len(cmd):], cmd)
            guard.cursor_namespace_argv.assert_called_once()
        finally:
            import shutil
            shutil.rmtree(base, ignore_errors=True)

    def test_root_fork_ipc_ok_malicious_and_error_before_popen(self):
        """Root parent consumes bounded IPC only; bad child payloads fail pre-Popen."""
        base = self._private_base()
        try:
            pin = Path('/opt/pin')
            cmd = [str(pin / 'node'), 'index.js', '--workspace', str(base / 'work')]
            bwrap = str(pin / 'gb-bwrap')
            good_argv = self._synthetic_argv(base, cmd, bwrap=bwrap)
            guard = mock.Mock()
            guard.CURSOR_PIN = pin

            def run_with_ipc(raw):
                with mock.patch.object(os, 'geteuid', return_value=0), \
                        mock.patch.object(os, 'fork', return_value=4242), \
                        mock.patch.object(os, 'pipe', return_value=(11, 12)), \
                        mock.patch.object(os, 'close'), \
                        mock.patch.object(os, 'read', return_value=raw), \
                        mock.patch.object(os, 'waitpid', return_value=(4242, 0)):
                    return lean_live._cursor_namespace_argv_uid1002(guard, base, cmd)

            ok_raw = lean_live._cursor_ns_ipc_pack({
                'ok': True, 'argv': good_argv, 'geteuid': 1002,
            })
            self.assertEqual(run_with_ipc(ok_raw), good_argv)

            with self.assertRaises(lean_live.LiveError) as uid_ctx:
                run_with_ipc(lean_live._cursor_ns_ipc_pack({
                    'ok': True, 'argv': good_argv, 'geteuid': 0,
                }))
            self.assertEqual(uid_ctx.exception.code, 'cursor_ns_child_uid')

            with self.assertRaises(lean_live.LiveError) as err_ctx:
                run_with_ipc(lean_live._cursor_ns_ipc_pack({
                    'ok': False, 'error_type': 'GuardError',
                    'error': 'Cursor adapter requires exact GoBadminton slot UID',
                    'error_code': 'cursor_namespace_guard', 'geteuid': 0,
                }))
            self.assertEqual(err_ctx.exception.code, 'cursor_namespace_guard')

            evil_argv = list(good_argv)
            sep = evil_argv.index('--')
            evil_argv = (
                evil_argv[:sep]
                + ['--ro-bind', '/root/.ssh', '/root/.ssh']
                + evil_argv[sep:]
            )
            with self.assertRaises(lean_live.LiveError) as evil_ctx:
                run_with_ipc(lean_live._cursor_ns_ipc_pack({
                    'ok': True, 'argv': evil_argv, 'geteuid': 1002,
                }))
            self.assertEqual(evil_ctx.exception.detail, 'credential_path')

            with self.assertRaises(lean_live.LiveError) as over_ctx:
                run_with_ipc(b'y' * (lean_live.CURSOR_NS_IPC_MAX + 1))
            self.assertEqual(over_ctx.exception.detail, 'oversized')
            # Native builder never runs in Root parent process on fork path.
            guard.cursor_namespace_argv.assert_not_called()
        finally:
            import shutil
            shutil.rmtree(base, ignore_errors=True)

    def test_namespace_guard_error_marks_preflight_no_call_zero_popen(self):
        """Guard/IPC failure before Popen → preflight_no_call, charge none."""
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            (work / 'tracked.txt').write_text('x')
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            task = {
                'issue': 182, 'allowed_paths': ['tracked.txt'],
                'revision': 'e' * 64, 'runtime_base_sha': 'f' * 40,
            }
            native = mock.Mock()
            native.CURSOR_PIN = Path('/opt/pin')
            native.AUTHOR_TOOLS = 'Shell,Read'
            native.export.return_value = {'tracked.txt': 'a' * 64}
            native.author_config.return_value = {
                'permissions': {'allow': []}, 'sandbox': {},
            }
            guard = mock.Mock()
            guard.CURSOR_PIN = Path('/opt/pin')
            popen = mock.Mock(side_effect=AssertionError('Popen must not run'))

            def boom_ns(*a, **k):
                raise lean_live.LiveError(
                    'cursor_namespace_guard',
                    'GuardError:Cursor adapter requires exact GoBadminton slot UID')

            with mock.patch.object(lean_live, 'require_executor_uid'), \
                    mock.patch.object(lean_live, '_load_native', side_effect=lambda n: (
                        native if n == 'native_cursor' else guard)), \
                    mock.patch.object(lean_live, 'run_argv', return_value=mock.Mock(
                        stdout='tracked.txt\0', returncode=0)), \
                    mock.patch.object(lean_live, 'load_short_rules', return_value=(
                        'RULES\n', 'a' * 64, Path('AGENTS.md'))), \
                    mock.patch.object(lean_live, 'chown_private_tree'), \
                    mock.patch.object(lean_live, 'chown_bounded_output_dir'), \
                    mock.patch.object(lean_live, '_ensure_cursor_private_root'), \
                    mock.patch.object(lean_live, '_cursor_namespace_argv_uid1002',
                                      side_effect=boom_ns), \
                    mock.patch.object(lean_live.subprocess, 'Popen', popen), \
                    mock.patch.dict(os.environ, {'CURSOR_AUTH_TOKEN': 'tok-test-auth-xx'}):
                with self.assertRaises(providers.ProviderError) as ctx:
                    lean_live.cursor_author_live(
                        task=task, worktree=work, evidence_dir=evidence)
            self.assertEqual(ctx.exception.code, 'preflight_no_call')
            self.assertEqual(ctx.exception.charge, 'none')
            self.assertEqual(popen.call_count, 0)
            intent = json.loads((evidence / 'author-intent.json').read_text())
            self.assertEqual(intent['phase'], 'preflight_no_call')
            self.assertTrue(intent.get('no_model_launched'))


@contextmanager
def _synthetic_source_custody():
    # These legacy post-model controller fixtures already model process ownership
    # and source validation. No Root path/config access belongs in this seam.
    import author_handoff
    class Direct:
        def __new__(cls, root):
            if root is not None: raise AssertionError('synthetic Root seam only')
            return None
    original_mkdtemp = tempfile.mkdtemp
    def private_temp(suffix=None, prefix=None, dir=None):
        # Redirect only these three synthetic fixtures' explicit /tmp requests.
        return original_mkdtemp(suffix=suffix, prefix=prefix,
                                dir=tempfile.gettempdir() if dir == '/tmp' else dir)
    with mock.patch.object(author_handoff, 'RootSourceCustody', return_value=None), \
         mock.patch.object(author_handoff, 'DirectSourceCustody', Direct), \
         mock.patch.object(tempfile, 'mkdtemp', side_effect=private_temp), \
         mock.patch.object(author_handoff, 'owned_group_gone', return_value=True), \
         mock.patch.object(lean_live, '_kill_owned_process_group'), \
         mock.patch.object(lean_live.os, 'killpg', side_effect=ProcessLookupError):
        yield


class RootEnvBindingDefectTests(unittest.TestCase):
    """OD-018 author20: UID1002 snapshot, fresh origin/dev refspec, unpublished preserve."""

    NATIVE_DIR = Path(__file__).resolve().parents[2] / 'scripts' / 'chatops' / 'actions_train'

    def test_uid1002_snapshot_newfile_and_trusted_gitignore(self):
        """Direct 1002 path: real native.snapshot + User Git ignore; candidate cannot relax."""
        with tempfile.TemporaryDirectory() as td:
            repo = Path(td) / 'checkout'
            repo.mkdir()
            env = {
                'PATH': '/usr/bin:/bin', 'HOME': str(Path(td) / 'home'),
                'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_SYSTEM': '/dev/null',
                'GIT_OPTIONAL_LOCKS': '0', 'GIT_TERMINAL_PROMPT': '0',
            }
            (Path(td) / 'home').mkdir()
            import subprocess

            def g(*args):
                return subprocess.run(
                    ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                     '-c', 'core.fsmonitor=false', *args],
                    cwd=str(repo), env=env, text=True, capture_output=True,
                    check=True, timeout=30)

            g('init', '-b', 'dev')
            g('config', 'user.name', 't')
            g('config', 'user.email', 't@localhost')
            (repo / '.gitignore').write_text('generated/\n')
            (repo / 'tools' / 'train').mkdir(parents=True)
            (repo / 'tools' / 'train' / 'live.py').write_text('V=1\n')
            g('add', '.gitignore', 'tools/train/live.py')
            g('commit', '-m', 'base')
            work = Path(td) / 'export'
            work.mkdir()
            (work / 'tools' / 'train').mkdir(parents=True)
            (work / 'tools' / 'train' / 'live.py').write_text('V=2\n')
            (work / 'tools' / 'train' / 'test_train.py').write_text('T=1\n')
            (work / 'generated').mkdir()
            (work / 'generated' / 'out.bin').write_bytes(b'\x00\x01')
            # Candidate tries to relax ignore — trusted checkout policy must win.
            (work / '.gitignore').write_text('')
            baseline = {
                'tools/train/live.py': hashlib.sha256(b'V=1\n').hexdigest(),
            }
            self.assertTrue(self.NATIVE_DIR.is_dir())
            with mock.patch.object(lean_live, 'NATIVE_TRAIN', self.NATIVE_DIR), \
                    mock.patch.object(os, 'geteuid', return_value=1002), \
                    mock.patch.object(lean_live, 'require_executor_uid', return_value=1002):
                files = lean_live._native_snapshot_uid1002(
                    work, repo, baseline, env=env)
            self.assertIn('tools/train/live.py', files)
            self.assertIn('tools/train/test_train.py', files)
            self.assertNotIn('generated/out.bin', files)
            src = inspect.getsource(lean_live.cursor_author_live)
            self.assertIn('_native_snapshot_uid1002', src)
            self.assertNotIn('native.snapshot(', src)
            snap_src = inspect.getsource(lean_live._native_snapshot_uid1002)
            self.assertNotIn('safe.directory', snap_src)
            self.assertNotIn('safe.directory', src)
            self.assertNotIn('safe.directory', lean_live._NATIVE_SNAPSHOT_CHILD)

    def test_root_snapshot_uses_run_argv_python_I_not_inprocess(self):
        """Root parent must drop via run_argv + fixed python -I; reject non-0/1002."""
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            bridge = Path(td) / 'bridge'
            work.mkdir()
            bridge.mkdir()
            baseline = {'a.py': 'a' * 64}
            seen = {}

            def fake_run(argv, **kwargs):
                seen['argv'] = list(argv)
                seen['kwargs'] = dict(kwargs)
                seen['input'] = kwargs.get('input_text')
                return mock.Mock(
                    returncode=0,
                    stdout=json.dumps({
                        'ok': True, 'geteuid': 1002,
                        'files': {'a.py': 'b' * 64},
                    }),
                    stderr='',
                )

            with mock.patch.object(os, 'geteuid', return_value=0), \
                    mock.patch.object(lean_live, 'require_executor_uid', return_value=0), \
                    mock.patch.object(lean_live, 'run_argv', side_effect=fake_run), \
                    mock.patch.object(lean_live, 'NATIVE_TRAIN', self.NATIVE_DIR):
                out = lean_live._native_snapshot_uid1002(work, bridge, baseline)
            self.assertEqual(out, {'a.py': 'b' * 64})
            self.assertEqual(seen['argv'][:3], ['/usr/bin/python3', '-I', '-c'])
            self.assertIn('native_cursor', seen['argv'][3])
            self.assertIn('snapshot', seen['argv'][3])
            self.assertNotIn('pickle', seen['argv'][3])
            self.assertNotIn('safe.directory', seen['argv'][3])
            payload = json.loads(seen['input'])
            self.assertEqual(set(payload), {'work', 'bridge_work', 'baseline'})
            self.assertTrue(seen['kwargs'].get('drop_uid', True))
            with mock.patch.object(os, 'geteuid', return_value=978), \
                    mock.patch.object(lean_live, 'require_executor_uid', return_value=978):
                with self.assertRaises(lean_live.LiveError) as ctx:
                    lean_live._native_snapshot_uid1002(work, bridge, baseline)
            self.assertEqual(ctx.exception.code, 'unexpected_executor_uid')

    def test_create_task_worktree_fresh_dev_with_main_only_fetch(self):
        """main-only remote.fetch + stale origin/dev → explicit refspec selects fresh tip."""
        import subprocess
        with tempfile.TemporaryDirectory() as td:
            upstream = Path(td) / 'upstream'
            upstream.mkdir()
            env_u = {
                'PATH': '/usr/bin:/bin', 'HOME': str(Path(td) / 'uhome'),
                'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_SYSTEM': '/dev/null',
                'GIT_OPTIONAL_LOCKS': '0', 'GIT_TERMINAL_PROMPT': '0',
            }
            (Path(td) / 'uhome').mkdir()

            def gu(*args):
                return subprocess.run(
                    ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                     '-c', 'core.fsmonitor=false', *args],
                    cwd=str(upstream), env=env_u, text=True, capture_output=True,
                    check=True, timeout=30)

            gu('init', '-b', 'main')
            gu('config', 'user.name', 't')
            gu('config', 'user.email', 't@localhost')
            (upstream / 'README').write_text('main0\n')
            gu('add', 'README')
            gu('commit', '-m', 'main0')
            gu('branch', 'dev')
            gu('checkout', 'dev')
            (upstream / 'README').write_text('dev-old\n')
            gu('add', 'README')
            gu('commit', '-m', 'dev-old')
            stale = gu('rev-parse', 'HEAD').stdout.strip()
            (upstream / 'README').write_text('dev-fresh\n')
            gu('add', 'README')
            gu('commit', '-m', 'dev-fresh')
            fresh = gu('rev-parse', 'HEAD').stdout.strip()
            self.assertNotEqual(stale, fresh)
            gu('checkout', 'main')

            repo = Path(td) / 'repo'
            env_r = {
                'PATH': '/usr/bin:/bin', 'HOME': str(Path(td) / 'rhome'),
                'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_SYSTEM': '/dev/null',
                'GIT_OPTIONAL_LOCKS': '0', 'GIT_TERMINAL_PROMPT': '0',
            }
            (Path(td) / 'rhome').mkdir()
            subprocess.run(
                ['/usr/bin/git', 'clone', '--single-branch', '--branch', 'main',
                 str(upstream), str(repo)],
                env=env_r, check=True, capture_output=True, timeout=30)
            # Mirror production: fetch only main; plant stale origin/dev tip.
            subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'config', '--unset-all',
                 'remote.origin.fetch'],
                env=env_r, check=False, capture_output=True)
            subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'config', 'remote.origin.fetch',
                 '+refs/heads/main:refs/remotes/origin/main'],
                env=env_r, check=True, capture_output=True)
            subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'update-ref',
                 'refs/remotes/origin/dev', stale],
                env=env_r, check=True, capture_output=True)
            # Prove plain `git fetch origin dev` leaves origin/dev stale (FETCH_HEAD only).
            subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'fetch', 'origin', 'dev'],
                env=env_r, check=True, capture_output=True, timeout=30)
            still = subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'rev-parse', 'refs/remotes/origin/dev'],
                env=env_r, text=True, capture_output=True, check=True).stdout.strip()
            self.assertEqual(still, stale)

            wt_root = Path(td) / 'wt'
            real_run = lean_live.run_argv

            def run_side(argv, **kwargs):
                kwargs = dict(kwargs)
                kwargs['drop_uid'] = False
                if kwargs.get('env'):
                    e = dict(kwargs['env'])
                    e['HOME'] = str(Path(td) / 'rhome')
                    kwargs['env'] = e
                return real_run(argv, **kwargs)

            # Prepared/frozen reuse still short-circuits without fetch rewrite.
            prep = Path(td) / 'prepared'
            subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'worktree', 'add', '--detach',
                 str(prep), fresh],
                env=env_r, check=True, capture_output=True, timeout=30)
            with mock.patch.object(lean_live, 'run_argv', side_effect=run_side), \
                    mock.patch.object(lean_live, 'require_executor_uid', return_value=0), \
                    mock.patch.object(lean_live.os, 'geteuid', return_value=1002):
                prepared = lean_live.create_task_worktree(
                    {'issue': 902, 'prepared_worktree': str(prep),
                     'reuse_frozen': True, 'base': fresh, 'expected_head': fresh},
                    repo=repo, root=wt_root)
                self.assertEqual(prepared, str(prep))
                # Stale origin/dev still planted; fresh create must refresh via refspec.
                subprocess.run(
                    ['/usr/bin/git', '-C', str(repo), 'update-ref',
                     'refs/remotes/origin/dev', stale],
                    env=env_r, check=True, capture_output=True)
                wt = lean_live.create_task_worktree(
                    {'issue': 903}, repo=repo, root=wt_root)
            head = subprocess.run(
                ['/usr/bin/git', '-C', str(wt), 'rev-parse', 'HEAD'],
                env=env_r, text=True, capture_output=True, check=True).stdout.strip()
            self.assertEqual(head, fresh)
            origin_dev = subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'rev-parse', 'refs/remotes/origin/dev'],
                env=env_r, text=True, capture_output=True, check=True).stdout.strip()
            self.assertEqual(origin_dev, fresh)
            # Fetch config remains main-only (no permanent remote rewrite).
            fetch_cfg = subprocess.run(
                ['/usr/bin/git', '-C', str(repo), 'config', '--get-all',
                 'remote.origin.fetch'],
                env=env_r, text=True, capture_output=True, check=True).stdout.strip()
            self.assertEqual(fetch_cfg, '+refs/heads/main:refs/remotes/origin/main')
            body = inspect.getsource(lean_live.create_task_worktree)
            self.assertIn('+refs/heads/dev:refs/remotes/origin/dev', body)

    @_synthetic_source_custody()
    def test_post_model_snapshot_fail_preserves_unpublished_charged_blocked(self):
        """Model completed + snapshot fail → UNVALIDATED sources, charged source_import, BLOCKED."""
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            (work / 'tools' / 'train').mkdir(parents=True)
            (work / 'tools' / 'train' / 'live.py').write_text('ORIG\n')
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            task = {
                'issue': 375,
                'allowed_paths': ['tools/train/live.py', 'tools/train/test_train.py'],
                'revision': 'a' * 64, 'runtime_base_sha': 'b' * 40,
                'cursor_model': 'auto',
            }
            native = mock.Mock(spec=[
                'CURSOR_PIN', 'AUTHOR_TOOLS', 'export', 'author_config',
                'parse_stream', 'source_name', '_source',
            ])
            native.CURSOR_PIN = Path('/opt/pin')
            native.AUTHOR_TOOLS = 'Shell,Read'
            native.author_config.return_value = {'permissions': {'allow': []}, 'sandbox': {}}
            native.parse_stream.return_value = {'ok': True, 'model': 'auto'}
            native.source_name.side_effect = lambda n: True
            native._source.side_effect = lambda path, root: Path(path).read_bytes()
            guard = mock.Mock(spec=['CURSOR_PIN'])
            guard.CURSOR_PIN = Path('/opt/pin')

            def export_side(bridge, work_path):
                work_path = Path(work_path)
                (work_path / 'tools' / 'train').mkdir(parents=True, exist_ok=True)
                (work_path / 'tools' / 'train' / 'live.py').write_text('ORIG\n')
                return {
                    'tools/train/live.py': hashlib.sha256(b'ORIG\n').hexdigest(),
                }

            native.export.side_effect = export_side

            def boom_snap(work_path, *a, **k):
                # Paid model wrote allowed sources; local snapshot then fails.
                w = Path(work_path) / 'tools' / 'train'
                w.mkdir(parents=True, exist_ok=True)
                (w / 'live.py').write_text('NEW_LIVE\n')
                (w / 'test_train.py').write_text('NEW_TEST\n')
                raise lean_live.LiveError(
                    'native_snapshot_uid1002', 'trusted ignore check failed')

            proc = mock.Mock()
            proc.returncode = 0
            proc.pid = 4242
            proc.poll.return_value = 0
            proc.wait.return_value = 0
            proc.communicate.return_value = (b'', b'')

            # Simulate an already-reaped owned group for this post-model fixture.
            # Never signal or look up the fake pid on the host.
            with mock.patch.object(lean_live, '_kill_owned_process_group',
                                   return_value=None), \
                    mock.patch.object(lean_live.os, 'killpg',
                                      side_effect=ProcessLookupError), \
                    mock.patch.object(lean_live, 'require_executor_uid'), \
                    mock.patch.object(lean_live, '_load_native', side_effect=lambda n: (
                        native if n == 'native_cursor' else guard)), \
                    mock.patch.object(lean_live, 'run_argv', return_value=mock.Mock(
                        stdout='tools/train/live.py\0', returncode=0)), \
                    mock.patch.object(lean_live, 'load_short_rules', return_value=(
                        'RULES\n', 'a' * 64, Path('AGENTS.md'))), \
                    mock.patch.object(lean_live, 'chown_private_tree'), \
                    mock.patch.object(lean_live, 'chown_bounded_output_dir'), \
                    mock.patch.object(lean_live, '_ensure_cursor_private_root'), \
                    mock.patch.object(lean_live, '_cursor_namespace_argv_uid1002',
                                      return_value=['/usr/bin/true']), \
                    mock.patch.object(lean_live, '_native_snapshot_uid1002',
                                      side_effect=boom_snap), \
                    mock.patch.object(lean_live.subprocess, 'Popen', return_value=proc), \
                    mock.patch.dict(os.environ, {'CURSOR_AUTH_TOKEN': 'tok-secret-xyz'}):
                with self.assertRaises(providers.ProviderError) as ctx:
                    lean_live.cursor_author_live(
                        task=task, worktree=work, evidence_dir=evidence)
            self.assertEqual(ctx.exception.code, 'source_import')
            self.assertEqual(ctx.exception.charge, 'charged')
            intent = json.loads((evidence / 'author-intent.json').read_text())
            self.assertEqual(intent['phase'], 'completed')
            self.assertTrue(intent.get('import_failed'))
            self.assertEqual(intent.get('charge'), 'charged')
            self.assertFalse(intent.get('no_model_launched'))
            meta = json.loads((evidence / 'unpublished-source.json').read_text())
            self.assertEqual(meta['validation'], 'UNVALIDATED')
            self.assertIn('tools/train/live.py', meta['files'])
            self.assertIn('tools/train/test_train.py', meta['files'])
            self.assertEqual(
                (evidence / 'unpublished-source' / 'tools' / 'train' / 'live.py'
                 ).read_text(), 'NEW_LIVE\n')
            unpublished = evidence / 'unpublished-source'
            for bad in ('home', 'config', 'cache', '.ssh', 'auth.json'):
                self.assertFalse((unpublished / bad).exists())
            blob = (evidence / 'unpublished-source.json').read_text()
            self.assertNotIn('tok-secret-xyz', blob)
            adapters, _ = make_flow_adapters(td)

            def boom_author(**kwargs):
                raise providers.ProviderError(
                    'source_import', 'trusted ignore check failed', charge='charged')

            adapters.author = boom_author
            comment, _ = owner_task_comment(issue=375)
            adm = lean_run.admit_comment(
                comment, {'number': 375, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['status'], 'blocked')
            self.assertEqual(out.get('reason'), 'author')
            claim = out['claim']
            self.assertEqual(claim['phase'], 'BLOCKED')
            self.assertEqual(claim.get('error'), 'source_import')
            self.assertNotEqual(claim['phase'], 'UNKNOWN')
            self.assertNotEqual(claim['phase'], 'RUNNING')
            self.assertFalse(claim.get('no_model_launched'))

    @_synthetic_source_custody()
    def test_root_atomic_import_fchown_0600_and_newdir_ownership(self):
        """Root importer fchown before replace; fresh source dirs user-owned; mode kept."""
        with tempfile.TemporaryDirectory(dir='/tmp') as td:
            work = Path(td) / 'work'
            # Existing 0600 file (reproduces Root replace preserving mode).
            existing = work / 'tools' / 'train' / 'live.py'
            existing.parent.mkdir(parents=True)
            existing.write_text('ORIG\n')
            os.chmod(existing, 0o600)
            # New file under missing nested dir (fresh parents only).
            new_rel = 'apps/web/src/env.ts'
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            task = {
                'issue': 375,
                'allowed_paths': [
                    'tools/train/live.py', 'apps/web/src/env.ts',
                ],
                'revision': 'a' * 64, 'runtime_base_sha': 'b' * 40,
                'cursor_model': 'auto',
            }
            native = mock.Mock(spec=[
                'CURSOR_PIN', 'AUTHOR_TOOLS', 'export', 'author_config',
                'parse_stream', 'source_name', '_source',
            ])
            native.CURSOR_PIN = Path('/opt/pin')
            native.AUTHOR_TOOLS = 'Shell,Read'
            native.author_config.return_value = {
                'permissions': {'allow': []}, 'sandbox': {}}
            native.parse_stream.return_value = {'ok': True, 'model': 'auto'}
            native.source_name.side_effect = lambda n: True
            native._source.side_effect = lambda path, root: Path(path).read_bytes()
            guard = mock.Mock(spec=['CURSOR_PIN'])
            guard.CURSOR_PIN = Path('/opt/pin')
            before = {
                'tools/train/live.py': hashlib.sha256(b'ORIG\n').hexdigest(),
            }

            def export_side(bridge, work_path):
                work_path = Path(work_path)
                (work_path / 'tools' / 'train').mkdir(parents=True, exist_ok=True)
                (work_path / 'tools' / 'train' / 'live.py').write_text('ORIG\n')
                return dict(before)

            native.export.side_effect = export_side

            def snap(work_path, *a, **k):
                w = Path(work_path)
                (w / 'tools' / 'train').mkdir(parents=True, exist_ok=True)
                (w / 'tools' / 'train' / 'live.py').write_text('NEW_LIVE\n')
                env_p = w / 'apps' / 'web' / 'src'
                env_p.mkdir(parents=True, exist_ok=True)
                (env_p / 'env.ts').write_text('NEW_ENV\n')
                return {
                    'tools/train/live.py': hashlib.sha256(
                        b'NEW_LIVE\n').hexdigest(),
                    new_rel: hashlib.sha256(b'NEW_ENV\n').hexdigest(),
                }

            proc = mock.Mock()
            proc.returncode = 0
            proc.pid = 4242
            proc.poll.return_value = 0
            proc.communicate.return_value = (b'', b'')
            fchowns = []
            dir_chowns = []
            real_fchown = os.fchown
            real_chown = os.chown

            def track_fchown(fd, uid, gid):
                fchowns.append((uid, gid))
                # Sandbox may refuse numeric 1002; ownership call is the contract.
                if uid == 0 and gid == 0:
                    real_fchown(fd, uid, gid)

            def track_chown(path, uid, gid):
                dir_chowns.append((str(path), uid, gid))
                if uid == 0 and gid == 0:
                    real_chown(path, uid, gid)

            cand = 'c' * 40
            git_calls = []

            def fake_git(cwd, *args, **kwargs):
                git_calls.append(list(args))
                if args and args[0] == 'rev-parse':
                    return cand
                return ''

            with mock.patch.object(lean_live, 'require_executor_uid'), \
                    mock.patch.object(lean_live, '_load_native', side_effect=lambda n: (
                        native if n == 'native_cursor' else guard)), \
                    mock.patch.object(lean_live, 'run_argv', return_value=mock.Mock(
                        stdout='', returncode=0)), \
                    mock.patch.object(lean_live, 'load_short_rules', return_value=(
                        'RULES\n', 'a' * 64, Path('AGENTS.md'))), \
                    mock.patch.object(lean_live, 'chown_private_tree'), \
                    mock.patch.object(lean_live, 'chown_bounded_output_dir'), \
                    mock.patch.object(lean_live, '_ensure_cursor_private_root'), \
                    mock.patch.object(lean_live, '_cursor_namespace_argv_uid1002',
                                      return_value=['/usr/bin/true']), \
                    mock.patch.object(lean_live, '_native_snapshot_uid1002',
                                      side_effect=snap), \
                    mock.patch.object(lean_live, 'git', side_effect=fake_git), \
                    mock.patch.object(lean_live.subprocess, 'Popen',
                                      return_value=proc), \
                    mock.patch.object(lean_live.os, 'geteuid', return_value=0), \
                    mock.patch.object(lean_live.os, 'fchown',
                                      side_effect=track_fchown), \
                    mock.patch.object(lean_live.os, 'chown',
                                      side_effect=track_chown), \
                    mock.patch.dict(os.environ, {'CURSOR_AUTH_TOKEN': 'tok-xyz'}):
                out = lean_live.cursor_author_live(
                    task=task, worktree=work, evidence_dir=evidence)
            self.assertEqual(out['candidate_sha'], cand)
            self.assertEqual(
                fchowns.count((lean_live.CURSOR_UID, lean_live.CURSOR_GID)), 2)
            import_stat = existing.stat()
            self.assertEqual(import_stat.st_mode & 0o777, 0o600)
            self.assertEqual(existing.read_text(), 'NEW_LIVE\n')
            self.assertEqual((work / new_rel).read_text(), 'NEW_ENV\n')
            # Fresh nested parents under worktree must be handed to CURSOR_UID.
            env_dir = str(work / 'apps' / 'web' / 'src')
            self.assertTrue(any(
                p == env_dir and uid == lean_live.CURSOR_UID
                and gid == lean_live.CURSOR_GID
                for p, uid, gid in dir_chowns))
            # Existing tools/train must not be recursively chowned.
            self.assertFalse(any(
                p == str(existing.parent) for p, _u, _g in dir_chowns))
            self.assertTrue(any(c and c[0] == 'add' for c in git_calls))

    @_synthetic_source_custody()
    def test_post_model_git_fail_charged_source_import_blocked(self):
        """Model completed + local git failure → ProviderError source_import charged BLOCKED."""
        with tempfile.TemporaryDirectory(dir='/tmp') as td:
            work = Path(td) / 'work'
            work.mkdir()
            (work / 'tools' / 'train').mkdir(parents=True)
            (work / 'tools' / 'train' / 'live.py').write_text('ORIG\n')
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            task = {
                'issue': 375,
                'allowed_paths': ['tools/train/live.py'],
                'revision': 'a' * 64, 'runtime_base_sha': 'b' * 40,
                'cursor_model': 'auto',
            }
            native = mock.Mock(spec=[
                'CURSOR_PIN', 'AUTHOR_TOOLS', 'export', 'author_config',
                'parse_stream', 'source_name', '_source',
            ])
            native.CURSOR_PIN = Path('/opt/pin')
            native.AUTHOR_TOOLS = 'Shell,Read'
            native.author_config.return_value = {
                'permissions': {'allow': []}, 'sandbox': {}}
            native.parse_stream.return_value = {'ok': True, 'model': 'auto'}
            native.source_name.side_effect = lambda n: True
            native._source.side_effect = lambda path, root: Path(path).read_bytes()
            guard = mock.Mock(spec=['CURSOR_PIN'])
            guard.CURSOR_PIN = Path('/opt/pin')

            def export_side(bridge, work_path):
                work_path = Path(work_path)
                (work_path / 'tools' / 'train').mkdir(parents=True, exist_ok=True)
                (work_path / 'tools' / 'train' / 'live.py').write_text('ORIG\n')
                return {
                    'tools/train/live.py': hashlib.sha256(b'ORIG\n').hexdigest(),
                }

            native.export.side_effect = export_side

            def snap(work_path, *a, **k):
                w = Path(work_path) / 'tools' / 'train'
                w.mkdir(parents=True, exist_ok=True)
                (w / 'live.py').write_text('NEW_LIVE\n')
                return {
                    'tools/train/live.py': hashlib.sha256(
                        b'NEW_LIVE\n').hexdigest(),
                }

            def boom_git(cwd, *args, **kwargs):
                if args == ('rev-parse', 'HEAD'): return 'b' * 40
                raise lean_live.LiveError(
                    'subprocess_failed', 'git:add: Permission denied')

            proc = mock.Mock()
            proc.returncode = 0
            proc.pid = 4242
            proc.poll.return_value = 0
            proc.wait.return_value = 0
            proc.communicate.return_value = (b'', b'')

            # Simulate an already-reaped owned group for this post-model fixture.
            # Never signal or look up the fake pid on the host.
            with mock.patch.object(lean_live, '_kill_owned_process_group',
                                   return_value=None), \
                    mock.patch.object(lean_live.os, 'killpg',
                                      side_effect=ProcessLookupError), \
                    mock.patch.object(lean_live, 'require_executor_uid'), \
                    mock.patch.object(lean_live, '_load_native', side_effect=lambda n: (
                        native if n == 'native_cursor' else guard)), \
                    mock.patch.object(lean_live, 'run_argv', return_value=mock.Mock(
                        stdout='', returncode=0)), \
                    mock.patch.object(lean_live, 'load_short_rules', return_value=(
                        'RULES\n', 'a' * 64, Path('AGENTS.md'))), \
                    mock.patch.object(lean_live, 'chown_private_tree'), \
                    mock.patch.object(lean_live, 'chown_bounded_output_dir'), \
                    mock.patch.object(lean_live, '_ensure_cursor_private_root'), \
                    mock.patch.object(lean_live, '_cursor_namespace_argv_uid1002',
                                      return_value=['/usr/bin/true']), \
                    mock.patch.object(lean_live, '_native_snapshot_uid1002',
                                      side_effect=snap), \
                    mock.patch.object(lean_live, 'git', side_effect=boom_git), \
                    mock.patch.object(lean_live.subprocess, 'Popen',
                                      return_value=proc), \
                    mock.patch.object(lean_live.os, 'geteuid', return_value=0), \
                    mock.patch.object(lean_live.os, 'fchown'), \
                    mock.patch.dict(os.environ, {'CURSOR_AUTH_TOKEN': 'tok-xyz'}):
                with self.assertRaises(providers.ProviderError) as ctx:
                    lean_live.cursor_author_live(
                        task=task, worktree=work, evidence_dir=evidence)
            self.assertEqual(ctx.exception.code, 'source_import')
            self.assertEqual(ctx.exception.charge, 'charged')
            self.assertNotIsInstance(ctx.exception, lean_live.LiveError)
            intent = json.loads((evidence / 'author-intent.json').read_text())
            self.assertEqual(intent['phase'], 'completed')
            self.assertTrue(intent.get('import_failed'))
            self.assertEqual(intent.get('charge'), 'charged')
            self.assertIn('cursor_result', intent)
            adapters, _ = make_flow_adapters(td)

            def boom_author(**kwargs):
                raise providers.ProviderError(
                    'source_import', 'git:add: Permission denied', charge='charged')

            adapters.author = boom_author
            comment, _ = owner_task_comment(issue=375)
            adm = lean_run.admit_comment(
                comment, {'number': 375, 'state': 'open'}, {'id': REPO_ID})
            out = lean_run.execute_claim(adm, adapters, results_root=td)
            self.assertEqual(out['status'], 'blocked')
            self.assertEqual(out.get('reason'), 'author')
            claim = out['claim']
            self.assertEqual(claim['phase'], 'BLOCKED')
            self.assertEqual(claim.get('error'), 'source_import')
            self.assertNotEqual(claim['phase'], 'RUNNING')

    def test_known_terminal_author_blocked_advances_independent_next(self):
        """Known charged author terminal → BLOCKED; advance_queue selects next eligible.

        UNKNOWN stays fail-closed (no replay). Same immutable admission is not retried.
        """
        with tempfile.TemporaryDirectory() as td:
            adapters, _state = make_flow_adapters(td)
            blocked_issue, next_issue = 501, 502
            boom_calls = []
            real_author = adapters.author

            def selective_author(**kwargs):
                task = kwargs.get('task') or {}
                issue = int(task.get('issue') or 0)
                boom_calls.append(issue)
                if issue == blocked_issue:
                    raise providers.ProviderError(
                        'agy_adapter_error', 'native failed_no_automatic_replay',
                        charge='charged')
                return real_author(**kwargs)

            adapters.author = selective_author
            admissions = []
            # Higher priority number is selected first by pick_next_ready.
            for issue, prio in ((blocked_issue, 90), (next_issue, 10)):
                comment, _ = owner_task_comment(issue=issue, priority=prio)
                admissions.append(lean_run.admit_comment(
                    comment, {'number': issue, 'state': 'open'}, {'id': REPO_ID}))
            adapters.fetch_admissions = lambda: admissions
            out = lean_run.advance_queue(adapters, results_root=td, limit=2)
            self.assertEqual(out['status'], 'advanced')
            self.assertEqual(len(out['results']), 2)
            first, second = out['results']
            self.assertEqual(first['status'], 'blocked')
            self.assertEqual(first['claim']['phase'], 'BLOCKED')
            self.assertEqual(int(first['claim']['issue']), blocked_issue)
            self.assertEqual(first['claim'].get('error'), 'agy_adapter_error')
            self.assertEqual(int((first['claim'].get('attempts') or {}).get('author') or 0), 1)
            # Independent next eligible progressed (not stranded by controller_failed).
            self.assertIn(second['status'], (
                'dev_accepted_uat_pending', 'done', 'wake_resume', 'blocked'))
            self.assertEqual(int(second['claim']['issue']), next_issue)
            self.assertNotEqual(second['claim']['phase'], 'UNKNOWN')
            self.assertEqual(boom_calls, [blocked_issue, next_issue])
            # UNKNOWN never auto-replayed: charge-unknown still fail-closes HOLD.
            with tempfile.TemporaryDirectory() as td_u:
                adapters2, _ = make_flow_adapters(td_u)

                def unknown_author(**kwargs):
                    raise providers.ProviderError(
                        'cursor_timeout_unknown', 'timeout', charge='unknown')

                adapters2.author = unknown_author
                comment_u, _ = owner_task_comment(issue=503)
                adm_u = lean_run.admit_comment(
                    comment_u, {'number': 503, 'state': 'open'}, {'id': REPO_ID})
                with self.assertRaises(lean_run.LeanError) as ctx:
                    lean_run.execute_claim(adm_u, adapters2, results_root=td_u)
                self.assertEqual(ctx.exception.code, 'no_automatic_paid_replay')
                claim_u = json.loads(next(Path(td_u).rglob('claim.json')).read_text())
                # ACTIVE_HOLD (RUNNING/UNKNOWN): no structured blocked return, no replay.
                self.assertIn(claim_u['phase'], lean_run.ACTIVE_HOLD_PHASES)
                self.assertNotEqual(claim_u['phase'], 'BLOCKED')
                self.assertNotEqual(claim_u['phase'], 'AUTHOR_DONE')
                with self.assertRaises(lean_run.LeanError) as ctx2:
                    lean_run.execute_claim(adm_u, adapters2, results_root=td_u)
                self.assertEqual(ctx2.exception.code, 'no_automatic_paid_replay')

class CapacityOwnedLeaseRegression(unittest.TestCase):
    def test_real_controller_lease_rejects_foreign_released_replaced_and_boolean(self):
        import importlib.util
        path=_TRAIN_DIR.parents[1]/'scripts/chatops/actions_train/live/slots.py'
        spec=importlib.util.spec_from_file_location('capacity_lease_slots',path)
        slots=importlib.util.module_from_spec(spec); spec.loader.exec_module(slots)
        with tempfile.TemporaryDirectory() as td:
            root=Path(td); (root/'registry.lock').touch()
            claim=dict(issue=527,revision='a'*64,task=dict(allowed_paths=['x.py']))
            lease=lean_run.WriterLease(527,['x.py'],registry=slots.LockRegistry,lock_dir=root,
                                       frozen_admission=claim)
            lease.acquire()
            try:
                self.assertTrue(lease.verify_capacity(claim))
                for foreign in (dict(claim,issue=526),dict(claim,revision='b'*64),
                                dict(claim,task=dict(allowed_paths=['y.py']))):
                    with self.assertRaises(lean_run.LeanError): lease.verify_capacity(foreign)
                boolean=lean_run.WriterLease(527,['x.py'],parent_owns=True,lock_dir=root)
                boolean.acquire()
                with self.assertRaises(lean_run.LeanError): boolean.verify_capacity(claim)
                held=root/'slot1.lease'; held.rename(root/'original.lease'); held.write_text('{}')
                with self.assertRaises(lean_run.LeanError): lease.verify_capacity(claim)
                held.unlink(); (root/'original.lease').rename(held)
            finally:
                lease.release()
            with self.assertRaises(lean_run.LeanError): lease.verify_capacity(claim)


class CapacityPrelaunchPolicyRegression(unittest.TestCase):
    """Real saved successor/next wake; synthetic Root IO, no provider or Root execution."""

    def test_saved_successor_rechecks_current_policy_before_backup(self):
        import importlib.util
        from contextlib import ExitStack
        from dataclasses import asdict
        import author_handoff as h
        import author_routing as policy

        spec = importlib.util.spec_from_file_location('prelaunch_fixture_slots',
            _TRAIN_DIR.parents[1] / 'scripts/chatops/actions_train/live/slots.py')
        slots = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(slots)
        for change in ('unchanged', 'revoked', 'missing', 'generation', 'pipeline', 'unproven'):
            with self.subTest(change=change), tempfile.TemporaryDirectory() as td, ExitStack() as stack:
                root = Path(td)
                adapters, state = make_flow_adapters(td)
                adapters.lock_registry = slots.LockRegistry
                (Path(adapters.lock_dir) / 'registry.lock').touch()
                adapters.fetch_admissions = lambda: []
                pipeline = 'c' * 40
                captured = dict(schema='GB_ROOT_CAPACITY_POLICY_V1', enabled=True,
                                pipeline_revision=pipeline, generation='f' * 64)
                current = {'author_capacity_recovery_policy': dict(captured)}
                config = dict(author_routing=dict(mode='on', pipeline_revision=pipeline))
                reviewer = dict(executor='qa:separate', model='gpt-6-sol', effort='medium')
                ready = lambda *a, **kw: (True, dict(reviewer))
                stack.enter_context(patch.object(lean_run, 'role_ready', side_effect=ready))
                stack.enter_context(patch.object(providers, 'role_ready', side_effect=ready))
                stack.enter_context(patch.object(lean_live, '_qa_root_config', return_value=current))

                def protected(ref, **kw):
                    ref = Path(ref)
                    self.assertTrue(ref.is_relative_to(root))
                    return ref.read_bytes()

                stack.enter_context(patch.object(lean_live, '_qa_protected_bytes', side_effect=protected))
                routes = {policy.AGY: policy.Route(policy.AGY, True, True, True,
                                                   'agy:fixture', policy.AGY_MODEL)}
                stack.enter_context(patch.object(providers, 'routing_qualifications', return_value=routes))
                comment, _ = owner_task_comment(issue=527, complexity='standard', work_kind='ops',
                                                authorroute=['agy_author', 'cursor_auto'])
                adm = lean_run.admit_comment(comment, {'number': 527, 'state': 'open'}, {'id': REPO_ID})
                old = lean_run.claim_admission(adm, results_root=root, config=config)
                self.assertEqual(old['bound_author']['decision']['provider'], policy.AGY)
                work = adapters.worktree(old['task'])
                source = Path(work) / 'apps/web/src/x.ts'
                source.parent.mkdir(parents=True)
                source.write_bytes(b'partial')
                runtime = dict(old['task'], issue=527, revision=old['revision'],
                               runtime_base_sha=state['frozen_base'], _author_operation='original-operation')
                operation = h.operation(runtime, 'agy_author', state['frozen_base'])
                retention = h.SourceRetention(
                    baseline={'apps/web/src/x.ts': hashlib.sha256(b'old').hexdigest()},
                    allowed=['apps/web/src/x.ts'], ignored=lambda n: False,
                    source_name=lambda n: True, secrets=lambda: ())
                retention.capture(work)
                checkpoint = retention.persist(root, operation)
                routes[policy.CURSOR] = policy.Route(policy.CURSOR, True, True, True, 'cursor:fixture', 'auto')
                failure = policy.CapacityFailure(operation, 'typed429-evidence', 'RATE_LIMIT', 'native_top_level_error')
                stop = policy.StopProof(operation, failure.fingerprint, True, True, True, False,
                    str(root / 'source-checkpoint/manifest.json'), ('original-paid-receipt',), 'preserved_diff')
                proposal = h.propose_handoff(current=operation, failure=failure, proof=stop,
                    routes=routes, reviewer=policy.Reviewer('qa:separate', 'gpt-6-sol:medium', True, True, True),
                    initial_provider=policy.AGY, cumulative_attempts=1,
                    history_refs=('original-paid-receipt', 'usage-UNKNOWN'))
                proposal = json.loads(json.dumps(proposal, default=asdict))
                self.assertEqual(proposal['action'], 'REQUIRE_NEW_ADMISSION')
                old.update(phase='BLOCKED', worktree=work, base_sha=state['frozen_base'],
                           attempts={'author': 1, 'qa': 0}, capacity_proposal=proposal,
                           capacity_error={'code': 'provider_control_failure', 'charge': 'charged'})
                old_path = lean_run.claim_path_for(adm, root)
                lean_run.write_receipt(old_path, old)
                checkpoint_sha = _sha(200)

                def imported(claim, lease):
                    lease.verify_capacity(claim)
                    state['heads'][work] = checkpoint_sha
                    return checkpoint_sha, checkpoint

                def git(cwd, *args):
                    self.assertEqual(str(cwd), work)
                    if args[:2] == ('rev-parse', 'HEAD'): return checkpoint_sha
                    if args[0] == 'status': return ''
                    if args[0] == 'diff': return 'apps/web/src/x.ts\0'
                    raise AssertionError(args)

                stack.enter_context(patch.object(h, 'import_capacity_checkpoint', side_effect=imported))
                stack.enter_context(patch.object(lean_live, 'git', side_effect=git))
                lease = lean_run.WriterLease(527, old['task']['allowed_paths'],
                    registry=slots.LockRegistry, lock_dir=adapters.lock_dir, frozen_admission=old)
                lease.acquire()
                try:
                    derived = lean_run.derive_capacity_successor(old_path, runtime, lease, adapters, root, config)
                finally:
                    lease.release()
                self.assertEqual(derived['reason'], 'capacity_successor', derived)
                successor = derived['claim']
                self.assertEqual(successor['phase'], 'CLAIMED')
                self.assertEqual(successor['capacity_policy'], captured)
                predecessor = old_path.read_bytes()
                if change == 'revoked': current['author_capacity_recovery_policy']['enabled'] = False
                elif change == 'missing': current.clear()
                elif change == 'generation': current['author_capacity_recovery_policy']['generation'] = 'e' * 64
                elif change == 'pipeline': current['author_capacity_recovery_policy']['pipeline_revision'] = 'd' * 40
                elif change == 'unproven':
                    stack.enter_context(patch.object(lean_live, '_qa_root_config', side_effect=OSError('unproven')))
                # Keep the paid adapter synthetic; transport routing/intent and
                # execute_claim precharge guard run normally, including real flock.
                stack.enter_context(patch.object(lean_run, '_author_provenance', return_value={'fixture': True}))
                out = lean_run.run_once({'event_name': 'schedule'}, adapters=adapters,
                                        results_root=root, config=config)
                result = out['results'][0]
                self.assertEqual(old_path.read_bytes(), predecessor)
                self.assertEqual(result['claim']['capacity_chain'], successor['capacity_chain'])
                self.assertEqual(result['claim']['author_history_refs'], proposal['history_refs'])
                self.assertEqual(result['claim']['owner_authorization'], successor['owner_authorization'])
                self.assertEqual(result['claim']['capacity_policy'], captured)
                self.assertEqual(result['claim']['attempts']['author'], 2)
                if change == 'unchanged':
                    self.assertEqual(result['status'], 'dev_accepted_uat_pending', result)
                    self.assertEqual(state['author_calls'], 1)
                    self.assertEqual(result['claim']['author_provider'], 'cursor_auto')
                else:
                    self.assertEqual(result['status'], 'blocked', result)
                    self.assertEqual(result['claim']['phase'], 'BLOCKED')
                    self.assertEqual(result['reason'], 'capacity_policy_prelaunch_hold')
                    self.assertTrue(result['claim']['no_model_launched'])
                    self.assertEqual(state['author_calls'], 0)
                    self.assertEqual(state['qa_calls'], 0)
                    self.assertEqual(state['publish_calls'], 0)
                    # A further wake cannot replay this held successor.
                    lean_run.run_once({'event_name': 'schedule'}, adapters=adapters,
                                      results_root=root, config=config)
                    self.assertEqual(state['author_calls'], 0)


class DirectSourceCustodyCollectOwnerTests(unittest.TestCase):
    """#527: Direct collect expects trusted writer owner, not executor uid."""

    EXECUTOR_UID = 1002

    def _binding(self, provider=None):
        import author_routing as policy
        from author_routing import Operation
        return Operation('527', 'op-527-direct-custody', provider or policy.CURSOR,
                         'a' * 40, 'b' * 64, 'c' * 40)

    def _write_checkpoint(self, incoming, binding, payloads, *, mode_dir=0o700, mode_leaf=0o600,
                          corrupt_hash=False, extra_leaf=None, leaf_modes=None):
        import author_handoff as ah
        from dataclasses import asdict
        dest = Path(incoming) / 'source-checkpoint'
        dest.mkdir(mode=mode_dir)
        os.chmod(dest, mode_dir)
        names = {n: f'payload-{i}' for i, n in enumerate(sorted(payloads))}
        hashes = {}
        for n, leaf in names.items():
            data = payloads[n]
            digest = hashlib.sha256(data).hexdigest()
            hashes[n] = ('0' * 64) if corrupt_hash else digest
            path = dest / leaf
            path.write_bytes(data)
            os.chmod(path, (leaf_modes or {}).get(leaf, mode_leaf))
        man = dict(
            schema='GB_UNVALIDATED_AUTHOR_CHECKPOINT_V1',
            validation='bounded_secret_checked',
            binding=asdict(binding),
            payload_files=names,
            changed_paths=sorted(payloads),
            deleted=[],
            payload_hashes=hashes,
            before={},
            after={n: hashlib.sha256(payloads[n]).hexdigest() for n in payloads},
            partial_state='preserved_diff',
        )
        man['fingerprint'] = ah.fingerprint({k: v for k, v in man.items() if k != 'fingerprint'})
        (dest / 'manifest.json').write_bytes(
            (json.dumps(man, sort_keys=True, indent=2) + '\n').encode())
        os.chmod(dest / 'manifest.json', mode_leaf)
        if extra_leaf is not None:
            extra = dest / extra_leaf
            extra.write_bytes(b'x')
            os.chmod(extra, mode_leaf)
        return dest

    def _executor_uid(self):
        """Executor uid distinct from the test process (stand-in Root writer)."""
        writer = os.geteuid()
        return self.EXECUTOR_UID if writer != self.EXECUTOR_UID else writer + 1

    def _custody(self, tmp, *, uid, expected_owner, binding, allowed):
        import author_handoff as ah
        outer = Path(tmp) / 'outer'
        incoming = outer / 'incoming'
        outer.mkdir(mode=0o700)
        incoming.mkdir(mode=0o700)
        os.chmod(outer, 0o700)
        os.chmod(incoming, 0o700)
        c = object.__new__(ah.RootSourceCustody)
        c.uid = uid
        c.expected_checkpoint_owner = expected_owner
        c.binding = binding
        c.allowed = sorted(set(allowed))
        c.outer = outer
        c.outerfd = os.open(str(outer), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        c.cap = os.open(str(incoming), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        c.record = dict(checkpoint_ready=False)
        c.record_path = Path(tmp) / 'source-custody-record.json'
        c.checkpoint = None
        c.anchors = ()
        c.native_identity = None
        c.stop_proof = None

        def _close_fds():
            for fd in (c.cap, c.outerfd):
                if fd is not None:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
            c.cap = c.outerfd = None

        self.addCleanup(_close_fds)
        return c, incoming

    def _collect(self, custody):
        # collect() seals with root fchown + Root _record; CI runs non-root.
        with mock.patch.object(os, 'fchown'), \
             mock.patch.object(custody, '_record', lambda: None):
            custody.collect()

    def test_direct_writer_owned_checkpoint_collect_succeeds(self):
        """Regression: Direct parent-written checkpoint (not executor uid) collects."""
        import author_handoff as ah
        writer = os.geteuid()
        executor = self._executor_uid()
        with tempfile.TemporaryDirectory() as td:
            binding = self._binding()
            allowed = ['tools/train/author_handoff.py']
            custody, incoming = self._custody(
                td, uid=executor, expected_owner=executor,
                binding=binding, allowed=allowed)
            # DirectSourceCustody.__init__ sets expected owner to parent geteuid().
            direct = ah.DirectSourceCustody(custody)
            self.addCleanup(direct.close)
            self.assertEqual(custody.expected_checkpoint_owner, writer)
            self._write_checkpoint(incoming, binding, {
                'tools/train/author_handoff.py': b'fixed-custody\n',
            })
            # Files are writer-owned (this process), not the executor uid.
            st = os.stat(Path(incoming) / 'source-checkpoint')
            self.assertEqual(st.st_uid, writer)
            self.assertNotEqual(st.st_uid, custody.uid)
            self._collect(custody)
            self.assertTrue(custody.record.get('checkpoint_ready'))
            self.assertIsNotNone(custody.checkpoint)
            self.assertEqual(custody.checkpoint['schema'],
                             'GB_UNVALIDATED_AUTHOR_CHECKPOINT_V1')

    def test_direct_rejects_owner_other_than_expected_writer(self):
        """Direct mode rejects when checkpoint owner != trusted writer expectation."""
        import author_handoff as ah
        writer = os.geteuid()
        executor = self._executor_uid()
        with tempfile.TemporaryDirectory() as td:
            binding = self._binding()
            allowed = ['tools/train/author_handoff.py']
            custody, incoming = self._custody(
                td, uid=executor, expected_owner=executor,
                binding=binding, allowed=allowed)
            direct = ah.DirectSourceCustody(custody)
            self.addCleanup(direct.close)
            self.assertEqual(custody.expected_checkpoint_owner, writer)
            self._write_checkpoint(incoming, binding, {
                'tools/train/author_handoff.py': b'x\n',
            })
            # Distinct expected uid: require executor ownership while files are
            # writer-owned (stand-in for rejecting non-writer / uid1002 Direct).
            custody.expected_checkpoint_owner = executor
            st = os.stat(Path(incoming) / 'source-checkpoint')
            self.assertEqual(st.st_uid, writer)
            self.assertNotEqual(st.st_uid, custody.expected_checkpoint_owner)
            with self.assertRaises(ah.RetentionError):
                self._collect(custody)
            self.assertFalse(custody.record.get('checkpoint_ready'))
            self.assertIsNone(custody.checkpoint)

    def test_agy_default_requires_executor_ownership_rejects_writer(self):
        """Default expected owner stays executor uid; writer-owned files rejected."""
        import author_handoff as ah
        writer = os.geteuid()
        executor = self._executor_uid()
        with tempfile.TemporaryDirectory() as td:
            binding = self._binding()
            allowed = ['tools/train/author_handoff.py']
            # No DirectSourceCustody: expected_checkpoint_owner remains executor.
            custody, incoming = self._custody(
                td, uid=executor, expected_owner=executor,
                binding=binding, allowed=allowed)
            self.assertEqual(custody.expected_checkpoint_owner, custody.uid)
            self._write_checkpoint(incoming, binding, {
                'tools/train/author_handoff.py': b'agy-path\n',
            })
            st = os.stat(Path(incoming) / 'source-checkpoint')
            self.assertEqual(st.st_uid, writer)
            self.assertNotEqual(st.st_uid, custody.expected_checkpoint_owner)
            with self.assertRaises(ah.RetentionError):
                self._collect(custody)
            self.assertFalse(custody.record.get('checkpoint_ready'))

    def test_collect_still_rejects_tampering(self):
        import author_handoff as ah
        writer = os.geteuid()
        executor = self._executor_uid()
        with tempfile.TemporaryDirectory() as td:
            binding = self._binding()
            allowed = ['tools/train/author_handoff.py']
            payloads = {'tools/train/author_handoff.py': b'ok\n'}

            def attempt(**kwargs):
                sub = tempfile.mkdtemp(dir=td)
                custody, incoming = self._custody(
                    sub, uid=executor, expected_owner=writer,
                    binding=binding, allowed=allowed)
                self._write_checkpoint(incoming, binding, payloads, **kwargs)
                with self.assertRaises(ah.RetentionError):
                    self._collect(custody)
                self.assertFalse(custody.record.get('checkpoint_ready'))

            attempt(corrupt_hash=True)
            attempt(extra_leaf='payload-extra')
            attempt(mode_leaf=0o644)

    def test_new_without_expected_owner_falls_back_to_uid(self):
        """CI seams use object.__new__ without __init__; None -> self.uid."""
        import author_handoff as ah
        writer = os.geteuid()
        executor = self._executor_uid()
        with tempfile.TemporaryDirectory() as td:
            binding = self._binding()
            allowed = ['tools/train/author_handoff.py']
            # Accept: uid == current euid, no expected_checkpoint_owner set.
            custody_ok, incoming_ok = self._custody(
                td, uid=writer, expected_owner=None,
                binding=binding, allowed=allowed)
            del custody_ok.expected_checkpoint_owner
            self.assertIsNone(custody_ok.expected_checkpoint_owner)
            self._write_checkpoint(incoming_ok, binding, {
                'tools/train/author_handoff.py': b'new-fallback-ok\n',
            })
            st = os.stat(Path(incoming_ok) / 'source-checkpoint')
            self.assertEqual(st.st_uid, writer)
            self.assertEqual(st.st_uid, custody_ok.uid)
            self._collect(custody_ok)
            self.assertTrue(custody_ok.record.get('checkpoint_ready'))

            # Reject: uid differs from file owner (writer), still no override.
            sub = tempfile.mkdtemp(dir=td)
            custody_bad, incoming_bad = self._custody(
                sub, uid=executor, expected_owner=None,
                binding=binding, allowed=allowed)
            del custody_bad.expected_checkpoint_owner
            self.assertIsNone(custody_bad.expected_checkpoint_owner)
            self._write_checkpoint(incoming_bad, binding, {
                'tools/train/author_handoff.py': b'new-fallback-bad\n',
            })
            st = os.stat(Path(incoming_bad) / 'source-checkpoint')
            self.assertEqual(st.st_uid, writer)
            self.assertNotEqual(st.st_uid, custody_bad.uid)
            with self.assertRaises(ah.RetentionError):
                self._collect(custody_bad)
            self.assertFalse(custody_bad.record.get('checkpoint_ready'))


class DirectSourceCustodyPersistFdTests(unittest.TestCase):
    """#527: persist fsyncs capability fd; /proc/self/fd/N + O_NOFOLLOW is ENOTDIR."""

    def _binding(self):
        import author_routing as policy
        from author_routing import Operation
        return Operation('527', 'op-527-persist-fd', policy.CURSOR,
                         'a' * 40, 'b' * 64, 'c' * 40)

    def _retention(self, payloads):
        import author_handoff as ah
        retention = ah.SourceRetention(
            baseline={}, allowed=sorted(payloads), ignored=lambda n: False,
            source_name=lambda n: True, secrets=lambda: ())
        hashes = {n: hashlib.sha256(raw).hexdigest() for n, raw in payloads.items()}
        retention.result = dict(
            changed_paths=sorted(payloads), payloads=dict(payloads),
            deleted=[], payload_hashes=hashes, before={}, after=hashes,
            partial_state='preserved_diff')
        return retention

    def _validate_manifest(self, manifest, binding, payloads):
        import author_handoff as ah
        from dataclasses import asdict
        self.assertEqual(manifest['schema'], 'GB_UNVALIDATED_AUTHOR_CHECKPOINT_V1')
        self.assertEqual(manifest['validation'], 'bounded_secret_checked')
        self.assertEqual(manifest['binding'], asdict(binding))
        self.assertEqual(
            manifest['fingerprint'],
            ah.fingerprint({k: v for k, v in manifest.items() if k != 'fingerprint'}))
        self.assertEqual(manifest['payload_files'],
                         {n: f'payload-{i}' for i, n in enumerate(sorted(payloads))})
        self.assertEqual(manifest['payload_hashes'],
                         {n: hashlib.sha256(raw).hexdigest() for n, raw in payloads.items()})

    def test_proc_fd_persist_enotdir_without_directory_fd_ok_with(self):
        """Old path: reopen /proc/self/fd/N → ENOTDIR; directory_fd=fd succeeds."""
        import errno
        import author_handoff as ah
        payloads = {'tools/train/author_handoff.py': b'persist-fd-fix\n'}
        binding = self._binding()
        with tempfile.TemporaryDirectory() as td:
            cap_dir = Path(td) / 'incoming'
            cap_dir.mkdir(mode=0o700)
            fd = os.open(str(cap_dir), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            self.addCleanup(os.close, fd)
            proc_path = Path('/proc/self/fd') / str(fd)

            retention_old = self._retention(payloads)
            with self.assertRaises(OSError) as raised:
                retention_old.persist(proc_path, binding)
            self.assertEqual(raised.exception.errno, errno.ENOTDIR)

            # Fresh destination: prior attempt created source-checkpoint then failed.
            cap_ok = Path(td) / 'incoming-ok'
            cap_ok.mkdir(mode=0o700)
            fd_ok = os.open(str(cap_ok), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            self.addCleanup(os.close, fd_ok)
            retention = self._retention(payloads)
            manifest = retention.persist(
                Path('/proc/self/fd') / str(fd_ok), binding, directory_fd=fd_ok)
            dest = cap_ok / 'source-checkpoint'
            self.assertTrue(dest.is_dir())
            self.assertEqual(dest.stat().st_mode & 0o777, 0o700)
            for leaf in ('manifest.json', 'payload-0'):
                path = dest / leaf
                self.assertTrue(path.is_file())
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual((dest / 'payload-0').read_bytes(),
                             payloads['tools/train/author_handoff.py'])
            self._validate_manifest(manifest, binding, payloads)
            loaded = json.loads((dest / 'manifest.json').read_text())
            self._validate_manifest(loaded, binding, payloads)

    def test_direct_checkpoint_sets_checkpoint_ready(self):
        """DirectSourceCustody.checkpoint → collect marks checkpoint_ready."""
        import author_handoff as ah
        writer = os.geteuid()
        payloads = {'tools/train/author_handoff.py': b'direct-checkpoint-e2e\n'}
        binding = self._binding()
        with tempfile.TemporaryDirectory() as td:
            outer = Path(td) / 'outer'
            incoming = outer / 'incoming'
            outer.mkdir(mode=0o700)
            incoming.mkdir(mode=0o700)
            root = object.__new__(ah.RootSourceCustody)
            root.uid = writer
            root.expected_checkpoint_owner = writer
            root.binding = binding
            root.allowed = sorted(payloads)
            root.outer = outer
            root.outerfd = os.open(str(outer), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            root.cap = os.open(str(incoming), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            root.record = dict(checkpoint_ready=False)
            root.record_path = Path(td) / 'source-custody-record.json'
            root.checkpoint = None
            root.anchors = ()
            root.native_identity = None
            root.stop_proof = None

            def _close_root():
                for attr in ('cap', 'outerfd'):
                    fd = getattr(root, attr, None)
                    if fd is not None:
                        try:
                            os.close(fd)
                        except OSError:
                            pass
                        setattr(root, attr, None)

            self.addCleanup(_close_root)
            direct = ah.DirectSourceCustody(root)
            self.addCleanup(direct.close)
            retention = self._retention(payloads)
            with mock.patch.object(os, 'fchown'), \
                 mock.patch.object(root, '_record', lambda: None):
                direct.checkpoint(retention)
            self.assertTrue(root.record.get('checkpoint_ready'))
            self.assertIsNotNone(root.checkpoint)
            self.assertEqual(root.checkpoint['schema'],
                             'GB_UNVALIDATED_AUTHOR_CHECKPOINT_V1')

    def test_plain_path_persist_agy_style(self):
        """CustodyClient/AGY persist(directory, binding) without directory_fd."""
        import author_handoff as ah
        payloads = {'tools/train/author_handoff.py': b'agy-plain-persist\n'}
        binding = self._binding()
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            retention = self._retention(payloads)
            manifest = retention.persist(root, binding)
            dest = root / 'source-checkpoint'
            self.assertTrue((dest / 'manifest.json').is_file())
            self.assertEqual((dest / 'manifest.json').stat().st_mode & 0o777, 0o600)
            self.assertEqual((dest / 'payload-0').stat().st_mode & 0o777, 0o600)
            self._validate_manifest(manifest, binding, payloads)
            # Idempotent same-identity return.
            again = retention.persist(root, binding)
            self.assertIs(again, manifest)


class CursorAuthorModelAllowlistTests(unittest.TestCase):
    """T1/#527: configurable Cursor author model, closed allowlist, provenance."""

    def _stream(self, *, init_model='Claude Opus 5.5 300K High', result_ok=True,
                include_assistant=True, shell_policy='TYPE_WORKSPACE_READWRITE'):
        events = [
            {'type': 'system', 'subtype': 'init', 'model': init_model},
        ]
        if include_assistant:
            events.append({'type': 'assistant', 'model_call_id': 'm1'})
        if shell_policy is not None:
            events.append({
                'type': 'tool_call', 'subtype': 'completed',
                'tool_call': {'shellToolCall': {
                    'args': {'requestedSandboxPolicy': {'type': shell_policy}},
                    'result': {'success': {'exit': 0}},
                }},
            })
        if result_ok:
            events.append({
                'type': 'result', 'subtype': 'success', 'is_error': False,
                'usage': {'inputTokens': 1, 'outputTokens': 2},
            })
        else:
            events.append({
                'type': 'result', 'subtype': 'error', 'is_error': True,
            })
        return ('\n'.join(json.dumps(e) for e in events) + '\n').encode()

    def _capture_argv(self, task):
        captured = {}
        with tempfile.TemporaryDirectory(dir='/tmp') as td:
            work = Path(td) / 'work'
            work.mkdir()
            (work / 'tracked.txt').write_text('x')
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            native = mock.Mock()
            native.CURSOR_PIN = Path('/opt/pin')
            native.AUTHOR_TOOLS = 'Shell,Read'
            native.MAX_STREAM = 8 << 20
            native.export.return_value = {'tracked.txt': 'a' * 64}
            native.author_config.return_value = {
                'permissions': {'allow': []}, 'sandbox': {}}
            native.parse_stream.return_value = {
                'effective_route': 'Auto', 'underlying_model': None}
            native.source_name.side_effect = lambda n: True
            guard = mock.Mock()
            guard.CURSOR_PIN = Path('/opt/pin')
            proc = mock.Mock()
            proc.returncode = 1
            proc.pid = 4242
            proc.poll.return_value = 1
            proc.wait.return_value = 1
            proc.communicate.return_value = (b'', b'')

            def capture_ns(guard_mod, base, cmd):
                captured['cmd'] = list(cmd)
                # Stop before SourceRetention/Popen — argv is already frozen.
                raise lean_live.LiveError(
                    'cursor_namespace_guard', 'argv-capture-only')

            with mock.patch.object(lean_live, 'require_executor_uid'), \
                    mock.patch.object(lean_live, '_load_native', side_effect=lambda n: (
                        native if n == 'native_cursor' else guard)), \
                    mock.patch.object(lean_live, 'run_argv', return_value=mock.Mock(
                        stdout='tracked.txt\0', returncode=0)), \
                    mock.patch.object(lean_live, 'load_short_rules', return_value=(
                        'RULES\n', 'a' * 64, Path('AGENTS.md'))), \
                    mock.patch.object(lean_live, 'chown_private_tree'), \
                    mock.patch.object(lean_live, 'chown_bounded_output_dir'), \
                    mock.patch.object(lean_live, '_ensure_cursor_private_root'), \
                    mock.patch.object(lean_live, '_cursor_namespace_argv_uid1002',
                                      side_effect=capture_ns), \
                    mock.patch.object(lean_live.subprocess, 'Popen', return_value=proc), \
                    mock.patch.object(lean_live, 'materialize_inputs', return_value=[]), \
                    mock.patch.dict(os.environ, {'CURSOR_AUTH_TOKEN': 'tok-test-xx'}):
                with self.assertRaises(providers.ProviderError):
                    lean_live.cursor_author_live(
                        task=task, worktree=work, evidence_dir=evidence)
        return captured.get('cmd')

    def test_default_argv_claude_opus_and_auto_override(self):
        task = {
            'issue': 527, 'allowed_paths': ['tracked.txt'],
            'revision': 'a' * 64, 'runtime_base_sha': 'b' * 40,
        }
        cmd = self._capture_argv(task)
        self.assertIsNotNone(cmd)
        self.assertIn('--model', cmd)
        self.assertEqual(cmd[cmd.index('--model') + 1], 'claude-opus-5-5-high')
        task_auto = dict(task, cursor_model='auto')
        cmd_auto = self._capture_argv(task_auto)
        self.assertEqual(cmd_auto[cmd_auto.index('--model') + 1], 'auto')

    def test_disallowed_model_preflight_no_popen(self):
        with tempfile.TemporaryDirectory() as td:
            work = Path(td) / 'work'
            work.mkdir()
            evidence = Path(td) / 'evidence'
            evidence.mkdir()
            task = {
                'issue': 527, 'allowed_paths': ['tracked.txt'],
                'revision': 'a' * 64, 'runtime_base_sha': 'b' * 40,
                'cursor_model': 'gpt-5.3-codex',
            }
            popen = mock.Mock(side_effect=AssertionError('Popen must not run'))
            with mock.patch.object(lean_live, 'require_executor_uid'), \
                    mock.patch.object(lean_live.subprocess, 'Popen', popen), \
                    mock.patch.object(lean_live.tempfile, 'mkdtemp',
                                      side_effect=AssertionError('no sandbox')):
                with self.assertRaises(providers.ProviderError) as ctx:
                    lean_live.cursor_author_live(
                        task=task, worktree=work, evidence_dir=evidence)
            self.assertEqual(ctx.exception.code, 'preflight_no_call')
            self.assertEqual(ctx.exception.detail, 'cursor_model_not_allowed')
            self.assertEqual(ctx.exception.charge, 'none')
            self.assertEqual(popen.call_count, 0)
            intent = json.loads((evidence / 'author-intent.json').read_text())
            self.assertEqual(intent['phase'], 'preflight_no_call')
            self.assertTrue(intent.get('no_model_launched'))

    def test_parse_cursor_author_stream_auto_delegates(self):
        native = mock.Mock()
        native.parse_stream = mock.Mock(return_value={
            'effective_route': 'Auto', 'underlying_model': None})
        raw = b'{"type":"system"}\n'
        out = lean_live.parse_cursor_author_stream(native, raw, 'auto')
        native.parse_stream.assert_called_once_with(raw)
        self.assertEqual(out['effective_route'], 'Auto')

    def test_parse_cursor_author_stream_explicit_accepts_and_rejects(self):
        native = mock.Mock()
        native.MAX_STREAM = 8 << 20
        model = 'claude-opus-5-5-high'
        ok = lean_live.parse_cursor_author_stream(
            native, self._stream(), model)
        self.assertEqual(ok['effective_route'], model)
        self.assertEqual(ok['underlying_model'], 'Claude Opus 5.5 300K High')
        with self.assertRaises(providers.ProviderError) as ctx:
            lean_live.parse_cursor_author_stream(
                native, self._stream(init_model='Auto'), model)
        self.assertEqual(ctx.exception.code, 'cursor_stream_invalid')
        with self.assertRaises(providers.ProviderError):
            lean_live.parse_cursor_author_stream(
                native, self._stream(init_model='GPT-5 Something'), model)
        with self.assertRaises(providers.ProviderError):
            lean_live.parse_cursor_author_stream(
                native, self._stream(result_ok=False), model)
        # Missing result: drop last event.
        raw_no_result = self._stream()
        lines = [ln for ln in raw_no_result.splitlines() if ln.strip()]
        raw_no_result = b'\n'.join(lines[:-1]) + b'\n'
        with self.assertRaises(providers.ProviderError):
            lean_live.parse_cursor_author_stream(native, raw_no_result, model)
        with self.assertRaises(providers.ProviderError) as shell_ctx:
            lean_live.parse_cursor_author_stream(
                native, self._stream(shell_policy='TYPE_INSECURE'), model)
        self.assertIn('sandbox', shell_ctx.exception.detail)

    def test_effective_model_provenance_and_qa_binding(self):
        self.assertEqual(
            lean_live.cursor_author_model({}), 'claude-opus-5-5-high')
        self.assertEqual(
            lean_live.cursor_author_model({'cursor_model': 'auto'}), 'auto')
        # Provenance records real model; unknown holds.
        claim = {'bound_author': {'mode': 'on'}, 'revision': 'r' * 64}
        with mock.patch.object(lean_live, '_qa_source_bytes', return_value='sb'):
            prov = lean_run._author_provenance(
                claim,
                {'provider': 'cursor_auto',
                 'effective_model': 'claude-opus-5-5-high'},
                '/tmp/wt', 'c' * 40, 'op-1', '/tmp/ev')
        self.assertEqual(prov['model'], 'claude-opus-5-5-high')
        self.assertEqual(prov['executor'], 'native:cursor:1002')
        with mock.patch.object(lean_live, '_qa_source_bytes', return_value='sb'):
            with self.assertRaises(lean_run.LeanError) as hold:
                lean_run._author_provenance(
                    claim,
                    {'provider': 'cursor_auto',
                     'effective_model': 'gpt-5.3-codex'},
                    '/tmp/wt', 'c' * 40, 'op-1', '/tmp/ev')
        self.assertEqual(hold.exception.code, 'author_provenance_hold')
        # QA protected binding accepts allowlisted cursor model.
        admission = {
            'task': {'issue': 527, 'worktree': '/tmp/wt', 'revision': 'r' * 64},
            'candidate_sha': 'c' * 40,
            'admission_ref': 'r' * 64,
            'author_operation_id': 'op-1',
            'author_executor': 'native:cursor:1002',
            'author_receipt': '/tmp/missing-receipt.json',
        }
        receipt = {
            'schema': 'GB_LEAN_CLAIM_V1',
            'revision': 'r' * 64,
            'candidate_sha': 'c' * 40,
            'author_provider': 'cursor_auto',
            'issue': 527,
            'worktree': '/tmp/wt',
            'task': {'issue': 527, 'worktree': '/tmp/wt'},
            'author_provenance': {
                'role': 'author',
                'source_bytes': 'sb',
                'executor': 'native:cursor:1002',
                'model': 'claude-opus-5-5-high',
                'candidate_sha': 'c' * 40,
                'revision': 'r' * 64,
                'operation_id': 'op-1',
            },
        }
        with mock.patch.object(lean_live, '_qa_receipt', return_value=receipt):
            self.assertEqual(
                lean_live._qa_author_binding(admission), 'native:cursor:1002')
        # routing_qualifications uses default model.
        with mock.patch.object(providers, 'role_ready', return_value=(True, {})):
            import author_routing as policy
            routes = providers.routing_qualifications(
                {'authorroute': ['cursor_auto']})
            self.assertEqual(
                routes[policy.CURSOR].model, 'claude-opus-5-5-high')


if __name__ == '__main__':
    os.chdir(Path(__file__).resolve().parent)
    unittest.main()
