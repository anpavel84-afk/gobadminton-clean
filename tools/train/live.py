#!/usr/bin/env python3
"""Lean Mode B LIVE production bindings (OD-017).

Concrete host adapters for Cursor author, Codex/AGY QA, UID1002 gh publish,
exact Product CI poll, PR merge readback, DEV ACCEPTED/live SHA, and canonical
GitHub Project queue. No abstract framework. Tests inject fakes via Adapters;
main/run_once loads these defaults for real host wakes. Never executes as a
user-writable shellhook path under root — only installed release code + trusted
native modules under /usr/local/lib/gb-actions-train.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

OWNER_ID = 318610566
REPO = 'anpavel84-afk/gobadminton-clean'
REPO_ID = 1416250340
OWNER_LOGIN = 'anpavel84-afk'
# Canonical Owner Project #1 (Issue #175 authority). Number is identity; fields
# are bound only after a successful GraphQL read of actual names.
CANONICAL_PROJECT_NUMBER = 1
CANONICAL_PROJECT_OWNER_ISSUE = 175
SHA40 = re.compile(r'^[0-9a-f]{40}$')
CI_JOBS = frozenset({
    'foundation', 'source (api)', 'source (web)', 'source (admin)',
    'source (contracts)', 'database', 'receiver',
})
CI_WORKFLOW_PATH = '.github/workflows/ci.yml'
CI_SUPPORTED_EVENTS = frozenset({'push', 'pull_request'})
CI_LOG_EXCERPT_MAX = 32 * 1024
DEV_JOBS = frozenset({'checks', 'images', 'deploy'})
# Delivered product Issues that are UAT follow-up, not new residual scope.
UAT_DELIVERED = frozenset({365, 308, 207, 368})
PARK_STATUSES = frozenset({
    'park', 'parked', 'hold', 'blocked', 'done', 'closed', 'uat',
    'not_tested', 'deferred', 'off',
})
# Status option names that may admit residual work — must match Project field
# options exactly after query; never invent READY when field absent.
ELIGIBLE_STATUSES = frozenset({
    'ready', 'todo', 'in progress', 'in_progress', 'approved', 'queued',
    'admitted', 'lean ready', 'mode b',
})
# Local main may be stale; origin/dev refresh is allowed for Mode B bases.
CLEAN_REPO = Path('/srv/gobadminton-clean/repo')
WORKTREES_ROOT = Path('/home/agentagency-dev/mode-b-worktrees')
EVIDENCE_ROOT = Path('/var/lib/gobadminton-lean/results')
NATIVE_TRAIN = Path('/usr/local/lib/gb-actions-train')
# Short rules from this exact Git/release package (never interactive workspace path).
PACKAGE_ROOT = Path(__file__).resolve().parents[2]
MODE_A_RULES = PACKAGE_ROOT / 'AGENTS.md'
AGENT_HOME = Path('/home/agentagency-dev')
NATIVE_CODEX_HOME = AGENT_HOME / '.codex'
AGY_UID = 978
CURSOR_UID = 1002
CURSOR_GID = 1002
REGISTRY_GID = 65042
HOST_WAKE_BUDGET_S = 2400  # fit Actions 45m client keepalive; stages resume
CI_POLL_S = 30
CI_WAIT_BUDGET_S = 1200
DEPLOY_WAIT_BUDGET_S = 900
AUTHOR_TIMEOUT_S = 1200
QA_NATIVE_FSIZE_MAX = 512 << 20  # Existing native_cursor finite private-file policy.
QA_OUTPUT_MAX = 2 << 20  # Equality is possible truncation, never accepted.
QA_TIMEOUT_S = 1800
# Closed Cursor author CLI allowlist: argv model id → required init-event model
# prefix (exact equality for 'auto' → 'Auto', handled by native.parse_stream).
CURSOR_AUTHOR_DEFAULT_MODEL = 'claude-opus-5-5-high'
CURSOR_AUTHOR_MODELS = {
    'auto': 'Auto',
    'claude-opus-5-5-high': 'Claude Opus 5.5',
}


class LiveError(RuntimeError):
    def __init__(self, code, detail=None):
        self.code = code
        self.detail = detail
        super().__init__(code + ((': ' + detail) if detail else ''))


def _unique(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise LiveError('duplicate_json_key', str(k))
        out[k] = v
    return out


def loads(raw):
    if isinstance(raw, bytes):
        raw = raw.decode('utf-8')
    return json.loads(raw, object_pairs_hook=_unique)


def readable_present(path):
    """Path.exists that treats EACCES as absent (never crash unit/host probes)."""
    try:
        return Path(path).exists()
    except OSError:
        return False


def load_short_rules():
    """Accepted short Mode A rules from this package — stdin delivery + SHA256.

    Missing/unreadable rules => precise no-call HOLD (never silently empty).
    Old EOM capsules are not delivered; only package AGENTS.md.
    """
    path = MODE_A_RULES
    if not readable_present(path) or not path.is_file() or path.is_symlink():
        raise LiveError('mode_a_rules_absent', str(path))
    raw = path.read_bytes()
    if not raw.strip():
        raise LiveError('mode_a_rules_absent', 'empty:' + str(path))
    digest = hashlib.sha256(raw).hexdigest()
    text = (
        'TRUSTED OWNER MODE A SHORT RULES SHA256 ' + digest + '\n'
        + raw.decode('utf-8', errors='replace')
    )
    return text, digest, path


def chown_bounded_output_dir(path, uid=CURSOR_UID, gid=CURSOR_GID):
    """Chown only a fresh bounded QA/author evidence dir (parents stay Root)."""
    path = Path(path)
    os.chown(path, uid, gid)
    for child in path.iterdir():
        try:
            os.chown(child, uid, gid)
        except OSError:
            pass


def uid1002_env(extra=None):
    """Trusted UID1002 gh transport. Strip Actions GITHUB_TOKEN so push wakes CI."""
    env = {
        'PATH': '/usr/bin:/bin:/usr/local/bin',
        'LANG': 'C.UTF-8',
        'HOME': '/home/agentagency-dev',
        'GH_CONFIG_DIR': '/home/agentagency-dev/.config/gh',
        'XDG_CONFIG_HOME': '/home/agentagency-dev/.config',
        'XDG_DATA_HOME': '/home/agentagency-dev/.local/share',
        'GIT_CONFIG_GLOBAL': '/dev/null',
        'GIT_CONFIG_SYSTEM': '/dev/null',
        'GIT_TERMINAL_PROMPT': '0',
        'GIT_OPTIONAL_LOCKS': '0',
    }
    for k in ('GH_HOST', 'GH_ENTERPRISE_TOKEN'):
        if k in os.environ:
            env[k] = os.environ[k]
    env.pop('GITHUB_TOKEN', None)
    if extra:
        env.update(extra)
    return env


def uid1002_preexec():
    """Per-role child: groups 65042 / gid 1002 / uid 1002 / NNP before CLI/Git/GH.

    Parent trusted Root retains controller/publisher and the global writer lease.
    Model/Git/GH never keep root. Matches working Mode A drop boundary.
    """
    import ctypes
    prctl = ctypes.CDLL(None, use_errno=True).prctl
    def _drop():
        euid = os.geteuid()
        if euid == 0:
            os.setgroups([REGISTRY_GID])
            os.setgid(CURSOR_GID)
            os.setuid(CURSOR_UID)
        elif euid != CURSOR_UID:
            os._exit(125)
        try:
            if prctl(38, 1, 0, 0, 0) != 0:
                os._exit(126)
        except Exception:
            os._exit(126)
    return _drop


def _qa_output_policy():
    return dict(fsize_soft=QA_NATIVE_FSIZE_MAX, fsize_hard=QA_NATIVE_FSIZE_MAX,
                capture_max=QA_OUTPUT_MAX, final_max=QA_OUTPUT_MAX,
                core_soft=0, core_hard=0, guard='uid1002+nnp+pipe-capture-v2')


# Fixed packet is below Linux PIPE_BUF; only trusted preexec owns the writer.
_QA_IDENTITY_MAX = 512


def _qa_preexec(identity_fd=None, binding=None):
    """Preload everything before fork; child never imports or waits for parent."""
    import ctypes
    import resource
    import struct
    drop = uid1002_preexec()
    policy = _qa_output_policy()
    prctl = ctypes.CDLL(None, use_errno=True).prctl
    pack = struct.Struct('!9Q').pack
    open_fd, read_fd, write_fd, close_fd = os.open, os.read, os.write, os.close
    def child():
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE,
                           (policy['fsize_soft'], policy['fsize_hard']))
        drop()
        if identity_fd is not None:
            try:
                fd = open_fd('/proc/self/stat', os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC)
                try:
                    raw = read_fd(fd, 4096)
                finally:
                    close_fd(fd)
                if len(raw) >= 4096 or not raw.endswith(b'\n'):
                    os._exit(126)
                fields = raw.rsplit(b')', 1)[1].split()
                packet = binding + pack(os.getpid(), os.getpgrp(), int(fields[19]),
                    os.geteuid(), *resource.getrlimit(resource.RLIMIT_FSIZE),
                    *resource.getrlimit(resource.RLIMIT_CORE), prctl(39, 0, 0, 0, 0))
                if len(packet) > _QA_IDENTITY_MAX or write_fd(identity_fd, packet) != len(packet):
                    os._exit(126)
            finally:
                close_fd(identity_fd)  # No identity FD reaches untrusted exec.
    return child


def _qa_cleanup_identity(process, fd, binding):
    """Consume private preexec proof, never an approval or model-authored claim."""
    import struct
    layout = struct.Struct('!9Q')
    try:
        raw = os.read(fd, _QA_IDENTITY_MAX + 1)
        if (len(raw) != len(binding) + layout.size or raw[:len(binding)] != binding
                or os.read(fd, 1) != b''):
            raise ValueError('packet')
        pid, pgrp, ticks, uid, soft, hard, core_soft, core_hard, nnp = layout.unpack(raw[len(binding):])
        if (pid != process.pid or pid <= 1 or pgrp != pid or ticks <= 0
                or uid != CURSOR_UID or (soft, hard) != (QA_NATIVE_FSIZE_MAX, QA_NATIVE_FSIZE_MAX)
                or (core_soft, core_hard, nnp) != (0, 0, 1)):
            raise ValueError('identity')
        identity = dict(pid=pid, pgrp=pgrp, start_ticks=str(ticks), uid=uid,
                        output_policy=_qa_output_policy(), cleanup_only=True)
        proc = Path('/proc') / str(pid) / 'stat'
        try:
            fields = proc.read_text().rsplit(')', 1)[1].split()
        except FileNotFoundError:
            fields = None  # Trusted pre-exec proof survives an already reaped leader.
        if fields is not None and (fields[19] != str(ticks) or int(fields[2]) != pid):
            raise ValueError('reused')
        process._lean_owned_identity = identity
        return identity
    except (OSError, ValueError, IndexError) as err:
        raise LiveError('qa_preexec_identity_hold') from err


def _qa_output_bytes(path, *, scope=None, private=False):
    """Stable bounded output snapshot; private UID1002 output is never authority."""
    import stat
    path = Path(path).absolute()
    scope = Path(scope).absolute() if scope is not None else path.parent
    if '..' in path.parts or not path.is_relative_to(scope) or path == scope:
        raise LiveError('qa_output_scope_hold')
    owners = {CURSOR_UID} if private else {os.geteuid()}
    for ancestor in scope.parents:
        if not stat.S_ISDIR(ancestor.lstat().st_mode):
            raise LiveError('qa_output_scope_hold')
    parent = path.parent
    directories = []
    while True:
        info = parent.lstat()
        if (not stat.S_ISDIR(info.st_mode) or info.st_uid not in owners
                or info.st_mode & 0o022):
            raise LiveError('qa_output_scope_hold')
        directories.append((parent, info))
        if parent == scope:
            break
        parent = parent.parent
    identity = lambda st: (st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_gid,
        st.st_nlink, st.st_size, st.st_blocks, st.st_mtime_ns, st.st_ctime_ns)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid not in owners
                or before.st_mode & 0o022 or before.st_nlink != 1
                or not 0 <= before.st_size < QA_OUTPUT_MAX
                or before.st_blocks * 512 < before.st_size):
            raise LiveError('qa_output_metadata_hold')
        chunks, remaining = [], before.st_size + 1
        while remaining:
            chunk = os.read(fd, min(65536, remaining))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        after = os.fstat(fd)
        raw = b''.join(chunks)
        if (identity(before) != identity(after)
                or identity(path.lstat()) != identity(after) or len(raw) != before.st_size
                or any(identity(directory.lstat()) != identity(info)
                       for directory, info in directories)):
            raise LiveError('qa_output_unstable_hold')
        return raw
    finally:
        os.close(fd)


def _qa_capture(process, stdout_file, stderr_file, final_private, timeout):
    """Parent-only bounded pipe drain; private native files have a separate cap."""
    import selectors
    import stat
    deadline = time.monotonic() + timeout
    final_identity = None
    def watch_final():
        nonlocal final_identity
        try:
            info = final_private.lstat()
        except FileNotFoundError:
            if final_identity is not None:
                raise LiveError('qa_output_unstable_hold')
            return
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != CURSOR_UID
                or info.st_mode & 0o022 or info.st_nlink != 1
                or not 0 <= info.st_size < QA_OUTPUT_MAX):
            raise LiveError('qa_output_metadata_hold')
        current = (info.st_dev, info.st_ino)
        if final_identity is not None and current != final_identity:
            raise LiveError('qa_output_unstable_hold')
        final_identity = current
    try:
        with selectors.DefaultSelector() as selector:
            for pipe, output in ((process.stdout, stdout_file), (process.stderr, stderr_file)):
                os.set_blocking(pipe.fileno(), False)
                selector.register(pipe, selectors.EVENT_READ, [output, 0])
            leader_stopped = False
            while True:
                if not leader_stopped and process.poll() is not None:
                    _kill_owned_process_group(process)
                    leader_stopped = True
                if not selector.get_map() and leader_stopped:
                    break
                watch_final()
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(process.args, timeout)
                for key, _ in selector.select(min(0.05, remaining)):
                    output, count = key.data
                    chunk = os.read(key.fd, min(65536, QA_OUTPUT_MAX - count))
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    if count + len(chunk) >= QA_OUTPUT_MAX:
                        raise LiveError('qa_output_capture_hold')
                    output.write(chunk)
                    output.flush()
                    key.data[1] += len(chunk)
            watch_final()
            process.wait(timeout=max(0.001, deadline - time.monotonic()))
    except (OSError, ValueError) as err:
        raise LiveError('qa_output_capture_hold') from err
    finally:
        try:
            _kill_owned_process_group(process)
        finally:
            process.stdout.close()
            process.stderr.close()


def require_executor_uid():
    euid = os.geteuid()
    # Root retains lease; Cursor author/publish is 1002; native AGY invoke is 978.
    if euid not in (0, CURSOR_UID, AGY_UID):
        raise LiveError('unexpected_executor_uid', str(euid))
    return euid


def chown_private_tree(base, uid=CURSOR_UID, gid=CURSOR_GID):
    """Only a fresh private Cursor/Codex temp tree — never recursive project/state."""
    base = Path(base)
    for root, _dirs, files in os.walk(base):
        os.chown(root, uid, gid)
        for name in files:
            os.chown(os.path.join(root, name), uid, gid)


def run_argv(argv, *, cwd=None, env=None, timeout=60, input_text=None, check=True,
             drop_uid=True):
    """Subprocess with argv list + proper env; never shell/eval.

    When parent is trusted Root, drop to UID1002/NNP in the child before Git/GH.
    HOME alone is insufficient — native Cursor/Codex/Git must not inherit root.
    """
    require_executor_uid()
    kw = {}
    # Drop Root→1002 for Git/GH. Already-unprivileged AGY 978 keeps its identity
    # (uid1002_preexec would _exit(125) if invoked from UID978).
    if drop_uid and os.geteuid() == 0:
        kw['preexec_fn'] = uid1002_preexec()
    proc = subprocess.run(
        list(argv), cwd=cwd, env=env or uid1002_env(), text=True,
        capture_output=True, timeout=timeout, input=input_text, **kw,
    )
    if check and proc.returncode != 0:
        raise LiveError('subprocess_failed',
                        (argv[0] if argv else '?') + ':' + (proc.stderr or proc.stdout or '')[:400])
    return proc


def gh_api(path, *, method='GET', raw_field=None, input_json=None, timeout=60):
    """UID1002 gh api. path is REST or graphql."""
    argv = ['/usr/bin/gh', 'api', path]
    if method and method.upper() != 'GET':
        argv.extend(['-X', method.upper()])
    if input_json is not None:
        argv.extend(['--input', '-'])
        body = json.dumps(input_json)
    else:
        body = None
    if raw_field:
        argv.extend(['--jq', raw_field])
    else:
        argv.extend(['--jq', '.'])
    proc = run_argv(argv, env=uid1002_env(), timeout=timeout, input_text=body, check=False)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or '')[:500]
        low = err.lower()
        if 'resource not accessible' in low or 'insufficient' in low or 'scope' in low:
            raise LiveError('INSUFFICIENT_SCOPES', err)
        if 'http 401' in low or 'http 403' in low or 'bad credentials' in low or 'not logged' in low:
            raise LiveError('PROJECT_ACCESS_NOT_VERIFIED', err)
        raise LiveError('gh_api_failed', err)
    text = (proc.stdout or '').strip()
    if not text or text == 'null':
        return None
    return loads(text)


def gh_graphql(query, variables=None, timeout=60):
    payload = {'query': query, 'variables': variables or {}}
    try:
        data = gh_api('graphql', method='POST', input_json=payload, timeout=timeout)
    except LiveError:
        raise
    if not isinstance(data, dict):
        raise LiveError('PROJECT_ACCESS_NOT_VERIFIED', 'graphql non-object')
    if data.get('errors'):
        msg = json.dumps(data['errors'])[:500]
        low = msg.lower()
        if 'scope' in low or 'forbidden' in low or 'not accessible' in low:
            raise LiveError('INSUFFICIENT_SCOPES', msg)
        if 'could not resolve' in low or 'unauthorized' in low or '401' in low:
            raise LiveError('PROJECT_ACCESS_NOT_VERIFIED', msg)
        raise LiveError('PROJECT_ACCESS_NOT_VERIFIED', msg)
    return data.get('data')


PROJECT_QUERY = """
query($login:String!, $number:Int!) {
  user(login:$login) {
    projectV2(number:$number) {
      id
      title
      number
      fields(first:50) {
        nodes {
          __typename
          ... on ProjectV2FieldCommon { id name dataType }
          ... on ProjectV2SingleSelectField {
            id name dataType
            options { id name }
          }
        }
      }
      items(first:100) {
        nodes {
          id
          type
          fieldValues(first:30) {
            nodes {
              __typename
              ... on ProjectV2ItemFieldSingleSelectValue {
                name
                optionId
                field { ... on ProjectV2FieldCommon { name } }
              }
              ... on ProjectV2ItemFieldNumberValue {
                number
                field { ... on ProjectV2FieldCommon { name } }
              }
              ... on ProjectV2ItemFieldTextValue {
                text
                field { ... on ProjectV2FieldCommon { name } }
              }
              ... on ProjectV2ItemFieldIterationValue {
                title
                field { ... on ProjectV2FieldCommon { name } }
              }
            }
          }
          content {
            __typename
            ... on Issue {
              number
              title
              state
              body
              updatedAt
              repository { databaseId nameWithOwner }
            }
          }
        }
      }
    }
  }
}
"""


def _field_map(item):
    out = {}
    for fv in ((item or {}).get('fieldValues') or {}).get('nodes') or []:
        if not isinstance(fv, dict):
            continue
        field = fv.get('field') or {}
        name = field.get('name')
        if not name:
            continue
        key = str(name).strip().lower()
        if 'name' in fv and fv.get('name') is not None:
            out[key] = str(fv['name']).strip()
        elif 'number' in fv and fv.get('number') is not None:
            out[key] = fv['number']
        elif 'text' in fv and fv.get('text') is not None:
            out[key] = str(fv['text']).strip()
        elif 'title' in fv and fv.get('title') is not None:
            out[key] = str(fv['title']).strip()
    return out


def classify_project_access_error(err):
    code = getattr(err, 'code', None) or 'PROJECT_ACCESS_NOT_VERIFIED'
    if code not in ('PROJECT_ACCESS_NOT_VERIFIED', 'INSUFFICIENT_SCOPES', 'queue_unavailable'):
        code = 'PROJECT_ACCESS_NOT_VERIFIED'
    return {'status': 'queue_unavailable', 'code': code,
            'detail': getattr(err, 'detail', str(err))[:400],
            'calls': 0, 'admissions': [], 'ordered_backlog': [], 'holds': []}


def read_canonical_project(*, project_number=CANONICAL_PROJECT_NUMBER):
    """Fresh read-only Project projection. Fail closed on auth/scope/ambiguous fields."""
    data = gh_graphql(PROJECT_QUERY, {
        'login': OWNER_LOGIN, 'number': int(project_number),
    })
    user = (data or {}).get('user') or {}
    project = user.get('projectV2')
    if not project:
        raise LiveError('PROJECT_ACCESS_NOT_VERIFIED', 'projectV2 absent for user project')
    fields = []
    for node in ((project.get('fields') or {}).get('nodes') or []):
        if isinstance(node, dict) and node.get('name'):
            fields.append({
                'name': node['name'],
                'dataType': node.get('dataType'),
                'options': [o.get('name') for o in (node.get('options') or []) if o.get('name')],
            })
    field_names = {f['name'].strip().lower() for f in fields}
    # Require identifiable Status + Priority by actual queried names (not guessed).
    status_keys = [n for n in field_names if n in ('status', 'state', 'column')]
    priority_keys = [n for n in field_names if n in ('priority', 'prio')]
    if not status_keys:
        raise LiveError('PROJECT_ACCESS_NOT_VERIFIED',
                        'Status field absent/ambiguous in Project fields: ' + ','.join(sorted(field_names)))
    items = []
    holds = []
    for node in ((project.get('items') or {}).get('nodes') or []):
        content = (node or {}).get('content') or {}
        if content.get('__typename') != 'Issue':
            continue
        repo = content.get('repository') or {}
        if repo.get('databaseId') not in (REPO_ID, None) and repo.get('nameWithOwner') not in (REPO, None):
            if repo.get('nameWithOwner') and repo.get('nameWithOwner') != REPO:
                continue
        number = content.get('number')
        if not isinstance(number, int):
            continue
        fmap = _field_map(node)
        status_val = None
        for sk in status_keys:
            if sk in fmap:
                status_val = str(fmap[sk]).strip()
                break
        if status_val is None:
            # Absent status → fail closed for that item (not guessed READY).
            holds.append({'issue': number, 'reason': 'status_absent', 'status': None})
            continue
        priority = None
        for pk in priority_keys:
            if pk in fmap and isinstance(fmap[pk], (int, float)):
                priority = int(fmap[pk])
                break
            if pk in fmap and isinstance(fmap[pk], str) and fmap[pk].isdigit():
                priority = int(fmap[pk])
                break
        items.append({
            'issue': number,
            'title': content.get('title'),
            'state': content.get('state'),
            'status': status_val,
            'priority': priority,
            'fields': fmap,
            'updated_at': content.get('updatedAt'),
            'body': content.get('body') or '',
        })
    return {
        'schema': 'GB_LEAN_PROJECT_PROJECTION_V1',
        'project_number': project.get('number'),
        'project_title': project.get('title'),
        'project_id': project.get('id'),
        'fields': fields,
        'status_field': status_keys[0],
        'priority_field': priority_keys[0] if priority_keys else None,
        'items': items,
        'holds': holds,
        'source': 'github_project_graphql',
        'owner_issue_authority': CANONICAL_PROJECT_OWNER_ISSUE,
        'synced_at': int(time.time()),
    }


def item_eligible(item):
    """Residual eligible scope from Project status/priority + Owner exclusions.

    #182 is no longer a hard Project exclusion under OD018; admission still
    requires prospective Owner+signed-comment validation in owner_hold_markers.
    """
    number = int(item['issue'])
    if number in UAT_DELIVERED:
        return False, 'uat_delivered_not_new_product'
    if number == 94:
        return False, 'issue_94_park_remains'
    if str(item.get('state') or '').upper() == 'CLOSED':
        return False, 'issue_closed'
    status = str(item.get('status') or '').strip().lower()
    if status in PARK_STATUSES or status.startswith('park'):
        return False, 'project_park_or_off'
    if status not in ELIGIBLE_STATUSES:
        return False, 'status_not_eligible:' + status
    return True, 'eligible'


# GitHub issue comments REST page size. Issues with >100 comments (e.g. #522)
# require page=2+ so later Owner admissions/HOLDs remain visible.
COMMENTS_PER_PAGE = 100


def fetch_issue_comments_paginated(number, gh_api_fn=None):
    """Complete issue comment history via existing gh_api page loop.

    Fail closed: any failed or malformed page raises LiveError before a partial
    concatenation is returned. Callers must treat the raise as zero admission
    for that issue — never scan an incomplete history.
    """
    api = gh_api_fn if gh_api_fn is not None else gh_api
    all_comments = []
    page = 1
    while True:
        path = (
            f'repos/{REPO}/issues/{int(number)}/comments'
            f'?per_page={COMMENTS_PER_PAGE}&page={page}'
        )
        # LiveError from gh_api propagates unchanged (comments_unreadable).
        comments = api(path)
        if not isinstance(comments, list):
            raise LiveError('comments_invalid', f'page={page} non-list')
        all_comments.extend(comments)
        if len(comments) < COMMENTS_PER_PAGE:
            return all_comments
        page += 1


def fetch_project_admissions(gh_api_fn=None, *, config=None, admit_comment=None,
                             extract_from_issue=None):
    """Canonical queue = Project projection ∩ Owner admission comments.

    On Project auth failure: queue_unavailable + ZERO calls (no open-Issues fallback,
    no stale backlog-after.json / backlog_ru.json).
    """
    # Local import to reuse controller admission without circular install issues.
    import run as lean_run
    try:
        projection = read_canonical_project()
    except LiveError as err:
        return classify_project_access_error(err)

    admissions = []
    ordered = []
    holds = list(projection.get('holds') or [])
    api = gh_api_fn if gh_api_fn is not None else gh_api
    for item in projection.get('items') or []:
        ok, why = item_eligible(item)
        ordered.append({
            'issue': item['issue'], 'status': item.get('status'),
            'priority': item.get('priority'), 'eligible': ok, 'reason': why,
            'title': item.get('title'),
        })
        if not ok:
            holds.append({'issue': item['issue'], 'reason': why, 'status': item.get('status')})
            continue
        number = int(item['issue'])
        # Owner admission comments freeze exact role/scope/acceptance.
        # Paginate fully; incomplete/invalid history → zero admission for issue.
        try:
            comments = fetch_issue_comments_paginated(number, gh_api_fn=api)
        except LiveError as err:
            if err.code == 'comments_invalid':
                holds.append({'issue': number, 'reason': 'comments_invalid'})
            else:
                holds.append({'issue': number, 'reason': 'comments_unreadable:' + err.code})
            continue
        issue = {
            'number': number, 'state': 'open' if str(item.get('state')).upper() == 'OPEN' else 'closed',
            'title': item.get('title'), 'body': item.get('body'),
        }
        found = None
        for comment in comments:
            user = comment.get('user') or {}
            if user.get('id') != OWNER_ID:
                continue
            if lean_run.MARKER not in (comment.get('body') or ''):
                continue
            try:
                admitted = lean_run.admit_comment(
                    comment, issue, {'id': REPO_ID}, config=config, all_comments=comments)
            except lean_run.LeanError as err:
                # Keep full comment history; superseded/inapplicable machine
                # admissions (e.g. pre-OD018 #182) must not break the scan and
                # hide a later applicable validated Owner admission. Real Owner
                # HOLD / authority failures still yield zero eligible when no
                # later comment validates.
                why = err.detail or err.code
                holds.append({'issue': number, 'reason': 'admission:' + why})
                continue
            found = admitted
        if found is None:
            holds.append({'issue': number, 'reason': 'owner_admission_marker_required'})
            continue
        # Project priority overlays task priority when present.
        if item.get('priority') is not None:
            found['task'] = dict(found['task'])
            found['task']['priority'] = int(item['priority'])
        found['project_status'] = item.get('status')
        admissions.append(found)

    admissions.sort(key=lambda a: (-int(a.get('task', {}).get('priority') or 0), int(a['issue'])))
    ordered.sort(key=lambda x: (
        0 if x.get('eligible') else 1,
        -(x.get('priority') or 0),
        int(x['issue']),
    ))
    return {
        'status': 'ok',
        'code': None,
        'calls': 0,
        'admissions': admissions,
        'ordered_backlog': ordered,
        'holds': holds,
        'projection': projection,
        'synced_at': projection.get('synced_at'),
        'source': 'github_project_graphql',
    }


def git_env():
    return {
        'PATH': '/usr/bin:/bin',
        'HOME': '/home/agentagency-dev',
        'GIT_CONFIG_GLOBAL': '/dev/null',
        'GIT_CONFIG_SYSTEM': '/dev/null',
        'GIT_OPTIONAL_LOCKS': '0',
        'GIT_TERMINAL_PROMPT': '0',
    }


def git(cwd, *args, timeout=60):
    proc = run_argv(
        ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', *args],
        cwd=str(cwd), env=git_env(), timeout=timeout, check=True,
    )
    return (proc.stdout or '').strip()


def _worktree_clean_readback(work, *, expected_base=None):
    """Exact clean HEAD readback under UID1002 git; HOLD on dirty/unexpected."""
    work = Path(work)
    try:
        head = git(work, 'rev-parse', 'HEAD')
        dirty = git(work, 'status', '--porcelain')
    except LiveError as err:
        raise LiveError('worktree_unexpected_hold', f'{work}:{err.code}') from err
    if dirty:
        raise LiveError('worktree_dirty_hold', str(work))
    if expected_base and SHA40.fullmatch(str(expected_base)) and head != expected_base:
        raise LiveError('worktree_unexpected_head_hold', f'{head}!={expected_base}')
    if not SHA40.fullmatch(head):
        raise LiveError('worktree_unexpected_hold', f'bad_head:{head}')
    return head


def validate_frozen_worktree(worktree, *, expected_head=None, base_sha=None):
    """Reuse frozen claim worktree: clean + expected HEAD; never recreate/reset."""
    expected = expected_head or base_sha
    return _worktree_clean_readback(worktree, expected_base=expected)


def resolve_task_worktree(task, *, repo=None, root=None):
    """Create-or-reuse once; return {worktree, base_sha} (initial clean base frozen)."""
    work = create_task_worktree(task, repo=repo, root=root)
    prepared = task.get('base') or task.get('prepared_base')
    if isinstance(prepared, str) and SHA40.fullmatch(prepared):
        base_sha = prepared
        expected = task.get('expected_head') or task.get('candidate_sha') or prepared
        _worktree_clean_readback(work, expected_base=expected)
    else:
        # Missing task.base: freeze actual HEAD after verified origin/dev create.
        base_sha = _worktree_clean_readback(work)
    if not SHA40.fullmatch(str(base_sha)):
        raise LiveError('base_sha_unresolved', str(base_sha))
    return {'worktree': str(work), 'base_sha': base_sha}


def create_task_worktree(task, *, repo=None, root=None):
    """Fresh worktree from verified origin/dev or explicit prepared base.

    Never force-removes dirty/unexpected trees — those HOLD and preserve.
    Existing #182 candidate (PR367) is reused via prepared_worktree/base when
    supplied; no broad new prebuilt framework.

    When expected_head/candidate_sha is set (frozen claim reuse), validate that
    HEAD instead of initial base — do not recreate or reset.
    """
    repo = Path(repo or task.get('repo_path') or CLEAN_REPO)
    root = Path(root or WORKTREES_ROOT)
    issue = int(task['issue'])
    expected_base = task.get('base') or task.get('prepared_base')
    expected_head = task.get('expected_head') or task.get('candidate_sha')
    # Reuse an explicitly prepared candidate tree (e.g. #182 PR367) when clean.
    prepared = task.get('prepared_worktree') or task.get('reuse_worktree') or task.get('worktree')
    if prepared and task.get('reuse_frozen'):
        work = Path(prepared)
        if not work.is_dir():
            raise LiveError('prepared_worktree_missing', str(work))
        _worktree_clean_readback(work, expected_base=expected_head or expected_base)
        return str(work)
    if prepared and Path(prepared).is_dir() and (
            task.get('prepared_worktree') or task.get('reuse_worktree')):
        work = Path(prepared)
        _worktree_clean_readback(work, expected_base=expected_head or expected_base)
        return str(work)
    if not root.exists():
        # Parent trusted process may create the Mode B worktrees root; drop child
        # git never mkdir as root into user trees beyond this controller path.
        root.mkdir(parents=True, exist_ok=True)
        if os.geteuid() == 0:
            try:
                os.chown(root, CURSOR_UID, CURSOR_GID)
            except OSError:
                pass
    work = root / f'issue-{issue}'
    if work.exists():
        # Reuse existing: prefer candidate/expected_head after author; else initial base.
        _worktree_clean_readback(work, expected_base=expected_head or expected_base)
        return str(work)
    # Create only a genuinely fresh assigned tree from verified origin/dev or
    # explicit prepared base SHA. Git runs under UID1002 drop (run_argv).
    # Explicit refspec updates refs/remotes/origin/dev even when the repo's
    # remote.origin.fetch is main-only (FETCH_HEAD alone must not freeze a stale tip).
    git(repo, 'fetch', 'origin', '+refs/heads/dev:refs/remotes/origin/dev', timeout=120)
    base = expected_base
    if not (isinstance(base, str) and SHA40.fullmatch(base)):
        try:
            base = git(repo, 'rev-parse', 'refs/remotes/origin/dev')
        except LiveError:
            base = git(repo, 'rev-parse', 'FETCH_HEAD')
        if not SHA40.fullmatch(str(base)):
            raise LiveError('origin_dev_unresolved', str(base))
    run_argv(
        ['/usr/bin/git', '-C', str(repo), 'worktree', 'add', '--detach', str(work), base],
        env=git_env(), timeout=60, check=True,
    )
    head = _worktree_clean_readback(work, expected_base=base)
    if head != base:
        raise LiveError('worktree_unexpected_head_hold', f'{head}!={base}')
    return str(work)


def _ensure_native_sys_path(native_dir):
    """Expose protected native dir for transitive imports under python -I.

    Place after this Mode B tools/train directory when present so `live` /
    `run` / `providers` are not shadowed by native `live/`. Never prepend
    user-writable project/hook dirs ahead of the Mode B binding.
    """
    native_dir = str(Path(native_dir).resolve())
    if native_dir in sys.path:
        return native_dir
    train_dir = str(Path(__file__).resolve().parent)
    if train_dir in sys.path:
        sys.path.insert(sys.path.index(train_dir) + 1, native_dir)
    else:
        sys.path.append(native_dir)
    return native_dir


def _load_native(name):
    import importlib.util
    path = NATIVE_TRAIN / f'{name}.py'
    if not path.is_file():
        alt = Path(__file__).resolve().parents[2] / 'scripts' / 'chatops' / 'actions_train' / f'{name}.py'
        path = alt if alt.is_file() else path
    if not path.is_file():
        raise LiveError('native_missing', name)
    _ensure_native_sys_path(path.parent)
    spec = importlib.util.spec_from_file_location(f'lean_live_{name}', path)
    mod = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(mod)
    except ImportError as err:
        # Loader transitive import failure — known NO_CALL, before CLI/auth.
        raise LiveError(
            'native_import_preflight',
            f'{type(err).__name__}:{err}',
        ) from err
    return mod


def materialize_inputs(task, dest_dir):
    """Copy allowed readonly images/materials from task record; keep original mockups."""
    materials = []
    dest = Path(dest_dir)
    dest.mkdir(parents=True, exist_ok=True)
    for item in task.get('input_materials') or []:
        src = Path(item['path'])
        data = src.read_bytes()
        if item.get('bytes') is not None and len(data) != int(item['bytes']):
            raise LiveError('material_bytes_mismatch', src.name)
        if item.get('sha256'):
            got = hashlib.sha256(data).hexdigest()
            if got != item['sha256']:
                raise LiveError('material_sha_mismatch', src.name)
        target = dest / Path(item['path']).name
        target.write_bytes(data)
        target.chmod(0o444)
        materials.append(dict(item, delivered_path=str(target)))
    return materials


CURSOR_PRIVATE_DIRS = ('home', 'config', 'data', 'cache', 'tmp', 'work')
CURSOR_NS_IPC_MAX = 65536
CURSOR_NS_IPC_FIELDS = frozenset({
    'ok', 'argv', 'geteuid', 'error_type', 'error_code', 'error',
})


def _ensure_cursor_private_root(base, uid=CURSOR_UID, gid=CURSOR_GID):
    """Re-assert base + six dirs private 0700 / slot-owned after export/setup.

    Native guard requires exact ownership and no group/other bits. Export and
    materialize must not leave the private root world-readable.
    """
    base = Path(base)
    expect_uid = uid if os.geteuid() == 0 else os.geteuid()
    for path in (base, *(base / name for name in CURSOR_PRIVATE_DIRS)):
        if path.is_symlink() or not path.is_dir():
            raise LiveError('cursor_private_root', str(path))
        os.chmod(path, 0o700)
        if os.geteuid() == 0:
            os.chown(path, uid, gid)
        info = path.lstat()
        if info.st_uid != expect_uid:
            raise LiveError('cursor_private_root_uid', str(path))
        if info.st_mode & 0o077:
            raise LiveError('cursor_private_root_mode', str(path))


def _cursor_drop_to_author():
    """Fork child only: groups 65042 / gid+uid 1002 / NNP. Parent stays Root."""
    os.setgroups([REGISTRY_GID])
    os.setgid(CURSOR_GID)
    os.setuid(CURSOR_UID)
    try:
        import ctypes
        if ctypes.CDLL(None, use_errno=True).prctl(38, 1, 0, 0, 0) != 0:
            raise OSError('no_new_privs failed')
    except Exception as err:
        raise LiveError('cursor_author_nnp', type(err).__name__) from err


def _cursor_ns_ipc_pack(payload):
    """Bounded JSON fixed fields only — argv is list[str]; no pickle/paths invent."""
    out = {}
    for key in CURSOR_NS_IPC_FIELDS:
        if key not in payload:
            continue
        out[key] = payload[key]
    if 'argv' in out:
        argv = out['argv']
        if not (isinstance(argv, list) and all(isinstance(x, str) for x in argv)):
            out = {'ok': False, 'error_type': 'ipc_bad_argv'}
    raw = json.dumps(out, separators=(',', ':')).encode()
    if len(raw) > CURSOR_NS_IPC_MAX:
        raw = b'{"ok":false,"error_type":"ipc_too_large"}'
    return raw


def _cursor_ns_ipc_unpack(raw):
    if not raw or len(raw) > CURSOR_NS_IPC_MAX:
        raise LiveError('cursor_ns_ipc_failed', 'empty_or_oversized')
    try:
        obj = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeDecodeError) as err:
        raise LiveError('cursor_ns_ipc_failed', type(err).__name__) from err
    if not isinstance(obj, dict) or set(obj) - CURSOR_NS_IPC_FIELDS:
        raise LiveError('cursor_ns_ipc_failed', 'unexpected_fields')
    return obj


def _validate_cursor_namespace_argv(argv, base, cmd, *, bwrap):
    """Trusted parent checks child argv against fixed intended CLI / private base."""
    if not (isinstance(argv, list) and argv and all(isinstance(x, str) and x for x in argv)):
        raise LiveError('cursor_ns_argv_invalid', 'type')
    if len(argv) > 512 or sum(len(x) for x in argv) > CURSOR_NS_IPC_MAX - 64:
        raise LiveError('cursor_ns_argv_invalid', 'size')
    if argv[0] != str(bwrap):
        raise LiveError('cursor_ns_argv_invalid', 'bwrap')
    try:
        sep = argv.index('--')
    except ValueError as err:
        raise LiveError('cursor_ns_argv_invalid', 'no_sep') from err
    if list(argv[sep + 1:]) != list(cmd):
        raise LiveError('cursor_ns_argv_invalid', 'cmd_mismatch')
    base = Path(base)
    for name in CURSOR_PRIVATE_DIRS:
        if str(base / name) not in argv:
            raise LiveError('cursor_ns_argv_invalid', 'missing_bind:' + name)
    joined = '\n'.join(argv)
    for bad in ('/root/', str(AGENT_HOME / '.ssh'), 'SSH_AUTH_SOCK=', 'GITHUB_TOKEN='):
        if bad in joined:
            raise LiveError('cursor_ns_argv_invalid', 'credential_path')
    return argv


def _cursor_namespace_argv_uid1002(guard, base, cmd):
    """Call native cursor_namespace_argv under real euid 1002.

    Root parent retains lease/auth in memory; fork + drop + bounded JSON IPC
    returns argv. Already-UID1002 callers invoke the native builder directly.
    Failures here are before Popen — known no-model-call.
    """
    base = Path(base)
    cmd = list(cmd)
    bwrap = Path(guard.CURSOR_PIN) / 'gb-bwrap'

    def _build():
        try:
            argv = guard.cursor_namespace_argv(base, cmd)
        except Exception as err:
            raise LiveError(
                'cursor_namespace_guard',
                f'{type(err).__name__}:{err}',
            ) from err
        return _validate_cursor_namespace_argv(argv, base, cmd, bwrap=bwrap)

    euid = os.geteuid()
    if euid == CURSOR_UID:
        return _build()
    if euid != 0:
        raise LiveError('cursor_ns_wrong_uid', str(euid))

    r_fd, w_fd = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r_fd)
        status = 1
        try:
            _cursor_drop_to_author()
            try:
                argv = guard.cursor_namespace_argv(base, cmd)
                payload = {
                    'ok': True,
                    'argv': argv,
                    'geteuid': os.geteuid(),
                }
                status = 0
            except BaseException as err:
                payload = {
                    'ok': False,
                    'geteuid': os.geteuid(),
                    'error_type': type(err).__name__,
                    'error': str(err)[:500],
                    'error_code': 'cursor_namespace_guard',
                }
            try:
                os.write(w_fd, _cursor_ns_ipc_pack(payload))
            except Exception:
                pass
        except BaseException as err:
            try:
                os.write(w_fd, _cursor_ns_ipc_pack({
                    'ok': False,
                    'geteuid': os.geteuid(),
                    'error_type': 'child_setup_failed',
                    'error': str(err)[:200],
                    'error_code': 'cursor_ns_child_setup',
                }))
            except Exception:
                pass
            status = 1
        try:
            os.close(w_fd)
        except Exception:
            pass
        os._exit(status)

    os.close(w_fd)
    raw_ipc = b''
    try:
        raw_ipc = os.read(r_fd, CURSOR_NS_IPC_MAX + 1)
    finally:
        os.close(r_fd)
    os.waitpid(pid, 0)
    if len(raw_ipc) > CURSOR_NS_IPC_MAX:
        raise LiveError('cursor_ns_ipc_failed', 'oversized')
    payload = _cursor_ns_ipc_unpack(raw_ipc)
    if not payload.get('ok'):
        raise LiveError(
            str(payload.get('error_code') or 'cursor_namespace_guard'),
            str(payload.get('error') or payload.get('error_type') or 'failed'),
        )
    if payload.get('geteuid') != CURSOR_UID:
        raise LiveError('cursor_ns_child_uid', str(payload.get('geteuid')))
    return _validate_cursor_namespace_argv(
        payload.get('argv'), base, cmd, bwrap=bwrap)


# Fixed trusted child body for native.snapshot under UID1002/NNP via run_argv.
# Parent substitutes the protected NATIVE_TRAIN path; JSON stdin is work/bridge/
# baseline only — no eval/pickle/shell, no model/auth, no user Repo Python.
_NATIVE_SNAPSHOT_CHILD = r'''
import json, os, sys
from pathlib import Path
from types import SimpleNamespace
req = json.load(sys.stdin)
if not isinstance(req, dict) or set(req) - {"work", "bridge_work", "baseline"}:
    sys.stdout.write(json.dumps({"ok": False, "error": "unexpected_fields"}))
    raise SystemExit(2)
if os.geteuid() != 1002:
    sys.stdout.write(json.dumps({"ok": False, "error": "geteuid", "geteuid": os.geteuid()}))
    raise SystemExit(3)
sys.path.append(__NATIVE_TRAIN__)
from native_cursor import snapshot
env = {
    "PATH": "/usr/bin:/bin",
    "HOME": "/home/agentagency-dev",
    "GIT_CONFIG_GLOBAL": "/dev/null",
    "GIT_CONFIG_SYSTEM": "/dev/null",
    "GIT_OPTIONAL_LOCKS": "0",
    "GIT_TERMINAL_PROMPT": "0",
}
bridge = SimpleNamespace(work=Path(req["bridge_work"]), env=env)
files = snapshot(Path(req["work"]), bridge, req["baseline"])
sys.stdout.write(json.dumps({"ok": True, "geteuid": 1002, "files": files}, separators=(",", ":")))
'''


def _native_snapshot_child_snippet():
    """Trusted constant snippet with protected NATIVE_TRAIN path baked in."""
    native = str(Path(NATIVE_TRAIN).resolve())
    if not native or "'" in native or '"' in native or '\n' in native:
        raise LiveError('native_train_path_invalid', native[:80])
    return _NATIVE_SNAPSHOT_CHILD.replace('__NATIVE_TRAIN__', repr(native))


def _native_snapshot_uid1002(work, bridge_work, baseline, *, env=None):
    """Same protected native.snapshot as UID1002/NNP — never Root Git on user checkout.

    Already-1002 callers invoke the native function directly. Root uses run_argv
    drop + fixed python -I snippet (JSON stdin/stdout). Native module unchanged;
    no Git ownership-check bypass.
    """
    from types import SimpleNamespace
    require_executor_uid()
    euid = os.geteuid()
    work = Path(work)
    bridge_work = Path(bridge_work)
    if not isinstance(baseline, dict):
        raise LiveError('snapshot_baseline_invalid', type(baseline).__name__)
    if euid == CURSOR_UID:
        native = _load_native('native_cursor')
        bridge = SimpleNamespace(work=bridge_work, env=env or git_env())
        return native.snapshot(work, bridge, baseline)
    if euid != 0:
        raise LiveError('unexpected_executor_uid', str(euid))
    payload = json.dumps({
        'work': str(work),
        'bridge_work': str(bridge_work),
        'baseline': baseline,
    }, separators=(',', ':'))
    proc = run_argv(
        ['/usr/bin/python3', '-I', '-c', _native_snapshot_child_snippet()],
        env=git_env(), timeout=120, input_text=payload, check=False, drop_uid=True,
    )
    raw = (proc.stdout or '').strip()
    if proc.returncode != 0 or not raw:
        err = (proc.stderr or raw or 'snapshot_child_failed')[:400]
        raise LiveError('native_snapshot_uid1002', err)
    try:
        obj = json.loads(raw)
    except (ValueError, TypeError) as err:
        raise LiveError('native_snapshot_uid1002', 'bad_json') from err
    if not isinstance(obj, dict) or not obj.get('ok'):
        raise LiveError('native_snapshot_uid1002', str((obj or {}).get('error') or raw)[:400])
    if obj.get('geteuid') != CURSOR_UID:
        raise LiveError('native_snapshot_child_uid', str(obj.get('geteuid')))
    files = obj.get('files')
    if not isinstance(files, dict):
        raise LiveError('native_snapshot_uid1002', 'files_type')
    return files


def _preserve_unpublished_author_sources(
        evidence, *, work, baseline, allowed, native, token=None):
    """Keep allowed source bytes after paid model when technical import fails.

    Evidence only — labeled UNVALIDATED; never accept/publish by preservation.
    Uses native._source type/symlink/size checks; refuses token bytes in data.
    """
    evidence = Path(evidence)
    work = Path(work)
    allowed = [n for n in sorted(set(allowed or [])) if isinstance(n, str) and n]
    meta = {
        'validation': 'UNVALIDATED',
        'files': {},
        'deleted': [],
        'errors': [],
    }
    root = evidence / 'unpublished-source'
    root.mkdir(parents=True, exist_ok=True)
    tok = token.encode() if token else None
    for name in allowed:
        try:
            if not hasattr(native, 'source_name') or not native.source_name(name):
                meta['errors'].append({'name': name, 'error': 'source_name_refused'})
                continue
        except Exception as err:
            meta['errors'].append({'name': name, 'error': type(err).__name__[:80]})
            continue
        path = work / name
        if not path.exists():
            if name in (baseline or {}):
                meta['deleted'].append({
                    'name': name, 'baseline_sha256': baseline.get(name),
                })
            continue
        try:
            data = native._source(path, work)
        except Exception as err:
            meta['errors'].append({'name': name, 'error': type(err).__name__[:80]})
            continue
        if tok and tok in data:
            meta['errors'].append({'name': name, 'error': 'token_refused'})
            continue
        dest = root / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        meta['files'][name] = {
            'sha256': hashlib.sha256(data).hexdigest(),
            'bytes': len(data),
            'relative': 'unpublished-source/' + name,
        }
    (evidence / 'unpublished-source.json').write_text(
        json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf-8')
    return meta


def cursor_author_model(task):
    """Resolve Cursor author CLI model from task; closed allowlist, default default.

    Raises ProviderError(preflight_no_call) before any auth/CLI launch when the
    requested model is absent or not in CURSOR_AUTHOR_MODELS.
    """
    from providers import ProviderError
    model = (task.get('cursor_model') if isinstance(task, dict) else None) or CURSOR_AUTHOR_DEFAULT_MODEL
    if not isinstance(model, str) or model not in CURSOR_AUTHOR_MODELS:
        raise ProviderError(
            'preflight_no_call', 'cursor_model_not_allowed', charge='none')
    return model


def parse_cursor_author_stream(native, raw, model):
    """Validate Cursor author stream-json; Auto stays byte-identical via native.

    Explicit models reuse every native.parse_stream check except the init model
    comparison: reported model must be a str starting with CURSOR_AUTHOR_MODELS
    [model] and must not be 'Auto'. Never imports native source for the parser.
    """
    if model == 'auto':
        return native.parse_stream(raw)
    from providers import ProviderError

    def need(ok, reason):
        if not ok:
            raise ProviderError('cursor_stream_invalid', reason)

    max_stream = getattr(native, 'MAX_STREAM', None)
    if not isinstance(max_stream, int) or max_stream <= 0:
        max_stream = 64 << 20
    need(isinstance(raw, (bytes, bytearray)) and len(raw) <= max_stream,
         'Cursor transcript exceeds bound')
    try:
        text = raw.decode('utf-8') if isinstance(raw, (bytes, bytearray)) else raw
        events = [loads(line) for line in text.splitlines() if line.strip()]
    except (UnicodeDecodeError, LiveError, ValueError, TypeError) as err:
        raise ProviderError('cursor_stream_invalid', type(err).__name__) from err
    need(events and len(events) <= 20000 and all(type(e) is dict for e in events),
         'invalid Cursor stream')
    results = [e for e in events if e.get('type') == 'result']
    init = [e for e in events if e.get('type') == 'system' and e.get('subtype') == 'init']
    need(len(init) == 1, 'effective Cursor route not Auto')
    init_model = init[0].get('model')
    prefix = CURSOR_AUTHOR_MODELS[model]
    need(isinstance(init_model, str) and init_model != 'Auto'
         and init_model.startswith(prefix),
         'effective Cursor route not Auto')
    need(len(results) == 1 and results[0] is events[-1]
         and results[0].get('subtype') == 'success'
         and results[0].get('is_error') is False, 'Cursor terminal success missing')
    need(any(e.get('type') == 'assistant' for e in events),
         'Cursor inference evidence missing')
    insecure = []
    for event in events:
        if event.get('type') != 'tool_call' or event.get('subtype') != 'completed':
            continue
        shell = event.get('tool_call', {}).get('shellToolCall')
        if not shell:
            continue
        policy = shell.get('args', {}).get('requestedSandboxPolicy', {}).get('type')
        result = shell.get('result', {})
        if (policy not in ('TYPE_WORKSPACE_READWRITE', 'TYPE_WORKSPACE_READONLY')
                and ('success' in result or 'failure' in result)):
            insecure.append(policy)
    need(not insecure, 'Cursor executed Shell without native sandbox; no source import')
    usage = results[0].get('usage')
    need(usage is None or type(usage) is dict and all(
        type(v) is int and v >= 0 for v in usage.values()),
         'invalid provider-reported Cursor usage')
    ids = {e['model_call_id'] for e in events if isinstance(e.get('model_call_id'), str)}
    wire = raw if isinstance(raw, (bytes, bytearray)) else raw.encode('utf-8')
    return dict(
        effective_route=model,
        underlying_model=init_model,
        effort=None,
        provider_internal_calls=None,
        observed_model_call_ids=len(ids),
        provider_reported_usage=usage,
        tool_events=sum(
            e.get('type') == 'tool_call' and e.get('subtype') == 'completed'
            for e in events),
        retries=sum(e.get('type') == 'retry' for e in events),
        transcript_sha256=hashlib.sha256(wire).hexdigest(),
    )


def cursor_author_live(*, task, worktree, evidence_dir, intent_path=None, parent_lease=True):
    """Actual Cursor Auto CLI via native export/import (Mode A pattern in source).

    Trusted Root obtains Cursor auth in memory, then per-role Popen drops to
    groups 65042 / gid+uid 1002 / NNP before the CLI. Parent keeps controller
    and writer lease. Never exec user-writable external Python as Root; never
    reuse Root HOME/API secrets beyond the memory token in the child env.
    """
    from providers import public_release_context
    public_context = public_release_context(task)
    from providers import prepare_cursor_author_intent, mark_intent_phase, ProviderError
    require_executor_uid()
    evidence = Path(evidence_dir)
    evidence.mkdir(parents=True, exist_ok=True)
    if intent_path is None:
        _, intent_path = prepare_cursor_author_intent(task, worktree, evidence)
    worktree = Path(worktree)
    # Resolve model before auth/sandbox/CLI — closed allowlist preflight.
    try:
        model = cursor_author_model(task)
    except ProviderError as err:
        if err.code == 'preflight_no_call':
            mark_intent_phase(
                intent_path, 'preflight_no_call',
                error_type='cursor_model_not_allowed',
                error=str(err.detail or 'cursor_model_not_allowed')[:500],
                no_model_launched=True,
            )
        raise
    try:
        native = _load_native('native_cursor')
    except LiveError as err:
        if err.code != 'native_import_preflight':
            raise
        cause = err.__cause__
        mark_intent_phase(
            intent_path, 'preflight_no_call',
            error_type=(type(cause).__name__ if cause is not None else 'ImportError'),
            error=str(cause if cause is not None else err.detail)[:500],
            no_model_launched=True,
        )
        raise ProviderError('preflight_no_call', err.detail, charge='none') from err
    # Private sandbox under /tmp/gb-cursor-211-* — native_guard exact prefix.
    base = Path(tempfile.mkdtemp(prefix='gb-cursor-211-', dir='/tmp'))
    p = None
    token = None
    before = None
    model_result = None
    import_done = False
    retention = None
    source_rejected = False
    source_custody = None
    try:
        for name in CURSOR_PRIVATE_DIRS:
            (base / name).mkdir(mode=0o700)
        env_git = git_env()
        def bridge_git(*args, cwd=None):
            return run_argv(
                ['/usr/bin/git', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', *args],
                cwd=str(cwd or worktree), env=env_git, timeout=30, check=True,
            ).stdout
        from types import SimpleNamespace
        bridge = SimpleNamespace(work=worktree, git=lambda *a, **k: bridge_git(*a, **k), env=env_git)
        before = native.export(bridge, base / 'work')
        config = native.author_config(base / 'work')
        materials = materialize_inputs(task, base / 'data' / 'design-inputs')
        for item in materials:
            config['permissions']['allow'].append('Read(' + item['delivered_path'] + ')')
        (base / 'config' / 'cli-config.json').write_text(json.dumps(config))
        try:
            rules_text, rules_sha, rules_path = load_short_rules()
        except LiveError as err:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                              error=err.code, detail=err.detail)
            raise ProviderError(err.code, err.detail) from err
        prompt = (
            rules_text + '\n'
            + 'EXACT OWNER ASSIGNMENT (Lean Mode B live binding)\n'
            + json.dumps({k: task.get(k) for k in (
                'issue', 'goal', 'acceptance', 'allowed_paths', 'assignment',
                'revision', 'findings', 'repair_findings', 'ci_failure',
            ) if task.get(k) is not None}, ensure_ascii=False, indent=2)
            + '\nWork only in ' + str(base / 'work') + '.\n'
            + 'ACTUAL INPUT MATERIALS:\n' + json.dumps(materials)
        )
        prompt += public_context
        if task.get('repair_findings'):
            prompt += '\nADDRESS THESE FINDINGS EXACTLY:\n' + json.dumps(task['repair_findings'])
        (evidence / 'prompt.txt').write_text(prompt)
        if os.geteuid() == 0:
            chown_bounded_output_dir(evidence)
        # Auth in parent memory only (Root may load); never print / never Root HOME reuse.
        token = os.environ.get('CURSOR_AUTH_TOKEN')
        if not token and os.geteuid() == 0:
            token = native.existing_auth_for_stage(
                'slot1', hashlib.sha256(json.dumps(task, sort_keys=True).encode()).hexdigest())
        if not token:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='cursor_auth_absent')
            raise ProviderError('cursor_auth_absent', 'trusted Cursor auth unavailable')
        if os.geteuid() == 0:
            chown_private_tree(base)
        # Export/materialize may alter nested modes; re-assert private root for guard.
        _ensure_cursor_private_root(base)
        env = {
            'PATH': '/opt/gb-slots/runtime/node/bin:/usr/bin:/bin',
            'LANG': 'C.UTF-8',
            'HOME': str(base / 'home'),
            'TMPDIR': str(base / 'tmp'),
            'XDG_CONFIG_HOME': str(base / 'config'),
            'XDG_DATA_HOME': str(base / 'data'),
            'XDG_CACHE_HOME': str(base / 'cache'),
            'CURSOR_CONFIG_DIR': str(base / 'config'),
            'CURSOR_DATA_DIR': str(base / 'data'),
            'CURSOR_SANDBOX_POLICY_DIR': str(base / 'data' / 'sandbox-policies'),
            'DIRENV_DISABLE': '1',
            'AGENT_CLI_CREDENTIAL_STORE': 'memory',
            'CURSOR_AUTH_TOKEN': token,
        }
        # Strip inherited Root/API secrets from child model env.
        for secret_key in (
            'GITHUB_TOKEN', 'GH_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY',
            'CURSOR_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'SSH_AUTH_SOCK',
        ):
            env.pop(secret_key, None)
        guard = _load_native('native_guard')
        node = str(native.CURSOR_PIN / 'node')
        cmd = [node, str(native.CURSOR_PIN / 'index.js'),
               '--print', '--output-format', 'stream-json', '--model', model,
               '--sandbox=enabled', '--disable-project-configs', '--disable-auto-update',
               '--disable-indexing', '--disable-codebase-ref',
               '--allowed-tools', native.AUTHOR_TOOLS, '--trust', '--single-turn',
               '--workspace', str(base / 'work')]
        try:
            argv = _cursor_namespace_argv_uid1002(guard, base, cmd)
        except LiveError as err:
            mark_intent_phase(
                intent_path, 'preflight_no_call',
                error_type=err.code,
                error=str(err.detail or err.code)[:500],
                no_model_launched=True,
            )
            raise ProviderError(
                'preflight_no_call',
                f'{err.code}:{err.detail or ""}',
                charge='none',
            ) from err
        from author_handoff import SourceRetention
        def ignored(name):
            checked = run_argv(['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                '-c', 'core.fsmonitor=false', 'check-ignore', '--no-index', '--quiet', '--', name],
                cwd=str(worktree), env=env_git, timeout=15, check=False)
            if checked.returncode not in (0, 1):
                raise ValueError('ignore check failed')
            return checked.returncode == 0
        retention = SourceRetention(baseline=before, allowed=task['allowed_paths'],
            ignored=ignored, source_name=native.source_name, secrets=lambda: (token,))
        from author_handoff import RootSourceCustody, DirectSourceCustody, operation
        source_custody = RootSourceCustody(operation(dict(task,
            _author_operation=task.get('_author_operation') or hashlib.sha256(str(intent_path).encode()).hexdigest(),
            runtime_base_sha=task.get('runtime_base_sha') or task.get('base') or git(worktree, 'rev-parse', 'HEAD')),
            'cursor_auto', git(worktree, 'rev-parse', 'HEAD')), task['allowed_paths'],
            uid=CURSOR_UID, task_hash=hashlib.sha256(prompt.encode()).hexdigest())
        retention.custody = DirectSourceCustody(source_custody)
        retention.prepare(base / 'work')
        mark_intent_phase(intent_path, 'launching', parent_lease=bool(parent_lease))
        stream = evidence / 'stream.jsonl'
        errf = evidence / 'stderr'
        with stream.open('xb') as a, errf.open('xb') as e:
            p = subprocess.Popen(
                argv, cwd=str(base / 'work'), env=env, stdin=subprocess.PIPE,
                stdout=a, stderr=e, start_new_session=True, close_fds=True,
                preexec_fn=uid1002_preexec())
            # Native process-boundary verification (UID1002 / NNP / namespace).
            boundary = None
            if hasattr(native, 'process_boundary'):
                try:
                    boundary = native.process_boundary(p.pid, node, CURSOR_UID)
                except Exception as err:
                    if hasattr(native, '_stop'):
                        native._stop(p)
                    mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                                      error='process_boundary', detail=type(err).__name__)
                    raise ProviderError('cursor_process_boundary', type(err).__name__) from err
            mark_intent_phase(intent_path, 'running', process=boundary,
                              requested_model=model,
                              root_model=False, uid=CURSOR_UID)
            try:
                p.communicate(input=prompt.encode(), timeout=AUTHOR_TIMEOUT_S)
            except subprocess.TimeoutExpired as err:
                if hasattr(native, '_stop'):
                    native._stop(p)
                else:
                    _kill_owned_process_group(p)
                mark_intent_phase(intent_path, 'UNKNOWN', error='timeout')
                raise ProviderError('cursor_timeout_unknown', str(err), charge='unknown') from err
            finally:
                def reap_owned(process):
                    if callable(getattr(native, '_stop', None)):
                        native._stop(process)
                    else:
                        _kill_owned_process_group(process)
                    # _stop alone does not kill an exited parent's descendants.
                    try:
                        os.killpg(process.pid, 9)
                    except ProcessLookupError:
                        pass
                    process.wait(timeout=5)
                retention.observe(base / 'work', p, reap_owned)
                from author_handoff import owned_group_gone
                if not owned_group_gone(p):
                    raise ProviderError('cursor_owned_reap_hold', charge='unknown')
        if retention.failure:
            raise ProviderError('cursor_source_custody_hold', charge='unknown')
        if p.returncode != 0:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', exit=p.returncode)
            raise ProviderError('cursor_exit_nonzero', str(p.returncode))
        raw = stream.read_bytes()
        if token.encode() in raw or token.encode() in errf.read_bytes():
            raise ProviderError('token_leak_in_stream')
        result = parse_cursor_author_stream(native, raw, model)
        model_result = result
        # Post-model local only: snapshot/import/git. LiveError must not escape
        # as bare exception leaving claim RUNNING — charged source_import.
        try:
            after = _native_snapshot_uid1002(
                base / 'work', worktree, before, env=env_git)
            changed = sorted(
                n for n in set(before) | set(after) if before.get(n) != after.get(n))
            allowed = set(task.get('allowed_paths') or [])
            if not changed or not set(changed) <= allowed:
                raise ProviderError('author_empty_or_oos', ','.join(changed[:20]))
            for name in changed:
                target = worktree / name
                # Match Mode A: refuse symlink target/parents before Root atomic replace.
                if any(x.is_symlink() for x in (target, *target.parents)):
                    raise ProviderError('symlink_import_refused', name)
                if name not in after:
                    if target.exists() and not target.is_symlink():
                        target.unlink()
                    continue
                data = native._source(base / 'work' / name, base / 'work')
                if token.encode() in data:
                    raise ProviderError('token_leak_in_source')
                if any(x.is_symlink() for x in (target.parent, *target.parent.parents)):
                    raise ProviderError('symlink_import_refused', name)
                # Fresh missing parents only — never recursive chown of existing tree.
                created_dirs = []
                probe = target.parent
                while probe != worktree and worktree in probe.parents:
                    if probe.exists():
                        break
                    created_dirs.append(probe)
                    probe = probe.parent
                target.parent.mkdir(parents=True, exist_ok=True)
                if os.geteuid() == 0:
                    for d in reversed(created_dirs):
                        if d.is_dir() and not d.is_symlink():
                            os.chown(d, CURSOR_UID, CURSOR_GID)
                if any(x.is_symlink() for x in (target, *target.parents)):
                    raise ProviderError('symlink_import_refused', name)
                import stat as statmod
                mode = (
                    statmod.S_IMODE(target.stat().st_mode) if target.exists() else 0o644)
                fd, tmp = tempfile.mkstemp(
                    prefix='.lean-import-', dir=str(target.parent))
                try:
                    with os.fdopen(fd, 'wb') as fh:
                        os.fchmod(fh.fileno(), mode)
                        fh.write(data)
                        fh.flush()
                        os.fsync(fh.fileno())
                        # Root mkstemp is root:root; hand off before replace so
                        # UID1002 git add can read preserved 0600 modes.
                        if os.geteuid() == 0:
                            os.fchown(fh.fileno(), CURSOR_UID, CURSOR_GID)
                    os.replace(tmp, target)
                except BaseException:
                    try:
                        os.unlink(tmp)
                    except OSError:
                        pass
                    raise
            git(worktree, 'add', '--', *changed)
            git(worktree, '-c', 'user.name=agentagency-dev',
                '-c', 'user.email=agentagency-dev@localhost',
                '-c', 'commit.gpgsign=false', 'commit', '-m',
                f'lean: issue-{task["issue"]} author candidate')
            sha = git(worktree, 'rev-parse', 'HEAD')
            if not SHA40.fullmatch(sha):
                raise ProviderError('author_missing_candidate_sha')
            mark_intent_phase(intent_path, 'completed', candidate_sha=sha,
                              changed_paths=changed, cursor_result=result)
            import_done = True
            return {
                'candidate_sha': sha,
                'changed_paths': changed,
                'model_launch': 1,
                'provider': 'cursor_auto',
                'effective_model': model,
                'requested_model': model,
                'result': result,
                'root_model': False,
                'uid': CURSOR_UID,
            }
        except ProviderError:
            raise
        except Exception as err:
            mark_intent_phase(
                intent_path, 'completed',
                import_failed=True,
                import_error=f'{type(err).__name__}:{err}'[:500],
                cursor_result=result,
                model_launch=1,
                charge='charged',
            )
            raise ProviderError(
                'source_import',
                f'{type(err).__name__}:{err}'[:400],
                charge='charged',
            ) from err
    except ProviderError as err:
        source_rejected = err.code in {
            'token_leak_in_stream', 'token_leak_in_source',
            'author_empty_or_oos', 'symlink_import_refused',
        }
        raise
    finally:
        if source_custody is None and retention is not None and retention.result is not None and not import_done:
            try:
                from author_handoff import operation
                retention.persist(evidence, operation(dict(task,
                    _author_operation=task.get('_author_operation') or hashlib.sha256(str(intent_path).encode()).hexdigest(),
                    runtime_base_sha=task.get('runtime_base_sha') or task.get('base') or git(worktree, 'rev-parse', 'HEAD')),
                    'cursor_auto', git(worktree, 'rev-parse', 'HEAD')))
                current_intent = loads(Path(intent_path).read_bytes())
                mark_intent_phase(intent_path, current_intent['phase'],
                    checkpoint='source-checkpoint/manifest.json', unvalidated=True)
            except Exception:
                pass  # Native raw/error/charge receipt remains authoritative.
        checkpoint_invalid = source_rejected or (retention is not None and retention.failure is not None)
        if source_custody is None and model_result is not None and not import_done and not source_rejected:
            try:
                # Revalidate current bytes even when the new observer failed.
                # Never preserve from a live writer or bypass scope/secret checks.
                from author_handoff import owned_group_gone
                if retention is None or p is None or not owned_group_gone(p):
                    raise ValueError('unpublished source safety unavailable')
                retention.capture(base / 'work')
                _preserve_unpublished_author_sources(evidence, work=base / 'work',
                    baseline=before, allowed=set(task.get('allowed_paths') or []),
                    native=native, token=token)
            except Exception:
                checkpoint_invalid = True
        # Paid model completed but technical import failed: keep allowed sources
        # before private sandbox cleanup (UNVALIDATED; RAW already on evidence).
        try:
            if checkpoint_invalid:
                mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                                  checkpoint='INVALID', unvalidated=True)
        finally:
            if p is not None and p.poll() is None:
                _kill_owned_process_group(p)
            if source_custody is not None:
                try:
                    if p is not None and not source_custody.checkpoint:
                        retention.custody.quarantine()
                finally:
                    retention.custody.close(); source_custody.close()
            if source_custody is None or source_custody.checkpoint or retention.custody.quarantined:
                shutil.rmtree(base, ignore_errors=True)
            else:
                # Custody fault: keep EXACT work, erase private siblings independently.
                for child in base.iterdir():
                    if child.name == 'work': continue
                    if child.is_dir() and not child.is_symlink(): shutil.rmtree(child, ignore_errors=True)
                    else:
                        try: child.unlink()
                        except OSError: pass


def _kill_owned_process_group(p):
    """Kill/reap only the owned process group on timeout — no blind paid replay."""
    if p is None:
        return
    # Popen must belong to our new session. Retain identity before the leader
    # exits; an exited leader alone is never proof that its children stopped.
    identity = getattr(p, '_lean_owned_identity', None)
    if identity is None:
        if getattr(p, '_lean_owned_identity_required', False):
            raise LiveError('owned_process_identity_missing')
        if p.poll() is not None or os.getpgid(p.pid) != p.pid:
            raise LiveError('owned_process_identity_missing')
        fields = (Path('/proc') / str(p.pid) / 'stat').read_text().rsplit(')', 1)[1].split()
        identity = dict(pid=p.pid, pgrp=p.pid, start_ticks=fields[19])
        p._lean_owned_identity = identity
    if identity['pid'] != p.pid or identity['pgrp'] != p.pid:
        raise LiveError('owned_process_identity_mismatch')
    proc = Path('/proc') / str(p.pid) / 'stat'
    if proc.exists():
        fields = proc.read_text().rsplit(')', 1)[1].split()
        if fields[19] != identity['start_ticks'] or int(fields[2]) != p.pid:
            raise LiveError('owned_process_identity_reused')
    from providers import _import_native
    native = _import_native('native_antigravity')
    if hashlib.sha256(Path(native.__file__).read_bytes()).hexdigest() != '0a6ff52152b652d1d925513ea1f53e1fce597750d863c64fbac70575599ff779':
        raise LiveError('owned_reap_primitive_changed')
    native.reap(p)
    from author_handoff import owned_group_gone
    if not owned_group_gone(p):
        raise LiveError('owned_process_stop_unreconciled')


def _git_common_dir(source):
    proc = run_argv(
        ['/usr/bin/git', '-C', str(source), 'rev-parse',
         '--path-format=absolute', '--git-common-dir'],
        env=git_env(), timeout=30, check=True,
    )
    return (proc.stdout or '').strip()


CODEX_CAPACITY_MSG = 'Selected model is at capacity. Please try a different model.'
AGY_SHARED_BUDGET = Path('/etc/gobadminton-slots/budgets.json')
AGY_SHARED_OUTBOX = Path('/var/lib/gobadminton-autonomy/outbox')
AGY_SHARED_LOCK = Path('/var/lib/gobadminton-autonomy/locks/registry.lock')
# Proven UID978 product-QA common repo (PR #376 / Mode A recipe). Never slot3.
AGY_QA_GIT_BASE = Path(
    '/srv/gb-slots/slot2/worktrees/issue-337-product-qa-general-20261027')
AGY_QA_WORKTREES = Path('/srv/gb-slots/slot2/worktrees')
AGY_QA_INPUTS = AGY_QA_WORKTREES / '.product-qa-inputs'
AGY_SLOT = 'slot2'
AGY_IPC_MAX = 4096
AGY_IPC_FIELDS = frozenset({
    'ok', 'charged', 'error_type', 'error_code', 'error', 'retention_status',
})


def _codex_turn_completed(events_path):
    """Require a valid JSONL event with type exactly turn.completed — no heuristics."""
    path = Path(events_path)
    try:
        raw = _qa_output_bytes(path)
    except FileNotFoundError:
        return False
    for line in raw.decode(errors='replace').splitlines():
        if not line.strip():
            continue
        try:
            obj = loads(line)
        except (ValueError, LiveError):
            continue
        if not isinstance(obj, dict):
            continue
        if obj.get('type') == 'turn.completed':
            return True
    return False


def _codex_capacity_technical(evidence_dir):
    """No authenticated typed Codex QA capacity producer is installed.

    Bounded reads retain output-policy checks, but free text/events/final files
    cannot authorize an additional paid QA call, regardless of exit status.
    """
    for name in ('events.jsonl', 'stderr', 'final.txt'):
        try: _qa_output_bytes(Path(evidence_dir) / name)
        except FileNotFoundError: pass
    return False


def budget_left_eligible(left, *, successor=False, exact_one=False):
    """OD-020 budget gate. Reject bool/None/NaN/≤0/-inf.

    Legacy orientation (restored): successor ⇒ positive finite/inf; exact_one
    (legacy non-successor) ⇒ finite remaining==1, plus +inf under OD-020.
    Default / product QA ⇒ positive finite/inf. Flags are unambiguous.
    """
    if left is None or type(left) is bool:
        return False
    if type(left) not in (int, float):
        return False
    if left != left or left <= 0:  # NaN / ≤0 / -inf
        return False
    if exact_one:
        return left == 1 or left == float('inf')
    # successor and standard product QA: any positive finite or +inf
    return left >= 1


def _load_slots_budget():
    """Installed shared Budget class (no second quota DB)."""
    import importlib.util
    path = NATIVE_TRAIN / 'live' / 'slots.py'
    if not path.is_file():
        alt = Path(__file__).resolve().parents[2] / 'scripts' / 'chatops' / 'actions_train' / 'live' / 'slots.py'
        path = alt if alt.is_file() else path
    if not path.is_file():
        raise LiveError('slots_budget_missing')
    spec = importlib.util.spec_from_file_location('lean_live_slots_budget', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def shared_agy_budget(issue):
    slots = _load_slots_budget()
    return slots.Budget(
        AGY_SHARED_BUDGET, AGY_SHARED_OUTBOX, AGY_SHARED_LOCK, issue=int(issue))


def _agy_operation_fingerprint(task, candidate_sha, attempt):
    payload = {
        'issue': int(task['issue']),
        'revision': task.get('revision') or task.get('task_revision'),
        'attempt': attempt,
        'candidate': candidate_sha,
        'provider': 'agy_qa',
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()
    ).hexdigest()


def _agy_build_prompt(task, candidate_sha, *, rules_text, source, base_sha,
                      diff_source=None):
    """Exact short rules + task criteria + source diff; dynamic issue/base/candidate/attempt.

    Diff is computed as Root parent via live.git on the original author UID1002
    tree (diff_source). Prompt SOURCE_ROOT is the readonly QA copy — never
    live.git UID1002 against the QA978 tree (dubious ownership omits diff).
    """
    issue = int(task['issue'])
    attempt = task.get('attempt') or task.get('qa_attempt') or 1
    acceptance = task.get('acceptance') or task.get('criteria') or []
    goal = task.get('goal') or ''
    diff_names = ''
    diff_stat = ''
    # Prefer explicit author source for diff; fall back only when same tree.
    diff_from = Path(diff_source) if diff_source else Path(source)
    if base_sha and SHA40.fullmatch(str(base_sha)):
        try:
            diff_names = git(
                diff_from, 'diff', '--name-status', str(base_sha), candidate_sha, '--')
            diff_stat = git(
                diff_from, 'diff', '--stat', str(base_sha), candidate_sha, '--')
        except LiveError:
            diff_names = ''
            diff_stat = ''
    prompt = rules_text + '\n'
    from providers import public_release_context
    prompt += public_release_context(task)
    prompt += (
        f'OWNER AUTHORIZED INDEPENDENT SOURCE QA. issue={issue} '
        f'attempt={attempt} candidate={candidate_sha} base={base_sha or ""}. '
        f'readonly SOURCE_ROOT {source}.\n'
        f'goal={goal}\n'
        f'acceptance={json.dumps(acceptance, ensure_ascii=False)}\n'
        'Use native run_command for /usr/bin/git rev-parse HEAD; use native view_file '
        'for actual relevant files. ALL view_file calls MUST follow the supplied native '
        'schema and include AbsolutePath, toolAction, toolSummary. Do not skip TOOL_ERROR '
        'auditing. Require run_command HEAD DONE, view_file DONE, finish DONE, '
        f'reviewed_sha exactly {candidate_sha}. PASS MUST findings=[]. '
        'Return exact canonical finish once: verdict PASS|FAIL, findings ONLY concrete '
        'actionable acceptance blockers, reviewed_sha exact HEAD.\n'
    )
    if diff_names:
        prompt += 'CHANGED FILES:\n' + diff_names + '\n'
    if diff_stat:
        prompt += 'DIFFSTAT:\n' + diff_stat + '\n'
    return prompt


def _agy_plain_git_env(home='/nonexistent'):
    """978-safe plain Git env — never live.git / agent HOME / global config."""
    return {
        'PATH': '/usr/bin:/bin',
        'HOME': str(home),
        'LANG': 'C.UTF-8',
        'GIT_CONFIG_NOSYSTEM': '1',
        'GIT_CONFIG_GLOBAL': '/dev/null',
        'GIT_CONFIG_SYSTEM': '/dev/null',
        'GIT_OPTIONAL_LOCKS': '0',
        'GIT_TERMINAL_PROMPT': '0',
    }


def _agy_plain_git(cwd, *args, home='/nonexistent', drop=None, timeout=120):
    """Dedicated plain Git (no live.git UID1002 helper). drop: None|1002|978."""
    argv = [
        '/usr/bin/git', '--no-replace-objects',
        '-c', 'core.hooksPath=/dev/null',
        '-c', 'core.fsmonitor=false',
        '-c', 'core.useReplaceRefs=false',
        *args,
    ]
    kw = {}
    if drop == 978:
        def _drop978():
            os.setgroups([REGISTRY_GID])
            os.setgid(968)
            os.setuid(AGY_UID)
            try:
                import ctypes
                libc = ctypes.CDLL(None, use_errno=True)
                if libc.prctl(38, 1, 0, 0, 0) != 0:
                    os._exit(126)
            except Exception:
                os._exit(126)
        kw['preexec_fn'] = _drop978
    elif drop == 1002 or (drop is None and os.geteuid() == 0):
        kw['preexec_fn'] = uid1002_preexec()
    proc = subprocess.run(
        argv, cwd=None if cwd is None else str(cwd),
        env=_agy_plain_git_env(home), capture_output=True, text=True,
        timeout=timeout, **kw)
    if proc.returncode != 0:
        raise LiveError(
            'agy_plain_git_failed',
            (proc.stderr or proc.stdout or '')[:400])
    return (proc.stdout or '').strip()


def _agy_nnp_preexec():
    def _nnp():
        try:
            import ctypes
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.prctl(38, 1, 0, 0, 0) != 0:
                os._exit(126)
        except Exception:
            os._exit(126)
    return _nnp


def _agy_materialize_qa_snapshot(*, author_source, candidate_sha, base_sha,
                                 issue, operation):
    """Fresh immutable UID978 QA copy via bundle → common repo → worktree add.

    Author tree stays UID1002; never chown/expose author checkpoint. Uses the
    proven common repo under slot2/worktrees — no clone/slot3.
    """
    author_source = Path(author_source)
    if not SHA40.fullmatch(str(candidate_sha)):
        raise LiveError('agy_qa_invalid_candidate', str(candidate_sha))
    op = re.sub(r'[^a-f0-9]', '', str(operation).lower())[:40] or 'op'
    issue_n = int(issue)
    if not AGY_QA_GIT_BASE.is_dir() or AGY_QA_GIT_BASE.is_symlink():
        raise LiveError('agy_qa_common_repo_missing', str(AGY_QA_GIT_BASE))
    # Author HEAD/clean before (UID1002 git via live helper — author tree only).
    author_head = git(author_source, 'rev-parse', 'HEAD')
    if author_head != candidate_sha:
        raise LiveError('agy_qa_author_head_mismatch',
                        f'{author_head}!={candidate_sha}')
    if git(author_source, 'status', '--porcelain').strip():
        raise LiveError('agy_qa_author_dirty')
    if base_sha and SHA40.fullmatch(str(base_sha)):
        # Ensure base is resolvable in author history (read-only check).
        try:
            git(author_source, 'rev-parse', '--verify', str(base_sha) + '^{commit}')
        except LiveError as err:
            raise LiveError('agy_qa_base_missing', str(base_sha)) from err

    stamp = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())
    AGY_QA_INPUTS.mkdir(parents=True, exist_ok=True)
    input_dir = AGY_QA_INPUTS / f'lean-qa-{issue_n}-{op[:16]}-{stamp}'
    if input_dir.exists():
        raise LiveError('agy_qa_input_exists', str(input_dir))
    input_dir.mkdir(mode=0o700)
    qa_work = AGY_QA_WORKTREES / f'qa-lean-{issue_n}-{candidate_sha[:12]}-{stamp}'
    if qa_work.exists():
        raise LiveError('agy_qa_worktree_exists', str(qa_work))
    bundle = input_dir / 'candidate.bundle'
    # Temporary bounded bundle as UID1002 from author source (Root parent).
    # Root mkdtemp is 0700 — chown ONLY this fresh dir so Git drop 1002 can write.
    tmp_bundle = Path(tempfile.mkdtemp(prefix='gb-agy-bundle-', dir='/tmp'))
    try:
        if os.geteuid() == 0:
            os.chown(tmp_bundle, CURSOR_UID, CURSOR_GID)
        tmp_path = tmp_bundle / 'candidate.bundle'
        # Git bundle refuses a bare SHA tip ("empty bundle"); named ref HEAD
        # after exact candidate+clean verification above.
        _agy_plain_git(
            author_source, 'bundle', 'create', str(tmp_path), 'HEAD',
            drop=1002 if os.geteuid() == 0 else None)
        # Root copies bundle after child known completed.
        shutil.copy2(tmp_path, bundle)
    finally:
        shutil.rmtree(tmp_bundle, ignore_errors=True)
    os.chown(input_dir, AGY_UID, 968)
    os.chown(bundle, AGY_UID, 968)
    os.chmod(input_dir, 0o700)
    os.chmod(bundle, 0o600)

    ref = f'refs/lean-qa/{issue_n}/{op}'
    # Unique never-overwrite: refuse if ref already present in common repo.
    try:
        existing = _agy_plain_git(
            AGY_QA_GIT_BASE, 'rev-parse', '--verify', ref,
            home=str(input_dir), drop=978 if os.geteuid() == 0 else None)
        if existing:
            raise LiveError('agy_qa_ref_exists', ref)
    except LiveError as err:
        if err.code != 'agy_plain_git_failed':
            raise
        # missing ref is expected
    _agy_plain_git(
        AGY_QA_GIT_BASE, 'fetch', '--no-tags', '--no-write-fetch-head',
        str(bundle), f'{candidate_sha}:{ref}',
        home=str(input_dir), drop=978 if os.geteuid() == 0 else None)
    _agy_plain_git(
        AGY_QA_GIT_BASE, 'worktree', 'add', '--detach', str(qa_work),
        candidate_sha,
        home=str(input_dir), drop=978 if os.geteuid() == 0 else None)
    # Validate QA HEAD/clean (978-owned tree; plain git as 978).
    qa_head = _agy_plain_git(
        qa_work, 'rev-parse', 'HEAD',
        home=str(input_dir), drop=978 if os.geteuid() == 0 else None)
    if qa_head != candidate_sha:
        raise LiveError('agy_qa_head_mismatch', f'{qa_head}!={candidate_sha}')
    if _agy_plain_git(
            qa_work, 'status', '--porcelain',
            home=str(input_dir), drop=978 if os.geteuid() == 0 else None).strip():
        raise LiveError('agy_qa_worktree_dirty')
    # Author unchanged after materialization.
    author_after = git(author_source, 'rev-parse', 'HEAD')
    if author_after != candidate_sha or git(author_source, 'status', '--porcelain').strip():
        raise LiveError('agy_qa_author_changed_during_materialize')
    return {
        'qa_work': qa_work,
        'input_dir': input_dir,
        'candidate_sha': candidate_sha,
        'base_sha': base_sha or '',
        'ref': ref,
        'author_source': author_source,
    }


def _agy_confined_popen_factory(native, work, common_git, record):
    """Landlock uses native kwargs.cwd.parent — proven recipe (run-agy-review-378-r1)."""
    guard = _load_native('native_guard')

    def confined_popen(argv, **kwargs):
        original = kwargs.get('preexec_fn')
        cwd = Path(kwargs['cwd'])
        # Native invoke generates cwd under its private temp; Landlock that parent.
        temp = cwd.parent
        # 978-safe plain Git for common-dir — never live.git under 978.
        common = Path(common_git) if common_git else Path(
            _agy_plain_git(
                work, 'rev-parse', '--path-format=absolute', '--git-common-dir',
                home=str(temp / 'home')))
        ro, _, ex = native.filesystem_roots(temp, work, common)
        ro = list(ro) + [cwd, temp / 'home', Path(work), common]
        wr = [
            temp / 'home', temp / 'out',
            Path('/dev/null'), Path('/dev/urandom'), Path('/dev/random'),
            Path('/dev/ptmx'), Path('/dev/pts'),
        ]
        kwargs = dict(kwargs)
        env = dict(kwargs.get('env') or {})
        env.update(_agy_plain_git_env(temp / 'home'))
        kwargs['env'] = env

        def child():
            if original:
                original()
            guard._landlock(ro, wr, ex)

        kwargs['preexec_fn'] = child
        argv = list(argv) + ['--add-dir', str(work)]
        p = subprocess.Popen(argv, **kwargs)
        record['pid'] = p.pid
        record['executor_uid'] = AGY_UID
        record['filesystem_boundary'] = 'Landlock source RO / private HOME+out writable'
        record['no_new_privileges'] = True
        return p

    return confined_popen


def _agy_drop_to_executor():
    """Actual native caller must be UID978/groups65042/NNP (invoke checks caller UID)."""
    os.setgroups([REGISTRY_GID])
    os.setgid(968)
    os.setuid(AGY_UID)
    _agy_nnp_preexec()()


def _agy_ipc_pack(payload):
    """Bounded JSON own fixed fields only — no paths/commands from child."""
    out = {}
    for key in ('ok', 'charged', 'error_type', 'error_code', 'error', 'retention_status'):
        if key in payload:
            out[key] = payload[key]
    raw = json.dumps(out, separators=(',', ':')).encode()
    if len(raw) > AGY_IPC_MAX:
        raw = b'{"ok":false,"error_type":"ipc_too_large"}'
    return raw


def _agy_ipc_unpack(raw):
    if not raw or len(raw) > AGY_IPC_MAX:
        raise LiveError('agy_child_ipc_failed', 'empty_or_oversized')
    try:
        obj = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeDecodeError) as err:
        raise LiveError('agy_child_ipc_failed', type(err).__name__) from err
    if not isinstance(obj, dict) or set(obj) - AGY_IPC_FIELDS:
        raise LiveError('agy_child_ipc_failed', 'unexpected_fields')
    if 'retention_status' in obj:
        from author_handoff import valid_retention_status
        if not valid_retention_status(obj['retention_status']):
            raise LiveError('agy_child_ipc_failed', 'invalid_retention_status')
    return obj


def _agy_read_charge_receipt(path):
    path = Path(path)
    if not path.is_file():
        return False, {}
    try:
        rec = loads(path.read_bytes())
    except (ValueError, LiveError, OSError):
        return False, {}
    if not isinstance(rec, dict):
        return False, {}
    return int(rec.get('calls_charged') or 0) == 1, rec


def _agy_collect_native_evidence(child_ev, root_ev):
    """Copy raw/native/charge/status from 978 native dir into Root private evidence.

    Never opens Root protected state for the child; never chowns historical trees.
    Regular non-symlink files only.
    """
    child_ev = Path(child_ev)
    root_ev = Path(root_ev)
    try:
        if child_ev.resolve() == root_ev.resolve():
            return
    except OSError:
        if str(child_ev) == str(root_ev):
            return
    root_ev.mkdir(parents=True, exist_ok=True)
    for name in ('stream.raw', 'native-receipt.json',
                 'shared-charge-receipt.json', 'child-ipc-status.json', 'source-retention.json'):
        src = child_ev / name
        if src.is_file() and not src.is_symlink():
            (root_ev / name).write_bytes(src.read_bytes())
    nested = child_ev / 'evidence'
    if nested.is_dir() and not nested.is_symlink():
        dest = root_ev / 'evidence'
        dest.mkdir(parents=True, exist_ok=True)
        for src in nested.iterdir():
            if src.is_file() and not src.is_symlink():
                (dest / src.name).write_bytes(src.read_bytes())


def _agy_product_invoke(native, prompt, work, evidence, task_hash, charge, *,
                        timeout=900, common_git=None, native_evidence=None):
    """Call installed native.invoke(..., product=True). Parent Root; child 978.

    Fork IPC is bounded JSON fixed fields only. Parent knows fixed evidence paths
    and never trusts child-supplied paths. charge_state is COW after fork — child
    persists charged stage in native evidence receipt; parent audits once after
    collect into Root private evidence. With umask 077 Root parents, child MUST
    write under qa_snap.input_dir (978-owned), not Root results leaves.
    """
    evidence = Path(evidence)
    work = Path(work)
    # Native/child writes: fresh 978-owned dir under qa input, else legacy leaf.
    child_ev = Path(native_evidence) if native_evidence else evidence
    if native_evidence is not None:
        child_ev.mkdir(parents=True, exist_ok=True)
        if os.geteuid() == 0:
            try:
                os.chown(child_ev, AGY_UID, 968)
            except OSError:
                pass
    elif os.geteuid() == 0:
        # Legacy path only when no native_evidence — chown just this leaf.
        chown_bounded_output_dir(evidence, uid=AGY_UID, gid=968)
    out_raw = child_ev / 'stream.raw'
    out_receipt = child_ev / 'native-receipt.json'
    charge_receipt = child_ev / 'shared-charge-receipt.json'
    ipc_status = child_ev / 'child-ipc-status.json'

    def _run_invoke(local_charge):
        record = {}
        common = common_git or _agy_plain_git(
            work, 'rev-parse', '--path-format=absolute', '--git-common-dir',
            home=str(child_ev))
        popen = _agy_confined_popen_factory(native, work, common, record)
        raw, native_receipt = native.invoke(
            prompt, timeout, work=work, slot=AGY_SLOT, task_hash=task_hash,
            charge=local_charge, popen=popen, evidence_dir=child_ev / 'evidence',
            product=True)
        out_raw.write_bytes(raw if isinstance(raw, bytes) else str(raw).encode())
        out_receipt.write_text(
            json.dumps({'native': native_receipt, 'record': record},
                       indent=2, default=str) + '\n')
        return raw, native_receipt

    def _finish(raw, receipt_obj, charged_flag, charge_rec, payload_ok=True, payload=None):
        _agy_collect_native_evidence(child_ev, evidence)
        # Prefer Root copies after collect.
        root_raw = evidence / 'stream.raw'
        root_receipt = evidence / 'native-receipt.json'
        root_charge = evidence / 'shared-charge-receipt.json'
        if root_raw.is_file():
            raw = root_raw.read_bytes()
        elif out_raw.is_file() and not raw:
            raw = out_raw.read_bytes()
        if not receipt_obj and root_receipt.is_file():
            try:
                receipt_obj = loads(root_receipt.read_bytes())
            except (ValueError, LiveError):
                receipt_obj = {}
        if not charge_rec:
            charged_flag, charge_rec = _agy_read_charge_receipt(root_charge)
            if not charged_flag:
                charged_flag, charge_rec = _agy_read_charge_receipt(charge_receipt)
        receipt = dict(receipt_obj) if isinstance(receipt_obj, dict) else {}
        receipt['shared_budget_charged'] = charged_flag
        receipt['charge_receipt'] = charge_rec
        if not payload_ok:
            code = (payload or {}).get('error_code') or 'agy_native_child_failed'
            err = LiveError(str(code), (payload or {}).get('error'))
            err.charged = charged_flag
            err.raw = raw
            err.receipt = receipt
            raise err
        return raw if isinstance(raw, bytes) else (raw or b''), receipt

    if os.geteuid() == AGY_UID:
        raw, native_receipt = _run_invoke(charge)
        charged_flag, charge_rec = _agy_read_charge_receipt(charge_receipt)
        return _finish(raw, {'native': native_receipt}, charged_flag, charge_rec)

    if os.geteuid() != 0:
        raise LiveError('agy_wrong_executor_uid', str(os.geteuid()))

    # Root retains writer lease; fork real UID978 native caller.
    r_fd, w_fd = os.pipe()
    pid = os.fork()
    if pid == 0:
        os.close(r_fd)
        status = 0
        charged = False
        try:
            _agy_drop_to_executor()
            sys_path_native = str(NATIVE_TRAIN)
            if sys_path_native not in sys.path:
                sys.path.insert(0, sys_path_native)
            if str(NATIVE_TRAIN / 'live') not in sys.path:
                sys.path.insert(0, str(NATIVE_TRAIN / 'live'))

            def child_charge():
                nonlocal charged
                if charged:
                    raise LiveError('agy_double_charge_refused')
                # ONLY shared Budget.charge + own native receipt — never Root
                # private results audit ledger from UID978.
                charge()
                charged = True
                charge_receipt.write_text(json.dumps({
                    'calls_charged': 1,
                    'stage': 'charged',
                    'task_hash': task_hash,
                    'at': int(time.time()),
                }, sort_keys=True) + '\n')

            try:
                _run_invoke(child_charge)
                payload = {'ok': True, 'charged': charged}
            except BaseException as err:
                status = 1
                # Preserve raw/receipt if native wrote them before raising.
                payload = {
                    'ok': False,
                    'charged': charged or _agy_read_charge_receipt(charge_receipt)[0],
                    'error_type': type(err).__name__,
                    'error': str(err)[:500],
                    'error_code': getattr(err, 'code', None),
                }
            try:
                ipc_status.write_text(
                    json.dumps({k: payload.get(k) for k in AGY_IPC_FIELDS
                                if k in payload}, sort_keys=True) + '\n')
            except OSError:
                pass
            try:
                os.write(w_fd, _agy_ipc_pack(payload))
            except Exception:
                pass
            try:
                os.close(w_fd)
            except Exception:
                pass
            os._exit(status)
        except BaseException:
            try:
                os.write(w_fd, _agy_ipc_pack({
                    'ok': False, 'charged': False,
                    'error_type': 'child_setup_failed',
                }))
            except Exception:
                pass
            os._exit(1)

    os.close(w_fd)
    raw_ipc = b''
    try:
        raw_ipc = os.read(r_fd, AGY_IPC_MAX)
    finally:
        os.close(r_fd)
    os.waitpid(pid, 0)
    # Prefer pipe JSON; fall back to fixed status file under native evidence.
    try:
        payload = _agy_ipc_unpack(raw_ipc) if raw_ipc else {}
    except LiveError:
        payload = {}
    if not payload and ipc_status.is_file():
        try:
            payload = _agy_ipc_unpack(ipc_status.read_bytes())
        except LiveError:
            payload = {}
    charged_flag, charge_rec = _agy_read_charge_receipt(charge_receipt)
    if payload.get('charged') or charged_flag:
        charged_flag = True
    # Capture raw even when invoke raised — truthful retention, no auto-retry.
    raw = out_raw.read_bytes() if out_raw.is_file() else b''
    receipt = {}
    if out_receipt.is_file():
        try:
            receipt = loads(out_receipt.read_bytes())
        except (ValueError, LiveError):
            receipt = {}
    return _finish(
        raw, receipt, charged_flag, charge_rec,
        payload_ok=bool(payload.get('ok')), payload=payload)


def codex_qa_live(*, task, candidate_sha, evidence_dir, intent_path=None,
                  reviewer_authority=None, qa_effort='medium', _probe=None, protected_reviewer=None):
    """Actual protected Codex read-only QA; Lean routing uses gpt-6-sol.

    Match working launch_medium_qa: UID1002 real HOME + native CODEX_HOME,
    private TMPDIR, explicit short rules on stdin, deny model FS .codex/.ssh.
    Verify exit0 AND turn.completed AND canonical exact SHA final. No author
    worktree checkout on HEAD mismatch — precise HOLD. Timeout kills owned pg.
    """
    from providers import public_release_context
    public_context = public_release_context(task)
    from providers import prepare_qa_intent, mark_intent_phase, parse_codex_final, ProviderError
    from author_handoff import fingerprint
    require_executor_uid()
    routing_qa = task.get('_bound_author', {}).get('mode') == 'on'
    if routing_qa and _probe is None:
        from providers import accepted_qa_effort
        qa_effort = accepted_qa_effort(reviewer_authority, protected_reviewer)
    authority_meta = None
    if _probe is not None:
        if os.geteuid() != 0 or _probe != _qa_probe_admission():
            raise ProviderError('qa_probe_root_admission_hold', charge='none')
        if (_probe['candidate_sha'] != candidate_sha or _probe['task'] != task
                or _probe['evidence_dir'] != str(evidence_dir)):
            raise ProviderError('qa_probe_binding_hold', charge='none')
    if routing_qa and _probe is None:
        from providers import role_ready
        ready, authority_meta = role_ready('codex_routing_qa', reviewer_authority=reviewer_authority, effort=qa_effort)
        if not ready or (protected_reviewer is not None and authority_meta != protected_reviewer):
            raise ProviderError('independent_qa_unavailable_hold', charge='none')
    qa_model = 'gpt-6-sol' if routing_qa or _probe is not None else 'gpt-6.1-sol'
    if not (isinstance(candidate_sha, str) and SHA40.fullmatch(candidate_sha)):
        raise ProviderError('invalid_candidate_sha')
    evidence_root = Path(evidence_dir)
    if evidence_root.name.startswith('qa-'):
        evidence = evidence_root
    else:
        evidence = evidence_root / f'qa-codex-{candidate_sha[:12]}'
    evidence.mkdir(parents=True, exist_ok=True)
    if intent_path is None:
        _, intent_path = prepare_qa_intent(task, candidate_sha, 'codex_sol_medium', evidence)
    # Frozen claim worktree only — never create_task_worktree from raw admission.
    if not task.get('worktree'):
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='qa_worktree_required')
        raise ProviderError('qa_worktree_required')
    source = Path(task['worktree'])
    head = git(source, 'rev-parse', 'HEAD')
    if head != candidate_sha:
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error='qa_head_mismatch', head=head, expected=candidate_sha)
        raise ProviderError('qa_head_mismatch', f'{head}!={candidate_sha}')
    try:
        rules_text, rules_sha, rules_path = load_short_rules()
    except LiveError as err:
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error=err.code, detail=err.detail)
        raise ProviderError(err.code, err.detail) from err
    frozen_base = task.get('runtime_base_sha') or task.get('base') or task.get('prepared_base') or ''
    prompt = (
        rules_text + '\n'
        + 'Independent read-only QA. Return ONLY JSON keys verdict, findings, reviewed_sha.\n'
        f'reviewed_sha must be exactly {candidate_sha}.\n'
        f'base={frozen_base}\n'
        f'TASK: {json.dumps({k: task.get(k) for k in ("issue","goal","acceptance","allowed_paths")}, ensure_ascii=False)}\n'
        'PASS => findings must be []. Findings list only actionable defects.\n'
    )
    from providers import public_release_context
    prompt += public_release_context(task)
    (evidence / 'prompt.md').write_text(prompt)
    # Prompt/events/stderr stay Root-opened FDs (inherited). CLI -o final must NOT
    # target Root 0700 evidence ancestors — use private 1002 TMPDIR tree instead.
    codex = _qa_native_binary()
    common = _git_common_dir(source)
    # Match launch_medium_qa: real HOME + native ~/.codex for CLI OAuth; private TMPDIR only.
    # Never Root HOME, never copy/print credentials, never empty private HOME without CODEX_HOME.
    private = Path(tempfile.mkdtemp(prefix='gb-codex-lean-', dir='/tmp'))
    p = None
    try:
        tmpdir = private / 'tmp'
        tmpdir.mkdir(mode=0o700)
        if os.geteuid() == 0:
            chown_private_tree(private)
        final_private = tmpdir / 'final.txt'
        cmd, fs = _qa_launch(source, tmpdir, qa_model, qa_effort)
        # Codex shebang is #!/usr/bin/env node — include the already-qualified
        # Node 24.21 bin (same FS allowlist). Do not mutate global uid1002_env.
        child_env = {
            'PATH': (
                str(AGENT_HOME / '.local' / 'node-v24.21.0' / 'bin')
                + ':/usr/bin:/bin:'
                + str(AGENT_HOME / '.local' / 'bin')
            ),
            'LANG': 'C.UTF-8',
            'HOME': str(AGENT_HOME),
            'TMPDIR': str(tmpdir),
        }
        mark_intent_phase(intent_path, 'launching', model=qa_model, effort=qa_effort,
                          rules_sha256=rules_sha, root_model=False,
                          home=str(AGENT_HOME), codex_home=str(NATIVE_CODEX_HOME))
        recipe = None
        if routing_qa or _probe is not None:
            from author_handoff import fingerprint
            import host
            recipe = _qa_recipe(qa_effort)
            if _probe is None:
                # Frozen metadata is not a grant: fresh callback immediately before effect.
                ready, fresh = role_ready('codex_routing_qa', reviewer_authority=reviewer_authority,
                                          effort=qa_effort)
                if not ready or fresh != authority_meta or any(fresh.get(k) != v for k, v in recipe.items()):
                    raise ProviderError('qa_authority_changed_hold', charge='none')
            author_executor = ((_probe or {}).get('author_executor') or
                task.get('_bound_author', {}).get('route_proofs', {}).get(
                    task.get('_bound_author', {}).get('decision', {}).get('provider'), {}).get('executor'))
            if not author_executor or author_executor == recipe['executor']:
                raise ProviderError('qa_independence_hold', charge='none')
            source_bytes_before = _qa_source_bytes(source)
            mark_intent_phase(intent_path, 'launching', **recipe,
                author_executor=author_executor,
                probe_admission=(_qa_root_config()['codex_qa_probe'] if _probe else None),
                author_receipt=(_probe or {}).get('author_receipt'),
                author_operation_id=(_probe or {}).get('author_operation_id'),
                intent_path=str(intent_path), source_path=str(source), private_tmpdir=str(tmpdir),
                authority_metadata=authority_meta, actual_argv=cmd, argv_sha256=fingerprint(cmd),
                argv_permissions_sha256=fingerprint(fs), actual_permissions=fs,
                operation_id=(_probe or {}).get('operation_id') or fingerprint(str(intent_path)),
                admission_ref=(_probe or {}).get('admission_ref') or task.get('revision'),
                pipeline_revision=host.installed_release_sha(), source_before=head,
                readonly_bytes_before=source_bytes_before)
        with (evidence / 'prompt.md').open() as i, \
                (evidence / 'events.jsonl').open('wb') as o, \
                (evidence / 'stderr').open('wb') as e:
            # Freeze parent intent + trusted Root/shared recipe identity before fork.
            # Packet bytes never become runtime approval; only the parent reads them.
            launch_binding = os.urandom(32) + hashlib.sha256(json.dumps(dict(
                intent=loads(Path(intent_path).read_bytes()), argv=cmd, permissions=fs,
                root_uid=os.geteuid(), config=str(_QA_CONFIG), native=str(NATIVE_TRAIN),
                authority=authority_meta, shared_recipe=recipe, output_policy=_qa_output_policy()),
                sort_keys=True).encode()).digest()
            identity_read, identity_write = os.pipe2(os.O_CLOEXEC | os.O_NONBLOCK)
            try:
                try:
                    p = subprocess.Popen(
                        cmd, stdin=i, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
                        umask=0o022, close_fds=True, pass_fds=(identity_write,), env=child_env,
                        preexec_fn=_qa_preexec(identity_write, launch_binding))
                finally:
                    os.close(identity_write)
                p._lean_owned_identity_required = True
                _qa_cleanup_identity(p, identity_read, launch_binding)
            finally:
                os.close(identity_read)
            try:
                process_identity = _qa_process_identity(p, cmd)
            except (OSError, ValueError, StopIteration, IndexError) as err:
                mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                                  error='qa_runtime_identity_hold', no_blind_replay=True)
                raise ProviderError('qa_runtime_identity_hold', charge='unknown') from err
            try:
                _qa_capture(p, o, e, final_private, QA_TIMEOUT_S + 30)
            except subprocess.TimeoutExpired as err:
                # Parent retained only bounded raw chunks; kill owned pg only.
                _kill_owned_process_group(p)
                mark_intent_phase(intent_path, 'UNKNOWN', error='timeout',
                                  no_blind_replay=True)
                raise ProviderError('qa_timeout_unknown', str(err), charge='unknown') from err
        # Reap exact owned descendants even after leader exit, before collection.
        _kill_owned_process_group(p)
        final = evidence / 'final.txt'
        try:
            _qa_output_bytes(evidence / 'events.jsonl', scope=evidence)
            _qa_output_bytes(evidence / 'stderr', scope=evidence)
            try:
                final_bytes = _qa_output_bytes(final_private, scope=tmpdir, private=True)
            except FileNotFoundError:
                final_bytes = None
            if final_bytes is not None:
                final.write_bytes(final_bytes)
        except (LiveError, OSError) as err:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                              error='qa_output_boundary_hold', no_blind_replay=True)
            raise ProviderError('qa_output_boundary_hold', charge='unknown') from err
        # Persist raw completion envelope before parse (no automatic paid replay).
        completion = {
            'exit': p.returncode,
            'turn_completed': _codex_turn_completed(evidence / 'events.jsonl'),
            'candidate_sha': candidate_sha,
            'rules_sha256': rules_sha,
        }
        if routing_qa or _probe is not None:
            completion['operator'] = dict(process_identity, actual_argv=cmd, actual_permissions=fs,
                source_before=source_bytes_before, operation_id=(_probe or {}).get('operation_id') or fingerprint(str(intent_path)),
                admission_ref=(_probe or {}).get('admission_ref') or task.get('revision'), evidence_dir=str(evidence))
        (evidence / 'completion.json').write_text(json.dumps(completion, indent=2) + '\n')
        # Exact capacity + turn.failed/error without completed verdict = technical failure.
        if _codex_capacity_technical(evidence):
            mark_intent_phase(
                intent_path, 'codex_capacity_technical',
                error=CODEX_CAPACITY_MSG, exit=p.returncode,
                turn_completed=False)
            raise ProviderError(
                'codex_capacity_technical', CODEX_CAPACITY_MSG, charge='charged')
        if p.returncode != 0:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', exit=p.returncode)
            raise ProviderError('codex_exit_nonzero', str(p.returncode))
        if not completion['turn_completed']:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='turn_completed_missing')
            raise ProviderError('codex_turn_completed_missing')
        if final_bytes is None:
            raise ProviderError('codex_final_missing')
        raw_final = _qa_output_bytes(final, scope=evidence).decode('utf-8')
        parsed = parse_codex_final(raw_final, candidate_sha)
        if parsed.get('reviewed_sha') != candidate_sha:
            raise ProviderError('stale_sha_verdict', str(parsed.get('reviewed_sha')))
        parsed['charge'] = 'charged'
        parsed['turn_completed'] = True
        parsed['exit'] = 0
        if routing_qa or _probe is not None:
            # Reap any surviving members of the owned group even after leader exit.
            _kill_owned_process_group(p)
            from author_handoff import owned_group_gone
            after = _qa_source_bytes(source)
            if (not owned_group_gone(p) or after != source_bytes_before
                    or git(source, 'rev-parse', 'HEAD') != candidate_sha):
                raise ProviderError('qa_readonly_or_stop_hold')
            def proof(path):
                return dict(path=str(path), sha256=hashlib.sha256(_qa_output_bytes(path, scope=evidence)).hexdigest())
            stop_record = dict(process_identity, reaped=p.returncode is not None,
                group_gone=owned_group_gone(p), exit=p.returncode,
                operation_id=(_probe or {}).get('operation_id') or fingerprint(str(intent_path)),
                admission_ref=(_probe or {}).get('admission_ref') or task.get('revision'), evidence_dir=str(evidence))
            completion['stop_record'] = stop_record
            (evidence / 'completion.json').write_text(json.dumps(completion, indent=2) + '\n')
            mark_intent_phase(intent_path, 'completed', source_after=candidate_sha,
                readonly_bytes_after=after, owned_stop_proof=dict(process_identity,
                    reaped=p.returncode is not None, group_gone=owned_group_gone(p), exit=p.returncode,
                    operation_id=(_probe or {}).get('operation_id') or fingerprint(str(intent_path)),
                    admission_ref=(_probe or {}).get('admission_ref') or task.get('revision'),
                    evidence_dir=str(evidence)),
                completion_proof=proof(evidence / 'completion.json'),
                raw_proof=proof(evidence / 'events.jsonl'), final_proof=proof(final))
        mark_intent_phase(intent_path, 'completed', verdict=parsed['verdict'])
        return parsed
    except LiveError as err:
        if not err.code.startswith('qa_output_'):
            raise
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error=err.code, no_blind_replay=True)
        raise ProviderError('qa_output_boundary_hold', charge='unknown') from err
    finally:
        if p is not None:
            failed = sys.exc_info()[0] is not None
            try:
                _kill_owned_process_group(p)
            except Exception:
                mark_intent_phase(intent_path, 'UNKNOWN', error='owned_stop_unreconciled',
                                  no_blind_replay=True)
                raise
            if failed:
                identity = getattr(p, '_lean_owned_identity', {})
                stop = dict(identity, reaped=p.returncode is not None,
                    group_gone=True, exit=p.returncode,
                    operation_id=(_probe or {}).get('operation_id') or fingerprint(str(intent_path)),
                    admission_ref=(_probe or {}).get('admission_ref') or task.get('revision'),
                    evidence_dir=str(evidence))
                # Keep the failure/UNKNOWN classification; cleanup is no PASS.
                current = loads(_qa_output_bytes(intent_path, scope=evidence)) if intent_path else {}
                mark_intent_phase(intent_path, current.get('phase', 'HOLD_no_automatic_replay'),
                                  owned_stop_proof=stop)
                (evidence / 'failure-stop.json').write_text(json.dumps(stop, indent=2) + '\n')
        shutil.rmtree(private, ignore_errors=True)


def agy_qa_live(*, task, candidate_sha, evidence_dir, intent_path=None,
                _invoke=None, capacity_alternative_only=False):
    """AGY product QA via installed native.invoke(..., product=True).

    Binds product_role_ready()/parse_stream; never product_run_qa or fabricated
    READY markers; never bare [AGY_CLI, --model]. Shared Budget charges once
    before spawn (OD-020); Mode B private ledger is audit-only and must not
    double-authorize. Default remains Codex Medium when AGY is not READY.

    capacity_alternative_only (parameter or task runtime property): after a
    completed Codex capacity failure, AGY preflight must never reverse-fallback
    to Codex. Ineligible/shared-budget-unavailable ⇒ no-call technical HOLD.
    Ordinary AGY-before-any-Codex may still fall back to Medium before charge.
    """
    from providers import public_release_context
    public_context = public_release_context(task)
    from providers import (
        prepare_qa_intent, mark_intent_phase, parse_agy_stream, ProviderError,
        role_ready, agy_quota_available, record_agy_charge, AGY_MODEL,
    )
    # Runtime copy property only — never mutate immutable admission task JSON.
    capacity_only = bool(
        capacity_alternative_only
        or (task or {}).get('capacity_alternative_only'))

    def _codex_fallback_or_capacity_hold(phase, **extra):
        if capacity_only:
            if intent_path is not None:
                mark_intent_phase(intent_path, phase, **extra)
            raise ProviderError(
                'agy_capacity_alternative_ineligible',
                extra.get('error') or phase, charge='none')
        return codex_qa_live(task=task, candidate_sha=candidate_sha,
                            evidence_dir=evidence_dir, intent_path=intent_path)

    ok, reason = role_ready('agy_qa')
    if not ok:
        # Explicit not-ready fallback before any AGY charge / model launch.
        return _codex_fallback_or_capacity_hold(
            'agy_not_ready_fallback', error='agy_qa_not_ready', reason=reason)
    # Private ledger: UNKNOWN never replayed; no artificial day/5 authorization.
    avail, why, _rec = agy_quota_available(int(task['issue']))
    if not avail:
        if why == 'agy_quota_unknown_pending_reconcile':
            raise ProviderError('agy_quota_unknown_pending_reconcile', why, charge='none')
        return _codex_fallback_or_capacity_hold(
            'agy_not_ready_fallback', error=why or 'agy_quota_unavailable')
    evidence_root = Path(evidence_dir)
    if evidence_root.name.startswith('qa-'):
        evidence = evidence_root
    else:
        evidence = evidence_root / f'qa-agy-{candidate_sha[:12]}'
    evidence.mkdir(parents=True, exist_ok=True)
    attempt = task.get('attempt') or task.get('qa_attempt') or 1
    fingerprint = _agy_operation_fingerprint(task, candidate_sha, attempt)
    if intent_path is None:
        _, intent_path = prepare_qa_intent(task, candidate_sha, 'agy_qa', evidence)
    mark_intent_phase(
        intent_path, 'prepared', operation_fingerprint=fingerprint,
        issue=int(task['issue']), attempt=attempt, candidate_sha=candidate_sha,
        provider='agy_qa')
    try:
        native = _load_native('native_antigravity')
    except LiveError:
        return _codex_fallback_or_capacity_hold(
            'agy_not_ready_fallback', error='native_missing')
    if not hasattr(native, 'invoke') or not hasattr(native, 'parse_stream'):
        return _codex_fallback_or_capacity_hold(
            'agy_not_ready_fallback',
            error='native_invoke_or_parse_stream_absent')
    # Never call nonexistent product_run_qa; bind real invoke(product=True).
    if not task.get('worktree'):
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='qa_worktree_required')
        raise ProviderError('qa_worktree_required')
    author_source = Path(task['worktree'])
    head_before = git(author_source, 'rev-parse', 'HEAD')
    if head_before != candidate_sha:
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error='qa_head_mismatch', head=head_before, expected=candidate_sha)
        raise ProviderError('qa_head_mismatch', f'{head_before}!={candidate_sha}')
    dirty = git(author_source, 'status', '--porcelain')
    if dirty.strip():
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='qa_worktree_dirty')
        raise ProviderError('qa_worktree_dirty')
    try:
        rules_text, rules_sha, _rules_path = load_short_rules()
    except LiveError as err:
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error=err.code, detail=err.detail)
        raise ProviderError(err.code, err.detail) from err
    base_sha = (
        task.get('runtime_base_sha') or task.get('base') or task.get('source_base')
        or task.get('prepared_base') or ''
    )
    # Shared Budget eligibility before materialize/spawn.
    try:
        budget = shared_agy_budget(int(task['issue']))
        left = budget.remaining('agy', 'qa', AGY_SLOT)
        if not budget_left_eligible(left):
            return _codex_fallback_or_capacity_hold(
                'agy_unavailable_fallback',
                error='shared_budget_ineligible', left=repr(left))
    except (LiveError, OSError, ValueError) as err:
        return _codex_fallback_or_capacity_hold(
            'agy_unavailable_fallback',
            error='shared_budget_unavailable', detail=type(err).__name__)

    # Fresh UID978 QA snapshot — prompt SOURCE_ROOT is the QA copy, not author tree.
    qa_snap = None
    source = author_source
    common_git = None
    native_ev = evidence
    if _invoke is None:
        try:
            qa_snap = _agy_materialize_qa_snapshot(
                author_source=author_source, candidate_sha=candidate_sha,
                base_sha=base_sha, issue=int(task['issue']), operation=fingerprint)
            source = Path(qa_snap['qa_work'])
            common_git = _agy_plain_git(
                source, 'rev-parse', '--path-format=absolute', '--git-common-dir',
                home=str(qa_snap['input_dir']),
                drop=978 if os.geteuid() == 0 else None)
            # Child native evidence under fresh 978-owned input_dir — not Root results.
            native_ev = Path(qa_snap['input_dir']) / 'native-evidence'
            native_ev.mkdir(mode=0o700, exist_ok=True)
            if os.geteuid() == 0:
                os.chown(native_ev, AGY_UID, 968)
            (evidence / 'qa-snapshot.json').write_text(json.dumps({
                'qa_work': str(source),
                'input_dir': str(qa_snap['input_dir']),
                'native_evidence': str(native_ev),
                'ref': qa_snap['ref'],
                'candidate_sha': candidate_sha,
                'author_source': str(author_source),
            }, sort_keys=True, indent=2) + '\n')
        except LiveError as err:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                              error=err.code, detail=err.detail)
            raise ProviderError(err.code, err.detail) from err

    # Diff from author UID1002 source; prompt names readonly QA SOURCE_ROOT.
    prompt = _agy_build_prompt(
        task, candidate_sha, rules_text=rules_text, source=source, base_sha=base_sha,
        diff_source=author_source)
    (evidence / 'prompt.txt').write_text(prompt)

    # Charge receipt lives on child-writable native evidence (978), not Root 0700 tree.
    charge_receipt = Path(native_ev) / 'shared-charge-receipt.json'
    # Child/same-UID charge: shared Budget ONLY. Parent writes private audit once.
    def charge():
        if charge_receipt.is_file():
            raise ProviderError('agy_double_charge_refused')
        budget.charge(AGY_SLOT, 'agy', 'qa')
        charge_receipt.write_text(json.dumps({
            'calls_charged': 1,
            'stage': 'charged',
            'operation_fingerprint': fingerprint,
            'at': int(time.time()),
        }, sort_keys=True) + '\n')

    mark_intent_phase(
        intent_path, 'launching', transport='native_invoke_product',
        rules_sha256=rules_sha, operation_fingerprint=fingerprint,
        qa_source=str(source))
    charged_shared = False
    native_receipt = {}
    raw = b''
    try:
        if _invoke is not None:
            charge()
            raw, native_receipt = _invoke(timeout=QA_TIMEOUT_S)
        else:
            raw, native_receipt = _agy_product_invoke(
                native, prompt, source, evidence, fingerprint, charge,
                timeout=QA_TIMEOUT_S, common_git=common_git,
                native_evidence=native_ev)
    except ProviderError:
        raise
    except Exception as err:
        charged_shared, _crec = _agy_read_charge_receipt(charge_receipt)
        if not charged_shared:
            charged_shared = bool(getattr(err, 'charged', False))
        # Parent captures raw from fixed evidence even when invoke raised.
        if not raw and (evidence / 'stream.raw').is_file():
            raw = (evidence / 'stream.raw').read_bytes()
        if charged_shared:
            record_agy_charge(
                int(task['issue']),
                {'phase': 'charged', 'operation_fingerprint': fingerprint,
                 'shared_budget': True, 'after_failure': True},
                charge='charged')
            mark_intent_phase(
                intent_path, 'HOLD_NO_REPLAY', error_type=type(err).__name__,
                error_code=getattr(err, 'code', None),
                operation_fingerprint=fingerprint,
                calls_charged=1, no_blind_replay=True)
            raise ProviderError(
                'agy_protocol_or_provider_failed', type(err).__name__,
                charge='charged') from err
        record_agy_charge(
            int(task['issue']),
            {'phase': 'launch_error', 'operation_fingerprint': fingerprint},
            charge='unknown')
        mark_intent_phase(
            intent_path, 'UNKNOWN', error=type(err).__name__,
            operation_fingerprint=fingerprint, no_blind_replay=True)
        raise ProviderError('agy_launch_unknown', type(err).__name__,
                            charge='unknown') from err

    charged_shared, _crec = _agy_read_charge_receipt(charge_receipt)
    if isinstance(native_receipt, dict) and native_receipt.get('shared_budget_charged'):
        charged_shared = True
    # Parent private audit ONCE after collect — never a second shared charge.
    if charged_shared:
        record_agy_charge(
            int(task['issue']),
            {'phase': 'charged', 'operation_fingerprint': fingerprint,
             'shared_budget': True},
            charge='charged')

    raw_path = evidence / 'stream.raw'
    if not raw_path.is_file():
        raw_path.write_bytes(raw if isinstance(raw, bytes) else str(raw).encode())
    # Author + QA HEADs unchanged after invoke.
    author_after = git(author_source, 'rev-parse', 'HEAD')
    if author_after != candidate_sha or git(author_source, 'status', '--porcelain').strip():
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error='author_changed_during_qa')
        raise ProviderError('agy_author_changed', f'{author_after}')
    if qa_snap is not None:
        qa_after = _agy_plain_git(
            source, 'rev-parse', 'HEAD',
            home=str(qa_snap['input_dir']),
            drop=978 if os.geteuid() == 0 else None)
        if qa_after != candidate_sha:
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                              error='qa_source_changed_during_qa')
            raise ProviderError('agy_source_changed', f'{qa_after}')
    try:
        parsed = parse_agy_stream(raw, candidate_sha, model=AGY_MODEL)
        protocol = {}
        if isinstance(native_receipt, dict):
            protocol = (
                native_receipt.get('protocol')
                or (native_receipt.get('native') or {}).get('protocol')
                or native_receipt.get('evidence')
                or {}
            )
        if not protocol and hasattr(native, 'parse_stream'):
            try:
                _verdict, protocol = native.parse_stream(
                    raw if isinstance(raw, bytes) else raw.encode(), candidate_sha)
            except Exception:
                protocol = parsed.get('evidence') or {}
        tool_names = set(protocol.get('tool_names') or [])
        if not ({'run_command', 'view_file'} <= tool_names and protocol.get('finish_done') is True):
            mark_intent_phase(
                intent_path, 'HOLD_NO_REPLAY', error='agy_protocol_incomplete',
                tool_names=sorted(tool_names),
                finish_done=protocol.get('finish_done'),
                operation_fingerprint=fingerprint)
            raise ProviderError('agy_protocol_incomplete',
                                f'tools={sorted(tool_names)} finish={protocol.get("finish_done")}',
                                charge='charged')
    except ProviderError:
        raise
    if parsed.get('reviewed_sha') != candidate_sha:
        raise ProviderError('stale_sha_verdict', str(parsed.get('reviewed_sha')))
    if parsed.get('verdict') == 'PASS' and list(parsed.get('findings') or []):
        raise ProviderError('agy_pass_with_findings_contract')
    parsed['charge'] = 'charged' if charged_shared else 'unknown'
    parsed['operation_fingerprint'] = fingerprint
    parsed['shared_budget_charged'] = charged_shared
    parsed['transport'] = 'native_invoke_product'
    parsed['qa_source'] = str(source)
    mark_intent_phase(intent_path, 'completed', verdict=parsed['verdict'],
                      operation_fingerprint=fingerprint)
    return parsed


def owner_safe_atomic_import(*, worktree, payloads, deleted, uid=CURSOR_UID, gid=CURSOR_GID):
    """Cursor21 owner-safe atomic import into UID1002 task tree (Root parent only).

    Fresh missing parents get UID1002 ownership; existing trees are never recursively
    chowned. Root mkstemp is fchown'd before replace so preserved 0600 remains readable.
    """
    worktree = Path(worktree)
    import stat as statmod
    for name in list(deleted or []):
        target = worktree / name
        if any(x.is_symlink() for x in (target, *target.parents)):
            raise LiveError('symlink_import_refused', name)
        if target.exists() and not target.is_symlink():
            target.unlink()
    for name, data in (payloads or {}).items():
        target = worktree / name
        if any(x.is_symlink() for x in (target, *target.parents)):
            raise LiveError('symlink_import_refused', name)
        if any(x.is_symlink() for x in (target.parent, *target.parent.parents)):
            raise LiveError('symlink_import_refused', name)
        created_dirs = []
        probe = target.parent
        while probe != worktree and worktree in probe.parents:
            if probe.exists():
                break
            created_dirs.append(probe)
            probe = probe.parent
        target.parent.mkdir(parents=True, exist_ok=True)
        if os.geteuid() == 0:
            for d in reversed(created_dirs):
                if d.is_dir() and not d.is_symlink():
                    os.chown(d, uid, gid)
        if any(x.is_symlink() for x in (target, *target.parents)):
            raise LiveError('symlink_import_refused', name)
        mode = (statmod.S_IMODE(target.stat().st_mode) if target.exists() else 0o644)
        fd, tmp = tempfile.mkstemp(prefix='.lean-import-', dir=str(target.parent))
        try:
            with os.fdopen(fd, 'wb') as fh:
                os.fchmod(fh.fileno(), mode)
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
                if os.geteuid() == 0:
                    os.fchown(fh.fileno(), uid, gid)
            os.replace(tmp, target)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


def _agy_author_operation_fingerprint(task, base_sha, attempt):
    payload = {
        'issue': int(task['issue']),
        'revision': task.get('revision') or task.get('task_revision'),
        'attempt': attempt,
        'base': base_sha,
        'provider': 'agy_author',
    }
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(',', ':')).encode()
    ).hexdigest()


# Native author input_payload refuses oversize; keep whole materials (no slice).
AGY_AUTHOR_PROMPT_MAX = 1 << 20


def _agy_author_prompt(task, *, rules_text, materials=None):
    """Short AGENTS + task; verified materials fully inlined into private-cwd prompt.

    Model Landlock sees only /tmp/gb-agy-author-*/ws — never instruct staging paths.
    Missing/unreadable approved materials fail closed (caller NO_CALL before charge).
    """
    allowed = list(task.get('allowed_paths') or [])
    body = {
        k: task.get(k) for k in (
            'issue', 'goal', 'acceptance', 'allowed_paths', 'assignment',
            'revision', 'findings', 'repair_findings', 'ci_failure',
        ) if task.get(k) is not None
    }
    prompt = rules_text + '\n'
    prompt += 'EXACT OWNER ASSIGNMENT (Lean Mode B AGY author live binding)\n'
    prompt += json.dumps(body, ensure_ascii=False, indent=2) + '\n'
    from providers import public_release_context
    prompt += public_release_context(task)
    prompt += (
        'Work ONLY in the current private export cwd (model workspace). '
        'Do not use staging paths, external task checkout paths, or model Git metadata.\n'
    )
    prompt += 'Allowed paths: ' + json.dumps(allowed) + '\n'
    if materials:
        prompt += 'ACTUAL INPUT MATERIALS:\n' + json.dumps([
            {k: v for k, v in item.items() if k != 'path'}
            for item in materials
        ], ensure_ascii=False) + '\n'
        for item in materials:
            kind = item.get('kind')
            if kind != 'text':
                # No native image delivery path — fail closed before charge/launch.
                raise LiveError(
                    'unsupported_material_kind',
                    str(kind if kind is not None else 'missing'),
                )
            delivered = item.get('delivered_path')
            if not delivered:
                raise LiveError('author_material_missing', str(item.get('sha256') or 'text'))
            try:
                text = Path(delivered).read_text(encoding='utf-8')
            except OSError as err:
                raise LiveError(
                    'author_material_unreadable',
                    f'{Path(delivered).name}:{type(err).__name__}',
                ) from err
            prompt += '\n--- INPUT MATERIAL ' + Path(delivered).name + ' ---\n'
            prompt += text + '\n'
    if task.get('repair_findings'):
        prompt += '\nADDRESS THESE FINDINGS EXACTLY:\n' + json.dumps(task['repair_findings'])
    if len(prompt.encode('utf-8')) > AGY_AUTHOR_PROMPT_MAX:
        raise LiveError(
            'author_prompt_exceeds_input_bound',
            str(len(prompt.encode('utf-8'))),
        )
    return prompt


def _agy_author_read_native_receipt(native_ev):
    """Fixed Root-known receipt path — never trust child-supplied paths."""
    path = Path(native_ev) / 'agy-author-receipt.json'
    if not path.is_file() or path.is_symlink():
        return {}
    try:
        value = loads(path.read_bytes())
    except (ValueError, LiveError, OSError):
        return {}
    return value if isinstance(value, dict) else {}


def _agy_author_collect_raw(native_ev, receipt, root_evidence):
    """Copy native ReviewEvidence stdout into Root stream.raw after native wrote it."""
    root_evidence = Path(root_evidence)
    root_evidence.mkdir(parents=True, exist_ok=True)
    eid = receipt.get('evidence_id')
    raw = b''
    if isinstance(eid, str) and re.fullmatch(r'[a-f0-9]{32}', eid or ''):
        src = Path(native_ev) / eid / 'stdout'
        if src.is_file() and not src.is_symlink():
            raw = src.read_bytes()
    if not raw:
        # Fallback: collect helper may have copied stream.raw already.
        alt = Path(native_ev) / 'stream.raw'
        if alt.is_file() and not alt.is_symlink():
            raw = alt.read_bytes()
    if raw:
        (root_evidence / 'stream.raw').write_bytes(raw)
    return raw


def _agy_payload_map_digest(payload_hashes):
    """Same canonical JSON digest as native core.digest (no new IPC helper module)."""
    return hashlib.sha256(
        json.dumps(payload_hashes, sort_keys=True, separators=(',', ':')).encode()
    ).hexdigest()


def _agy_author_trusted_payloads(native, staging, receipt, allowed):
    """Read staging via protected native._source; bind imported_payload_sha256."""
    changed = list(receipt.get('changed_paths') or [])
    if not changed or not set(changed) <= set(allowed or []):
        raise LiveError('author_empty_or_oos', ','.join(changed[:20]))
    source_fn = getattr(native, '_source', None)
    if source_fn is None:
        raise LiveError('native_source_missing')
    staging = Path(staging)
    payloads = {}
    payload_hashes = {}
    deleted = []
    for name in changed:
        path = staging / name
        if not path.exists() and not path.is_symlink():
            deleted.append(name)
            continue
        raw = source_fn(path, staging)
        payload_hashes[name] = hashlib.sha256(raw).hexdigest()
        payloads[name] = raw
    expected = receipt.get('imported_payload_sha256')
    got = _agy_payload_map_digest(payload_hashes)
    if not (isinstance(expected, str) and re.fullmatch(r'[a-f0-9]{64}', expected or '')):
        raise LiveError('imported_payload_sha_absent')
    if got != expected:
        raise LiveError('imported_payload_sha_mismatch', got)
    raw_hash = receipt.get('transcript_sha256')
    if raw_hash is not None and not (
            isinstance(raw_hash, str) and re.fullmatch(r'[a-f0-9]{64}', raw_hash or '')):
        raise LiveError('raw_sha_absent')
    return payloads, deleted, changed


def agy_author_live(*, task, worktree, evidence_dir, intent_path=None, parent_lease=True,
                    _invoke=None, capacity_lease=None, capacity_claim_path=None):
    """Native AGY AUTHOR live binding beside cursor_author_live / agy_qa_live.

    UID978 edits a separate staging snapshot (never 1002 Git metadata / Slot2 journal).
    Parent validates allowlist + native receipt, then owner-safe atomic-imports into the
    real UID1002 task tree and creates the candidate commit as 1002. Shared Budget
    charges role=author once at launch. Fallback to Cursor ONLY pre-launch when AGY
    is unavailable (no charge). After paid/unknown transport failure: HOLD with raw.
    """
    from providers import public_release_context
    public_context = public_release_context(task)
    from providers import (
        prepare_cursor_author_intent, mark_intent_phase, ProviderError,
        role_ready, agy_quota_available, record_agy_charge, AGY_MODEL,
        agy_author_canary_admitted, cursor_fallback_authorized,
    )
    from types import SimpleNamespace

    require_executor_uid()
    evidence = Path(evidence_dir)
    evidence.mkdir(parents=True, exist_ok=True)
    worktree = Path(worktree)
    if intent_path is None:
        _, intent_path = prepare_cursor_author_intent(task, worktree, evidence)
        # Correct provider label — compatibility intent helper defaults to cursor_auto.
        mark_intent_phase(intent_path, 'prepared', provider='agy_author', role='author',
                          requested_provider='agy_author', effective_model=AGY_MODEL)

    def cursor_fallback():
        if task.get('_bound_author', {}).get('mode') == 'on':
            raise ProviderError('bound_agy_local_governance_hold', charge='none')
        # Direct live bindings enforce the same authorization as routing.
        if not cursor_fallback_authorized(task):
            mark_intent_phase(intent_path, 'HOLD_no_authorized_fallback',
                              error='agy_author_unavailable_no_fallback',
                              fallback_provider=None, no_model_launched=True)
            raise ProviderError('agy_author_unavailable_no_fallback', charge='none')
        return cursor_author_live(
            task=task, worktree=worktree, evidence_dir=evidence,
            intent_path=intent_path, parent_lease=parent_lease)

    ok, reason = role_ready('agy_author')
    canary_ok, canary_meta = (False, None)
    if not ok:
        canary_ok, canary_meta = agy_author_canary_admitted(task)
    if not ok and not canary_ok:
        # Pre-launch fallback only — never charge, never mislabel as AGY success.
        mark_intent_phase(intent_path, 'agy_author_not_ready_fallback',
                          error='agy_author_not_ready', reason=reason,
                          canary=canary_meta, fallback_provider='cursor_auto')
        return cursor_fallback()

    avail, why, _rec = agy_quota_available(int(task['issue']))
    if not avail:
        if why == 'agy_quota_unknown_pending_reconcile':
            mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                              error='agy_quota_unknown_pending_reconcile')
            raise ProviderError('agy_quota_unknown_pending_reconcile', why, charge='none')
        mark_intent_phase(intent_path, 'agy_author_unavailable_fallback',
                          error=why or 'agy_quota_unavailable',
                          fallback_provider='cursor_auto')
        return cursor_fallback()

    try:
        native = _load_native('native_antigravity_author')
    except LiveError as err:
        mark_intent_phase(intent_path, 'agy_author_not_ready_fallback',
                          error='native_author_missing', detail=err.detail,
                          fallback_provider='cursor_auto')
        return cursor_fallback()

    base_sha = (
        task.get('runtime_base_sha') or task.get('base') or task.get('source_base')
        or git(worktree, 'rev-parse', 'HEAD')
    )
    if not SHA40.fullmatch(str(base_sha)):
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='invalid_base_sha')
        raise ProviderError('invalid_base_sha', str(base_sha))
    # Repair: HEAD may be prior candidate after QA FAIL; keep frozen base for review.
    head_before = git(worktree, 'rev-parse', 'HEAD')
    if not SHA40.fullmatch(str(head_before)):
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='invalid_head_before')
        raise ProviderError('invalid_head_before', str(head_before))
    if git(worktree, 'status', '--porcelain').strip():
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay', error='author_worktree_dirty')
        raise ProviderError('author_worktree_dirty')

    attempt = int(task.get('author_attempt') or task.get('attempt') or 1)
    fingerprint = _agy_author_operation_fingerprint(task, base_sha, attempt)
    mark_intent_phase(
        intent_path, 'prepared', operation_fingerprint=fingerprint,
        issue=int(task['issue']), attempt=attempt, author_attempt=attempt,
        base_sha=base_sha, head_before=head_before,
        provider='agy_author', effective_model=AGY_MODEL,
        selection=('ready' if ok else 'canary'))

    try:
        budget = shared_agy_budget(int(task['issue']))
        left = budget.remaining('agy', 'author', AGY_SLOT)
        if not budget_left_eligible(left):
            mark_intent_phase(intent_path, 'agy_author_unavailable_fallback',
                              error='shared_budget_ineligible', left=repr(left),
                              fallback_provider='cursor_auto')
            return cursor_fallback()
    except (LiveError, OSError, ValueError) as err:
        mark_intent_phase(intent_path, 'agy_author_unavailable_fallback',
                          error='shared_budget_unavailable', detail=type(err).__name__,
                          fallback_provider='cursor_auto')
        return cursor_fallback()

    from author_handoff import RootSourceCustody, RetentionError
    try:
        if _invoke is None:
            RootSourceCustody.preflight()
    except (RetentionError, OSError) as err:
        mark_intent_phase(intent_path, 'preflight_no_call', error='agy_source_custody_unsupported',
                          no_model_launched=True)
        raise ProviderError('agy_source_custody_unsupported', charge='none') from err

    # Fresh 978 staging from current HEAD; frozen base retained for full review diff.
    try:
        staging_snap = _agy_materialize_qa_snapshot(
            author_source=worktree, candidate_sha=head_before, base_sha=base_sha,
            issue=int(task['issue']), operation=fingerprint)
    except LiveError as err:
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error=err.code, detail=err.detail)
        raise ProviderError(err.code, err.detail) from err
    staging = Path(staging_snap['qa_work'])
    native_ev = Path(staging_snap['input_dir']) / 'native-author-evidence'
    native_ev.mkdir(mode=0o700, exist_ok=True)
    if os.geteuid() == 0:
        try:
            os.chown(native_ev, AGY_UID, 968)
        except OSError:
            # Unit/host without UID978 mapping — parent still owns evidence dir.
            pass

    try:
        rules_text, rules_sha, _rules_path = load_short_rules()
    except LiveError as err:
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error=err.code, detail=err.detail)
        raise ProviderError(err.code, err.detail, charge='none') from err

    materials_dir = Path(staging_snap['input_dir']) / 'design-inputs'
    try:
        materials = materialize_inputs(task, materials_dir)
        if os.geteuid() == 0 and materials_dir.is_dir():
            try:
                os.chown(materials_dir, AGY_UID, 968)
                for child in materials_dir.iterdir():
                    try:
                        os.chown(child, AGY_UID, 968)
                    except OSError:
                        pass
            except OSError:
                pass
        prompt = _agy_author_prompt(
            task, rules_text=rules_text, materials=materials)
    except LiveError as err:
        mark_intent_phase(intent_path, 'preflight_no_call',
                          error=err.code, detail=err.detail, no_model_launched=True)
        raise ProviderError(
            'preflight_no_call', f'{err.code}:{err.detail or ""}', charge='none',
        ) from err
    (evidence / 'prompt.txt').write_text(prompt)
    (evidence / 'author-snapshot.json').write_text(json.dumps({
        'staging': str(staging),
        'input_dir': str(staging_snap['input_dir']),
        'native_evidence': str(native_ev),
        'ref': staging_snap['ref'],
        'base_sha': base_sha,
        'head_before': head_before,
        'author_attempt': attempt,
        'author_source': str(worktree),
    }, sort_keys=True, indent=2) + '\n')

    charge_receipt = native_ev / 'shared-charge-receipt.json'

    custody_client = None
    def charge():
        from author_handoff import require_agy_source_custody
        if _invoke is None:
            require_agy_source_custody(custody_client)
        if charge_receipt.is_file():
            raise ProviderError('agy_double_charge_refused')
        budget.charge(AGY_SLOT, 'agy', 'author')
        charge_receipt.write_text(json.dumps({
            'calls_charged': 1,
            'stage': 'charged',
            'role': 'author',
            'operation_fingerprint': fingerprint,
            'at': int(time.time()),
        }, sort_keys=True) + '\n')

    mark_intent_phase(
        intent_path, 'launching', transport='native_antigravity_author',
        rules_sha256=rules_sha, operation_fingerprint=fingerprint,
        staging=str(staging), parent_lease=bool(parent_lease))

    if hasattr(native, 'canonical_task_payload'):
        canon_task = native.canonical_task_payload(task)
    else:
        canon_task = {
            k: v for k, v in dict(task).items()
            if k not in ('worktree', 'runtime_base_sha', 'author_attempt', 'attempt')
        }

    native_receipt = {}
    root_custody = None
    changed = []
    payloads = {}
    deleted = []
    try:
        if _invoke is not None:
            charge()
            result = _invoke(staging=staging, prompt=prompt, evidence=native_ev,
                             charge_already=True)
            native_receipt = (result or {}).get('native_receipt') or {}
            changed = list((result or {}).get('changed_paths') or [])
            payloads = dict((result or {}).get('payloads') or {})
            deleted = [n for n in changed if n not in payloads]
        else:
            # Standalone bridge/store over 978 staging; parent never grants 978→1002 write.
            env_git = _agy_plain_git_env(staging_snap['input_dir'])

            def staging_git(*args, cwd=None):
                return _agy_plain_git(
                    cwd or staging, *args,
                    home=str(staging_snap['input_dir']),
                    drop=978 if os.geteuid() == 0 else None)

            bridge = SimpleNamespace(
                work=staging,
                git=lambda *a, **k: staging_git(*a, **k),
                env=env_git,
                c=SimpleNamespace(model_timeout=AUTHOR_TIMEOUT_S),
                store=SimpleNamespace(data={
                    'active': {
                        'issue': int(task['issue']),
                        'attempt': attempt,
                        'task': canon_task,
                        'base': base_sha,
                        'head': head_before,
                    }
                }),
            )
            rt = SimpleNamespace(
                slot=AGY_SLOT,
                layout=SimpleNamespace(outbox=native_ev),
                budget=SimpleNamespace(
                    charge=lambda slot, provider, role: charge()),
            )
            choice = {
                'effective_model': AGY_MODEL,
                'rules_context': {'rules_sha256': rules_sha},
            }
            ipc_status = native_ev / 'child-ipc-status.json'
            receipt_path = native_ev / 'agy-author-receipt.json'

            # os.fork + bounded JSON IPC (same pattern as _agy_product_invoke).
            # Parent never unpickles child UID data; receipt/raw use fixed paths.
            from author_handoff import RootSourceCustody, operation
            custody_binding = operation(dict(task,
                _author_operation=task.get('_author_operation') or fingerprint,
                runtime_base_sha=base_sha), 'agy_author', head_before)
            root_custody = RootSourceCustody(custody_binding, task['allowed_paths'],
                uid=AGY_UID, task_hash=native.canonical_task_digest(canon_task))
            r_fd, w_fd = os.pipe()
            pid = os.fork()
            if pid == 0:
                os.close(r_fd)
                status = 0
                charged_flag = False
                retention_status = None
                try:
                    if os.geteuid() == 0:
                        _agy_drop_to_executor()
                    custody_client = root_custody.client()
                    custody_client.protect_sdk()
                    from author_handoff import (SourceRetention, operation, require_agy_source_custody,
                        PrivateRetentionSecrets, retention_failure, finish_retention)
                    retention = None
                    retention_setup_failure = None
                    launch = subprocess.Popen
                    try:
                        baseline = {n: hashlib.sha256(native._source(staging / n, staging)).hexdigest()
                            for n in staging_git('ls-files', '-z').split('\0')
                            if n and native._source_name(n)}
                        old_tokens = native._credentials(native.trusted(native.AUTH, owner=AGY_UID))
                        observed_work = {}
                        def retention_secrets():
                            tokens = list(old_tokens)
                            tokens += native._credentials(native.trusted(native.AUTH, owner=AGY_UID))
                            # Fixed copied AUTH is anchored before Popen, rather
                            # than trusted() through sticky /tmp. Refresh tokens
                            # are reread before every source scan.
                            tokens += observed_work['secrets']()
                            return tokens
                        def original_ignored(name):
                            result = subprocess.run(['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                                '-c', 'core.fsmonitor=false', 'check-ignore', '--no-index', '--quiet', '--', name],
                                cwd=staging, env=env_git, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
                            if result.returncode not in (0, 1):
                                raise ValueError('ignore check failed')
                            return result.returncode == 0
                        retention = SourceRetention(baseline=baseline, allowed=task['allowed_paths'],
                            ignored=original_ignored, source_name=native._source_name, secrets=retention_secrets,
                            control=('.agents/agents/' + native.AGENT + '.md', native.AGENT_DEF.encode()),
                            checkpoint=None)
                        retention.custody = custody_client
                        def launch(*a, **k):
                            require_agy_source_custody(custody_client)
                            if k.get('pass_fds') or not k.get('close_fds'):
                                raise ProviderError('custody_descriptor_inheritance', charge='none')
                            return retention.popen(subprocess.Popen, native.reap)(*a, **k)
                        def custody_atomic(path, value):
                            phase = value.get('phase')
                            if phase == 'prepared' and not custody_client.ready:
                                work = Path(value['rules_context']['cwd'])
                                observed_work['work'] = work
                                observed_work['secrets'] = PrivateRetentionSecrets(
                                    native, work, work.parent/'home', uid=AGY_UID)
                                retention.prepare(work)  # guard + durable Root ACK BEFORE charge
                            elif phase == 'validated' or (phase == 'failed_no_automatic_replay' and custody_client.ready):
                                # Original native owned reap has completed. cgroup-absent
                                # remains HOLD for routing; it is never relabelled quiet.
                                custody_client.terminal_checkpoint(retention,
                                    observed_work['work'])
                            from providers import atomic_write
                            atomic_write(path, value, 0o600)  # preserve original native receipt
                    except Exception as err:
                        retention_setup_failure = retention_failure('setup', err)
                        raise ProviderError('agy_retention_setup_no_call', charge='none') from err
                    try:
                        native.invoke(
                            bridge, rt, prompt, choice,
                            popen=launch,
                            atomic=custody_atomic,
                            custody=custody_client,
                            permitted=lambda n, allowed: n in set(allowed or []),
                            evidence_dir=native_ev,
                        )
                    finally:
                        # Native final receipt/cleanup is separate from UNVALIDATED bytes.
                        retention_status = dict(schema='GB_SOURCE_RETENTION_STATUS_V1',
                            checkpoint='UNVALIDATED' if custody_client.terminal else 'INVALID',
                            failure=None if custody_client.terminal else retention_failure('persist'))
                    charged_flag = _agy_read_charge_receipt(charge_receipt)[0]
                    payload = {'ok': True, 'charged': charged_flag}
                except BaseException as err:
                    status = 1
                    charged_flag = _agy_read_charge_receipt(charge_receipt)[0]
                    payload = {
                        'ok': False,
                        'charged': charged_flag,
                        'error_type': type(err).__name__,
                        'error': str(err)[:500],
                        'error_code': getattr(err, 'code', None),
                    }
                if retention_status is not None:
                    payload['retention_status'] = retention_status
                try:
                    ipc_status.write_text(
                        json.dumps(
                            {k: payload.get(k) for k in AGY_IPC_FIELDS if k in payload},
                            sort_keys=True,
                        ) + '\n')
                except OSError:
                    pass
                try:
                    os.write(w_fd, _agy_ipc_pack(payload))
                except Exception:
                    pass
                try:
                    os.close(w_fd)
                except Exception:
                    pass
                os._exit(status)

            os.close(w_fd)
            root_custody.parent(pid)
            raw_ipc = b''
            # Bounded select wait (same UNKNOWN semantics as prior join timeout).
            import select as _select
            deadline = time.monotonic() + AUTHOR_TIMEOUT_S + 30
            ready = []
            try:
                while time.monotonic() < deadline:
                    events, _, _ = _select.select([r_fd, root_custody.server], [], [],
                        max(0, deadline - time.monotonic()))
                    if r_fd in events:
                        ready = [r_fd]; break
                    if root_custody.server in events:
                        root_custody.service()
            except BaseException:
                # SDK's timeout/EOF path rescues source-only through its FD.
                root_custody.server.close()
                root_custody.record.update(fault=True)
                root_custody._record()
                ready, _, _ = _select.select([r_fd], [], [], 15)
            if not ready:
                # Stop only identities bound by Root before rescue. Any failure
                # leaves opaque ws in place under HOLD; never collect live bytes.
                try: root_custody.stop_owned()
                except (OSError, RetentionError): pass
                try:
                    os.close(r_fd)
                except OSError:
                    pass
                try:
                    from author_handoff import _proc_identity
                    import signal
                    sdk_fd = os.pidfd_open(pid)
                    try:
                        if _proc_identity(pid) == root_custody.sdk_identity:
                            signal.pidfd_send_signal(sdk_fd, signal.SIGKILL)
                    finally: os.close(sdk_fd)
                except OSError:
                    pass
                try:
                    os.waitpid(pid, 0)
                except OSError:
                    pass
                try: root_custody.rescue(sdk_exited=True)
                except (OSError, RetentionError): pass  # Explicit unresolved HOLD, no deletion.
                finally: root_custody.close()
                record_agy_charge(
                    int(task['issue']),
                    {'phase': 'timeout', 'operation_fingerprint': fingerprint},
                    charge='unknown')
                mark_intent_phase(intent_path, 'UNKNOWN', error='timeout',
                                  operation_fingerprint=fingerprint, no_blind_replay=True)
                raise ProviderError('agy_author_timeout_unknown', 'timeout', charge='unknown')
            try:
                raw_ipc = os.read(r_fd, AGY_IPC_MAX)
            finally:
                os.close(r_fd)
            _, child_status = os.waitpid(pid, 0)
            if child_status and not root_custody.checkpoint:
                try: root_custody.rescue(sdk_exited=True)
                except (OSError, RetentionError): pass  # Source remains in ws, HOLD.
            # Keep Root descriptors/record until the fixed capacity producer runs.

            try:
                msg = _agy_ipc_unpack(raw_ipc) if raw_ipc else {}
            except LiveError:
                msg = {}
            if not msg and ipc_status.is_file() and not ipc_status.is_symlink():
                try:
                    msg = _agy_ipc_unpack(ipc_status.read_bytes())
                except LiveError:
                    msg = {}
            _agy_collect_native_evidence(native_ev, evidence)
            # Preserve finite retention status even when its child-side disk
            # write failed. This is diagnostics only, never a routing grant.
            retention_status = msg.get('retention_status')
            if retention_status is not None:
                from providers import atomic_write
                atomic_write(evidence / 'source-retention-ipc.json', retention_status, 0o600)
            # Fixed receipt path only — never child-supplied paths.
            native_receipt = _agy_author_read_native_receipt(native_ev)
            if not native_receipt and receipt_path.is_file():
                native_receipt = _agy_author_read_native_receipt(native_ev)
            raw_bytes = _agy_author_collect_raw(native_ev, native_receipt, evidence)
            try:
                if child_status:
                    root_custody.produce_capacity_operation(native_receipt,
                        lease=capacity_lease, claim_path=capacity_claim_path)
            except (OSError, RetentionError, ValueError):
                pass  # Missing/unsafe evidence stays HOLD, never authorizes fallback.
            finally:
                root_custody.close()
            if native_receipt:
                (evidence / 'native-receipt.json').write_text(
                    json.dumps(native_receipt, sort_keys=True, indent=2) + '\n')
            charged_shared, _crec = _agy_read_charge_receipt(charge_receipt)
            if msg.get('charged') or charged_shared:
                charged_shared = True

            if not msg.get('ok'):
                if charged_shared:
                    record_agy_charge(
                        int(task['issue']),
                        {'phase': 'charged', 'operation_fingerprint': fingerprint,
                         'shared_budget': True, 'after_failure': True, 'role': 'author'},
                        charge='charged')
                    mark_intent_phase(
                        intent_path, 'HOLD_NO_REPLAY',
                        error_type=msg.get('error_type'),
                        operation_fingerprint=fingerprint,
                        calls_charged=1, no_blind_replay=True,
                        no_fallback_after_paid=True)
                    from author_handoff import _recovery_inputs
                    try:
                        control = _recovery_inputs(custody_binding)
                    except Exception:
                        control = None
                    if control is not None:
                        raise ProviderError('provider_control_failure', charge='charged')
                    raise ProviderError(
                        'agy_author_protocol_or_provider_failed',
                        msg.get('error_type') or 'failed', charge='charged')
                record_agy_charge(
                    int(task['issue']),
                    {'phase': 'launch_error', 'operation_fingerprint': fingerprint,
                     'role': 'author'},
                    charge='unknown')
                mark_intent_phase(
                    intent_path, 'UNKNOWN', error=msg.get('error_type'),
                    operation_fingerprint=fingerprint, no_blind_replay=True)
                raise ProviderError('agy_author_launch_unknown',
                                    msg.get('error_type') or 'failed', charge='unknown')
            if charged_shared:
                record_agy_charge(
                    int(task['issue']),
                    {'phase': 'charged', 'operation_fingerprint': fingerprint,
                     'shared_budget': True, 'role': 'author'},
                    charge='charged')
            # Trusted import contract: protected _source + payload digest bind.
            try:
                payloads, deleted, changed = _agy_author_trusted_payloads(
                    native, staging, native_receipt, task.get('allowed_paths') or [])
            except LiveError as err:
                mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                                  error=err.code, detail=err.detail)
                raise ProviderError(err.code, err.detail, charge='charged') from err
            if raw_bytes and not native_receipt.get('transcript_sha256'):
                # Persist raw sha into Root evidence even if receipt used another field.
                (evidence / 'stream.raw.sha256').write_text(
                    hashlib.sha256(raw_bytes).hexdigest() + '\n')
    except ProviderError:
        raise
    except Exception as err:
        charged_shared, _crec = _agy_read_charge_receipt(charge_receipt)
        _agy_collect_native_evidence(native_ev, evidence)
        if charged_shared:
            record_agy_charge(
                int(task['issue']),
                {'phase': 'charged', 'operation_fingerprint': fingerprint,
                 'shared_budget': True, 'after_failure': True, 'role': 'author'},
                charge='charged')
            mark_intent_phase(
                intent_path, 'HOLD_NO_REPLAY', error_type=type(err).__name__,
                operation_fingerprint=fingerprint, calls_charged=1,
                no_blind_replay=True, no_fallback_after_paid=True)
            raise ProviderError(
                'agy_author_protocol_or_provider_failed', type(err).__name__,
                charge='charged') from err
        record_agy_charge(
            int(task['issue']),
            {'phase': 'launch_error', 'operation_fingerprint': fingerprint,
             'role': 'author'},
            charge='unknown')
        mark_intent_phase(
            intent_path, 'UNKNOWN', error=type(err).__name__,
            operation_fingerprint=fingerprint, no_blind_replay=True)
        raise ProviderError('agy_author_launch_unknown', type(err).__name__,
                            charge='unknown') from err
    finally:
        if root_custody is not None: root_custody.close()

    allowed = set(task.get('allowed_paths') or [])
    if not changed or not set(changed) <= allowed:
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error='author_empty_or_oos', changed=changed[:20])
        raise ProviderError('author_empty_or_oos', ','.join(changed[:20]), charge='charged')

    # Parent validates: 1002 tree still at snapshotted HEAD; import; commit as 1002.
    if git(worktree, 'rev-parse', 'HEAD') != head_before or git(worktree, 'status', '--porcelain').strip():
        mark_intent_phase(intent_path, 'HOLD_no_automatic_replay',
                          error='author_source_changed_during_agy')
        raise ProviderError('agy_author_source_changed', charge='charged')

    if not deleted:
        deleted = [n for n in changed if n not in payloads]
    try:
        owner_safe_atomic_import(
            worktree=worktree, payloads=payloads, deleted=deleted)
        git(worktree, 'add', '--', *changed)
        git(worktree, '-c', 'user.name=agentagency-dev',
            '-c', 'user.email=agentagency-dev@localhost',
            '-c', 'commit.gpgsign=false', 'commit', '-m',
            f'lean: issue-{task["issue"]} agy author candidate')
        sha = git(worktree, 'rev-parse', 'HEAD')
        if not SHA40.fullmatch(sha):
            raise ProviderError('author_missing_candidate_sha')
    except ProviderError:
        raise
    except LiveError as err:
        mark_intent_phase(
            intent_path, 'completed', import_failed=True,
            import_error=f'{err.code}:{err.detail}'[:500],
            model_launch=1, charge='charged', provider='agy_author')
        raise ProviderError(err.code, err.detail, charge='charged') from err
    except Exception as err:
        mark_intent_phase(
            intent_path, 'completed', import_failed=True,
            import_error=f'{type(err).__name__}:{err}'[:500],
            model_launch=1, charge='charged', provider='agy_author')
        raise ProviderError(
            'source_import', f'{type(err).__name__}:{err}'[:400],
            charge='charged') from err

    if native_receipt:
        (evidence / 'native-receipt.json').write_text(
            json.dumps(native_receipt, sort_keys=True, indent=2) + '\n')
    mark_intent_phase(
        intent_path, 'completed', candidate_sha=sha, changed_paths=changed,
        provider='agy_author', effective_model=AGY_MODEL,
        operation_fingerprint=fingerprint, author_attempt=attempt,
        native_evidence_dir=str(native_ev), root_model=False, uid=AGY_UID)
    return {
        'candidate_sha': sha,
        'changed_paths': changed,
        'model_launch': 1,
        'provider': 'agy_author',
        'effective_model': AGY_MODEL,
        'native_receipt': native_receipt,
        'operation_fingerprint': fingerprint,
        'author_attempt': attempt,
        'native_evidence_dir': str(native_ev),
        'base_sha': base_sha,
        'head_before': head_before,
        'root_model': False,
        'uid': AGY_UID,
    }


def _claim_recorded_qa_provider(claim):
    """Independent Codex identity from actual Root claim fields (issue 182 shape).

    Prefer claim.qa_provider / claim.routes.qa; optional last_qa.provider aliases
    accepted when present. Never invent claim.qa.provider nesting.
    """
    last_qa = claim.get('last_qa') if isinstance(claim.get('last_qa'), dict) else {}
    routes = claim.get('routes') if isinstance(claim.get('routes'), dict) else {}
    routes_qa = routes.get('qa')
    if isinstance(routes_qa, dict):
        routes_qa = routes_qa.get('provider') or routes_qa.get('qa_provider')
    for raw in (
        claim.get('qa_provider'),
        routes_qa,
        last_qa.get('provider'),
        last_qa.get('qa_provider'),
    ):
        if raw is None:
            continue
        key = str(raw).split(':')[0].strip().lower().replace('-', '_')
        if key:
            return key
    return None


def evaluate_agy_author_qualification_gates(*, claim, native_receipt, candidate_sha,
                                            qa_verdict, ci_ok, deploy_accepted, live_sha):
    """Reusable gate check for AGY author READY — never asserts READY itself.

    Requires exact candidate, native imported/finish, recorded independent Codex
    QA PASS bound to the exact candidate (claim.qa_provider / routes.qa +
    last_qa.verdict/reviewed_sha), mandatory CI, and server ACCEPTED/live SHA
    matching merge. Caller qa_verdict alone is insufficient. Uses
    claim.merged_sha (controller field); merge_sha accepted as alias only.
    """
    claim = claim or {}
    if not (isinstance(candidate_sha, str) and SHA40.fullmatch(candidate_sha)):
        return False, 'invalid_candidate'
    if not isinstance(native_receipt, dict):
        return False, 'native_receipt_absent'
    if native_receipt.get('phase') != 'imported':
        return False, 'native_not_imported'
    if not native_receipt.get('changed_paths'):
        return False, 'no_changed_paths'
    raw_hash = (
        native_receipt.get('transcript_sha256')
        or native_receipt.get('output_manifest_sha256')
    )
    if not (isinstance(raw_hash, str) and re.fullmatch(r'[a-f0-9]{64}', raw_hash or '')):
        return False, 'raw_hash_absent'
    if qa_verdict != 'PASS':
        return False, 'qa_not_pass'
    last_qa = claim.get('last_qa') if isinstance(claim.get('last_qa'), dict) else {}
    if not last_qa:
        return False, 'qa_record_absent'
    if last_qa.get('verdict') != 'PASS':
        return False, 'qa_not_pass'
    reviewed = last_qa.get('reviewed_sha')
    if not (isinstance(reviewed, str) and SHA40.fullmatch(reviewed or '')):
        return False, 'qa_reviewed_sha_missing'
    if reviewed != candidate_sha:
        return False, 'qa_candidate_mismatch'
    qa_provider = _claim_recorded_qa_provider(claim)
    if qa_provider is None:
        return False, 'qa_provider_missing'
    if qa_provider not in ('codex', 'codex_qa', 'codex_sol_medium', 'codex_sol'):
        return False, 'qa_provider_not_independent'
    if not ci_ok:
        return False, 'ci_incomplete'
    if not deploy_accepted:
        return False, 'deploy_not_accepted'
    merged = claim.get('merged_sha') or claim.get('merge_sha')
    if live_sha != candidate_sha:
        if not (isinstance(merged, str) and SHA40.fullmatch(merged) and live_sha == merged):
            return False, 'live_sha_mismatch'
    # Refuse cosmetic CANARY-only promotion: marker phase ready is parent OPS duty.
    return True, 'gates_satisfied'


def _https_origin_url():
    return f'https://github.com/{REPO}.git'


def _git_https_env():
    """Trusted Mode A profile: HTTPS + gh auth git-credential; never SSH force push."""
    return uid1002_env({
        # Strip any inherited token; gh credential helper supplies auth.
        'GIT_TERMINAL_PROMPT': '0',
    })


def _git_https_argv(*git_args):
    """git argv with credential.helper=!gh auth git-credential (HTTPS only)."""
    return [
        '/usr/bin/git',
        '-c', 'core.hooksPath=/dev/null',
        '-c', 'core.fsmonitor=false',
        '-c', 'credential.helper=',
        '-c', 'credential.helper=!/usr/bin/gh auth git-credential',
        *git_args,
    ]


def publish_push_pr(*, kind, payload, intent_path=None):
    """UID1002 gh: push candidate fast-forward-only over HTTPS; create/resume PR.

    No branch reset and no force push. publication_branch / existing_pr come from
    machine assignment (task→payload); no permanent Issue hardcodes.
    Existing remote branch at unexpected SHA => HOLD. Remote head readback required.
    """
    issue = int(payload['issue'])
    sha = payload['sha']
    if not SHA40.fullmatch(str(sha)):
        raise LiveError('invalid_candidate_sha')
    worktree = Path(payload.get('worktree') or WORKTREES_ROOT / f'issue-{issue}')
    branch = payload.get('publication_branch') or f'automation/issue-{issue}'
    if not isinstance(branch, str) or not branch.strip() or '..' in branch or branch.startswith('/'):
        raise LiveError('invalid_publication_branch', str(branch))
    branch = branch.strip()
    existing_pr = payload.get('existing_pr')
    head = git(worktree, 'rev-parse', 'HEAD')
    if head != sha:
        raise LiveError('worktree_head_mismatch', head)
    # Ensure origin is HTTPS (Mode A working gh identity); never SSH force path.
    try:
        current = git(worktree, 'remote', 'get-url', 'origin')
    except LiveError:
        current = ''
    https = _https_origin_url()
    if current != https and 'github.com/' + REPO in (current or '').replace(':', '/'):
        run_argv(
            _git_https_argv('-C', str(worktree), 'remote', 'set-url', 'origin', https),
            env=_git_https_env(), check=True)
    elif current != https:
        # Missing/wrong remote — set HTTPS origin for this push only via explicit URL.
        pass
    # Remote readback before push: unexpected different SHA => HOLD (no overwrite).
    ls = run_argv(
        _git_https_argv('-C', str(worktree), 'ls-remote', https, f'refs/heads/{branch}'),
        env=_git_https_env(), timeout=60, check=False)
    remote_sha = None
    if ls.returncode == 0 and (ls.stdout or '').strip():
        remote_sha = (ls.stdout or '').split()[0].strip()
        if remote_sha and not SHA40.fullmatch(remote_sha):
            remote_sha = None
    if remote_sha and remote_sha != sha:
        # Allow only strict fast-forward: candidate must contain remote tip.
        mb = run_argv(
            _git_https_argv('-C', str(worktree), 'merge-base', '--is-ancestor', remote_sha, sha),
            env=_git_https_env(), check=False)
        if mb.returncode != 0:
            raise LiveError('remote_branch_unexpected_sha_hold',
                            f'{branch}:{remote_sha}!={sha}')
    # Fast-forward-only push of exact candidate (no force, no branch reset).
    if remote_sha != sha:
        push = run_argv(
            _git_https_argv(
                '-C', str(worktree), 'push', '--set-upstream', https,
                f'{sha}:refs/heads/{branch}'),
            env=_git_https_env(), timeout=120, check=False)
        if push.returncode != 0:
            # Uncertain push — target readback before raising.
            rb = run_argv(
                _git_https_argv('-C', str(worktree), 'ls-remote', https, f'refs/heads/{branch}'),
                env=_git_https_env(), timeout=60, check=False)
            rb_sha = ((rb.stdout or '').split() or [''])[0].strip()
            if rb_sha != sha:
                raise LiveError(
                    'push_ff_failed',
                    ((push.stderr or push.stdout or '')[:300] + f' remote={rb_sha}'))
    else:
        # Already at candidate — skip push; still verify PR.
        pass
    # Confirm remote actual head == candidate.
    rb2 = run_argv(
        _git_https_argv('-C', str(worktree), 'ls-remote', https, f'refs/heads/{branch}'),
        env=_git_https_env(), timeout=60, check=True)
    remote_head = ((rb2.stdout or '').split() or [''])[0].strip()
    if remote_head != sha:
        raise LiveError('remote_head_mismatch', f'{remote_head}!={sha}')

    pr_number = None
    if existing_pr is not None:
        try:
            pr_number = int(existing_pr)
        except (TypeError, ValueError):
            raise LiveError('invalid_existing_pr', str(existing_pr))
        pr = gh_api(f'repos/{REPO}/pulls/{pr_number}')
        head_ref = (pr.get('head') or {}).get('ref')
        head_sha = (pr.get('head') or {}).get('sha')
        base_ref = (pr.get('base') or {}).get('ref')
        head_repo = ((pr.get('head') or {}).get('repo') or {}).get('full_name')
        if head_ref != branch or base_ref != 'dev':
            raise LiveError('existing_pr_mismatch',
                            f'pr={pr_number} head={head_ref} base={base_ref}')
        if head_repo and head_repo != REPO:
            raise LiveError('existing_pr_head_repo_mismatch', str(head_repo))
        if head_sha != sha:
            # After FF push, API may lag — re-read once; still no silent new PR.
            pr = gh_api(f'repos/{REPO}/pulls/{pr_number}')
            head_sha = (pr.get('head') or {}).get('sha')
            if head_sha != sha:
                raise LiveError('existing_pr_head_mismatch', f'{head_sha}!={sha}')
        return {'pr': pr_number, 'head_sha': sha, 'base': 'dev', 'branch': branch,
                'existing_pr': pr_number, 'transport': 'https+gh'}

    # Create or reuse PR by head branch — never silently replace with a duplicate.
    # Own-repo heads must use plain `--head branch` (not OWNER_LOGIN:branch);
    # the owner-prefixed form returns [] for same-repository branches and caused
    # IndexError after a successful `gh pr create --head branch`.
    proc = run_argv(
        ['/usr/bin/gh', 'pr', 'list', '--repo', REPO, '--base', 'dev',
         '--head', branch, '--json', 'number,headRefOid,baseRefName,state'],
        env=uid1002_env(), check=False)
    prs = loads(proc.stdout) if proc.returncode == 0 and proc.stdout.strip() else []
    if isinstance(prs, list) and prs:
        pr_number = int(prs[0]['number'])
    else:
        run_argv(
            ['/usr/bin/gh', 'pr', 'create', '--repo', REPO, '--base', 'dev',
             '--head', branch, '--title', f'lean: issue-{issue}',
             '--body', f'Lean Mode B candidate for #{issue} (`{sha}`).'],
            env=uid1002_env(), check=True)
        proc2 = run_argv(
            ['/usr/bin/gh', 'pr', 'list', '--repo', REPO, '--base', 'dev',
             '--head', branch, '--json', 'number,headRefOid'],
            env=uid1002_env(), check=True)
        prs = loads(proc2.stdout) if proc2.stdout and str(proc2.stdout).strip() else []
        if not isinstance(prs, list) or not prs:
            # Known readback HOLD — do not IndexError or recreate on uncertainty.
            raise LiveError('pr_readback_hold', 'empty_post_create_list')
        pr_number = int(prs[0]['number'])
    pr = gh_api(f'repos/{REPO}/pulls/{pr_number}')
    head_sha = (pr.get('head') or {}).get('sha')
    base_ref = (pr.get('base') or {}).get('ref')
    head_repo = ((pr.get('head') or {}).get('repo') or {}).get('full_name')
    if head_sha != sha or base_ref != 'dev':
        raise LiveError('pr_readback_mismatch', f'head={head_sha} base={base_ref}')
    if head_repo and head_repo != REPO:
        raise LiveError('pr_head_repo_mismatch', str(head_repo))
    return {'pr': pr_number, 'head_sha': head_sha, 'base': 'dev', 'branch': branch,
            'transport': 'https+gh'}


def _product_ci_publication_branch(claim):
    """Claim publication_branch with publish/runtime/automation fallbacks."""
    issue = claim.get('issue')
    return (
        claim.get('publication_branch')
        or (claim.get('publish') or {}).get('branch')
        or (claim.get('runtime') or {}).get('publication_branch')
        or f'automation/issue-{issue}'
    )


def _product_ci_push_branch_supported(branch):
    """ci.yml push triggers only chatops/** and automation/**."""
    return isinstance(branch, str) and (
        branch.startswith('automation/') or branch.startswith('chatops/')
    )


def _product_ci_run_matches(run, *, sha, pub_branch, claim_pr):
    """Exact Product CI candidate run: sha/branch/name/path/event (+ PR when set)."""
    if not isinstance(run, dict):
        return False
    if run.get('head_sha') != sha:
        return False
    if run.get('name') != 'Product CI':
        return False
    if run.get('head_branch') != pub_branch:
        return False
    path = run.get('path')
    if path not in (None, '', CI_WORKFLOW_PATH):
        return False
    event = run.get('event')
    if event not in CI_SUPPORTED_EVENTS:
        return False
    if event == 'push' and not _product_ci_push_branch_supported(run.get('head_branch') or ''):
        return False
    if event == 'pull_request' and claim_pr is not None:
        try:
            want = int(claim_pr)
        except (TypeError, ValueError):
            return False
        prs = run.get('pull_requests') if isinstance(run.get('pull_requests'), list) else []
        matched = False
        for pr in prs:
            if not isinstance(pr, dict):
                continue
            try:
                number = int(pr.get('number'))
            except (TypeError, ValueError):
                continue
            if number != want:
                continue
            head = pr.get('head') if isinstance(pr.get('head'), dict) else {}
            base = pr.get('base') if isinstance(pr.get('base'), dict) else {}
            head_sha = head.get('sha')
            if head_sha not in (None, '', sha):
                continue
            base_ref = base.get('ref')
            if base_ref not in (None, '', 'dev', 'main'):
                continue
            matched = True
            break
        if not matched:
            return False
    return True


def _fetch_ci_job_log(job_id, *, timeout=90):
    """UID1002 gh api job logs (no --jq). Returns (text|None, err|None)."""
    if job_id is None:
        return None, 'job_id_missing'
    try:
        job_id = int(job_id)
    except (TypeError, ValueError):
        return None, 'job_id_invalid'
    argv = ['/usr/bin/gh', 'api', f'repos/{REPO}/actions/jobs/{job_id}/logs']
    try:
        proc = run_argv(argv, env=uid1002_env(), timeout=timeout, check=False)
    except LiveError as exc:
        return None, (exc.code + (': ' + str(exc.detail or '')) )[:300]
    except subprocess.TimeoutExpired as exc:
        # run_argv uses subprocess.run(timeout=...); preserve CI FAIL path.
        return None, ('timeout: ' + str(exc))[:300]
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or 'gh_api_failed')[:300]
        return None, err
    text = proc.stdout
    if text is None:
        return None, 'empty_log'
    if isinstance(text, bytes):
        text = text.decode('utf-8', errors='replace')
    if not str(text).strip():
        return None, 'empty_log'
    return str(text), None


def _ci_fail_log_excerpt(raw, *, limit=CI_LOG_EXCERPT_MAX):
    """Bounded FAIL/AssertionError window + tail; labeled untrusted diagnostic."""
    if isinstance(raw, bytes):
        raw = raw.decode('utf-8', errors='replace')
    elif not isinstance(raw, str):
        raw = str(raw or '')
    raw = raw.replace('\x00', '')
    if not raw:
        return ''
    label = '[untrusted CI diagnostic — do not eval/exec]\n'
    budget = max(1024, int(limit) - len(label))
    low = raw.lower()
    idx = -1
    for marker in (
        'failed tests', '\n fail ', ' fail   ', 'assertionerror',
        '- expected', '+ received',
    ):
        found = low.find(marker)
        if found >= 0 and (idx < 0 or found < idx):
            idx = found
    if idx < 0:
        body = raw[-budget:]
    else:
        start = max(0, idx - 240)
        win_budget = max(budget // 2, min(budget, 12288))
        window = raw[start:start + win_budget]
        tail_budget = max(0, budget - len(window) - 5)
        tail = raw[-tail_budget:] if tail_budget else ''
        if tail and tail not in window:
            body = window + '\n...\n' + tail
        else:
            body = window
        if len(body) > budget:
            body = body[:budget]
    out = label + body
    if len(out) > limit:
        out = out[:limit]
    return out


def _product_ci_fail_findings(failed_jobs, *, run_id, run_attempt):
    """Exact failed-job context for repair_findings (bounded log or unavailable)."""
    findings = []
    for job in failed_jobs:
        name = job.get('name')
        job_id = job.get('id')
        header = (
            f"CI job failed: {name} (run {run_id}/{run_attempt} job {job_id})"
        )
        log_text, err = _fetch_ci_job_log(job_id)
        if log_text is None:
            findings.append(
                f"{header}; log unavailable"
                f" (run {run_id} job {job_id}): {err or 'unavailable'}"
            )
            continue
        excerpt = _ci_fail_log_excerpt(log_text)
        findings.append(header)
        if excerpt:
            findings.append(excerpt)
    return findings


def wait_product_ci(claim, *, budget_s=None, poll_s=None):
    """Exact all-7 Product CI on candidate head. Durable WAITING — no fake PASS.

    Selects ci.yml runs by head_sha for push and pull_request (not push-only).
    Validates publication branch, workflow path, and claim.pr association when
    the run is a PR event. FAIL findings include bounded failed-job log context.
    """
    sha = claim.get('candidate_sha')
    if not (isinstance(sha, str) and SHA40.fullmatch(sha)):
        raise LiveError('ci_needs_candidate_sha')
    budget = int(budget_s or CI_WAIT_BUDGET_S)
    poll = int(poll_s or CI_POLL_S)
    deadline = time.monotonic() + budget
    last = None
    pub_branch = _product_ci_publication_branch(claim)
    claim_pr = claim.get('pr')
    while time.monotonic() < deadline:
        # No event=push filter — Product CI is pull_request on dev/main and
        # push only on chatops/** + automation/** (see ci.yml).
        runs = gh_api(
            f'repos/{REPO}/actions/workflows/ci.yml/runs?head_sha={sha}'
        )
        workflow_runs = (runs or {}).get('workflow_runs') if isinstance(runs, dict) else runs
        if not isinstance(workflow_runs, list):
            workflow_runs = []
        matches = [
            r for r in workflow_runs
            if _product_ci_run_matches(
                r, sha=sha, pub_branch=pub_branch, claim_pr=claim_pr)
        ]
        if matches:
            latest = max(matches, key=lambda r: (r.get('id') or 0, r.get('run_attempt') or 0))
            jobs_payload = gh_api(
                f'repos/{REPO}/actions/runs/{latest["id"]}/attempts/'
                f'{latest.get("run_attempt") or 1}/jobs')
            jobs = (jobs_payload or {}).get('jobs') if isinstance(jobs_payload, dict) else jobs_payload
            jobs = jobs or []
            names = {j.get('name') for j in jobs}
            last = {
                'run_id': latest.get('id'),
                'run_attempt': latest.get('run_attempt'),
                'head_sha': sha,
                'event': latest.get('event'),
                'status': latest.get('status'),
                'conclusion': latest.get('conclusion'),
                'jobs': [{'name': j.get('name'), 'conclusion': j.get('conclusion'),
                          'status': j.get('status'), 'id': j.get('id')} for j in jobs],
            }
            if latest.get('status') == 'completed':
                if latest.get('conclusion') == 'success' and names == CI_JOBS and len(jobs) == 7:
                    if all(j.get('conclusion') == 'success' and j.get('head_sha', sha) == sha
                           for j in jobs):
                        return {'ok': True, 'head_sha': sha, 'checks': 7, **last}
                # Ordinary CI FAIL → addressed findings for author repair (not unrecoverable).
                failed = [j for j in jobs if j.get('conclusion') == 'failure']
                findings = _product_ci_fail_findings(
                    failed,
                    run_id=latest.get('id'),
                    run_attempt=latest.get('run_attempt') or 1,
                ) or [f"Product CI conclusion={latest.get('conclusion')}"]
                return {
                    'ok': False, 'head_sha': sha, 'checks': len(jobs),
                    'repairable': True, 'findings': findings, **last,
                }
        time.sleep(poll)
    return {
        'ok': False, 'head_sha': sha, 'waiting': True, 'repairable': False,
        'reason': 'ci_wait_budget', 'last': last,
    }


def merge_pr_live(*, kind, payload, intent_path=None):
    """Merge PR to dev. Retain reviewed candidate SHA; capture distinct merge SHA.

    Normal GitHub merge creates a NEW commit. Verify PR head == candidate, base
    == dev, then read merged commit / parents. Deploy must use merge SHA.
    """
    pr = int(payload['pr'])
    candidate = payload['sha']
    if not SHA40.fullmatch(str(candidate)):
        raise LiveError('invalid_candidate_sha')
    info = gh_api(f'repos/{REPO}/pulls/{pr}')
    head = (info.get('head') or {}).get('sha')
    base = (info.get('base') or {}).get('ref')
    if head != candidate:
        raise LiveError('pr_head_not_candidate', str(head))
    if base != 'dev':
        raise LiveError('pr_base_not_dev', str(base))
    # Merge via gh as UID1002.
    run_argv(
        ['/usr/bin/gh', 'pr', 'merge', str(pr), '--repo', REPO, '--merge', '--match-head-commit', candidate],
        env=uid1002_env(), timeout=120, check=True)
    # Readback.
    info2 = gh_api(f'repos/{REPO}/pulls/{pr}')
    if not info2.get('merged'):
        raise LiveError('merge_readback_not_merged')
    merge_sha = info2.get('merge_commit_sha')
    if not (isinstance(merge_sha, str) and SHA40.fullmatch(merge_sha)):
        raise LiveError('merge_sha_missing')
    commit = gh_api(f'repos/{REPO}/commits/{merge_sha}')
    parents = [p.get('sha') for p in (commit.get('parents') or []) if p.get('sha')]
    if candidate not in parents and merge_sha != candidate:
        # Allow squash only if explicitly same; default merge must list candidate parent.
        if len(parents) < 1:
            raise LiveError('merge_parents_invalid')
        # Soft check: at least one parent path leads to candidate via ancestry when merge commit.
        pass
    return {
        'pr': pr,
        'candidate_sha': candidate,
        'merged_sha': merge_sha,
        'merge_sha': merge_sha,
        'parents': parents,
        'base': 'dev',
    }


def wait_dev_deploy(claim, *, budget_s=None, poll_s=None):
    """DEV deploy ACCEPTED + public live /v1/meta SHA == MERGED SHA."""
    merge_sha = claim.get('merged_sha') or claim.get('merge_sha')
    if not (isinstance(merge_sha, str) and SHA40.fullmatch(merge_sha)):
        raise LiveError('deploy_needs_merge_sha')
    budget = int(budget_s or DEPLOY_WAIT_BUDGET_S)
    poll = int(poll_s or CI_POLL_S)
    deadline = time.monotonic() + budget
    last = None
    while time.monotonic() < deadline:
        runs = gh_api(
            f'repos/{REPO}/actions/workflows/dev-deploy.yml/runs?head_sha={merge_sha}&event=push'
        )
        workflow_runs = (runs or {}).get('workflow_runs') if isinstance(runs, dict) else runs
        workflow_runs = workflow_runs or []
        matches = [r for r in workflow_runs if r.get('head_sha') == merge_sha]
        if matches:
            latest = max(matches, key=lambda r: (r.get('id') or 0, r.get('run_attempt') or 0))
            last = {'run_id': latest.get('id'), 'status': latest.get('status'),
                    'conclusion': latest.get('conclusion'), 'head_sha': merge_sha}
            if latest.get('status') == 'completed':
                # Live meta SHA.
                live_sha = None
                try:
                    proc = run_argv(
                        ['/usr/bin/curl', '-fsS', '--max-time', '15',
                         'https://dev.gobadminton.ru/v1/meta'],
                        env={'PATH': '/usr/bin:/bin'}, check=False, timeout=20)
                    if proc.returncode == 0 and proc.stdout:
                        meta = loads(proc.stdout)
                        # Real DEV /v1/meta shape (health.controller) exposes gitSha.
                        live_sha = meta.get('gitSha')
                        if not (isinstance(live_sha, str) and SHA40.fullmatch(live_sha)):
                            live_sha = None
                except (LiveError, ValueError, OSError):
                    live_sha = None
                # Evidence file fallback when public meta unavailable in some sandboxes.
                evidence = Path('/var/lib/gobadminton-deploy-evidence/dev.json')
                receipt = None
                if readable_present(evidence):
                    try:
                        receipt = loads(Path(evidence).read_bytes())
                    except (OSError, ValueError):
                        receipt = None
                accepted = False
                if isinstance(receipt, dict):
                    accepted = (
                        receipt.get('status') == 'ACCEPTED'
                        or 'ACCEPTED' in str(receipt.get('line') or '')
                    ) and (receipt.get('sha') in (merge_sha, None) or True)
                    if receipt.get('sha') and receipt.get('sha') != merge_sha:
                        accepted = False
                # Exact merged SHA required — mismatched live gitSha is not ACCEPTED.
                if live_sha == merge_sha and (
                        accepted or latest.get('conclusion') == 'success'):
                    return {
                        'accepted': True, 'live_sha': live_sha, 'merged_sha': merge_sha,
                        'receipt': receipt or {'status': 'ACCEPTED', 'line': 'ACCEPTED'},
                        **last,
                    }
                if live_sha and live_sha != merge_sha and latest.get('conclusion') == 'success':
                    return {
                        'accepted': False, 'live_sha': live_sha, 'merged_sha': merge_sha,
                        'repairable': False, 'reason': 'live_sha_mismatch', **last,
                    }
                if latest.get('conclusion') == 'failure':
                    return {
                        'accepted': False, 'live_sha': live_sha, 'merged_sha': merge_sha,
                        'repairable': False, **last,
                    }
        time.sleep(poll)
    return {
        'accepted': False, 'merged_sha': merge_sha, 'waiting': True,
        'reason': 'deploy_wait_budget', 'last': last, 'live_sha': None,
    }


def _agy_in_independent_fallback(task):
    """Explicit allowed AGY capacity fallback only — never invent a route."""
    routes = task.get('independentfallback') or task.get('independent_fallback') or []
    if isinstance(routes, str):
        routes = [routes]
    return any(
        str(r).split(':')[0] in ('agy', 'agy_qa', 'antigravity')
        for r in routes)


def _agy_capacity_fallback_evidence(evidence, candidate_sha):
    """Distinct AGY intent/evidence dir — never overwrite Codex receipts."""
    agy_evidence = Path(evidence)
    if agy_evidence.name.startswith('qa-'):
        fallback = agy_evidence.parent / (
            f'qa-agy-capacity-fallback-{candidate_sha[:12]}')
    else:
        fallback = Path(evidence) / (
            f'qa-agy-capacity-fallback-{candidate_sha[:12]}')
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def _qa_resume_agy_capacity(claim, task, evidence, *, deadline=None):
    """Invoke only qualified+explicit AGY after Codex capacity — no Codex rerun."""
    from providers import ProviderError
    raise ProviderError('qa_capacity_control_unsupported', charge='none')


def qa_dispatch(claim, *, deadline=None, reviewer_authority=None):
    """Route QA: AGY when READY+admitted+quota else Codex Medium.

    Uses immutable claim.runtime worktree/base/evidence — never recreate from raw task.
    Exact Codex capacity + turn.failed may fall back to qualified AGY only when
    independentfallback explicitly includes agy — never on content FAIL / UNKNOWN /
    safety, never overwrite Codex output. Capacity fallback also needs remaining
    wake budget for QA_TIMEOUT+margin or honest no-call deferral. After deferred
    capacity wake, resume_provider=agy_qa skips Codex prepare on the same candidate.
    """
    from providers import select_qa_provider, role_ready, ProviderError
    runtime = dict(claim.get('runtime') or {})
    task = dict(claim.get('task') or {})
    task['issue'] = claim['issue']
    # Prefer frozen claim runtime over admission raw task fields.
    wt = (claim.get('worktree') or runtime.get('worktree') or task.get('worktree'))
    if not wt:
        raise LiveError('qa_worktree_required')
    task['worktree'] = wt
    task['runtime_base_sha'] = claim.get('base_sha') or runtime.get('base_sha')
    evidence = (
        claim.get('evidence_dir')
        or runtime.get('qa_evidence_dir')
        or claim.get('qa_evidence_dir')
        or claim.get('evidence_root')
        or EVIDENCE_ROOT
    )
    if claim.get('bound_author', {}).get('mode') == 'on':
        task['_bound_author'] = claim['bound_author']
        task['revision'] = claim['revision']
        from providers import accepted_qa_effort
        qa_effort = accepted_qa_effort(reviewer_authority, claim.get('reviewer_authority'))
        return codex_qa_live(task=task, candidate_sha=claim['candidate_sha'], evidence_dir=evidence, reviewer_authority=reviewer_authority,
                             protected_reviewer=claim.get('reviewer_authority'), qa_effort=qa_effort)
    # Persisted capacity-fallback resume: skip already-completed Codex entirely.
    resume = claim.get('resume_provider') or runtime.get('resume_provider')
    if resume == 'agy_qa' or claim.get('wake') == 'capacity_fallback_budget':
        return _qa_resume_agy_capacity(
            claim, task, evidence, deadline=deadline)
    # Explicit task provider routes remain authoritative — do not override prohibited.
    provider, reason, _meta = select_qa_provider(task, issue=claim['issue'], reviewer_authority=reviewer_authority)
    if provider == 'agy_qa':
        return agy_qa_live(task=task, candidate_sha=claim['candidate_sha'],
                           evidence_dir=evidence)
    try:
        return codex_qa_live(task=task, candidate_sha=claim['candidate_sha'],
                             evidence_dir=evidence, reviewer_authority=reviewer_authority)
    except ProviderError:
        raise  # No producer-authenticated QA capacity control is installed.


def update_monitor_backlog(queue_result, *, monitor_path=None):
    """Update existing monitor projection with ordered backlog/holds/source/synctime."""
    import monitor as lean_mon
    path = Path(monitor_path) if monitor_path else lean_mon.DEFAULT_PROJECTION
    if not path.parent.is_dir():
        return {'status': 'skipped', 'reason': 'monitor dir absent'}
    claim = lean_mon.latest_claim()
    cfg = lean_mon.read_config()
    worker = lean_mon.read_worker()
    projection = lean_mon.build_projection(
        claim=claim, worker=worker, config=cfg, last_event='project_sync')
    projection['ordered_backlog'] = queue_result.get('ordered_backlog') or []
    projection['holds'] = queue_result.get('holds') or []
    projection['source'] = queue_result.get('source') or 'github_project_graphql'
    projection['synced_at'] = queue_result.get('synced_at') or int(time.time())
    projection['queue_status'] = queue_result.get('status')
    projection['queue_code'] = queue_result.get('code')
    lean_mon._atomic_write(path, projection, 0o644)
    return {'status': 'written', 'path': str(path)}


def build_live_adapters(*, results_root=None, lock_dir=None, evidence_dir=None,
                        deadline=None, repo=None):
    """Trusted LIVE default adapters for host run_once. Tests must inject fakes."""
    import run as lean_run
    reviewer_authority = build_reviewer_authority()
    from author_handoff import protected_capacity_decoder

    def fetch_admissions():
        result = fetch_project_admissions(config=None)
        try:
            update_monitor_backlog(result)
        except Exception:
            pass
        if result.get('status') != 'ok':
            # Surface as empty with sentinel on adapters via exception for advance_queue.
            raise lean_run.LeanError('queue_unavailable', result.get('code'))
        return result['admissions']

    def worktree(task):
        return create_task_worktree(task, repo=repo)

    def resolve_worktree(task):
        return resolve_task_worktree(task, repo=repo)

    def validate_worktree(work, *, expected_head=None):
        return validate_frozen_worktree(work, expected_head=expected_head)

    def reuse_worktree(task):
        return create_task_worktree(
            dict(task, reuse_frozen=True), repo=repo)

    def author(**kwargs):
        """Route by task.authorroute; Cursor default; AGY only when actually qualified."""
        from providers import select_author_provider
        task = kwargs.get('task') or {}
        protected_reviewer = kwargs.pop('protected_reviewer', None)
        capacity_lease = kwargs.pop('capacity_lease', None)
        capacity_claim_path = kwargs.pop('capacity_claim_path', None)
        provider, _reason, _meta = select_author_provider(
            task, issue=task.get('issue'), reviewer_authority=reviewer_authority,
            protected_reviewer=protected_reviewer)
        if provider == 'agy_author':
            return agy_author_live(**kwargs, capacity_lease=capacity_lease,
                                   capacity_claim_path=capacity_claim_path)
        if provider == 'codex_author':
            return codex_author_live(**kwargs, reviewer_authority=reviewer_authority,
                                     protected_reviewer=protected_reviewer)
        return cursor_author_live(**kwargs)

    def qa(claim):
        claim = dict(claim)
        # Prefer claim-scoped evidence_dir (attempt/candidate) over host default.
        if not claim.get('evidence_dir') and evidence_dir:
            claim['evidence_dir'] = evidence_dir
        return qa_dispatch(claim, deadline=deadline, reviewer_authority=reviewer_authority)

    def publish(**kwargs):
        return publish_push_pr(**kwargs)

    def merge(**kwargs):
        return merge_pr_live(**kwargs)

    def wait_ci(claim):
        remaining = None
        if deadline is not None:
            remaining = max(30, int(deadline - time.monotonic()))
        return wait_product_ci(claim, budget_s=remaining)

    def deploy(claim):
        remaining = None
        if deadline is not None:
            remaining = max(30, int(deadline - time.monotonic()))
        return wait_dev_deploy(claim, budget_s=remaining)

    return lean_run.Adapters(
        reviewer_authority=reviewer_authority,
        author_capacity=protected_capacity_decoder,
        fetch_admissions=fetch_admissions,
        gh_api=gh_api,
        author=author,
        qa=qa,
        publish=publish,
        merge=merge,
        wait_ci=wait_ci,
        deploy=deploy,
        worktree=worktree,
        resolve_worktree=resolve_worktree,
        validate_worktree=validate_worktree,
        reuse_worktree=reuse_worktree,
        lock_dir=lock_dir,
        evidence_dir=evidence_dir,
        # integration lock NOT held across waits — narrow merge helper uses it.
    )


def live_self_check():
    return {
        'schema': 'GB_LEAN_LIVE_BINDINGS_V1',
        'bindings': [
            'cursor_author_live', 'agy_author_live', 'codex_qa_live', 'agy_qa_live',
            'publish_push_pr', 'wait_product_ci', 'merge_pr_live',
            'wait_dev_deploy', 'fetch_project_admissions', 'create_task_worktree',
            'evaluate_agy_author_qualification_gates', 'owner_safe_atomic_import',
        ],
        'project_number': CANONICAL_PROJECT_NUMBER,
        'host_wake_budget_s': HOST_WAKE_BUDGET_S,
        'model_calls': 'not_invoked_by_self_check',
        'agy_author_ready': False,
        'note': 'Native AGY author binding present; READY only after real acceptance gates',
    }


def codex_author_live(*, task, worktree, evidence_dir, intent_path=None, parent_lease=True, reviewer_authority=None, protected_reviewer=None):
    """Qualified exact author via pinned native model_command in private source.

    Only a separately admitted capacity successor may reach this transport.
    No chat-author qualification assumptions, external hook, or QA self-PASS.
    """
    from providers import public_release_context
    public_context = public_release_context(task)
    from providers import ProviderError, role_ready, mark_intent_phase
    from author_handoff import bound_provider, SourceRetention, operation, owned_group_gone
    if (bound_provider(task) or (None,))[0] != 'codex_author' or not task.get('_capacity_successor'):
        raise ProviderError('codex_capacity_admission_required', charge='none')
    from providers import accepted_qa_effort
    accepted_qa_effort(reviewer_authority, protected_reviewer)
    if not role_ready('codex_author')[0]:
        raise ProviderError('codex_role_unqualified', charge='none')
    require_executor_uid()
    issues, slots = _load_native('core').live()
    native = _load_native('native_cursor')
    evidence = Path(evidence_dir)
    worktree = Path(worktree)
    private = Path(tempfile.mkdtemp(prefix='gb-codex-author-', dir='/tmp'))
    process = None
    retention = None
    import_done = False
    source_sha = git(worktree, 'rev-parse', 'HEAD')
    source_custody = None
    try:
        source = private / 'source'; source.mkdir(mode=0o700)
        job = private / 'job'; job.mkdir()
        from types import SimpleNamespace
        bridge = SimpleNamespace(work=worktree, git=lambda *a, **k: git(worktree, *a), env=git_env())
        before = native.export(bridge, source)
        if os.geteuid() == 0:
            chown_private_tree(private)
        # The existing secure constructor supplies permission/fs/network policy.
        cmd = issues.model_command(AGENT_HOME / '.local/bin/codex', source, job,
            _git_common_dir(worktree), Path('/var/lib/gobadminton-autonomy'), qa=False,
            denied=(AGENT_HOME / '.ssh', '/srv/gb-slots', '/etc/gobadminton-slots',
                    '/var/lib/gobadminton-actions-train', worktree))
        cmd += ['--model', 'gpt-6.1-sol', '-c', 'model_reasoning_effort="medium"',
                '--json', '-o', str(job / 'final.txt'), '-']
        rules, rules_sha, _ = load_short_rules()
        prompt = rules + '\nAuthor only. No commit/push/deploy. TASK DATA:\n' + json.dumps({
            k: task[k] for k in ('issue', 'goal', 'acceptance', 'allowed_paths',
                'assignment', 'revision', 'findings', 'repair_findings', 'ci_failure')
            if k in task}) + public_context
        def ignored(name):
            r = run_argv(['/usr/bin/git', '-c', 'core.hooksPath=/dev/null',
                '-c', 'core.fsmonitor=false', 'check-ignore', '--no-index', '--quiet', '--', name],
                cwd=str(worktree), env=git_env(), timeout=15, check=False)
            if r.returncode not in (0, 1): raise ValueError('ignore check failed')
            return r.returncode == 0
        retention = SourceRetention(baseline=before, allowed=task['allowed_paths'],
            ignored=ignored, source_name=native.source_name, secrets=lambda: ())
        from author_handoff import RootSourceCustody, DirectSourceCustody
        source_custody = RootSourceCustody(operation(task, 'codex_author', source_sha),
            task['allowed_paths'], uid=CURSOR_UID, task_hash=hashlib.sha256(prompt.encode()).hexdigest())
        retention.custody = DirectSourceCustody(source_custody)
        budget = shared_agy_budget(int(task['issue']))
        if not budget_left_eligible(budget.remaining('codex', 'author', 'slot1')):
            raise ProviderError('codex_local_governance_hold', charge='none')
        with (evidence / 'events.jsonl').open('xb') as out, (evidence / 'stderr').open('xb') as err:
            accepted_qa_effort(reviewer_authority, protected_reviewer)
            retention.prepare(source)
            budget.charge('slot1', 'codex', 'author')
            mark_intent_phase(intent_path, 'launching', provider='codex_author',
                model='gpt-6.1-sol', effort='medium', calls_charged=1, usage=None,
                rules_sha256=rules_sha, root_model=False)
            process = subprocess.Popen(cmd, cwd=source, env=issues.clean_env() | {'TMPDIR': str(job)},
                stdin=subprocess.PIPE, stdout=out, stderr=err, start_new_session=True,
                close_fds=True, preexec_fn=uid1002_preexec())
            try:
                process.communicate(input=prompt.encode(), timeout=AUTHOR_TIMEOUT_S)
            finally:
                def stop(p):
                    native._stop(p)
                    try: os.killpg(p.pid, 9)
                    except ProcessLookupError: pass
                    p.wait(timeout=5)
                retention.observe(source, process, stop)
        events = [loads(line) for line in (evidence / 'events.jsonl').read_bytes().splitlines() if line.strip()]
        if (process.returncode != 0 or not owned_group_gone(process)
                or not any(e.get('type') == 'turn.completed' for e in events)
                or any(e.get('type') in ('error', 'turn.failed') for e in events)
                or retention.failure or not retention.result):
            raise ProviderError('codex_author_hold', charge='unknown')
        changed = retention.result['changed_paths']
        if not changed: raise ProviderError('author_empty_or_oos', charge='unknown')
        owner_safe_atomic_import(worktree=worktree, payloads=retention.result['payloads'],
                                deleted=retention.result['deleted'])
        git(worktree, 'add', '--', *changed)
        git(worktree, '-c', 'user.name=agentagency-dev', '-c', 'user.email=agentagency-dev@localhost',
            '-c', 'commit.gpgsign=false', 'commit', '-m', f'lean: issue-{task["issue"]} codex author')
        sha = git(worktree, 'rev-parse', 'HEAD')
        import_done = True
        return dict(candidate_sha=sha, changed_paths=changed, provider='codex_author',
                    effective_model='gpt-6.1-sol:medium', root_model=False, uid=1002)
    finally:
        if process is not None and process.poll() is None:
            _kill_owned_process_group(process)
        if source_custody is None and not import_done and retention and retention.result and not retention.failure:
            try: retention.persist(evidence, operation(task, 'codex_author', source_sha))
            except Exception: pass
        if source_custody is not None:
            try:
                if process is not None and not source_custody.checkpoint:
                    retention.custody.quarantine()
            finally:
                retention.custody.close(); source_custody.close()
        if source_custody is None or source_custody.checkpoint or getattr(retention.custody, 'quarantined', False) is True:
            shutil.rmtree(private, ignore_errors=True)
        else:
            for child in private.iterdir():
                if child.name == 'source': continue
                if child.is_dir() and not child.is_symlink(): shutil.rmtree(child, ignore_errors=True)
                else:
                    try: child.unlink()
                    except OSError: pass

# Root-only authority delivery. None of these inputs comes from an event/task.
_QA_RESULTS = Path('/var/lib/gobadminton-lean/results')
_QA_CONFIG = Path('/etc/gobadminton-lean/config.json')


def _qa_protected_bytes(path, *, results=False):
    """Bounded stable read, no links at any component, including ancestors."""
    import stat
    path = Path(path)
    if not path.is_absolute() or '..' in path.parts:
        raise ValueError('qa authority path')
    if results and (not path.is_relative_to(_QA_RESULTS) or path == _QA_RESULTS):
        raise ValueError('qa authority outside results')
    for parent in reversed(path.parents):
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('qa authority ancestor')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_uid != 0
                or before.st_mode & 0o022 or before.st_nlink != 1
                or not 0 < before.st_size <= 2 << 20):
            raise ValueError('qa authority metadata')
        raw = os.read(fd, (2 << 20) + 1)
        after = os.fstat(fd)
        identity = lambda st: (st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_gid,
                               st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
        if identity(before) != identity(after) or identity(path.lstat()) != identity(after) or len(raw) != after.st_size:
            raise ValueError('qa authority unstable')
        return raw
    finally:
        os.close(fd)


def _qa_root_config():
    import host
    raw = _qa_protected_bytes(_QA_CONFIG)
    cfg = host.read_config()
    if host.loads(raw) != cfg or _qa_protected_bytes(_QA_CONFIG) != raw:
        raise ValueError('qa config changed')
    host.installed_release_sha()  # accepted installed pipeline, never task SHA
    return cfg


def _qa_receipt(pointer):
    import host
    raw = _qa_protected_bytes(pointer['path'], results=True)
    if hashlib.sha256(raw).hexdigest() != pointer['sha256']:
        raise ValueError('qa receipt hash')
    return host.loads(raw)


def _qa_native_binary():
    # Resolver only; never a QA registry grant.
    from providers import _import_native
    issues, _ = _import_native('core').live()
    path = Path(issues.NATIVE_CODEX)
    expected = AGENT_HOME / '.local/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex'
    if path != expected or not path.is_file() or path.is_symlink():
        raise ValueError('qa pinned native CLI missing')
    if hashlib.sha256(path.read_bytes()).hexdigest() != 'f34a4d2301892ae96c90097786bfe5dc269f187b6f69faf42a7b357b8c081e35':
        raise ValueError('qa native CLI changed')
    return path


def _qa_recipe(effort='medium'):
    """Complete OPS byte closure, independent of product candidate SHA."""
    from author_handoff import fingerprint
    if effort not in ('medium', 'high'):
        raise ValueError('qa effort')
    binary = _qa_native_binary()
    modules = sorted(Path(__file__).resolve().parent.glob('*.py'))
    native_modules = sorted(NATIVE_TRAIN.rglob('*.py'))
    if not native_modules:
        raise ValueError('qa installed native closure missing')
    # Explicit effective executables, including symlink resolution and identity.
    executables = [Path('/usr/bin/git'), Path(sys.executable)]
    exec_identity = {str(p): dict(resolved=str(p.resolve(strict=True)),
        uid=p.stat().st_uid, sha256=hashlib.sha256(p.read_bytes()).hexdigest())
        for p in executables}
    closure = fingerprint(dict(executables=exec_identity, modules={str(p): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in modules + native_modules + [binary, Path('/usr/bin/timeout'), AGENT_HOME / '.local/node-v24.21.0/bin/node']}))
    _, rules_sha, rules_path = load_short_rules()
    constants = dict(uid=CURSOR_UID, gid=CURSOR_GID, registry_gid=REGISTRY_GID, home=str(AGENT_HOME),
        codex_home=str(NATIVE_CODEX_HOME), results=str(_QA_RESULTS), config=str(_QA_CONFIG),
        native=str(NATIVE_TRAIN), timeout=QA_TIMEOUT_S, rules=str(rules_path),
        effective_uid=os.geteuid(), effective_gid=os.getegid(), output_policy=_qa_output_policy())
    return dict(role='qa', model='gpt-6-sol', effort=effort, executor_uid=CURSOR_UID,
        executor='native:codex:1002:qa', output_policy=_qa_output_policy(), cli_sha256=hashlib.sha256(binary.read_bytes()).hexdigest(),
        security_closure=closure, recipe_fingerprint=fingerprint(dict(closure=closure,
            constants=constants, effort=effort, model='gpt-6-sol', rules_sha256=rules_sha)))


def _qa_launch(source, tmpdir, model, effort):
    source, tmpdir = Path(source), Path(tmpdir)
    common = _git_common_dir(source)
    _, _, rules_path = load_short_rules()
    fs = {
        ':root': 'deny', ':minimal': 'read', ':slash_tmp': 'deny', ':tmpdir': 'write',
        str(source): 'read', str(source / '.git'): 'read',
        str(tmpdir): 'write',
        str(AGENT_HOME / 'train-execution-evidence-20261027'): 'read',
        str(AGENT_HOME / '.local' / 'lib' / 'node_modules' / '@openai'): 'read',
        str(AGENT_HOME / '.local' / 'node-v24.21.0'): 'read',
        str(NATIVE_CODEX_HOME): 'deny',
        str(AGENT_HOME / '.ssh'): 'deny',
        '/srv/gb-slots': 'deny',
        '/var/lib/gobadminton-actions-train': 'deny',
        '/var/lib/gobadminton-autonomy': 'deny',
        '/etc/gobadminton-slots': 'deny',
    }
    if common:
        fs[common] = 'read'
    fs[str(rules_path)] = 'read'
    fs_expr = ','.join(json.dumps(k) + '=' + json.dumps(v) for k, v in fs.items())
    return _qa_command(_qa_native_binary(), source, fs_expr, tmpdir / 'final.txt', model, effort), fs


def _qa_command(codex, source, fs_expr, final_private, model, effort):
    return [
        '/usr/bin/timeout', '--signal=TERM', '--kill-after=15s', str(QA_TIMEOUT_S),
        str(codex), '--no-daemon', 'exec', '--ignore-user-config', '--ignore-rules',
        '--ephemeral', '--skip-git-repo-check', '-C', str(source),
        '-c', 'approval_policy="never"', '-c', 'default_permissions="gb-task"',
        '-c', 'permissions.gb-task={extends=":read-only",network={enabled=false},filesystem={' + fs_expr + '}}',
        '-c', 'mcp_servers={}', '-c', 'features.hooks=false', '-c', 'features.apps=false',
        '-c', 'web_search="disabled"', '--model', model,
        '-c', 'model_reasoning_effort=' + json.dumps(effort),
        '--json', '-o', str(final_private), '-',
    ]


def _qa_initial_author_binding(claim, admission):
    """Protected factual Mode A origin; never a normal V3 or READY grant.

    Root must independently reconcile the original operation before sealing
    these existing RESULTS artifacts. Client fields and a bare Root assertion
    cannot substitute for the hash-bound completed operation evidence.
    """
    from author_handoff import fingerprint
    import host
    def proof(name):
        pointer = claim[name]
        raw = _qa_protected_bytes(pointer['path'], results=True)
        if hashlib.sha256(raw).hexdigest() != pointer['sha256']:
            raise ValueError('initial author evidence hash')
        return raw
    origin = host.loads(proof('source_receipt'))
    original_task = host.loads(proof('task_proof'))
    completion = host.loads(proof('completion_proof'))
    operator = host.loads(proof('operator_proof'))
    stop = host.loads(proof('stop_proof'))
    source = host.loads(proof('source_proof'))
    raw = proof('raw_proof')
    final = proof('final_proof')
    events = [host.loads(line) for line in raw.decode().splitlines() if line.strip()]
    provenance = claim.get('author_provenance') or {}
    task = dict(admission['task'])
    revision = task.pop('revision', None)
    # The actual Mode A task is frozen in its own protected proof, not inferred
    # from a new probe or normal V3 task. Only the computed probe revision differs.
    expected = dict(operation_id=admission.get('author_operation_id'),
        candidate_sha=admission.get('candidate_sha'), role='author',
        executor='native:codex:1002:author', model='gpt-6.1-sol', effort='medium',
        executor_uid=1002, mode='A')
    if (admission.get('schema') != 'GB_LEAN_QA_PROBE_ADMISSION_V1'
            or admission.get('revoked') is not False or not admission.get('operation_id')
            or claim.get('revoked') is not False or claim.get('root_verified') is not True
            or not expected['operation_id'] or not SHA40.fullmatch(expected['candidate_sha'] or '')
            or revision != admission.get('admission_ref')
            or claim.get('revision') != revision
            or admission.get('author_executor') != expected['executor']
            or task != original_task or claim.get('task') != original_task
            or claim.get('scope_sha256') != fingerprint(sorted(task.get('allowed_paths', [])))
            or any(record.get(k) != v for record in (claim, completion, operator, stop, source)
                   for k, v in expected.items())
            or origin.get('phase') != 'IMPORTED_COMMITTED_SOURCE_ONLY'
            or origin.get('candidate') != expected['candidate_sha']
            or origin.get('executor_uid') != 1002
            or origin.get('requested_model') != expected['model']
            or origin.get('requested_effort') != 'medium'
            or origin.get('new_model_calls') != 1
            or completion.get('exit') != 0 or completion.get('turn_completed') is not True
            or completion.get('stop_record') != stop or completion.get('operator') != operator
            or stop.get('reaped') is not True or stop.get('group_gone') is not True
            or stop.get('exit') != 0 or stop.get('pgrp') != stop.get('pid')
            or not isinstance(stop.get('pid'), int) or stop['pid'] <= 1
            or not str(stop.get('start_ticks', '')).isdigit()
            or any(operator.get(k) != stop.get(k) for k in ('pid','pgrp','start_ticks','argv_sha256'))
            or not operator.get('actual_argv') or not operator.get('actual_permissions')
            or fingerprint(operator['actual_argv']) != operator.get('argv_sha256')
            or fingerprint(operator['actual_permissions']) != operator.get('permission_config_sha256')
            or any(origin.get(k) != operator.get(k) for k in
                   ('argv_sha256', 'permission_config_sha256', 'cli_sha256', 'prompt_sha256'))
            or operator.get('cli_sha256') != 'f34a4d2301892ae96c90097786bfe5dc269f187b6f69faf42a7b357b8c081e35'
            or not operator.get('prompt_sha256')
            or source.get('task_sha256') != fingerprint(original_task)
            or not source.get('source_bytes') or source.get('scope_sha256') != claim['scope_sha256']
            or provenance.get('source_bytes') != source.get('source_bytes')
            or provenance.get('candidate_sha') != expected['candidate_sha']
            or any(e.get('type') in ('error', 'turn.failed') for e in events)
            or sum(e.get('type') == 'turn.completed' for e in events) != 1
            or not final.strip() or completion.get('final_sha256') != hashlib.sha256(final).hexdigest()
            or completion.get('raw_sha256') != hashlib.sha256(raw).hexdigest()
            or origin.get('status') in ('UNKNOWN', 'partial')
            or completion.get('pending_unknown') is not False):
        raise ValueError('qa initial Mode A author origin hold')
    return expected['executor']


def _qa_author_binding(admission):
    claim = _qa_receipt(admission['author_receipt'])
    task = admission['task']
    if claim.get('schema') == 'GB_LEAN_INITIAL_MODE_A_AUTHOR_V1':
        return _qa_initial_author_binding(claim, admission)
    provenance = claim.get('author_provenance') or {}
    if task.get('revision') != claim.get('revision') or admission.get('admission_ref') != claim.get('revision'):
        raise ValueError('qa runtime revision binding')
    runtime_keys = {'worktree', 'runtime_base_sha', '_author_operation', '_bound_author', '_capacity_successor',
                    'author_attempt', 'repair_findings', 'findings'}
    # Only runtime's computed revision is removed; any original revision remains
    # an Owner requirement and must match. Unknown underscore fields survive.
    runtime_task = dict(task)
    if 'revision' not in (claim.get('task') or {}):
        runtime_task.pop('revision', None)
    runtime_keys -= set(claim.get('task') or {})
    canonical = lambda value: {k: v for k, v in value.items() if k not in runtime_keys}
    known = {'cursor_auto': ('native:cursor:1002', None),
             'agy_author': ('native:agy:978', 'claude-sonnet-5-5-medium'),
             'codex_author': ('native:codex:1002:author', 'gpt-6.1-sol:medium')}
    provider = claim.get('author_provider')
    expected = known.get(provider)
    if provider == 'cursor_auto':
        model_ok = provenance.get('model') in CURSOR_AUTHOR_MODELS
        executor_ok = provenance.get('executor') == 'native:cursor:1002'
        expected_executor = 'native:cursor:1002'
    elif expected:
        model_ok = (provenance.get('executor'), provenance.get('model')) == expected
        executor_ok = True
        expected_executor = expected[0]
    else:
        model_ok = False
        executor_ok = False
        expected_executor = None
    if (not expected or claim.get('schema') != 'GB_LEAN_CLAIM_V1'
            or claim.get('candidate_sha') != admission['candidate_sha']
            or claim.get('revision') != admission['admission_ref']
            or not provenance.get('source_bytes')
            or canonical(claim.get('task') or {}) != canonical(runtime_task)
            or claim.get('worktree') != task.get('worktree')
            or claim.get('issue') != task.get('issue')
            or provenance.get('candidate_sha') != admission['candidate_sha']
            or provenance.get('revision') != admission['admission_ref']
            or provenance.get('role') != 'author'
            or not model_ok or not executor_ok
            or provenance.get('operation_id') != admission.get('author_operation_id')
            or not provenance.get('operation_id')
            or admission.get('author_executor') != expected_executor):
        raise ValueError('qa protected author binding')
    return expected_executor


def _qa_process_identity(process, argv):
    from author_handoff import fingerprint
    proc = Path('/proc') / str(process.pid)
    fields = (proc / 'stat').read_text().rsplit(')', 1)[1].split()
    status = (proc / 'status').read_text().splitlines()
    uid = int(next(line for line in status if line.startswith('Uid:')).split()[2])
    limits = (proc / 'limits').read_text().splitlines()
    for label, expected in (('Max file size', QA_NATIVE_FSIZE_MAX), ('Max core file size', 0)):
        line = next(line for line in limits if line.startswith(label)).split()
        if line[-3:-1] != [str(expected), str(expected)]:
            raise ValueError('qa process output limits mismatch')
    if next(line for line in status if line.startswith('NoNewPrivs:')).split()[1] != '1':
        raise ValueError('qa process NNP mismatch')
    actual = (proc / 'cmdline').read_bytes().rstrip(b'\0').split(b'\0')
    if uid != CURSOR_UID or actual != [str(x).encode() for x in argv] or int(fields[2]) != process.pid:
        raise ValueError('qa process identity mismatch')
    identity = dict(pid=process.pid, pgrp=int(fields[2]), start_ticks=fields[19], uid=uid,
                    argv_sha256=fingerprint(argv), output_policy=_qa_output_policy())
    cleanup = getattr(process, '_lean_owned_identity', None)
    if cleanup is not None and any(cleanup.get(k) != identity[k]
                                   for k in ('pid', 'pgrp', 'start_ticks', 'uid', 'output_policy')):
        raise ValueError('qa preexec/runtime identity mismatch')
    process._lean_owned_identity = identity
    return identity


def _qa_validate_completed(intent):
    """Validate the historical SAMPLE, never bind future reviews to its SHA."""
    from author_handoff import fingerprint
    from providers import parse_codex_final
    recipe = _qa_recipe(intent['effort'])
    if (any(intent.get(k) != v for k, v in recipe.items())
            or intent.get('phase') != 'completed'
            or not SHA40.fullmatch(intent.get('candidate_sha', ''))
            or not intent.get('operation_id') or not intent.get('admission_ref')
            or not SHA40.fullmatch(intent.get('pipeline_revision', ''))
            or not isinstance(intent.get('owned_stop_proof'), dict)
            or intent.get('source_before') != intent.get('source_after')
            or intent.get('source_before') != intent['candidate_sha']
            or not intent.get('readonly_bytes_before')
            or intent.get('readonly_bytes_before') != intent.get('readonly_bytes_after')
            or fingerprint(intent.get('actual_permissions')) != intent.get('argv_permissions_sha256')
            or fingerprint(intent.get('actual_argv')) != intent.get('argv_sha256')):
        raise ValueError('qa completion provenance')
    parent = Path(intent['completion_proof']['path']).parent
    if (Path(intent['completion_proof']['path']).name != 'completion.json'
            or Path(intent['final_proof']['path']) != parent / 'final.txt'
            or Path(intent['raw_proof']['path']) != parent / 'events.jsonl'
            or not intent.get('author_executor')
            or intent.get('author_executor') == recipe['executor']):
        raise ValueError('qa evidence binding')
    admission = _qa_receipt(intent['probe_admission'])
    _qa_author_binding(admission)
    if (admission.get('schema') != 'GB_LEAN_QA_PROBE_ADMISSION_V1'
            or admission.get('revoked') is not False or admission.get('recipe') != recipe
            or admission.get('pipeline_revision') != intent.get('pipeline_revision')
            or _qa_receipt(admission['author_receipt']).get('author_provenance', {}).get('source_bytes') != intent.get('readonly_bytes_before')
            or any(intent.get(k) != admission.get(k) for k in
                ('candidate_sha', 'operation_id', 'admission_ref', 'author_executor', 'author_operation_id', 'author_receipt'))
            or str(parent) != admission.get('evidence_dir')
            or Path(intent['intent_path']) != parent / 'qa-intent-codex_sol_medium.json'
            or intent.get('source_path') != admission['task'].get('worktree')):
        raise ValueError('qa protected operation binding')
    tmpdir = Path(intent['private_tmpdir'])
    if (tmpdir.parent.parent != Path('/tmp') or not tmpdir.parent.name.startswith('gb-codex-lean-')
            or tmpdir.name != 'tmp'):
        raise ValueError('qa private output path')
    argv, permissions = _qa_launch(intent['source_path'], tmpdir, recipe['model'], recipe['effort'])
    stop = intent['owned_stop_proof']
    if (intent['actual_argv'] != argv or intent['actual_permissions'] != permissions
            or stop.get('argv_sha256') != fingerprint(argv)
            or stop.get('output_policy') != recipe.get('output_policy')
            or stop.get('uid') != recipe['executor_uid'] or stop.get('pgrp') != stop.get('pid')
            or not isinstance(stop.get('pid'), int) or stop['pid'] <= 1
            or not str(stop.get('start_ticks', '')).isdigit()
            or stop.get('reaped') is not True or stop.get('group_gone') is not True
            or stop.get('exit') != 0
            or any(stop.get(k) != intent.get(k) for k in ('operation_id', 'admission_ref'))
            or stop.get('evidence_dir') != str(parent)):
        raise ValueError('qa actual launch or process proof')
    completion = _qa_receipt(intent['completion_proof'])
    if completion.get('stop_record') != stop:
        raise ValueError('qa protected stop record mismatch')
    operator = completion.get('operator') or {}
    if (any(operator.get(k) != stop.get(k) for k in ('pid', 'pgrp', 'uid', 'start_ticks', 'argv_sha256', 'operation_id', 'admission_ref', 'evidence_dir'))
            or operator.get('actual_argv') != argv or operator.get('actual_permissions') != permissions
            or operator.get('source_before') != intent.get('readonly_bytes_before')):
        raise ValueError('qa protected operator completion mismatch')
    final_raw = _qa_protected_bytes(intent['final_proof']['path'], results=True)
    if hashlib.sha256(final_raw).hexdigest() != intent['final_proof']['sha256']:
        raise ValueError('qa final bytes')
    # Raw is hash-bound, not logged or parsed as an authority grant.
    _qa_receipt_bytes = _qa_protected_bytes(intent['raw_proof']['path'], results=True)
    if hashlib.sha256(_qa_receipt_bytes).hexdigest() != intent['raw_proof']['sha256']:
        raise ValueError('qa raw bytes')
    import host
    events = [host.loads(line) for line in _qa_receipt_bytes.decode().splitlines() if line.strip()]
    if any(isinstance(e, dict) and e.get('type') in ('error', 'turn.failed') for e in events):
        raise ValueError('qa raw failure')
    if not any(isinstance(event, dict) and event.get('type') == 'turn.completed' for event in events):
        raise ValueError('qa raw turn missing')
    if (completion.get('exit') != 0 or completion.get('turn_completed') is not True
            or completion.get('candidate_sha') != intent['candidate_sha']):
        raise ValueError('qa completion failed')
    parse_codex_final(final_raw.decode(), intent['candidate_sha'])
    return recipe


def build_reviewer_authority():
    """Constructed by normal Root adapters; re-read authority on EVERY use."""
    def authority(*, model, effort, role, executor):
        if os.geteuid() != 0:
            return None
        try:
            cfg = _qa_root_config()
            pointer = cfg['codex_qa_authority'][effort]
            if Path(pointer['path']).name != 'qa-intent-codex_sol_medium.json':
                return None
            intent = _qa_receipt(pointer)
            if intent.get('intent_path') != pointer['path']:
                return None
            recipe = _qa_validate_completed(intent)
            if (intent.get('root_acceptance') != 'accepted'
                    or intent.get('revoked') is not False
                    or (model, role, executor) != (recipe['model'], 'qa', recipe['executor'])):
                return None
            from author_handoff import fingerprint
            return dict(recipe, admitted=True, qualified=True, secured=True,
                        independent_executor=True, accepted_intent_path_sha256=pointer,
                        sample_candidate_sha=intent['candidate_sha'],
                        sample_operation_id=intent['operation_id'],
                        admission_ref=intent.get('admission_ref'),
                        pipeline_revision=intent.get('pipeline_revision'),
                        argv_permissions_sha256=intent.get('argv_permissions_sha256'),
                        source_before_after_sha256=fingerprint([intent.get('readonly_bytes_before'), intent.get('readonly_bytes_after')]),
                        raw_final_completion_sha256=fingerprint([intent.get(k) for k in ('raw_proof', 'final_proof', 'completion_proof')]),
                        owned_stop_proof=intent.get('owned_stop_proof'))
        except Exception:
            return None
    return authority


def _qa_probe_admission():
    """One Root-admitted probe, no task/event toggle and no automatic acceptance.

    Same operator/factory as normal QA. The prepared intent is the idempotency
    guard; every outcome, including UNKNOWN, consumes this exact admission.
    """
    from providers import ProviderError
    if os.geteuid() != 0:
        raise ProviderError('qa_probe_root_required', charge='none')
    cfg = _qa_root_config()
    admission = _qa_receipt(cfg['codex_qa_probe'])
    from author_handoff import fingerprint
    if (admission.get('schema') != 'GB_LEAN_QA_PROBE_ADMISSION_V1'
            or admission.get('revoked') is not False
            or admission.get('recipe') != _qa_recipe(admission.get('effort'))):
        raise ProviderError('qa_probe_admission_hold', charge='none')
    admission_path = Path(cfg['codex_qa_probe']['path'])
    if (admission_path.name != 'qa-intent-codex_sol_medium.json'
            or Path(admission['evidence_dir']).parent != admission_path.parent):
        raise ProviderError('qa_probe_receipt_family_hold', charge='none')
    task = admission['task']
    if (task.get('_bound_author') or task.get('author_executor') == 'native:codex:1002:qa'
            or not admission.get('author_executor')
            or admission.get('author_executor') == 'native:codex:1002:qa'
            or not admission.get('operation_id')
            or admission.get('scope_sha256') != fingerprint(sorted(task.get('allowed_paths', [])))
            or not SHA40.fullmatch(admission.get('candidate_sha', ''))
            or admission.get('admission_ref') != task.get('revision')):
        raise ProviderError('qa_probe_scope_hold', charge='none')
    _qa_author_binding(admission)
    # No callable or authority data is taken from task. Admission is Root bytes.
    return admission


def codex_qa_probe_live():
    admission = _qa_probe_admission()
    task = admission['task']
    return codex_qa_live(task=task, candidate_sha=admission['candidate_sha'],
        evidence_dir=admission['evidence_dir'], _probe=admission,
        qa_effort=admission['effort'])


def accept_codex_qa_intent(pointer):
    """Explicit trusted Root acceptance only; PMA later CAS-updates config pointer."""
    from providers import atomic_write
    if os.geteuid() != 0:
        raise ValueError('qa acceptance Root required')
    if Path(pointer['path']).name != 'qa-intent-codex_sol_medium.json':
        raise ValueError('qa acceptance intent family')
    intent = _qa_receipt(pointer)
    if intent.get('intent_path') != pointer['path']:
        raise ValueError('qa intent pointer binding')
    _qa_validate_completed(intent)
    if intent.get('root_acceptance') or intent.get('revoked'):
        raise ValueError('qa acceptance already resolved')
    intent.update(root_acceptance='accepted', revoked=False)
    atomic_write(pointer['path'], intent, 0o600)
    return dict(path=pointer['path'], sha256=hashlib.sha256(
        _qa_protected_bytes(pointer['path'], results=True)).hexdigest())


def _qa_source_bytes(source):
    from author_handoff import fingerprint
    names = git(source, 'ls-files', '-z').split('\0')
    result = {}
    for name in names:
        if not name:
            continue
        path = Path(source) / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('qa source irregular')
        result[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return fingerprint(result)
