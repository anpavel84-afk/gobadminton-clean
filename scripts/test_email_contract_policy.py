"""Focused contract policy regression: only declared E1 proof commands can omit Idempotency-Key."""
import copy
import json
import unittest
from pathlib import Path
from check_foundation import contract_errors, EMAIL_CHANGE_TRANSPORTS


class EmailProofContractPolicy(unittest.TestCase):
    def test_narrow_exception_and_required_binding_headers(self):
        document = json.loads((Path(__file__).resolve().parent.parent / "packages/contracts/openapi.json").read_text())
        original, _ = contract_errors(document)
        self.assertFalse(any("/email/" in finding for finding in original))
        route = "/auth/email/challenges/{challengeId}/verify"
        for changed in ("marker", "origin", "flow", "other_route"):
            candidate = copy.deepcopy(document)
            operation = candidate["paths"][route]["post"]
            if changed == "marker":
                operation.pop("x-auth-challenge-protocol")
            elif changed in ("origin", "flow"):
                name = "Origin" if changed == "origin" else "X-GB-Email-Auth"
                operation["parameters"] = [p for p in operation["parameters"] if p.get("name") != name]
            else:
                candidate["paths"]["/games/{challengeId}/invented"] = candidate["paths"].pop(route)
            findings, _ = contract_errors(candidate)
            self.assertEqual(len(findings), len(original) + 1)
            self.assertIn("business mutation needs required Idempotency-Key", findings[-1])

    def test_native_link_only_four_explicit_transport_opt_ins(self):
        original = json.loads((Path(__file__).resolve().parent.parent / "packages/contracts/openapi.json").read_text())
        self.assertEqual(contract_errors(original)[0], [])
        root = "/me/auth-methods/email/link/challenges"
        operations = [(root, "post"), (root + "/{challengeId}", "get"), (root + "/{challengeId}/resend", "post"), (root + "/{challengeId}/verify", "post")]
        for route, method in operations:
            for change in ("marker", "anonymous", "mixed_cookie", "origin", "wrong_route", "missing"):
                with self.subTest(route=route, change=change):
                    doc = copy.deepcopy(original); op = doc["paths"][route][method]
                    if change == "marker": op["x-email-link-transports"]["protocol"] = "invented"
                    elif change == "anonymous": op["security"].append({})
                    elif change == "mixed_cookie": op["x-email-link-transports"]["native"]["rejectConsumerCookie"] = False
                    elif change == "origin": op["x-email-link-transports"]["browser"]["requiredHeaders"] = []
                    elif change == "wrong_route": doc["paths"][route + "/invented"] = doc["paths"].pop(route)
                    else: del doc["paths"][route][method]
                    self.assertTrue(any("closed email link transport" in error for error in contract_errors(doc)[0]))
        for route, method in (operations[0], operations[2], operations[3]):
            for change in ("key", "flow", "csrf", "native_key", "native_schema", "extra_code_field", "body", "protocol"):
                with self.subTest(route=route, change=change):
                    doc = copy.deepcopy(original); op = doc["paths"][route][method]
                    if change in {"key", "flow", "csrf"}:
                        name = {"key":"Idempotency-Key", "flow":"X-GB-Email-Auth", "csrf":"X-CSRF-Token"}[change]
                        op["parameters"] = [p for p in op["parameters"] if p.get("name") != name]
                    elif change == "native_key": op["x-email-link-transports"]["native"]["idempotencyKey"] = "optional"
                    elif change == "native_schema": op["x-email-link-transports"]["native"]["requestSchema"] = {"type":"object"}
                    elif change == "extra_code_field":
                        name = op["x-email-link-transports"]["native"]["requestSchema"]["$ref"].split("/")[-1]
                        doc["components"]["schemas"][name]["properties"]["rawProof"] = {"type":"string"}
                    elif change == "body": op["requestBody"]["content"]["text/plain"] = {}
                    else: op["x-auth-challenge-protocol"] = "invented"
                    self.assertTrue(any("invalid closed email link transport" in error for error in contract_errors(doc)[0]))

    def test_other_link_purpose_and_browser_proof_routes_keep_cookie_policy(self):
        doc = json.loads((Path(__file__).resolve().parent.parent / "packages/contracts/openapi.json").read_text())
        for route, methods in doc["paths"].items():
            if "/email/" not in route: continue
            for method, op in methods.items():
                if method not in {"get", "post", "delete"} or "x-email-link-transports" in op or (route, method)==("/me/auth-methods/email", "delete") or (route, method) in EMAIL_CHANGE_TRANSPORTS: continue
                self.assertNotIn({"NativeBearer": []}, op.get("security", []), route)
        for route in ["/auth/email/challenges/{challengeId}/verify", "/me/auth-methods/email/link/challenges/{challengeId}/status", "/me/auth-methods/email/change/challenges/{challengeId}/status"]:
            candidate = copy.deepcopy(doc); op = candidate["paths"][route]["post"]
            op["parameters"] = [p for p in op["parameters"] if p.get("name") != "Origin"]
            self.assertTrue(any("business mutation needs required Idempotency-Key" in error for error in contract_errors(candidate)[0]))

    def test_committed_native_terminal_receipt_marker_cannot_be_borrowed_or_weakened(self):
        original = json.loads((Path(__file__).resolve().parent.parent / "packages/contracts/openapi.json").read_text())
        route = "/me/auth-methods/email/link/challenges/{challengeId}/verify"
        for change in ("missing_marker", "body_schema", "optional_owner", "response_schema", "borrowed_marker"):
            with self.subTest(change=change):
                doc=copy.deepcopy(original); op=doc["paths"][route]["post"]
                if change=="missing_marker": del op["x-email-link-terminal-receipt"]
                elif change=="body_schema": doc["components"]["schemas"]["NativeEmailTerminalReceipt"]["additionalProperties"]=True
                elif change=="optional_owner": doc["components"]["schemas"]["NativeEmailTerminalReceipt"]["required"].remove("sessionId")
                elif change=="response_schema": op["responses"]["422"]["content"]["application/problem+json"]["schema"]={"type":"object"}
                else: doc["paths"]["/me/auth-methods/email/link/challenges"]["post"]["x-email-link-terminal-receipt"]=op["x-email-link-terminal-receipt"]
                self.assertTrue(any("invalid closed email link transport" in error for error in contract_errors(doc)[0]))

    def test_native_unlink_closed_transport_and_terminal_receipt(self):
        original=json.loads((Path(__file__).resolve().parent.parent / "packages/contracts/openapi.json").read_text())
        self.assertEqual(contract_errors(original)[0], [])
        route="/me/auth-methods/email"
        for change in ("marker", "anonymous", "mixed", "cookie_csrf", "key", "key_optional", "field", "owner", "terminal", "wrong_route", "missing", "flow", "response", "borrowed"):
            with self.subTest(change=change):
                doc=copy.deepcopy(original);op=doc["paths"][route]["delete"]
                if change=="marker":op["x-email-unlink-transports"]["protocol"]="invented"
                elif change=="anonymous":op["security"].append({})
                elif change=="mixed":op["x-email-unlink-transports"]["native"]["rejectConsumerCookie"]=False
                elif change=="cookie_csrf":op["x-email-unlink-transports"]["browser"]["requiredHeaders"].remove("X-CSRF-Token")
                elif change=="key":op["parameters"]=[p for p in op["parameters"] if p.get("name")!="Idempotency-Key"]
                elif change=="key_optional":next(p for p in op["parameters"] if p.get("name")=="Idempotency-Key")["required"]=False
                elif change=="field":doc["components"]["schemas"]["NativeEmailUnlinkRequest"]["properties"]["actorId"]={"type":"string"}
                elif change=="owner":doc["components"]["schemas"]["NativeEmailUnlinkTerminalReceipt"]["required"].remove("sessionId")
                elif change=="terminal":del op["x-email-unlink-terminal-receipt"]
                elif change=="wrong_route":doc["paths"][route+"/invented"]=doc["paths"].pop(route)
                elif change=="missing":del doc["paths"][route]["delete"]
                elif change=="flow":op["parameters"]=[p for p in op["parameters"] if p.get("name")!="X-GB-Email-Auth"]
                elif change=="response":op["responses"]["409"]["content"]["application/problem+json"]["schema"]={"type":"object"}
                else:doc["paths"]["/me/auth-methods/email/change/challenges"]["post"]["x-email-unlink-transports"]=op["x-email-unlink-transports"]
                self.assertTrue(any("closed email unlink transport" in error for error in contract_errors(doc)[0]))

    def test_native_change_exact_eight_closed_optins_keep_owner_proof_and_receipt_security(self):
        original=json.loads((Path(__file__).resolve().parent.parent / "packages/contracts/openapi.json").read_text())
        self.assertEqual(contract_errors(original)[0], [])
        for (route,method), entry in EMAIL_CHANGE_TRANSPORTS.items():
            changes=["marker","anonymous","mixed","origin","phase","wrong_route","missing","success"]
            if method=="post":changes += ["key","native_key","csrf","body","field","terminal","owner","receipt"]
            for change in changes:
                with self.subTest(route=route,change=change):
                    doc=copy.deepcopy(original);op=doc["paths"][route][method]
                    if change=="marker":op["x-email-change-transports"]["protocol"]="invented"
                    elif change=="anonymous":op["security"].append({})
                    elif change=="mixed":op["x-email-change-transports"]["native"]["rejectConsumerCookie"]=False
                    elif change=="origin":op["x-email-change-transports"]["browser"]["requiredHeaders"]=[]
                    elif change=="phase":op["x-email-change-transports"]["phase"]="email_link"
                    elif change=="wrong_route":doc["paths"][route+"/invented"]=doc["paths"].pop(route)
                    elif change=="missing":del doc["paths"][route][method]
                    elif change=="success":op["responses"]["200" if entry[2] in {"status","verify"} else "202"]["content"]["application/json"]["schema"]={"type":"object"}
                    elif change in {"key","csrf"}:op["parameters"]=[p for p in op["parameters"] if p.get("name")!={"key":"Idempotency-Key","csrf":"X-CSRF-Token"}[change]]
                    elif change=="native_key":op["x-email-change-transports"]["native"]["idempotencyKey"]="optional"
                    elif change=="body":op["requestBody"]["content"]["text/plain"]={}
                    elif change=="field":doc["components"]["schemas"][entry[3]]["properties"]["actorId"]={"type":"string"}
                    elif change=="terminal":del op["x-email-change-terminal-receipt"]
                    elif change=="owner":doc["components"]["schemas"]["NativeEmailChangeTerminalReceipt"]["oneOf"][0]["required"].remove("sessionId")
                    else:op["responses"]["403"]["content"]["application/problem+json"]["schema"]={"type":"object"}
                    self.assertTrue(any("closed email change transport" in error for error in contract_errors(doc)[0]))
        for route in ["/auth/email/challenges","/me/auth-methods/email/change/challenges/{challengeId}/status"]:
            doc=copy.deepcopy(original);doc["paths"][route]["post"]["x-email-change-transports"]=original["paths"][next(iter(EMAIL_CHANGE_TRANSPORTS))[0]]["post"]["x-email-change-transports"]
            self.assertTrue(any("closed email change transport" in e for e in contract_errors(doc)[0]))


if __name__ == "__main__":
    unittest.main()
