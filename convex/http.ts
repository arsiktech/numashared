import { httpRouter } from "convex/server";

import { mcp } from "./agentMcp";
import * as agentOAuth from "./agentOAuth";
import { subpageTemplates } from "./lib/homePage.generated";
import { spendsHttp } from "./cardSync";
import { balancesHttp } from "./proBalances";
import { preflight, withCors } from "./lib/cors";

import {
  appleExchange,
  appleNotification,
  googleExchange,
  accountDeletionPreview,
  deleteAccount,
  e2eBootstrap,
  logout,
  refresh,
} from "./identityHttp";
import {
  aasa,
  appConfiguration,
  inviteLanding,
  inviteResolve,
  inviteResolveProxied,
  PROXIED_INVITE_PREFIX,
  marketing,
  marketingAsset,
  marketingSubpage,
  privacy,
  sitemap,
  support,
  terms,
} from "./web";

const http = httpRouter();

http.route({ path: "/", method: "GET", handler: marketing });
http.route({ pathPrefix: "/assets/", method: "GET", handler: marketingAsset });
for (const path of Object.keys(subpageTemplates)) {
  http.route({ path, method: "GET", handler: marketingSubpage });
}
http.route({ path: "/sitemap.xml", method: "GET", handler: sitemap });
http.route({ path: "/auth/apple/exchange", method: "POST", handler: withCors(appleExchange) });
http.route({
  path: "/auth/apple/notifications",
  method: "POST",
  handler: appleNotification,
});
http.route({ path: "/auth/google/exchange", method: "POST", handler: withCors(googleExchange) });
http.route({ path: "/auth/refresh", method: "POST", handler: withCors(refresh) });
http.route({ path: "/auth/logout", method: "POST", handler: withCors(logout) });
http.route({
  path: "/auth/account/deletion-preview",
  method: "POST",
  handler: withCors(accountDeletionPreview),
});
http.route({ path: "/auth/account/delete", method: "POST", handler: withCors(deleteAccount) });
http.route({ path: "/auth/e2e/bootstrap", method: "POST", handler: e2eBootstrap });
http.route({
  path: "/.well-known/apple-app-site-association",
  method: "GET",
  handler: aasa,
});
http.route({ pathPrefix: "/join/", method: "GET", handler: inviteLanding });
http.route({ pathPrefix: "/join/", method: "POST", handler: withCors(inviteResolve) });
http.route({ pathPrefix: PROXIED_INVITE_PREFIX, method: "POST", handler: inviteResolveProxied });
http.route({ path: "/privacy", method: "GET", handler: privacy });
http.route({ path: "/support", method: "GET", handler: support });
http.route({ path: "/terms", method: "GET", handler: terms });
http.route({ path: "/app-config", method: "GET", handler: withCors(appConfiguration) });
http.route({ path: "/card-sync/spends", method: "POST", handler: spendsHttp });
// Numa Pro reads household balances with a key that cannot write (convex/proBalances.ts).
http.route({ path: "/pro/balances", method: "POST", handler: balancesHttp });
// Agent access (MCP: read tools and per-connection write tools). An OAuth access token or a
// secret link's secret in the Authorization header, or a secret in the link.
for (const method of ["POST", "GET", "DELETE", "OPTIONS"] as const) {
  http.route({ path: "/mcp", method, handler: mcp });
  http.route({ pathPrefix: "/mcp/", method, handler: mcp });
}
// MCP authorization (convex/agentOAuth.ts): metadata, client registration, authorize, token, revoke.
for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
  http.route({ path, method: "GET", handler: agentOAuth.protectedResource });
  http.route({ path, method: "OPTIONS", handler: agentOAuth.preflight });
}
http.route({ path: "/.well-known/oauth-authorization-server", method: "GET", handler: agentOAuth.authorizationServer });
http.route({ path: "/.well-known/oauth-authorization-server", method: "OPTIONS", handler: agentOAuth.preflight });
http.route({ path: "/oauth/authorize", method: "GET", handler: agentOAuth.authorize });
for (const [path, handler] of [
  ["/oauth/register", agentOAuth.register],
  ["/oauth/token", agentOAuth.token],
  ["/oauth/revoke", agentOAuth.revoke],
] as const) {
  http.route({ path, method: "POST", handler });
  http.route({ path, method: "OPTIONS", handler: agentOAuth.preflight });
}

// Preflight for the endpoints the web app calls from another origin (see lib/cors.ts).
for (const path of ["/auth/apple/exchange", "/auth/google/exchange", "/auth/refresh", "/auth/logout", "/auth/account/deletion-preview", "/auth/account/delete", "/app-config"]) {
  http.route({ path, method: "OPTIONS", handler: preflight });
}
http.route({ pathPrefix: "/join/", method: "OPTIONS", handler: preflight });

export default http;
