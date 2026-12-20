#!/usr/bin/env python3
"""Dependency-free, deliberately bounded foundation checks, not runtime QA."""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path.cwd().resolve()  # Installed checker validates the slot worktree (cwd).
METHODS = {"get", "post", "put", "patch", "delete", "head", "options", "trace"}
MUTATIONS = {"post", "put", "patch", "delete"}
REQUIRED = [
    "README.md", "AGENTS.md", "CONTRIBUTING.md", "SECURITY.md", "docs/README.md",
    "docs/manifest/OWNER_DECISIONS.md", "docs/manifest/PROJECT_MANIFEST.md",
    "docs/manifest/OPEN_DECISIONS.md", "docs/architecture/OVERVIEW.md",
    "docs/architecture/STACK.md", "docs/architecture/MODULE_BOUNDARIES.md",
    "docs/domain/MODEL.md", "docs/domain/STATES_AND_INVARIANTS.md",
    "docs/domain/PERMISSIONS.md", "docs/data/DATA_MODEL.md",
    "docs/api/API_POLICY.md", "docs/integrations/AUTH.md",
    "docs/integrations/PAYMENTS_FUTURE.md", "docs/platforms/IOS_ANDROID.md",
    "docs/security/SECURITY_AND_PRIVACY.md", "docs/operations/DEPLOYMENT_AND_RECOVERY.md",
    "docs/quality/TEST_STRATEGY.md", "docs/quality/ACCEPTANCE_MATRIX.md",
    "docs/delivery/IMPLEMENTATION_SLICES.md", "docs/delivery/FOUNDATION_HANDOFF.md",
    "docs/governance/TEAM.md", "docs/governance/BOOTSTRAP.md",
    "docs/reference/SOURCES.md", "docs/reference/PRESENTATION_BRIEF.md",
    "docs/decisions/README.md", "packages/contracts/openapi.json",
] + [f"apps/{name}/README.md" for name in ("web", "mobile", "api", "worker", "admin")] + [
    f"packages/{name}/README.md" for name in ("domain", "contracts", "sdk", "design-tokens", "tooling")
]


def repository_files() -> list[Path]:
    try:
        result = subprocess.run(
            ["git", "ls-files", "-z"], cwd=ROOT, check=True,
            capture_output=True, timeout=10,
        )
        return [ROOT / name for name in result.stdout.decode("utf-8").split("\0") if name]
    except (OSError, subprocess.SubprocessError, UnicodeError):
        excluded = {".git", "node_modules", ".next", ".expo", ".venv", "dist", "build"}
        return [p for p in ROOT.rglob("*") if p.is_file() and not excluded.intersection(p.relative_to(ROOT).parts)]


def unique_object(pairs: list[tuple[str, object]]) -> dict:
    out: dict = {}
    for key, value in pairs:
        if key in out:
            raise ValueError(f"duplicate JSON key: {key}")
        out[key] = value
    return out


def resolve_ref(document: dict, reference: str) -> object:
    if not reference.startswith("#/"):
        raise ValueError(f"only local JSON refs supported by this check: {reference}")
    node: object = document
    for token in reference[2:].split("/"):
        key = unquote(token).replace("~1", "/").replace("~0", "~")
        if isinstance(node, list):
            node = node[int(key)]
        elif isinstance(node, dict):
            node = node[key]
        else:
            raise ValueError(f"ref walks into scalar: {reference}")
    return node


def all_refs(node: object):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "$ref":
                yield value
            else:
                yield from all_refs(value)
    elif isinstance(node, list):
        for value in node:
            yield from all_refs(value)


def dereference(document: dict, node: dict) -> dict:
    seen: set[str] = set()
    while "$ref" in node:
        ref = node["$ref"]
        if ref in seen:
            raise ValueError(f"cyclic parameter ref: {ref}")
        seen.add(ref)
        node = resolve_ref(document, ref)
        if not isinstance(node, dict):
            raise ValueError(f"expected object ref: {ref}")
    return node


# Clean issue #23: bounded set of exact existing proof/bodyless operations only
ADMIN_PROOF_ROUTES = {
    "/admin/auth/{provider}/start",
    "/admin/auth/webauthn/options",
    "/admin/auth/webauthn/verify",
}
BODYLESS_DELETES = {
    "/me/linked-providers/{provider}", "/me/sessions/{sessionId}", "/me/avatar",
}


def admin_proof_exemption(document: dict, route: str, method: str,
                          operation: dict, headers: dict) -> bool:
    # Owner #480: one closed DEV key ceremony, nonce header/body and no cookie authority.
    if method == "post" and route == "/admin/auth/dev-qa-key":
        body = operation.get("requestBody", {})
        schema = document.get("components", {}).get("schemas", {}).get("AdminDevQaKeyRequest", {})
        props = schema.get("properties", {})
        return (operation.get("x-auth-challenge-protocol") == "admin-dev-qa-key-nonce-v1"
                and operation.get("security") == [] and operation.get("x-client-surface") == "admin-only"
                and headers.get("origin", {}).get("required") is True
                and headers.get("origin", {}).get("schema", {}).get("type") == "string"
                and headers.get("origin", {}).get("description") == "Exact DEV ADMIN_ORIGIN; POST JSON only."
                and headers.get("x-csrf-token", {}).get("required") is True
                and headers.get("x-csrf-token", {}).get("schema", {}).get("type") == "string"
                and headers.get("x-csrf-token", {}).get("schema", {}).get("pattern") == "^[A-Za-z0-9_-]{43}$"
                and body.get("required") is True
                and body.get("content", {}).get("application/json", {}).get("schema", {}).get("$ref") == "#/components/schemas/AdminDevQaKeyRequest"
                and schema.get("additionalProperties") is False
                and set(schema.get("required", [])) == {"key", "requestNonce"}
                and set(props) == {"key", "requestNonce"}
                and props.get("key", {}).get("pattern") == "^[A-Za-z0-9_-]{64}$"
                and props.get("key", {}).get("writeOnly") is True
                and props.get("key", {}).get("type") == "string"
                and props.get("requestNonce", {}).get("type") == "string"
                and props.get("requestNonce", {}).get("pattern") == "^[A-Za-z0-9_-]{43}$")
    if (method != "post" or route not in ADMIN_PROOF_ROUTES
            or operation.get("x-auth-challenge-protocol") != "admin-bound-single-use-v1"):
        return False
    origin = headers.get("origin", {})
    if (origin.get("required") is not True
            or origin.get("schema", {}).get("type") != "string"
            or origin.get("description") != "Exact isolated ADMIN_ORIGIN; consumer origins rejected."):
        return False
    if route == "/admin/auth/{provider}/start":
        return operation.get("security") == []
    # Explicit OR alternatives, never inherited consumer credentials or anonymous access.
    security = operation.get("security")
    if (not isinstance(security, list) or len(security) != 2
            or {"AdminSessionCookie": []} not in security
            or {"AdminMfaTicket": []} not in security
            or headers.get("x-csrf-token", {}).get("required") is not True):
        return False
    schemes = document.get("components", {}).get("securitySchemes", {})
    return all(
        all(schemes.get(name, {}).get(key) == value for key, value in {
            "type": "apiKey", "in": "cookie", "name": cookie,
        }.items())
        for name, cookie in (
            ("AdminSessionCookie", "__Host-gb_admin_session"),
            ("AdminMfaTicket", "__Host-gb_admin_mfa"),
        )
    )


def consumer_oauth_link_exemption(document: dict, route: str, method: str,
                                  operation: dict, headers: dict) -> bool:
    """Only the actual cookie/session-bound OAuth initiation, never a business receipt."""
    if (method != "post" or route != "/me/linked-providers/{provider}/link"
            or operation.get("x-auth-challenge-protocol") != "consumer-oauth-link-bound-single-use-v1"
            or operation.get("security") != [{"cookieSession": []}]):
        return False
    origin = headers.get("origin", {})
    csrf = headers.get("x-csrf-token", {})
    if (origin.get("required") is not True
            or origin.get("schema", {}).get("type") != "string"
            or origin.get("description") != "Exact allowed consumer web Origin; validated by requireCookieMutation."
            or csrf.get("required") is not True
            or csrf.get("schema", {}).get("type") != "string"):
        return False
    scheme = document.get("components", {}).get("securitySchemes", {}).get("cookieSession", {})
    return all(scheme.get(key) == value for key, value in {
        "type": "apiKey", "in": "cookie", "name": "__Host-gb_session",
    }.items())



# Closed native proof protocol from NativeAuthController/Service. These commands
# consume proofs/credentials, not MutationRunner receipts. Never match a prefix.
NATIVE_PROOF_COMMANDS = {
    "/auth/native/transactions": ("nativeAuthCreate", "NativeTransactionRequest"),
    "/auth/native/exchange": ("nativeAuthExchange", "NativeExchangeRequest"),
    "/auth/native/refresh": ("nativeAuthRefresh", "NativeRefreshRequest"),
    "/auth/native/logout": ("nativeAuthLogout", "NativeLogoutRequest"),
    "/auth/native/transactions/{transactionId}/bind": ("nativeAuthBind", None),
    "/auth/native/transactions/{transactionId}/complete": ("nativeAuthComplete", None),
    "/auth/native/transactions/{transactionId}/cancel": ("nativeAuthCancel", None),
    "/auth/native/transactions/{transactionId}/reauth-start": ("nativeReauthBrowserStart", None),
    "/auth/native/transactions/{transactionId}/attach-start": ("nativeAttachStart", None),
}
# Device reauth is a separate closed bearer protocol. Detach is a business
# MutationRunner receipt and must NEVER inherit the proof-command key exemption.
NATIVE_REAUTH_COMMANDS = {
    "/auth/native/reauth/transactions": ("nativeReauthCreate", "NativeReauthTransactionRequest"),
    "/auth/native/reauth/exchange": ("nativeReauthExchange", "NativeReauthExchangeRequest"),
    "/auth/native/reauth/detach": ("nativeReauthDetach", "NativeDetachRequest"),
    "/auth/native/reauth/cancel": ("nativeReauthCancel", None),
}
# Only these exact attach declarations share the bounded bearer proof transport.
NATIVE_ATTACH_COMMANDS = {
    "/auth/native/attach/transactions": ("nativeAttachCreate", "NativeAttachTransactionRequest"),
    "/auth/native/attach/exchange": ("nativeAttachExchange", "NativeAttachExchangeRequest"),
    "/auth/native/attach/commit": ("nativeAttachCommit", "NativeAttachRequest"),
    "/auth/native/attach/cancel": ("nativeAttachCancel", None),
}
NATIVE_OPAQUE = {"type": "string", "pattern": "^[A-Za-z0-9_-]{43}$"}
NATIVE_CLIENT = {"type": "string", "pattern": "^[A-Za-z0-9._-]{1,80}$"}
NATIVE_REDIRECT = {"type": "string", "format": "uri", "maxLength": 512}
NATIVE_REQUEST_FIELDS = {
    "NativeTransactionRequest": ({
        "clientId": NATIVE_CLIENT, "redirectUri": NATIVE_REDIRECT,
        "codeChallenge": NATIVE_OPAQUE, "codeChallengeMethod": {"type": "string", "const": "S256"},
        "state": {"type": "string", "pattern": "^[A-Za-z0-9_-]{16,128}$"},
        "returnPath": {"type": "string", "maxLength": 512},
    }, {"clientId", "redirectUri", "codeChallenge", "codeChallengeMethod", "state"}),
    "NativeExchangeRequest": ({
        "clientId": NATIVE_CLIENT, "redirectUri": NATIVE_REDIRECT, "code": NATIVE_OPAQUE,
        "verifier": {"type": "string", "pattern": "^[A-Za-z0-9._~-]{43,128}$"},
    }, {"clientId", "redirectUri", "code", "verifier"}),
    "NativeRefreshRequest": ({"clientId": NATIVE_CLIENT, "refreshToken": NATIVE_OPAQUE},
                             {"clientId", "refreshToken"}),
    "NativeLogoutRequest": ({"clientId": NATIVE_CLIENT, "refreshToken": NATIVE_OPAQUE}, {"clientId"}),
}

NATIVE_REQUEST_FIELDS.update({
    "NativeReauthTransactionRequest": ({
        "clientId": NATIVE_CLIENT, "redirectUri": NATIVE_REDIRECT,
        "codeChallenge": NATIVE_OPAQUE, "codeChallengeMethod": {"type": "string", "const": "S256"},
        "state": {"type": "string", "pattern": "^[A-Za-z0-9_-]{16,128}$"},
        "operation": {"type": "string", "const": "oauth_detach"},
        "provider": {"type": "string", "enum": ["vk", "yandex"]},
    }, {"clientId", "redirectUri", "codeChallenge", "codeChallengeMethod", "state", "operation", "provider"}),
    "NativeReauthExchangeRequest": ({
        "clientId": NATIVE_CLIENT, "redirectUri": NATIVE_REDIRECT, "code": NATIVE_OPAQUE,
        "verifier": {"type": "string", "pattern": "^[A-Za-z0-9._~-]{43,128}$"},
        "transactionId": NATIVE_OPAQUE,
    }, {"clientId", "redirectUri", "code", "verifier", "transactionId"}),
    "NativeDetachRequest": ({"transactionId": NATIVE_OPAQUE, "proof": NATIVE_OPAQUE},
                            {"transactionId", "proof"}),
})


NATIVE_REQUEST_FIELDS.update({
    "NativeAttachTransactionRequest": ({**NATIVE_REQUEST_FIELDS["NativeReauthTransactionRequest"][0],
        "operation": {"type": "string", "const": "oauth_attach"}},
        NATIVE_REQUEST_FIELDS["NativeReauthTransactionRequest"][1]),
    "NativeAttachExchangeRequest": NATIVE_REQUEST_FIELDS["NativeReauthExchangeRequest"],
    "NativeAttachRequest": NATIVE_REQUEST_FIELDS["NativeDetachRequest"],
})


def native_reauth_protocol(document: dict, route: str, method: str,
                           operation: dict, parameters: list[dict]) -> bool:
    command = NATIVE_REAUTH_COMMANDS.get(route) or NATIVE_ATTACH_COMMANDS.get(route)
    if (method != "post" or command is None
            or operation.get("operationId") != command[0]
            or operation.get("x-native-auth-protocol") != ("native-operation-bound-attach-v1" if route in NATIVE_ATTACH_COMMANDS else "native-operation-bound-reauth-v1")
            or operation.get("x-native-credentials") != "native-bearer-only; reject-consumer-cookie"
            or operation.get("security") != [{"NativeBearer": []}]
            or "x-native-browser-binding" in operation):
        return False
    bearer = document.get("components", {}).get("securitySchemes", {}).get("NativeBearer", {})
    if (bearer.get("type") != "http" or bearer.get("scheme") != "bearer"
            or set(bearer) - {"type", "scheme", "description"}):
        return False
    body = operation.get("requestBody", {})
    if not isinstance(body, dict):
        return False
    content = body.get("content", {})
    if (body.get("required") is not True or not isinstance(content, dict)
            or set(content) != {"application/json"} or not isinstance(content["application/json"], dict)):
        return False
    schema = content["application/json"].get("schema", {})
    schema_name = command[1]
    if schema_name:
        if schema != {"$ref": "#/components/schemas/" + schema_name}:
            return False
        schema = document.get("components", {}).get("schemas", {}).get(schema_name, {})
        props, required = NATIVE_REQUEST_FIELDS[schema_name]
    else:
        props, required = {"transactionId": NATIVE_OPAQUE}, {"transactionId"}
    if (not isinstance(schema, dict) or schema.get("type") != "object"
            or schema.get("additionalProperties") is not False or schema.get("properties") != props
            or set(schema.get("required", [])) != required or len(schema.get("required", [])) != len(required)
            or set(schema) != {"type", "additionalProperties", "properties", "required"}):
        return False
    expected_parameters = {}
    if command[0] in {"nativeReauthDetach", "nativeAttachCommit"}:
        expected_parameters[("header", "Idempotency-Key")] = (True, {
            "type": "string", "minLength": 16, "maxLength": 128,
        })
    actual = {(p.get("in"), p.get("name")): (p.get("required"), p.get("schema")) for p in parameters}
    return len(parameters) == len(expected_parameters) and actual == expected_parameters


def native_proof_exemption(document: dict, route: str, method: str,
                           operation: dict, parameters: list[dict]) -> bool:
    command = NATIVE_PROOF_COMMANDS.get(route)
    if (method != "post" or command is None
            or operation.get("operationId") != command[0]
            or operation.get("x-native-auth-protocol") != "native-pkce-bound-single-use-v1"):
        return False
    oid, schema_name = command
    browser = schema_name is None
    complete = oid == "nativeAuthComplete"
    bind = oid == "nativeAuthBind"
    logout = oid == "nativeAuthLogout"
    credentials = ("reject-authorization; " + ("active-consumer-session-fence" if complete else "no-consumer-login-required")
                   if browser else "reject-consumer-cookie; " + ("native-bearer-or-body-refresh" if logout else "reject-authorization"))
    if operation.get("x-native-credentials") != credentials:
        return False
    expected_security = ([{"cookieSession": [], "NativeBindingCookie": []}] if complete
                         else [{"NativeBindingCookie": []}] if browser and not bind else [])
    if operation.get("security") != expected_security:
        return False
    schemes = document.get("components", {}).get("securitySchemes", {})
    for name, cookie in (("cookieSession", "__Host-gb_session"),
                         ("NativeBindingCookie", "__Host-gb_native_binding")):
        if any(name in choice for choice in expected_security) and not all(
            schemes.get(name, {}).get(key) == value
            for key, value in {"type": "apiKey", "in": "cookie", "name": cookie}.items()
        ):
            return False
    body = operation.get("requestBody", {})
    if not isinstance(body, dict):
        return False
    content = body.get("content", {})
    if (body.get("required") is not True or not isinstance(content, dict)
            or set(content) != {"application/json"} or not isinstance(content["application/json"], dict)):
        return False
    schema = content["application/json"].get("schema", {})
    if schema_name:
        if schema != {"$ref": "#/components/schemas/" + schema_name}:
            return False
        schema = document.get("components", {}).get("schemas", {}).get(schema_name, {})
        if not isinstance(schema, dict):
            return False
        props, required = NATIVE_REQUEST_FIELDS[schema_name]
        if (schema.get("type") != "object" or schema.get("additionalProperties") is not False
                or schema.get("properties") != props or set(schema.get("required", [])) != required
                or set(schema) != {"type", "additionalProperties", "properties", "required"}):
            return False
    elif schema != {"type": "object", "properties": {}, "required": [], "additionalProperties": False}:
        return False
    # Reject duplicate, unexpected or inherited credential/binding parameters.
    expected_parameters = {}
    if browser:
        if operation.get("x-native-browser-binding") != ("establish-or-match" if bind else "require-match"):
            return False
        expected_parameters = {
            ("path", "transactionId"): (True, NATIVE_OPAQUE),
            ("header", "X-Native-Auth"): (True, {"type": "string", "const": "1"}),
            ("header", "Origin"): (True, {"type": "string"}),
        }
        if bind:
            expected_parameters[("cookie", "__Host-gb_native_binding")] = (False, NATIVE_OPAQUE)
        if complete:
            expected_parameters[("header", "X-CSRF-Token")] = (True, {"type": "string"})
    elif logout:
        expected_parameters[("header", "Authorization")] = (False, {
            "type": "string", "pattern": "^Bearer [A-Za-z0-9_-]{43}$",
        })
    if len(parameters) != len(expected_parameters):
        return False
    actual = {(p.get("in"), p.get("name")): (p.get("required"), p.get("schema")) for p in parameters}
    if actual != expected_parameters:
        return False
    if browser:
        origin = next(p for p in parameters if p.get("name") == "Origin")
        if origin.get("description") != "Exact allowed consumer web Origin; validated by native browser bridge.":
            return False
    return True


def markdown_errors(path: Path) -> list[str]:
    errors: list[str] = []
    text = path.read_text(encoding="utf-8")
    visible: list[str] = []
    fence: str | None = None
    for line in text.splitlines():
        marker = re.match(r"^\s*(`{3,}|~{3,})", line)
        if marker:
            current = marker.group(1)
            if fence is None:
                fence = current
            elif current[0] == fence[0] and len(current) >= len(fence):
                fence = None
            continue
        if fence is None:
            visible.append(line)
    if fence is not None:
        errors.append(f"{path.relative_to(ROOT)}: unclosed code fence")
    for target in re.findall(r"\[[^\]\n]+\]\(([^)\n]+)\)", "\n".join(visible)):
        target = target.strip().split(' "', 1)[0].strip("<>")
        parsed = urlsplit(target)
        if parsed.scheme or parsed.netloc or not parsed.path:
            continue
        dest = (path.parent / unquote(parsed.path)).resolve()
        if not dest.is_relative_to(ROOT) or not dest.exists():
            errors.append(f"{path.relative_to(ROOT)}: missing/out-of-repo local path {target}")
    return errors


# Closed transport opt-in; purpose=link is also used by cookie-only unlink/status flows.
EMAIL_LINK_TRANSPORTS = {
    ("/me/auth-methods/email/link/challenges", "post"): ("requestEmailLink", "NativeEmailIssueRequest", {"$ref": "#/components/schemas/EmailChallengeRequest"}),
    ("/me/auth-methods/email/link/challenges/{challengeId}", "get"): ("statusEmailLink", None, None),
    ("/me/auth-methods/email/link/challenges/{challengeId}/resend", "post"): ("resendEmailLink", "NativeEmailResendRequest", {"type": "object", "additionalProperties": False, "properties": {}, "required": []}),
    ("/me/auth-methods/email/link/challenges/{challengeId}/verify", "post"): ("verifyEmailLink", "NativeEmailVerifyRequest", {"$ref": "#/components/schemas/EmailCodeRequest"}),
}


def email_link_transport(document, route, method, operation, headers):
    entry = EMAIL_LINK_TRANSPORTS.get((route, method))
    if entry is None:
        return False
    oid, native_name, browser_schema = entry
    write = method == "post"
    native_schema = {"$ref": "#/components/schemas/" + native_name} if native_name else None
    key_schema = {"type": "string", "minLength": 16, "maxLength": 128}
    metadata = {
        "protocol": "native-email-link-v1",
        "browser": {"security": [{"cookieSession": []}], "requiredHeaders": ["Origin", "X-GB-Email-Auth", "X-CSRF-Token"] if write else ["Origin"], "idempotencyKey": "optional", "requestSchema": browser_schema},
        "native": {"security": [{"NativeBearer": []}], "rejectConsumerCookie": True, "requiredHeaders": ["Authorization", "X-GB-Email-Auth", "Idempotency-Key"] if write else ["Authorization"], "idempotencyKey": {"required": True, "minLength": 16, "maxLength": 128} if write else None, "requestSchema": native_schema},
    }
    if (operation.get("operationId") != oid or operation.get("security") != [{"cookieSession": []}, {"NativeBearer": []}]
            or operation.get("x-email-link-transports") != metadata
            or headers.get("origin", {}).get("required") is not False):
        return False
    terminal = operation.get("x-email-link-terminal-receipt")
    if oid == "verifyEmailLink":
        expected_terminal = {'schema': {'$ref': '#/components/schemas/NativeEmailTerminalReceipt'}, 'codes': {'EMAIL_CODE_INVALID_OR_EXPIRED': 422, 'EMAIL_RATE_LIMITED': 429, 'EMAIL_ALREADY_LINKED': 409, 'EMAIL_METHOD_ALREADY_LINKED': 409}, 'binding': ['operation', 'command', 'outcome', 'actorId', 'sessionId', 'key', 'challengeId', 'generation'], 'source': 'completed-idempotency-receipt-only'}
        expected_schema = {'type': 'object', 'additionalProperties': False, 'properties': {'operation': {'type': 'string', 'const': 'email_link'}, 'command': {'type': 'string', 'const': 'verify'}, 'outcome': {'type': 'string', 'const': 'refused'}, 'actorId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'}, 'sessionId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'}, 'key': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{16,128}$'}, 'challengeId': {'type': 'string', 'format': 'uuid'}, 'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647}, 'recovery': {'type': 'string', 'enum': ['code', 'restart']}}, 'required': ['operation', 'command', 'outcome', 'actorId', 'sessionId', 'key', 'challengeId', 'generation', 'recovery']}
        if terminal != expected_terminal or document.get("components", {}).get("schemas", {}).get("NativeEmailTerminalReceipt") != expected_schema:
            return False
        response_schema = {"allOf": [{"$ref": "#/components/schemas/Problem"}, {"type": "object", "properties": {"nativeEmailReceipt": {"$ref": "#/components/schemas/NativeEmailTerminalReceipt"}}}]}
        if any(operation.get("responses", {}).get(status, {}).get("content", {}).get("application/problem+json", {}).get("schema") != response_schema for status in ["409", "422", "429"]):
            return False
    elif terminal is not None:
        return False
    if not write:
        return "requestBody" not in operation and "idempotency-key" not in headers
    if (operation.get("x-auth-challenge-protocol") != "bound-single-use-v1"
            or headers.get("x-gb-email-auth", {}).get("required") is not True
            or headers.get("x-gb-email-auth", {}).get("schema") != {"type": "string", "const": "1"}
            or headers.get("x-csrf-token", {}).get("required") is not False
            or headers.get("idempotency-key", {}).get("required") is not False
            or headers.get("idempotency-key", {}).get("schema") != key_schema
            or operation.get("requestBody") != {"required": True, "content": {"application/json": {"schema": {"anyOf": [browser_schema, native_schema]}}}}):
        return False
    generation = {"type": "integer", "minimum": 1, "maximum": 2147483647}
    fields = {"email": {"type": "string", "maxLength": 254}} if native_name == "NativeEmailIssueRequest" else {"expectedGeneration": generation}
    if native_name == "NativeEmailVerifyRequest":
        fields["code"] = {"type": "string", "pattern": "^[0-9]{8}$"}
    return document.get("components", {}).get("schemas", {}).get(native_name) == {"type": "object", "additionalProperties": False, "properties": fields, "required": list(fields)}


def email_unlink_transport(document, route, method, operation, headers):
    if (route, method) != ("/me/auth-methods/email", "delete"):
        return False
    native = {"$ref": "#/components/schemas/NativeEmailUnlinkRequest"}
    browser = {"$ref": "#/components/schemas/EmptyCommand"}
    marker = {"protocol": "native-email-unlink-v1", "browser": {"security": [{"cookieSession": []}], "requiredHeaders": ["Origin", "X-GB-Email-Auth", "X-CSRF-Token"], "requestSchema": browser}, "native": {"security": [{"NativeBearer": []}], "rejectConsumerCookie": True, "requiredHeaders": ["Authorization", "X-GB-Email-Auth", "Idempotency-Key"], "requestSchema": native, "idempotencyKey": {"required": True, "minLength": 16, "maxLength": 128}}}
    fields = {"operation": {"type": "string", "const": "email_unlink"}, "outcome": {"type": "string", "const": "refused"}, "actorId": {"type": "string", "pattern": "^[A-Za-z0-9_-]{1,128}$"}, "sessionId": {"type": "string", "pattern": "^[A-Za-z0-9_-]{1,128}$"}, "key": {"type": "string", "pattern": "^[A-Za-z0-9_-]{16,128}$"}, "expectedMethodId": {"type": "string", "format": "uuid"}}
    terminal = {"schema": {"$ref": "#/components/schemas/NativeEmailUnlinkTerminalReceipt"}, "codes": {"EMAIL_METHOD_CHANGED": 409, "LAST_AUTH_METHOD": 409}, "binding": list(fields), "source": "completed-idempotency-receipt-only"}
    schemas = document.get("components", {}).get("schemas", {})
    expected_request = {"type": "object", "additionalProperties": False, "properties": {"expectedMethodId": {"type": "string", "format": "uuid"}}, "required": ["expectedMethodId"]}
    expected_terminal = {"type": "object", "additionalProperties": False, "properties": fields, "required": list(fields)}
    expected_receipt = {"type": "object", "additionalProperties": False, "properties": {"operation": {"type": "string", "const": "email_unlink"}, "status": {"type": "string", "const": "unlinked"}, "expectedMethodId": {"type": "string", "format": "uuid"}}, "required": ["operation", "status", "expectedMethodId"]}
    error_schema = {"allOf": [{"$ref": "#/components/schemas/Problem"}, {"type": "object", "properties": {"nativeEmailUnlinkReceipt": {"$ref": "#/components/schemas/NativeEmailUnlinkTerminalReceipt"}}}]}
    return (operation.get("operationId") == "unlinkEmail" and operation.get("security") == [{"cookieSession": []}, {"NativeBearer": []}]
            and operation.get("x-email-unlink-transports") == marker and operation.get("x-email-unlink-terminal-receipt") == terminal
            and headers.get("origin", {}).get("required") is False and headers.get("x-csrf-token", {}).get("required") is False
            and headers.get("x-gb-email-auth", {}).get("required") is True and headers["x-gb-email-auth"].get("schema") == {"type": "string", "const": "1"}
            and headers.get("idempotency-key", {}).get("required") is True and headers["idempotency-key"].get("schema") == {"type": "string", "minLength": 16, "maxLength": 128}
            and operation.get("requestBody") == {"required": True, "content": {"application/json": {"schema": {"anyOf": [browser, native]}}}}
            and schemas.get("NativeEmailUnlinkRequest") == expected_request and schemas.get("NativeEmailUnlinkTerminalReceipt") == expected_terminal and schemas.get("NativeEmailUnlinkReceipt") == expected_receipt
            and operation.get("responses", {}).get("409", {}).get("content", {}).get("application/problem+json", {}).get("schema") == error_schema
            and operation.get("responses", {}).get("200", {}).get("content", {}).get("application/json", {}).get("schema") == {"anyOf": [{"$ref": "#/components/schemas/EmailUnlinkResult"}, {"$ref": "#/components/schemas/NativeEmailUnlinkReceipt"}]})



# Exact eight CHANGE transport opt-ins; no purpose/prefix inheritance.
EMAIL_CHANGE_TRANSPORTS = {('/me/auth-methods/email/change/current/challenges', 'post'): ('requestEmailCurrent',
                                                                'email_change_current',
                                                                'issue',
                                                                'NativeEmailCurrentIssueRequest',
                                                                {'$ref': '#/components/schemas/EmptyCommand'},
                                                                'NativeEmailCurrentChallenge',
                                                                'EmailChallenge'),
 ('/me/auth-methods/email/change/current/challenges/{challengeId}', 'get'): ('statusEmailCurrent',
                                                                             'email_change_current',
                                                                             'status',
                                                                             None,
                                                                             None,
                                                                             'NativeEmailCurrentChallenge',
                                                                             'EmailChallenge'),
 ('/me/auth-methods/email/change/current/challenges/{challengeId}/resend', 'post'): ('resendEmailCurrent',
                                                                                     'email_change_current',
                                                                                     'resend',
                                                                                     'NativeEmailResendRequest',
                                                                                     {'type': 'object',
                                                                                      'additionalProperties': False,
                                                                                      'properties': {},
                                                                                      'required': []},
                                                                                     'NativeEmailCurrentChallenge',
                                                                                     'EmailChallenge'),
 ('/me/auth-methods/email/change/current/challenges/{challengeId}/verify', 'post'): ('verifyEmailCurrent',
                                                                                     'email_change_current',
                                                                                     'verify',
                                                                                     'NativeEmailVerifyRequest',
                                                                                     {'$ref': '#/components/schemas/EmailCodeRequest'},
                                                                                     'NativeEmailCurrentReceipt',
                                                                                     'EmailCurrentProofResult'),
 ('/me/auth-methods/email/change/challenges', 'post'): ('requestEmailChange',
                                                        'email_change',
                                                        'issue',
                                                        'NativeEmailChangeIssueRequest',
                                                        {'$ref': '#/components/schemas/EmailChangeRequest'},
                                                        'NativeEmailChangeChallenge',
                                                        'EmailChallenge'),
 ('/me/auth-methods/email/change/challenges/{challengeId}', 'get'): ('statusEmailChange',
                                                                     'email_change',
                                                                     'status',
                                                                     None,
                                                                     None,
                                                                     'NativeEmailChangeChallenge',
                                                                     'EmailChallenge'),
 ('/me/auth-methods/email/change/challenges/{challengeId}/resend', 'post'): ('resendEmailChange',
                                                                             'email_change',
                                                                             'resend',
                                                                             'NativeEmailResendRequest',
                                                                             {'type': 'object',
                                                                              'additionalProperties': False,
                                                                              'properties': {},
                                                                              'required': []},
                                                                             'NativeEmailChangeChallenge',
                                                                             'EmailChallenge'),
 ('/me/auth-methods/email/change/challenges/{challengeId}/verify', 'post'): ('verifyEmailChange',
                                                                             'email_change',
                                                                             'verify',
                                                                             'NativeEmailVerifyRequest',
                                                                             {'$ref': '#/components/schemas/EmailCodeRequest'},
                                                                             'NativeEmailChangeReceipt',
                                                                             'EmailChangeResult')}
EMAIL_CHANGE_SCHEMAS = {'NativeEmailCurrentIssueRequest': {'type': 'object',
                                    'additionalProperties': False,
                                    'properties': {'expectedMethodId': {'type': 'string', 'format': 'uuid'}},
                                    'required': ['expectedMethodId']},
 'NativeEmailChangeIssueRequest': {'type': 'object',
                                   'additionalProperties': False,
                                   'properties': {'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                  'email': {'type': 'string', 'maxLength': 254},
                                                  'proofChallengeId': {'type': 'string', 'format': 'uuid'}},
                                   'required': ['expectedMethodId', 'email', 'proofChallengeId']},
 'NativeEmailCurrentChallenge': {'type': 'object',
                                 'additionalProperties': False,
                                 'properties': {'operation': {'type': 'string', 'const': 'email_change_current'},
                                                'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                'challengeId': {'type': 'string', 'format': 'uuid'},
                                                'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                                                'expiresAt': {'type': 'string', 'format': 'date-time'},
                                                'resendAvailableAt': {'type': 'string', 'format': 'date-time'},
                                                'deliveryState': {'type': 'string',
                                                                  'enum': ['queued', 'sent', 'delivery_failed', 'consumed', 'expired']}},
                                 'required': ['operation',
                                              'expectedMethodId',
                                              'challengeId',
                                              'generation',
                                              'expiresAt',
                                              'resendAvailableAt',
                                              'deliveryState']},
 'NativeEmailCurrentReceipt': {'type': 'object',
                               'additionalProperties': False,
                               'properties': {'operation': {'type': 'string', 'const': 'email_change_current'},
                                              'status': {'type': 'string', 'const': 'proved'},
                                              'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                              'challengeId': {'type': 'string', 'format': 'uuid'},
                                              'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                                              'proofChallengeId': {'type': 'string', 'format': 'uuid'},
                                              'proofExpiresAt': {'type': 'string', 'format': 'date-time'}},
                               'required': ['operation',
                                            'status',
                                            'expectedMethodId',
                                            'challengeId',
                                            'generation',
                                            'proofChallengeId',
                                            'proofExpiresAt']},
 'NativeEmailChangeChallenge': {'type': 'object',
                                'additionalProperties': False,
                                'properties': {'operation': {'type': 'string', 'const': 'email_change'},
                                               'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                               'challengeId': {'type': 'string', 'format': 'uuid'},
                                               'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                                               'expiresAt': {'type': 'string', 'format': 'date-time'},
                                               'resendAvailableAt': {'type': 'string', 'format': 'date-time'},
                                               'deliveryState': {'type': 'string',
                                                                 'enum': ['queued', 'sent', 'delivery_failed', 'consumed', 'expired']}},
                                'required': ['operation',
                                             'expectedMethodId',
                                             'challengeId',
                                             'generation',
                                             'expiresAt',
                                             'resendAvailableAt',
                                             'deliveryState']},
 'NativeEmailChangeReceipt': {'type': 'object',
                              'additionalProperties': False,
                              'properties': {'operation': {'type': 'string', 'const': 'email_change'},
                                             'status': {'type': 'string', 'const': 'changed'},
                                             'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                             'challengeId': {'type': 'string', 'format': 'uuid'},
                                             'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647}},
                              'required': ['operation', 'status', 'expectedMethodId', 'challengeId', 'generation']},
 'NativeEmailChangeTerminalReceipt': {'oneOf': [{'type': 'object',
                                                 'additionalProperties': False,
                                                 'properties': {'operation': {'type': 'string', 'const': 'email_change_current'},
                                                                'command': {'type': 'string', 'const': 'issue'},
                                                                'outcome': {'type': 'string', 'const': 'refused'},
                                                                'actorId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'sessionId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'key': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{16,128}$'},
                                                                'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                                'recovery': {'type': 'string', 'const': 'restart'}},
                                                 'required': ['operation',
                                                              'command',
                                                              'outcome',
                                                              'actorId',
                                                              'sessionId',
                                                              'key',
                                                              'expectedMethodId',
                                                              'recovery']},
                                                {'type': 'object',
                                                 'additionalProperties': False,
                                                 'properties': {'operation': {'type': 'string', 'const': 'email_change_current'},
                                                                'command': {'type': 'string', 'const': 'resend'},
                                                                'outcome': {'type': 'string', 'const': 'refused'},
                                                                'actorId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'sessionId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'key': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{16,128}$'},
                                                                'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                                'recovery': {'type': 'string', 'const': 'restart'},
                                                                'challengeId': {'type': 'string', 'format': 'uuid'},
                                                                'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647}},
                                                 'required': ['operation',
                                                              'command',
                                                              'outcome',
                                                              'actorId',
                                                              'sessionId',
                                                              'key',
                                                              'expectedMethodId',
                                                              'recovery',
                                                              'challengeId',
                                                              'generation']},
                                                {'type': 'object',
                                                 'additionalProperties': False,
                                                 'properties': {'operation': {'type': 'string', 'const': 'email_change_current'},
                                                                'command': {'type': 'string', 'const': 'verify'},
                                                                'outcome': {'type': 'string', 'const': 'refused'},
                                                                'actorId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'sessionId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'key': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{16,128}$'},
                                                                'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                                'recovery': {'type': 'string', 'enum': ['code', 'restart']},
                                                                'challengeId': {'type': 'string', 'format': 'uuid'},
                                                                'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647}},
                                                 'required': ['operation',
                                                              'command',
                                                              'outcome',
                                                              'actorId',
                                                              'sessionId',
                                                              'key',
                                                              'expectedMethodId',
                                                              'recovery',
                                                              'challengeId',
                                                              'generation']},
                                                {'type': 'object',
                                                 'additionalProperties': False,
                                                 'properties': {'operation': {'type': 'string', 'const': 'email_change'},
                                                                'command': {'type': 'string', 'const': 'issue'},
                                                                'outcome': {'type': 'string', 'const': 'refused'},
                                                                'actorId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'sessionId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'key': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{16,128}$'},
                                                                'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                                'recovery': {'type': 'string', 'const': 'restart'},
                                                                'proofChallengeId': {'type': 'string', 'format': 'uuid'}},
                                                 'required': ['operation',
                                                              'command',
                                                              'outcome',
                                                              'actorId',
                                                              'sessionId',
                                                              'key',
                                                              'expectedMethodId',
                                                              'recovery',
                                                              'proofChallengeId']},
                                                {'type': 'object',
                                                 'additionalProperties': False,
                                                 'properties': {'operation': {'type': 'string', 'const': 'email_change'},
                                                                'command': {'type': 'string', 'const': 'resend'},
                                                                'outcome': {'type': 'string', 'const': 'refused'},
                                                                'actorId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'sessionId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'key': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{16,128}$'},
                                                                'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                                'recovery': {'type': 'string', 'const': 'restart'},
                                                                'challengeId': {'type': 'string', 'format': 'uuid'},
                                                                'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647}},
                                                 'required': ['operation',
                                                              'command',
                                                              'outcome',
                                                              'actorId',
                                                              'sessionId',
                                                              'key',
                                                              'expectedMethodId',
                                                              'recovery',
                                                              'challengeId',
                                                              'generation']},
                                                {'type': 'object',
                                                 'additionalProperties': False,
                                                 'properties': {'operation': {'type': 'string', 'const': 'email_change'},
                                                                'command': {'type': 'string', 'const': 'verify'},
                                                                'outcome': {'type': 'string', 'const': 'refused'},
                                                                'actorId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'sessionId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,128}$'},
                                                                'key': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{16,128}$'},
                                                                'expectedMethodId': {'type': 'string', 'format': 'uuid'},
                                                                'recovery': {'type': 'string', 'enum': ['code', 'restart']},
                                                                'challengeId': {'type': 'string', 'format': 'uuid'},
                                                                'generation': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647}},
                                                 'required': ['operation',
                                                              'command',
                                                              'outcome',
                                                              'actorId',
                                                              'sessionId',
                                                              'key',
                                                              'expectedMethodId',
                                                              'recovery',
                                                              'challengeId',
                                                              'generation']}]},
 'NativeEmailResendRequest': {'type': 'object',
                              'additionalProperties': False,
                              'properties': {'expectedGeneration': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647}},
                              'required': ['expectedGeneration']},
 'NativeEmailVerifyRequest': {'type': 'object',
                              'additionalProperties': False,
                              'properties': {'expectedGeneration': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                                             'code': {'type': 'string', 'pattern': '^[0-9]{8}$'}},
                              'required': ['expectedGeneration', 'code']}}
EMAIL_CHANGE_TERMINAL_CODES = {'EMAIL_METHOD_CHANGED': 409, 'EMAIL_CURRENT_PROOF_REQUIRED': 403, 'EMAIL_UNCHANGED': 422, 'EMAIL_CODE_INVALID_OR_EXPIRED': 422, 'EMAIL_RATE_LIMITED': 429, 'EMAIL_ALREADY_LINKED': 409, 'RECENT_AUTH_REQUIRED': 403}

def email_change_transport(document, route, method, operation, headers):
    entry = EMAIL_CHANGE_TRANSPORTS.get((route, method))
    if entry is None:
        return False
    oid, phase, command, native_name, browser, native_success, browser_success = entry
    write = method == "post"
    ref = lambda name: {"$ref": "#/components/schemas/" + name}
    metadata = {"protocol": "native-email-change-v1", "phase": phase, "command": command,
        "browser": {"security": [{"cookieSession": []}], "requiredHeaders": ["Origin", "X-GB-Email-Auth", "X-CSRF-Token"] if write else ["Origin"], "requestSchema": browser},
        "native": {"security": [{"NativeBearer": []}], "rejectConsumerCookie": True, "requiredHeaders": ["Authorization", "X-GB-Email-Auth", "Idempotency-Key"] if write else ["Authorization"], "idempotencyKey": {"required": True, "minLength": 16, "maxLength": 128} if write else None, "requestSchema": ref(native_name) if native_name else None}}
    schemas = document.get("components", {}).get("schemas", {})
    status = "200" if command in {"status", "verify"} else "202"
    if (operation.get("operationId") != oid or operation.get("security") != [{"cookieSession": []}, {"NativeBearer": []}]
            or operation.get("x-email-change-transports") != metadata or headers.get("origin", {}).get("required") is not False
            or any(schemas.get(name) != expected for name, expected in EMAIL_CHANGE_SCHEMAS.items())
            or operation.get("responses", {}).get(status, {}).get("content", {}).get("application/json", {}).get("schema") != {"anyOf": [ref(browser_success), ref(native_success)]}):
        return False
    if not write:
        return "requestBody" not in operation and "idempotency-key" not in headers and "x-email-change-terminal-receipt" not in operation
    terminal = {"schema": ref("NativeEmailChangeTerminalReceipt"), "codes": EMAIL_CHANGE_TERMINAL_CODES, "source": "completed-idempotency-receipt-only", "binding": ["operation", "command", "outcome", "actorId", "sessionId", "key", "expectedMethodId", "challengeId/generation when resend or verify", "proofChallengeId when new-address issue"]}
    error = {"allOf": [ref("Problem"), {"type": "object", "properties": {"nativeEmailChangeReceipt": ref("NativeEmailChangeTerminalReceipt")}}]}
    return (operation.get("x-auth-challenge-protocol") == "bound-single-use-v1" and operation.get("x-email-change-terminal-receipt") == terminal
            and headers.get("x-gb-email-auth", {}).get("required") is True and headers["x-gb-email-auth"].get("schema") == {"type": "string", "const": "1"}
            and headers.get("x-csrf-token", {}).get("required") is False
            and headers.get("idempotency-key", {}).get("required") is False and headers["idempotency-key"].get("schema") == {"type": "string", "minLength": 16, "maxLength": 128}
            and operation.get("requestBody") == {"required": True, "content": {"application/json": {"schema": {"anyOf": [browser, ref(native_name)]}}}}
            and all(operation.get("responses", {}).get(code, {}).get("content", {}).get("application/problem+json", {}).get("schema") == error for code in ["403", "409", "422", "429"]))

PUSH_PREFERENCE_TRANSPORTS = {("/me/push", "get"): "getPushState", ("/me/push/preference", "put"): "setPushPreference"}

def push_preference_transport(document, route, method, operation, headers):
    oid = PUSH_PREFERENCE_TRANSPORTS.get((route, method))
    if oid is None:
        return False
    ref = lambda name: {"$ref": "#/components/schemas/" + name}
    write = method == "put"
    marker = {"protocol": "native-account-notification-preferences-v1",
        "browser": {"security": [{"cookieSession": []}], "requiredHeaders": ["Origin", "X-CSRF-Token", "Idempotency-Key"] if write else []},
        "native": {"security": [{"NativeBearer": []}], "rejectConsumerCookie": True,
            "requiredHeaders": ["Authorization", "Idempotency-Key"] if write else ["Authorization"],
            "requestSchema": ref("NativePushPreferenceRequest") if write else None,
            "responseSchema": ref("PushPreferenceResult") if write else ref("NativePushPreferenceState")}}
    if operation.get("operationId") != oid or operation.get("security") != [{"cookieSession": []}, {"NativeBearer": []}] or operation.get("x-push-preference-transports") != marker:
        return False
    schemes = document.get("components", {}).get("securitySchemes", {})
    if schemes.get("NativeBearer", {}).get("type") != "http" or schemes.get("NativeBearer", {}).get("scheme") != "bearer":
        return False
    cookie = schemes.get("cookieSession", {})
    if cookie.get("type") != "apiKey" or cookie.get("in") != "cookie" or cookie.get("name") != "__Host-gb_session":
        return False
    schemas = document.get("components", {}).get("schemas", {})
    state = {"type": "object", "additionalProperties": False, "required": ["featureAvailable", "preferenceEnabled", "preferenceVersion", "eventPreferences"], "properties": {"featureAvailable": {"type": "boolean"}, "preferenceEnabled": {"type": "boolean"}, "preferenceVersion": {"type": "integer", "minimum": 0}, "eventPreferences": ref("PushEventPreferences")}}
    body = {"type": "object", "additionalProperties": False, "required": ["enabled", "expectedVersion"], "properties": {"enabled": {"type": "boolean"}, "expectedVersion": {"type": "integer", "minimum": 0}, "eventPreferences": ref("PushEventPreferencesPatch")}}
    if schemas.get("NativePushPreferenceState") != state or schemas.get("NativePushPreferenceRequest") != body:
        return False
    groups = {key: {"type": "boolean"} for key in ["invites", "applicationDecisions", "newApplications", "gameChanges", "outcomeReminders"]}
    for name in ["PushEventPreferences", "PushEventPreferencesPatch"]:
        schema = schemas.get(name, {})
        if schema.get("type") != "object" or schema.get("additionalProperties") is not False or schema.get("properties") != groups:
            return False
    response = operation.get("responses", {}).get("200", {}).get("content", {}).get("application/json", {}).get("schema")
    if response != (ref("PushPreferenceResult") if write else {"oneOf": [ref("PushState"), ref("NativePushPreferenceState")]}):
        return False
    if write:
        for name in ["origin", "x-csrf-token"]:
            p = headers.get(name, {})
            if p.get("required") is not False or p.get("schema") != {"type": "string"} or "required and validated for cookie" not in p.get("description", "").lower() or "not required for native bearer" not in p.get("description", "").lower():
                return False
        key = headers.get("idempotency-key", {})
        if key.get("required") is not True or key.get("schema") != {"type": "string", "minLength": 16, "maxLength": 128}:
            return False
        declaration = operation.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema", {})
        if declaration.get("anyOf", [None, None])[1:] != [ref("NativePushPreferenceRequest")]:
            return False
    return True

def contract_errors(document: dict) -> tuple[list[str], int]:
    errors: list[str] = []
    if document.get("openapi") != "3.1.1":
        errors.append("contract: expected selected OpenAPI 3.1.1")
    if document.get("x-document-status") != "DESIGN_DRAFT":
        errors.append("contract: update checker deliberately when API graduates from DESIGN_DRAFT")
    for server in document.get("servers", []):
        host = urlsplit(server.get("url", "")).hostname or ""
        if not host.endswith(".invalid"):
            errors.append("draft contract: server must be an explicit .invalid placeholder")
    for ref in all_refs(document):
        try:
            resolve_ref(document, ref)
        except (KeyError, ValueError, TypeError, IndexError) as exc:
            errors.append(f"contract: unresolved ref {ref}: {exc}")
    ids: set[str] = set()
    schemes = document.get("components", {}).get("securitySchemes", {})
    for route, item in document.get("paths", {}).items():
        if not route.startswith("/"):
            errors.append(f"contract: invalid route {route}")
        expected = set(re.findall(r"\{([^}]+)\}", route))
        for method, operation in item.items():
            if method not in METHODS:
                continue
            label = f"{method.upper()} {route}"
            oid = operation.get("operationId")
            if not isinstance(oid, str) or not oid or oid in ids:
                errors.append(f"{label}: missing/duplicate operationId")
            else:
                ids.add(oid)
            responses = operation.get("responses", {})
            # Auth browser redirects are successful 3xx outcomes.
            if not responses or not any(
                str(code).startswith("2") or str(code).startswith("3")
                for code in responses
            ):
                errors.append(f"{label}: missing successful response")
            try:
                parameters = [dereference(document, p) for p in item.get("parameters", []) + operation.get("parameters", [])]
                paths = {p["name"] for p in parameters if p.get("in") == "path" and p.get("required") is True}
                if paths != expected:
                    errors.append(f"{label}: declared path parameters differ from placeholders")
                headers = {p["name"].lower(): p for p in parameters if p.get("in") == "header"}
                # Email proof commands deliberately cannot replay a session credential.
                # This narrow protocol is declared by E1, not a generic mutation escape.
                email_proof_commands = {
                    "/auth/email/challenges", "/auth/email/challenges/{challengeId}/resend",
                    "/auth/email/challenges/{challengeId}/verify",
                    '/me/auth-methods/email/change/current/challenges',
                    '/me/auth-methods/email/change/current/challenges/{challengeId}/resend',
                    '/me/auth-methods/email/change/current/challenges/{challengeId}/verify',
                    '/me/auth-methods/email/change/challenges',
                    '/me/auth-methods/email/change/challenges/{challengeId}/resend',
                    '/me/auth-methods/email/change/challenges/{challengeId}/verify',

                    '/auth/email/challenges/{challengeId}/status',
                    '/me/auth-methods/email/link/challenges/{challengeId}/status',
                    '/me/auth-methods/email/change/current/challenges/{challengeId}/status',
                    '/me/auth-methods/email/change/challenges/{challengeId}/status',
                }
                email_proof = (
                    method == "post" and route in email_proof_commands
                    and operation.get("x-auth-challenge-protocol") == "bound-single-use-v1"
                    and headers.get("origin", {}).get("required") is True
                    and headers.get("x-gb-email-auth", {}).get("required") is True
                )
                push_candidate = ((route, method) in PUSH_PREFERENCE_TRANSPORTS or oid in PUSH_PREFERENCE_TRANSPORTS.values() or "x-push-preference-transports" in operation)
                if push_candidate and not push_preference_transport(document, route, method, operation, headers):
                    errors.append(f"{label}: invalid closed push preference transport declaration")
                native_email_change = email_change_transport(document, route, method, operation, headers)
                change_candidate = ((route, method) in EMAIL_CHANGE_TRANSPORTS or oid in {entry[0] for entry in EMAIL_CHANGE_TRANSPORTS.values()} or "x-email-change-transports" in operation or "x-email-change-terminal-receipt" in operation)
                if change_candidate and not native_email_change:
                    errors.append(f"{label}: invalid closed email change transport declaration")
                native_email_link = email_link_transport(document, route, method, operation, headers)
                email_link_candidate = ((route, method) in EMAIL_LINK_TRANSPORTS or "x-email-link-transports" in operation
                                        or oid in {entry[0] for entry in EMAIL_LINK_TRANSPORTS.values()})
                if email_link_candidate and not native_email_link:
                    errors.append(f"{label}: invalid closed email link transport declaration")
                unlink_candidate = ((route, method) == ("/me/auth-methods/email", "delete") or oid == "unlinkEmail" or "x-email-unlink-transports" in operation or "x-email-unlink-terminal-receipt" in operation)
                if unlink_candidate and not email_unlink_transport(document, route, method, operation, headers):
                    errors.append(f"{label}: invalid closed email unlink transport declaration")
                native_proof = native_proof_exemption(document, route, method, operation, parameters)
                native_reauth = native_reauth_protocol(document, route, method, operation, parameters)
                native_candidate = (route in NATIVE_PROOF_COMMANDS or route in NATIVE_REAUTH_COMMANDS or route in NATIVE_ATTACH_COMMANDS
                                    or "x-native-auth-protocol" in operation
                                    or oid in {entry[0] for entry in [*NATIVE_PROOF_COMMANDS.values(), *NATIVE_REAUTH_COMMANDS.values(), *NATIVE_ATTACH_COMMANDS.values()]})
                if native_candidate and not (native_proof or native_reauth):
                    errors.append(f"{label}: invalid closed native proof protocol declaration")
                if method in MUTATIONS:
                    # Deliberately admitted private read POSTs cannot persist geo/receipt mutations.
                    read_post = (
                        method == "post"
                        and route in {
                            "/players/query",
                            "/players/query/map",
                            "/me/role-reviews/consent-preview",
                            "/me/venue-reviews/consent-preview",
                        }
                        and operation.get("x-operation-kind") == "authenticated-read"
                    )
                    if read_post and "idempotency-key" in headers:
                        errors.append(f"{label}: private read must not require a durable command receipt")
                    if (not read_post and not email_proof and not native_email_link and not native_email_change and not native_proof
                            and not (native_reauth and oid not in {"nativeReauthDetach", "nativeAttachCommit"})
                            and not admin_proof_exemption(document, route, method, operation, headers)
                            and not consumer_oauth_link_exemption(document, route, method, operation, headers)
                            and not headers.get("idempotency-key", {}).get("required")):
                        errors.append(f"{label}: business mutation needs required Idempotency-Key")
                    if not (native_proof or native_reauth) and "x-csrf-token" not in headers:
                        errors.append(f"{label}: cookie mutation needs declared CSRF behavior")
                    body = operation.get("requestBody", {})
                    bodyless_delete = method == "delete" and route in BODYLESS_DELETES and "requestBody" not in operation
                    if not bodyless_delete and not body.get("required"):
                        errors.append(f"{label}: expected explicit required command body")
                for choice in operation.get("security", document.get("security", [])):
                    for scheme in choice:
                        if scheme not in schemes:
                            errors.append(f"{label}: unknown security scheme {scheme}")
            except (KeyError, ValueError, TypeError, IndexError, AttributeError) as exc:
                errors.append(f"{label}: malformed parameter/security structure: {exc}")
    for route in [*NATIVE_PROOF_COMMANDS, *NATIVE_REAUTH_COMMANDS, *NATIVE_ATTACH_COMMANDS]:
        if "post" not in document.get("paths", {}).get(route, {}):
            errors.append(f"POST {route}: missing closed native proof protocol command")
    for route, method in EMAIL_CHANGE_TRANSPORTS:
        if method not in document.get("paths", {}).get(route, {}):
            errors.append(f"{method.upper()} {route}: missing closed email change transport")
    for route, method in EMAIL_LINK_TRANSPORTS:
        if method not in document.get("paths", {}).get(route, {}):
            errors.append(f"{method.upper()} {route}: missing closed email link transport")
    if 'delete' not in document.get('paths', {}).get('/me/auth-methods/email', {}):
        errors.append('DELETE /me/auth-methods/email: missing closed email unlink transport')
    for route, method in PUSH_PREFERENCE_TRANSPORTS:
        if method not in document.get("paths", {}).get(route, {}):
            errors.append(f"{method.upper()} {route}: missing closed push preference transport")
    if not ids:
        errors.append("contract: no operations")
    schemas = document.get("components", {}).get("schemas", {})
    for name, schema in schemas.items():
        if schema.get("type") == "object":
            missing = set(schema.get("required", [])) - set(schema.get("properties", {}))
            if missing:
                errors.append(f"schema {name}: required properties not declared: {sorted(missing)}")
    return errors, len(ids)


def main() -> int:
    errors = [f"required file missing: {name}" for name in REQUIRED if not (ROOT / name).is_file()]
    files = repository_files()
    markdown = [p for p in files if p.suffix == ".md"]
    for path in markdown:
        try:
            errors.extend(markdown_errors(path))
        except (OSError, UnicodeError, ValueError) as exc:
            errors.append(f"{path.relative_to(ROOT)}: read/parse error: {exc}")
    count = 0
    try:
        document = json.loads((ROOT / "packages/contracts/openapi.json").read_text(encoding="utf-8"), object_pairs_hook=unique_object)
        findings, count = contract_errors(document)
        errors.extend(findings)
    except (OSError, UnicodeError, ValueError, TypeError, AttributeError) as exc:
        errors.append(f"contract could not be checked: {exc}")
    if errors:
        print("FOUNDATION STATIC CHECK: FAIL")
        for error in errors:
            print(f"- {error}")
        return 1
    print(f"FOUNDATION STATIC CHECK: PASS ({len(markdown)} Markdown files, {count} draft API operations)")
    print("Scope: local paths, required files, JSON/local refs and bounded contract rules only.")
    print("Not runtime, full OpenAPI validation, independent QA, deployment or store approval.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
