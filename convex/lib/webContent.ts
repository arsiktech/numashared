import { calculatorScript, homeAssets, homeScript, homeTemplate } from "./homePage.generated";

export type AasaConfiguration = { appIdentifier: string };
/**
 * Where an invited person can get Numa Shared. Each is optional: the App Store listing once the app
 * is published, the TestFlight public link while it is in beta, and the web app.
 */
export type InvitePageConfiguration = { appStoreURL?: string; testFlightURL?: string; webAppURL?: string };
export type PrivacyPageConfiguration = {
  controllerName: string;
  controllerAddress: string;
  privacyEmail: string;
  transferMechanism: string;
};
export type SupportPageConfiguration = {
  supportEmail: string;
};

export type PublicInvitePreview =
  | { status: "invalid" | "expired" | "revoked" | "used" }
  | {
    status: "active";
    kind: "perMember" | "potLink";
    potName: string | null;
    expiresAt: number;
  };

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const appIdentifierPattern = /^[A-Z0-9]{10}\.tech\.arsik\.numashared$/;

function requiredText(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  minimumLength: number,
  maximumLength: number,
): string {
  const value = environment[name]?.trim();
  if (!value || value.length < minimumLength || value.length > maximumLength) {
    throw new Error("WEB_CONFIGURATION_INVALID");
  }
  return value;
}

/** An optional https link on one host (or under one path); unset or empty means "not offered". */
function optionalURL(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  allowed: (url: URL) => boolean,
): string | undefined {
  const value = environment[name]?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (value.length > 512 || url.protocol !== "https:" || !allowed(url)) {
      throw new Error("WEB_CONFIGURATION_INVALID");
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    throw new Error("WEB_CONFIGURATION_INVALID");
  }
}

function email(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const value = requiredText(environment, name, 5, 254);
  if (!emailPattern.test(value)) throw new Error("WEB_CONFIGURATION_INVALID");
  return value;
}

export function readAasaConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): AasaConfiguration {
  const appIdentifier = requiredText(
    environment,
    "NUMA_SHARED_APP_IDENTIFIER",
    32,
    128,
  );
  if (!appIdentifierPattern.test(appIdentifier)) {
    throw new Error("WEB_CONFIGURATION_INVALID");
  }
  return { appIdentifier };
}

export function readInvitePageConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): InvitePageConfiguration {
  return {
    appStoreURL: optionalURL(environment, "NUMA_SHARED_APP_STORE_URL", (u) => u.hostname === "apps.apple.com"),
    testFlightURL: optionalURL(environment, "NUMA_SHARED_TESTFLIGHT_URL",
      (u) => u.hostname === "testflight.apple.com" && u.pathname.startsWith("/join/")),
    webAppURL: optionalURL(environment, "NUMA_SHARED_WEB_APP_URL", () => true),
  };
}

export type InviteDevice = "ios" | "android" | "desktop";

/** What an invite page knows about its visitor and the link they opened. */
export type InviteVisit = {
  device: InviteDevice;
  /** The six-character code, when the link carries one. */
  code?: string;
  /** The full invite link, which the iPhone app can open or have pasted. */
  inviteURL?: string;
};

/** Which buttons to lead with. An iPad that asks for desktop pages reads as desktop. */
export function inviteDevice(userAgent: string | null): InviteDevice {
  if (/iPhone|iPad|iPod/.test(userAgent ?? "")) return "ios";
  return /Android/i.test(userAgent ?? "") ? "android" : "desktop";
}

/**
 * Copies the invite link when "Get the app" is tapped, so the app can offer to paste it on first
 * launch. It never holds up the link itself. Invite pages allow exactly this script by its hash.
 */
export const inviteCopyScript = `document.querySelector("[data-copy]").addEventListener("click",function(){try{navigator.clipboard.writeText(this.dataset.copy).catch(function(){})}catch(e){}});`;

/**
 * The ways to get going from an invite. An iPhone gets the app first (the App Store, else the
 * TestFlight beta); everything else gets the web app first. Android is offered no app: there is none
 * on Google Play.
 */
function inviteActions(configuration: InvitePageConfiguration, visit: InviteVisit): string {
  const ios = visit.device === "ios";
  const links: { href: string; label: string; copy?: string }[] = [];
  if (configuration.webAppURL) {
    links.push({
      href: `${configuration.webAppURL}/join${visit.code ? `?code=${encodeURIComponent(visit.code)}` : ""}`,
      label: "Open in your browser",
    });
  }
  const storeURL = configuration.appStoreURL ?? configuration.testFlightURL;
  if (storeURL && visit.device !== "android") {
    const beta = !configuration.appStoreURL;
    const app = ios
      ? { href: storeURL, label: beta ? "Get the app (TestFlight beta)" : "Get the app", copy: visit.inviteURL }
      : { href: storeURL, label: beta ? "Get the iPhone app (TestFlight beta)" : "Download on the App Store" };
    if (ios) links.unshift(app); else links.push(app);
  }
  if (!links.length) return "";
  const buttons = links.map(({ href, label, copy }, index) =>
    `<a class="button${index ? " secondary" : ""}" rel="noopener noreferrer"${copy ? ` data-copy="${escapeHTML(copy)}"` : ""} href="${escapeHTML(href)}">${label}</a>`);
  const script = links.some((link) => link.copy) ? `<script>${inviteCopyScript}</script>` : "";
  return `<p class="actions">${buttons.join(" ")}</p>${script}`;
}

/** The code in large type. */
function inviteCodeBlock(visit: InviteVisit): string {
  return visit.code
    ? `<p class="code"><span>Invite code</span><strong>${escapeHTML(visit.code)}</strong></p>`
    : "";
}

function inviteHelp(configuration: InvitePageConfiguration, visit: InviteVisit): string {
  if (visit.device === "android") {
    if (!configuration.webAppURL) {
      return "<p class=\"help\">Joining on Android isn’t available right now. Open this link on an iPhone.</p>";
    }
    return visit.code ? "<p class=\"help\">If you’re asked for a code in Join, type this one.</p>" : "";
  }
  return `<p class="help">Already installed? Tap the link again.<br>After installing, open the link again${visit.code ? " or type this code in Join" : ""}.</p>`;
}

/** Styles for invite pages and, for Safari on iPhone and iPad, Apple's banner that opens the app on this invite. */
function inviteHead(configuration: InvitePageConfiguration, visit: InviteVisit): string {
  const appId = configuration.appStoreURL
    ? /\/id(\d+)(?:\/|$)/.exec(new URL(configuration.appStoreURL).pathname)?.[1]
    : undefined;
  const banner = appId && visit.device === "ios"
    ? `<meta name="apple-itunes-app" content="app-id=${appId}${visit.inviteURL ? `, app-argument=${escapeHTML(visit.inviteURL)}` : ""}">\n`
    : "";
  return `${banner}<style>.code{margin:24px 0;padding:16px 20px;border:1px solid #ddd7ca;border-radius:16px;text-align:center}.code span{display:block;font-size:.9rem;color:#686258}.code strong{font-size:2.2rem;line-height:1.3;letter-spacing:.14em;margin-right:-.14em;white-space:nowrap;-webkit-user-select:all;user-select:all}@media(max-width:480px){.actions .button{flex:1 1 100%;text-align:center}}@media(max-width:380px){.code strong{font-size:8.4vw}}@media(prefers-color-scheme:dark){.code{border-color:#454139}.code span{color:#bdb8ae}}</style>`;
}

export function readPrivacyPageConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): PrivacyPageConfiguration {
  return {
    controllerName: requiredText(
      environment,
      "NUMA_SHARED_CONTROLLER_NAME",
      2,
      160,
    ),
    controllerAddress: requiredText(
      environment,
      "NUMA_SHARED_CONTROLLER_ADDRESS",
      4,
      240,
    ),
    privacyEmail: email(environment, "NUMA_SHARED_PRIVACY_EMAIL"),
    transferMechanism: requiredText(
      environment,
      "NUMA_SHARED_TRANSFER_MECHANISM",
      10,
      320,
    ),
  };
}

export function readSupportPageConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): SupportPageConfiguration {
  return {
    supportEmail: email(environment, "NUMA_SHARED_SUPPORT_EMAIL"),
  };
}

function escapeHTML(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function page(args: {
  title: string;
  description: string;
  body: string;
  head?: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHTML(args.title)}</title>
<meta name="description" content="${escapeHTML(args.description)}">
${args.head ?? ""}
<style>
:root{color-scheme:light dark;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;background:#f5f2eb;color:#292722}*{box-sizing:border-box}body{margin:0;padding:40px 20px;overflow-wrap:anywhere}main{max-width:680px;margin:0 auto;background:#fffdf8;border:1px solid #ddd7ca;border-radius:24px;padding:32px;box-shadow:0 12px 40px #29272212}h1,h2{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display",sans-serif;letter-spacing:-.02em}h1{font-size:2rem;margin-top:0}h2{margin-top:2rem}p,li{font-size:1.04rem;line-height:1.55}a,button{color:inherit;font-weight:650}main a{padding:12px 0}.back{display:inline-block;margin:-12px 0 8px}button,.button{display:inline-block;border:1px solid #292722;border-radius:999px;background:#292722;color:#fffdf8;padding:12px 18px;text-decoration:none;font:inherit;font-weight:650;cursor:pointer}.actions{display:flex;flex-wrap:wrap;gap:10px}.button.secondary{background:transparent;color:inherit}small{color:#686258}a:focus-visible,button:focus-visible{outline:3px solid currentColor;outline-offset:5px}@media(max-width:480px){body{padding:20px 16px}main{padding:24px}}@media(prefers-color-scheme:dark){:root{background:#1c1b18;color:#f4f0e7}main{background:#24221e;border-color:#454139}small{color:#bdb8ae}.button,button{background:#f4f0e7;color:#24221e;border-color:#f4f0e7}.button.secondary{background:transparent;color:#f4f0e7}}
</style>
</head>
<body><main><p><a class="back" href="/">Numa Shared home</a></p>${args.body}</main></body>
</html>`;
}

export function aasaDocument(configuration: AasaConfiguration) {
  return {
    applinks: {
      apps: [] as never[],
      details: [{
        appIDs: [configuration.appIdentifier],
        components: [{
          "/": "/join/*",
          caseSensitive: false,
          comment: "Matches Numa Shared invite links only.",
        }],
      }],
    },
  };
}

/** Keeps `<!--name-->…<!--/name-->` blocks when `shown`, `<!--noname-->…<!--/noname-->` otherwise. */
function toggleBlocks(html: string, name: string, shown: boolean): string {
  const block = (tag: string) => new RegExp(`<!--${tag}-->([\\s\\S]*?)<!--\\/${tag}-->`, "g");
  return html.replace(block(name), shown ? "$1" : "").replace(block(`no${name}`), shown ? "" : "$1");
}

export function marketingHTML(
  configuration: SupportPageConfiguration,
  links: Pick<InvitePageConfiguration, "appStoreURL" | "webAppURL">,
  template: string = homeTemplate,
): string {
  // The home page is authored in web-home/ and generated into homePage.generated.ts
  // (npm run build:home). The support address, the web app's address and the App Store listing are
  // substituted at request time. <!--web--> and <!--appstore--> blocks show only when that link is
  // configured; <!--noweb--> and <!--noappstore--> only when it isn't.
  const { appStoreURL, webAppURL } = links;
  return toggleBlocks(toggleBlocks(template, "appstore", Boolean(appStoreURL)), "web", Boolean(webAppURL))
    .replaceAll("{{APP_STORE_URL}}", escapeHTML(appStoreURL ?? ""))
    .replaceAll("{{WEB_APP_URL}}", escapeHTML(webAppURL ?? ""))
    .replaceAll("{{SUPPORT_EMAIL}}", escapeHTML(configuration.supportEmail));
}

export type HomeAsset = { type: string; body: ArrayBuffer };

const homeAssetCache = new Map<string, HomeAsset>();

/** Static files for the marketing route. Only these exact names are served. */
export function homeAsset(name: string): HomeAsset | null {
  const cached = homeAssetCache.get(name);
  if (cached) return cached;
  let asset: HomeAsset | null = null;
  const script = name === "home.js" ? homeScript : name === "split-calculator.js" ? calculatorScript : null;
  if (script !== null) {
    asset = {
      type: "text/javascript; charset=utf-8",
      body: new TextEncoder().encode(script).buffer as ArrayBuffer,
    };
  } else if (Object.prototype.hasOwnProperty.call(homeAssets, name)) {
    const stored = homeAssets[name];
    const binary = atob(stored.base64);
    const body = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      body[index] = binary.charCodeAt(index);
    }
    asset = { type: stored.type, body: body.buffer as ArrayBuffer };
  }
  if (asset) homeAssetCache.set(name, asset);
  return asset;
}

export function genericInviteHTML(
  configuration: InvitePageConfiguration,
  visit: InviteVisit,
): string {
  return page({
    title: "Numa Shared invite",
    description: "A private invitation to share household expenses in Numa Shared.",
    head: `<meta property="og:title" content="Numa Shared invite">
<meta property="og:description" content="A private invitation to share household expenses in Numa Shared.">
<meta property="og:type" content="website">
<meta name="robots" content="noindex,nofollow">
${inviteHead(configuration, visit)}`,
    body: `<h1>Numa Shared invite</h1>
<p>Someone invited you to a shared household. Details stay private until you choose to view them.</p>
${inviteCodeBlock(visit)}
${inviteActions(configuration, visit)}
${inviteHelp(configuration, visit)}
<form method="post"><button class="button secondary" type="submit">View invite details</button></form>`,
  });
}

export function invitePreviewHTML(
  preview: PublicInvitePreview,
  configuration: InvitePageConfiguration,
  visit: InviteVisit,
): string {
  let heading: string;
  let detail: string;
  const active = preview.status === "active";
  if (preview.status === "active") {
    heading = preview.potName ? `Join ${preview.potName}` : "Join a shared household";
    detail = preview.kind === "potLink"
      ? "This link needs the household owner’s approval before any history becomes visible."
      : "This private invite can be claimed once.";
  } else if (preview.status === "expired") {
    heading = "This invite expired";
    detail = "Ask the household owner for a new invite.";
  } else if (preview.status === "revoked") {
    heading = "This invite is no longer active";
    detail = "Ask the household owner for a new invite.";
  } else if (preview.status === "used") {
    heading = "This invite was already used";
    detail = "Open Numa Shared on the device that joined, or ask the household owner for help.";
  } else {
    heading = "This invite isn’t valid";
    detail = "Ask the household owner for a new invite.";
  }
  return page({
    title: heading,
    description: "Numa Shared invite status.",
    head: active ? inviteHead(configuration, visit) : undefined,
    body: `<h1>${escapeHTML(heading)}</h1><p>${escapeHTML(detail)}</p>
${active ? `${inviteCodeBlock(visit)}\n${inviteActions(configuration, visit)}\n${inviteHelp(configuration, visit)}` : ""}`,
  });
}

export function privacyHTML(configuration: PrivacyPageConfiguration): string {
  const controller = escapeHTML(configuration.controllerName);
  const address = escapeHTML(configuration.controllerAddress);
  const contact = escapeHTML(configuration.privacyEmail);
  // The configured legal phrase may already be sentence-final. Normalize only
  // duplicate terminal periods so the template cannot publish `..`.
  const transfer = escapeHTML(configuration.transferMechanism).replace(/\.+$/u, "");
  return page({
    title: "Numa Shared privacy policy",
    description: "How Numa Shared handles personal data.",
    body: `<h1>Privacy policy</h1><p><small>Last updated 25 November 2026</small></p>
<p>Numa Shared records shared household expenses. It does not move money, connect to bank accounts, sell data, or use data for advertising.</p>
<h2>Controller and contact</h2><p>${controller}, ${address}, is responsible for this service. Privacy requests: <a href="mailto:${contact}">${contact}</a>.</p>
<h2>Data used</h2><ul><li>Sign in with Apple: the account identifier and relay email, when Apple provides it.</li><li>Sign in with Google: the account identifier and email address Google provides.</li><li>Household membership, display names, expense and repayment records, and free text entered by members.</li><li>Device push token, notification preference, and security/session records needed to operate sync.</li><li>App updates: an installation identifier and, after a failed start, a short error report, described under “App updates and diagnostics”.</li><li>If you connect an AI agent: the connection details, activity list and request ids described under “AI agents you connect”.</li><li>If you connect the Pro app: a hashed key, described under “Pro app”.</li></ul><p>In the web app, a household you keep on your device is stored only in that browser’s storage until you sign in and share it. On web screens that offer Google sign-in, Google’s sign-in script is loaded from accounts.google.com, even if you don’t use it.</p><p>Importing a Google Sheet: your device downloads the sheet once, through the link you paste, and builds the household from it. The sheet itself is not sent to Numa Shared; the household made from it is treated like any other.</p>
<h2>Why and how long</h2><p>Data is used only for account access, shared-household sync, invitations, notifications, AI agents you choose to connect, support, security, and legal compliance. Identifiers, authored free text, and push tokens are removed or redacted through account deletion. Shared arithmetic may remain for other members as their legitimate shared record. A household with only one member is deleted.</p>
<h2>Where data is stored, processors and transfers</h2><p>Shared households are stored by Convex, which provides the hosted database and functions, on Amazon Web Services servers in the United States (US East, Virginia). If you use Numa Shared from the European Economic Area, the United Kingdom or Switzerland, your data is transferred there. ${transfer}. Google provides sign-in for people who choose it. Apple provides sign-in with Apple and delivers notifications through the Apple Push Notification service, which receives your device’s push token and the notification text. The controller keeps processor terms and transfer safeguards under review.</p>
<h2>App updates and diagnostics</h2><p>The iPhone and Android apps ask Expo’s EAS Update service for app updates each time they start, so fixes can arrive without a new store download. This happens without signing in. The request carries a random installation identifier created for that install, the app’s version details and, like any internet request, your device’s IP address. If the app hit a fatal error while starting, the next request also carries a short technical description of that error, up to about 1,000 characters, so the fault can be found. There is no separate diagnostic-consent switch in the app. Expo (650 Industries, Inc., United States) provides this service and receives this data to deliver updates; see its <a href="https://expo.dev/privacy">privacy policy</a>. It is not used for advertising or to follow you across apps. The web app does not use this service.</p>
<h2>AI agents you connect</h2><p>You can choose to connect an AI agent, such as Claude, ChatGPT or Cursor, to your account. Nothing is connected until you approve it on the “Connect to Numa Shared” page, or copy a setup prompt in Settings, AI agents, and give it to the agent. A new connection covers all your households, including households you join later.</p><p>The agent can read your households: their names, the members, the balances, and the records, including titles, amounts, categories, notes, dates, who paid and who shared the cost. Depending on the switches you control in Settings, AI agents, it can also add expenses and repayments, edit and void records, and manage the household (rename it, add people, set who pays together, and create invite codes). A full-access connection starts with all three switches on. You can turn each one off at any time, and the change applies to the agent’s next request. A read-only connection cannot make changes. To allow changes, disconnect the agent and connect it again with full access.</p><p>The agent acts as you. It can do only what you can do in the app, and everyone in the household sees its changes under your name. Recent versions of the Numa Shared app also show the agent’s name, for example “You via Claude”. Its changes are stored and shared like changes you make yourself. It can never delete your account, delete or leave a household, or remove a member. Numa Shared never moves money.</p><p>What the agent reads goes to the company that provides the agent you chose, at your instruction. That company may be outside your country, for example in the United States. It is not a processor for Numa Shared: its own terms and privacy policy apply to what it receives, including how long it keeps it. Records in a shared household include what other members entered, so connect an agent only to households whose records you are entitled to share.</p><p>For each connection, Numa Shared keeps the agent’s name, your switches, when it was connected, last used and disconnected, and counts of recent calls to enforce limits. Sign-in codes, tokens and the secret link in a setup prompt are kept only as one-way hashes. For a secret link, its first 9 characters are also kept so you can recognize it. The name and return addresses an agent registers describe the agent, not you. Numa Shared also keeps an activity list for you: which tool the agent used, whether the call was answered or refused, and when. The activity list never records amounts, names or what the agent was shown. When the agent makes a change, it sends a request id, so a retried request is not added twice. Numa Shared keeps that id, with the answer it gave, for at most 24 hours. The answer can include what the change recorded, such as an amount or a name.</p><p>Sign-in codes last 5 minutes, access tokens 1 hour and refresh tokens 30 days. Activity older than 90 days is removed as your agents make new calls. To stop an agent, open Settings, AI agents and choose Disconnect: its next call is refused and its sign-in tokens are deleted. Changes it already made stay in the household’s history. The record of a disconnected agent (its name, switches, dates and, for a secret link, the hash) stays with your account until you delete your account. Deleting your account erases all your connections, tokens, activity and request ids. The agent’s name stays on changes it made in a shared household, like the rest of that shared record. Numa Shared can’t delete what an agent has already received; ask its provider.</p>
<h2>Pro app</h2><p>You can give the Pro app, a separate app, a key from Settings, AI agents. The Pro app uses it to read the balances of your households so it can keep its own copy up to date. The key is stored only as a one-way hash. It cannot add, edit or manage a household, and it is erased when you disconnect it or delete your account. Numa Shared never moves money.</p><h2>Your choices and rights</h2><p>You can export your data, hide amounts on your device, mute a household, connect or disconnect AI agents and set what each may change, sign out, and delete your account in the app. Depending on where you live, you may also request access, correction, erasure, restriction, portability, or object to processing. Pending-member names supplied by another person can also be anonymized after a verified request.</p>
<h2>Age and tracking</h2><p>Accounts are for people aged 13 or older, subject to a higher local minimum where required. No advertising or cross-app tracking is used.</p>
<p>See also the <a href="/terms">terms of service</a>.</p>`,
  });
}

/**
 * Terms of service. Plain words, written for a free beta run by one person: it records, it never
 * moves money, it comes without guarantees, and the law still protects consumers where it must.
 */
export function termsHTML(privacy: PrivacyPageConfiguration, support: SupportPageConfiguration): string {
  const operator = escapeHTML(privacy.controllerName);
  const address = escapeHTML(privacy.controllerAddress);
  const email = escapeHTML(support.supportEmail);
  return page({
    title: "Numa Shared terms of service",
    description: "The terms for using Numa Shared.",
    body: `<h1>Terms of service</h1><p><small>Last updated 20 October 2026</small></p>
<p>These terms are an agreement between you and ${operator}, ${address} (“we”), who runs Numa Shared. By using the app or the website you accept them. If you don’t, please don’t use Numa Shared.</p>
<h2>1. What Numa Shared is</h2><p>Numa Shared is a record-keeping tool for shared household costs. It works out who owes whom from what the members of a household enter. It never moves money, holds funds, connects to bank accounts or makes payments. It is not a bank, payment service, accounting, tax, legal or financial advice. A “repayment” in Numa Shared is only a record that someone says they paid; the payment itself happens somewhere else, between you and the other person.</p>
<h2>2. Balances are only as good as the records</h2><p>Balances, plans and summaries are calculated from what people enter. Check the figures before you rely on them, especially before you pay anyone. You and the other members are responsible for what you record and for any money you exchange.</p>
<h2>3. Free during the beta</h2><p>Numa Shared is free while it is in beta. Features may change, appear or go away. If we ever introduce paid features, we will say so clearly in advance, and nothing will be charged without your explicit agreement.</p>
<h2>4. Your account</h2><p>You need to be at least 13, or older where local law sets a higher age. You can use Numa Shared without an account on one device; signing in with Apple or Google lets you share a household. Keep your sign-in secure. You are responsible for what happens under your account.</p>
<h2>5. Shared households</h2><p>Everything added to a shared household is visible to its members. History is permanent: edits and voids stay visible so every balance can be explained. Only add information about other people that you are entitled to share, and only invite people who should see that household. The household owner manages invitations and membership.</p>
<h2>6. Fair use</h2><p>Don’t use Numa Shared to break the law, to harass or deceive anyone, or to store content you have no right to. Don’t try to access other people’s data, get around limits or security, overload the service, or copy it with automated tools beyond normal personal use, such as your own card sync.</p>
<h2>7. Your content</h2><p>You keep ownership of what you enter. You allow us to store, process and show it to the members of your household, only as needed to run Numa Shared. The <a href="/privacy">privacy policy</a> explains how personal data is handled.</p>
<h2>8. Availability and your data</h2><p>We work to keep Numa Shared running and your records safe, but we can’t promise it will always be available, error-free or free of data loss. Keep your own copy of records that matter: you can export them as CSV at any time. We may change, suspend or end the service; if we end it, we will give reasonable notice where we can so you can export your data.</p>
<h2>9. No guarantees</h2><p>To the extent the law allows, Numa Shared is provided “as is” and “as available”, without warranties of any kind, including fitness for a particular purpose or accuracy of calculations based on the data entered.</p>
<h2>10. Limits on liability</h2><p>To the extent the law allows, we are not liable for: indirect or consequential losses; lost profits, savings or opportunities; losses caused by information you or other members entered; disagreements or payments between household members; or loss of data you could have avoided by exporting it. In any case, our total liability to you for all claims is limited to fifty euros (€50).</p><p>Nothing in these terms limits liability that cannot be limited by law, including for death or personal injury caused by negligence, for fraud, or for intentional or grossly negligent conduct, and nothing affects your statutory rights as a consumer.</p>
<h2>11. Ending</h2><p>You can stop using Numa Shared at any time and delete your account from Settings. We may suspend or close an account that seriously or repeatedly breaks these terms, or where the law requires it. Sections 2, 7 (for content already shared), 9, 10 and 13 continue to apply afterwards.</p>
<h2>12. Changes</h2><p>We may update these terms. The date at the top always shows the latest version. If a change matters to you, we will tell you in the app or on this site before it takes effect. If you keep using Numa Shared after that, the new terms apply; if you don’t agree, you can delete your account.</p>
<h2>13. Law and disputes</h2><p>These terms are governed by the law of Spain. If you live in the European Union or elsewhere as a consumer, you also keep the protection of the mandatory laws of your country of residence and may bring a claim in the courts there.</p>
<h2>14. Apple and Google</h2><p>If you got Numa Shared from Apple’s App Store or TestFlight, or sign in with Apple or Google, their own terms also apply to their services. Apple and Google are not parties to these terms and are not responsible for Numa Shared or its support.</p>
<h2>15. Contact</h2><p>Questions about these terms: <a href="mailto:${email}">${email}</a>.</p>`,
  });
}

export function supportHTML(configuration: SupportPageConfiguration): string {
  const email = escapeHTML(configuration.supportEmail);
  return page({
    title: "Numa Shared support",
    description: "Help with Numa Shared.",
    body: `<h1>Support</h1>
<p>Numa Shared never moves money. It records what household members say happened and derives who owes whom.</p>
<h2>Invite trouble</h2><p>Expired, revoked, or already-used links cannot be reopened. Ask the household owner for a new invite. A household link still needs owner approval before history appears.</p>
<h2>Edit or record a repayment</h2><p>Editing corrects a record and keeps the correction visible in history. A repayment records money paid somewhere else; Numa Shared does not send that payment.</p>
<h2>Balances and spending</h2><p>Balances show who owes whom after shared expenses and recorded repayments. Spending reports summarize expense records; they do not say that money moved between members.</p>
<h2>Leaving a household</h2><p>Resolve or acknowledge any remaining balance first. If you are the owner, transfer ownership before leaving. Your member remains archived in the shared history so past arithmetic does not change.</p>
<h2>Lost phone or sign-in trouble</h2><p>Use the device passcode and Find My erase for a lost phone. Sign in with the same Apple or Google account to restore shared households. Never send invite tokens, device tokens, or passwords by email.</p>
<h2>Export after removal</h2><p>A removed member keeps a frozen, read-only local snapshot through the removal event and can export that snapshot from the device. Later household activity is not included.</p>
<h2 id="delete-account">Delete your Numa Shared account</h2><p>You can delete your Numa Shared account and its data without installing the app.</p>
<ol><li>Open <a href="https://shared.numaworth.com/app">shared.numaworth.com/app</a> or the Numa Shared app.</li><li>Sign in first, then Delete.</li></ol>
<p>If you can't sign in, email <a href="mailto:${email}?subject=Delete%20my%20Numa%20Shared%20account">${email}</a> with the subject “Delete my Numa Shared account” and say whether you signed in with Apple or Google. We will ask you to confirm that you control that account before deleting anything, and we complete confirmed requests within 30 days.</p>
<p><strong>Deleted:</strong> your sign-in identifiers, sessions, notification tokens, invitations and the text you wrote, such as names, titles and notes. Households where you are the only member are deleted completely.</p>
<p><strong>Kept:</strong> in households you share with others, the amounts and dates of past records stay so the other members' balances still add up, and your name is replaced with “Former member”. A random deletion receipt with no link to your account is kept for 30 days so a repeated request finishes safely. A household you kept only on a device without signing in stays on that device until you delete it there.</p>
<h2>Contact</h2><p><a class="button" href="mailto:${email}?subject=Numa%20Shared%20support">Email ${email}</a></p>
<p><a href="/privacy">Privacy policy</a> · <a href="/terms">Terms of service</a></p>
`,
  });
}
