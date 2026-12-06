"""platform-tenants Lambda: the single entry point for every /platform/* route
of the operator console (Booqy Console).

API Gateway has already verified the caller: an access token from the
OPERATOR user pool, issued to the Booqy Console app client. This handler is the
authorization check (cognito:groups must contain platform_admin), records
who did what (audit rows) and dispatches on routeKey."""

import json
from dataclasses import dataclass, field

from . import (avatar, backdrop, billing, booqy_access, cost_report, devtwin, domains, drive, finance, locations, mail,
               notices, operators, outbox, own_domains, printers, site, stripe_connect, tenants, users, website, zones)
from .core import SAFE_MESSAGES, ApiError, error_body, groups, log, parse_body, respond
from .features import MODULES as FEATURE_MODULES

ROUTES = {
    "GET /platform/plans": tenants.list_plans,
    "GET /platform/tenants": tenants.list_tenants,
    "POST /platform/tenants": tenants.create_tenant,
    "GET /platform/tenants/{tenantId}": tenants.get_tenant,
    "PATCH /platform/tenants/{tenantId}": tenants.update_tenant,
    "PUT /platform/tenants/{tenantId}/plan": tenants.set_plan,
    "POST /platform/tenants/{tenantId}/suspend": tenants.suspend,
    "POST /platform/tenants/{tenantId}/resume": tenants.resume,
    "POST /platform/tenants/{tenantId}/offboard": tenants.offboard,
    "POST /platform/tenants/{tenantId}/purge": tenants.purge_now,
    "POST /platform/tenants/{tenantId}/restore": tenants.restore,
    "POST /platform/tenants/{tenantId}/onboarding/retry": tenants.retry_onboarding,
    # Dev twin (dev only): create or refresh the customer's twin with test data
    "POST /platform/tenants/{tenantId}/dev-twin": devtwin.start,
    "POST /platform/tenants/{tenantId}/dev-twin/content": devtwin.start_content,
    # Website tab: the restaurant's own site repo (site-repo function)
    "GET /platform/tenants/{tenantId}/site": site.get_site,
    "POST /platform/tenants/{tenantId}/site/retry": site.retry,
    "POST /platform/tenants/{tenantId}/site/invite": site.invite,
    "POST /platform/tenants/{tenantId}/site/redeploy": site.redeploy,
    "POST /platform/tenants/{tenantId}/site/archive": site.archive,
    "POST /platform/tenants/{tenantId}/site/mount": site.mount,
    "GET /platform/tenants/{tenantId}/users": users.list_users,
    "POST /platform/tenants/{tenantId}/owners": users.invite_owner,
    "POST /platform/tenants/{tenantId}/users": users.create_user,
    "PATCH /platform/tenants/{tenantId}/users/{userId}": users.update_user,
    "DELETE /platform/tenants/{tenantId}/users/{userId}": users.delete_user,
    "POST /platform/tenants/{tenantId}/users/{userId}/disable": users.disable_user,
    "POST /platform/tenants/{tenantId}/users/{userId}/enable": users.enable_user,
    "POST /platform/tenants/{tenantId}/users/{userId}/resend-invite": users.resend_invite,
    "GET /platform/tenants/{tenantId}/locations": locations.list_locations,
    "POST /platform/tenants/{tenantId}/locations": locations.create_location,
    "PATCH /platform/tenants/{tenantId}/locations/{locationId}": locations.update_location,
    "DELETE /platform/tenants/{tenantId}/locations/{locationId}": locations.delete_location,
    "POST /platform/tenants/{tenantId}/domains": domains.add_domain,
    "DELETE /platform/tenants/{tenantId}/domains/{domain}": domains.remove_domain,
    "GET /platform/domains/search": zones.search,
    "GET /platform/domains/dns-scan": zones.dns_scan,
    "POST /platform/tenants/{tenantId}/domains/documents": zones.document_upload,
    "POST /platform/tenants/{tenantId}/domains/registrations": zones.register,
    "POST /platform/tenants/{tenantId}/domains/connections": zones.connect,
    "GET /platform/tenants/{tenantId}/zones/{domain}/document": zones.document_download,
    "GET /platform/tenants/{tenantId}/zones/{domain}/transfer": zones.transfer_check,
    "POST /platform/tenants/{tenantId}/zones/{domain}/transfer": zones.transfer,
    # Own domains: move to Booqy, keep the registrar (DNS records), the
    # order's actions; simulate is the dev console's only
    "GET /platform/domains/tlds": own_domains.tlds,
    "GET /platform/domains/transfer-check": own_domains.transfer_check,
    "POST /platform/tenants/{tenantId}/domains/transfers": own_domains.transfer_in,
    "POST /platform/tenants/{tenantId}/domains/records": own_domains.records,
    "DELETE /platform/tenants/{tenantId}/zones/{domain}": own_domains.remove,
    "POST /platform/tenants/{tenantId}/zones/{domain}/check": own_domains.check_now,
    "POST /platform/tenants/{tenantId}/zones/{domain}/retry": own_domains.retry,
    "POST /platform/tenants/{tenantId}/zones/{domain}/notify": own_domains.notify,
    "POST /platform/tenants/{tenantId}/zones/{domain}/auth-code": own_domains.auth_code,
    "POST /platform/tenants/{tenantId}/zones/{domain}/simulate": own_domains.simulate,
    "POST /platform/tenants/{tenantId}/stripe/account-link": stripe_connect.account_link,
    "POST /platform/tenants/{tenantId}/stripe/sync": stripe_connect.sync_account,
    "GET /platform/operators": operators.list_operators,
    "POST /platform/operators": operators.create_operator,
    "PATCH /platform/operators/{username}": operators.update_operator,
    "DELETE /platform/operators/{username}": operators.delete_operator,
    "POST /platform/operators/{username}/resend-invite": operators.resend_invite,
    "GET /platform/outbox": outbox.list_messages,
    "GET /platform/outbox/{messageId}": outbox.get_message,
    # News to the restaurant owners (Mail page): brand template, preview, send
    "GET /platform/mail/template": mail.get_template,
    "PUT /platform/mail/template": mail.put_template,
    "POST /platform/mail/preview": mail.preview,
    "GET /platform/mail/recipients": mail.list_recipients,
    "GET /platform/mail/newsletters": mail.list_newsletters,
    "POST /platform/mail/newsletters": mail.send,
    "GET /platform/mail/newsletters/{newsletterId}": mail.get_newsletter,
    # Finance: subscriptions (Stripe Billing) and the Finance page
    "GET /platform/finance/overview": finance.overview,
    "GET /platform/finance/tenants/{tenantId}": finance.tenant_detail,
    "POST /platform/finance/rebuild": finance.rebuild,
    "POST /platform/finance/stripe-sync": finance.stripe_sync,
    "GET /platform/tenants/{tenantId}/billing": billing.get_billing,
    "POST /platform/tenants/{tenantId}/billing/subscription": billing.start_subscription,
    "PATCH /platform/tenants/{tenantId}/billing/subscription": billing.update_subscription,
    "POST /platform/tenants/{tenantId}/billing/card-link": billing.card_link,
    "POST /platform/tenants/{tenantId}/billing/invoices/{invoiceId}/remind": billing.remind_invoice,
    "POST /platform/tenants/{tenantId}/billing/invoice": billing.invoice_now,
    "POST /platform/tenants/{tenantId}/billing/credit-notes": billing.create_credit_notes,
    "GET /platform/finance/invoices": finance.invoices,
    "POST /platform/finance/invoicing": billing.invoicing,
    # Website page: booqy.se's cookieless statistics
    "GET /platform/website": website.overview,
    # The signed-in operator's background image library (user-backdrops)
    **backdrop.ROUTES,
    # The signed-in operator's profile picture
    **avatar.ROUTES,
    # Each location's printers: status (list badge, Locations tab), add,
    # rename, test print, remove (Print table, application shared/printing.py)
    **printers.ROUTES,
    # Notifications (the bell): a restaurant finished Kom igång (notices.py)
    **notices.ROUTES,
    # The monthly AWS cost report (AWS costs page) and its copy in Google Drive
    **cost_report.ROUTES,
    **drive.ROUTES,
}



def merge_routes(base: dict, modules) -> dict:
    """Adds each feature module's ROUTES; a route defined twice is a bug."""
    out = dict(base)
    for module in modules:
        for key, fn in module.ROUTES.items():
            if key in out:
                raise RuntimeError(f"duplicate route {key} in {module.__name__}")
            out[key] = fn
    return out


ROUTES = merge_routes(ROUTES, [booqy_access, *FEATURE_MODULES])

OPERATOR_GROUP = "platform_admin"


@dataclass
class Request:
    path: dict
    query: dict
    body: dict
    actor: str
    claims: dict = field(default_factory=dict)
    # The alias this invocation came through - what a send hands its work to.
    function_arn: str | None = None


_groups = groups


def _unqualified(context) -> bool:
    """True for an invoke without an alias or version: the plain function ARN
    (six colons) or $LATEST. Every real entry point (API Gateway, the
    schedules, the domain-provision workflow, the newsletter hand-over) uses
    the live alias; only prod's site link role (booqy-sites-prod-link)
    invokes the function unqualified, and it may only hand over site tasks."""
    arn = getattr(context, "invoked_function_arn", "") or ""
    return arn.count(":") == 6 or arn.endswith(":$LATEST")


def _site_task(event: dict, context=None) -> dict:
    result = site.site_task(event, getattr(context, "invoked_function_arn", None))
    log.info(json.dumps({"siteTask": (event.get("siteTask") or {}).get("action"),
                         "slug": (event.get("siteTask") or {}).get("slug"), "result": result.get("status") or result.get("error")}))
    return result


def handler(event, context):
    if _unqualified(context):
        if isinstance(event, dict) and set(event) == {"siteTask"}:
            return _site_task(event, context)
        log.warning("refused a non-site-task unqualified invoke")
        return {"error": "forbidden", "message": "Site tasks only"}
    # The domain-provision workflow invokes the function directly (no
    # routeKey, no JWT). API Gateway events always carry a routeKey, and only
    # API Gateway and that workflow's role may invoke this function.
    if "workflowTask" in event and "routeKey" not in event:
        result = own_domains.workflow_task(event)
        log.info(json.dumps({"workflowTask": event.get("workflowTask"), "domain": event.get("domain"),
                             "tenantId": event.get("tenantId"), "result": result.get("status")}))
        return result
    # A newsletter send the function handed to itself (mail.send); only this
    # function's own role may invoke it.
    if "mailTask" in event and "routeKey" not in event:
        result = mail.mail_task(event, context)
        log.info(json.dumps({"mailTask": event.get("mailTask"), "newsletterId": event.get("newsletterId"),
                             "result": result.get("status")}))
        return result
    # The daily dunning schedule ({"financeTask": "dunning"}) and the monthly
    # invoicing on the 25th ({"financeTask": "invoice"}), both EventBridge
    # Scheduler; only the scheduler role may invoke the function this way.
    if "financeTask" in event and "routeKey" not in event:
        # {"financeTask": "costReportUpload"}, daily: the cost report to Google Drive.
        result = (drive.upload_task(event) if event.get("financeTask") == "costReportUpload"
                  else billing.finance_task(event, context))
        log.info(json.dumps({"financeTask": event.get("financeTask"), "result": result.get("status")}))
        return result
    # The daily own-domain health check ({"domainTask": "health"}, prod;
    # EventBridge Scheduler, only the scheduler role may invoke it this way).
    if "domainTask" in event and "routeKey" not in event:
        result = own_domains.health_task(event) if event.get("domainTask") == "health" else {"status": "unknown_task"}
        log.info(json.dumps({"domainTask": event.get("domainTask"), "result": result.get("status")}))
        return result
    # Prod's site-repo, through the dev account's booqy-sites-prod-link role
    # (dev only): create or adopt the restaurant's dev tenant, or archive its
    # dev site. That role may invoke this function and nothing else.
    if "siteTask" in event and "routeKey" not in event:
        return _site_task(event, context)
    # A dev twin's seed (devtwin.py, dev only), handed over by this function
    # itself through the live alias; only its own role may invoke it this way.
    if "twinTask" in event and "routeKey" not in event:
        result = devtwin.twin_task(event, context)
        log.info(json.dumps({"twinTask": (event.get("twinTask") or {}).get("tenantId"), "result": result}))
        return result
    route = event.get("routeKey", "")
    request_id = getattr(context, "aws_request_id", "-")
    fn = ROUTES.get(route)
    if fn is None:
        return respond(404, {"error": "not_found", "message": "This needs a newer Booqy than the one running. "
                                                              "Reload the page."})
    claims = (((event.get("requestContext") or {}).get("authorizer") or {}).get("jwt") or {}).get("claims") or {}
    if OPERATOR_GROUP not in _groups(claims):
        return respond(403, {"error": "forbidden", "message": "Only Booqy operators can do this. Sign in with your "
                                                              "operator account."})
    actor = claims.get("username") or claims.get("sub") or "unknown"
    try:
        req = Request(path=event.get("pathParameters") or {}, query=event.get("queryStringParameters") or {},
                      body=parse_body(event), actor=actor, claims=claims,
                      function_arn=getattr(context, "invoked_function_arn", None))
        status, body = fn(req)
        log.info(json.dumps({"route": route, "status": status, "actor": actor,
                             "tenantId": req.path.get("tenantId"), "requestId": request_id}))
        return respond(status, body)
    except ApiError as e:
        log.info(json.dumps({"route": route, "status": e.status, "error": e.code, "actor": actor,
                             "requestId": request_id,
                             **({"detail": e.message[:500]} if e.code in SAFE_MESSAGES else {})}))
        return respond(e.status, error_body(e))
    except Exception:  # noqa: BLE001 - last line of defence, details only in the logs
        log.exception("unhandled error on %s (request %s)", route, request_id)
        return respond(500, {"error": "internal_error", "message": "Something broke on Booqy's side. Try again in a minute.",
                             "requestId": request_id})
