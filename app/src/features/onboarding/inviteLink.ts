// Recognises our own invite links in pasted text. Strict on purpose: the whole text must be one
// link, on an address we serve invites from, with a credential the server could accept
// (the same shapes as convex/lib/inviteCode.ts).

// The two hosts are the app's associated domains in app.json.
const INVITE_LINK = /^(?:https:\/\/(?:shared\.numaworth\.com|adept-camel-457\.convex\.site)|numashared:\/)\/join\/([A-Za-z0-9_-]+)\/?(?:\?([^#\s]*))?(?:#\S*)?$/;
const CODE = /^[A-Za-z0-9]{6}$/;
const TOKEN = /^[A-Za-z0-9_-]{32,512}$/;

/**
 * The link the Join screen takes ("/join/<token>?code=<CODE>" or "/join/<CODE>"), or null when
 * the text isn't one of our invite links. Other query parameters are dropped.
 */
export function parseInviteLink(text: string): string | null {
  const match = INVITE_LINK.exec(text.trim());
  if (!match) return null;
  const [, credential, query = ''] = match;
  if (CODE.test(credential)) return `/join/${credential.toUpperCase()}`;
  if (!TOKEN.test(credential)) return null;
  const param = query.split('&').find((p) => p.startsWith('code='));
  if (param === undefined) return `/join/${credential}`;
  const code = param.slice('code='.length);
  return CODE.test(code) ? `/join/${credential}?code=${code.toUpperCase()}` : null;
}
