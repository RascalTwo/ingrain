// Sign-in through Cognito's managed login page: the authorization-code flow with PKCE, no client secret.
// The page learns the pool from the server's /config.json; without one (a static copy, `vite dev`) there is no sign-in
// and the page stays browser-only.

export interface Config {
  clientId: string;
  loginDomain: string;
}
interface Session {
  access: string;
  refresh: string;
  /** ms since the epoch, when `access` stops being accepted */
  expires: number;
  email: string;
  /** the account's id (the token's `sub`), so per-account marks in this browser don't mix accounts */
  user: string;
}

const KEY = "ingrain:session";
const PENDING = "ingrain:pkce";
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const back = (): string => `${location.origin}/`;

const b64url = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCodePoint(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
/** A JWT's claims. Only read, never trusted: the server verifies every token it is sent. */
const claims = (jwt: string): Record<string, unknown> => {
  const part = jwt.split(".")[1] ?? "";
  const parsed: unknown = JSON.parse(atob(part.replaceAll("-", "+").replaceAll("_", "/")));
  return isObj(parsed) ? parsed : {};
};

export async function loadConfig(): Promise<Config | null> {
  try {
    const res = await fetch("/config.json");
    if (!res.ok) return null;
    const c: unknown = await res.json();
    return isObj(c) && typeof c["clientId"] === "string" && typeof c["loginDomain"] === "string"
      ? { clientId: c["clientId"], loginDomain: c["loginDomain"] }
      : null;
  } catch {
    return null;
  }
}

const readSession = (): Session | null => {
  const s: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
  return isObj(s) &&
    typeof s["access"] === "string" &&
    typeof s["refresh"] === "string" &&
    typeof s["expires"] === "number" &&
    typeof s["email"] === "string" &&
    typeof s["user"] === "string"
    ? {
        access: s["access"],
        refresh: s["refresh"],
        expires: s["expires"],
        email: s["email"],
        user: s["user"],
      }
    : null;
};
export const signedIn = (): { email: string; user: string } | null => readSession();

async function tokenRequest(
  config: Config,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${config.loginDomain}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.clientId, ...params }),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok || !isObj(body) || typeof body["access_token"] !== "string")
    throw new Error(`sign-in failed (HTTP ${res.status})`);
  return body;
}
function keep(body: Record<string, unknown>, refresh: string): void {
  const access = String(body["access_token"]);
  const id = typeof body["id_token"] === "string" ? claims(body["id_token"]) : {};
  const a = claims(access);
  const old = readSession();
  const session: Session = {
    access,
    refresh: typeof body["refresh_token"] === "string" ? body["refresh_token"] : refresh,
    expires: Number(a["exp"]) * 1000,
    email: typeof id["email"] === "string" ? id["email"] : (old?.email ?? ""),
    user: String(a["sub"]),
  };
  localStorage.setItem(KEY, JSON.stringify(session));
}

/** Off to Cognito's sign-in page; it comes back to this page with `?code=…&state=…`. */
export async function signIn(config: Config): Promise<void> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state }));
  const challenge = b64url(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  const q = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: back(),
    scope: "openid email",
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
  });
  location.assign(`${config.loginDomain}/oauth2/authorize?${q}`);
}

/** On the way back from Cognito: trade the code for tokens. True when this load finished a sign-in. */
export async function finishSignIn(config: Config): Promise<boolean> {
  const q = new URLSearchParams(location.search);
  const code = q.get("code");
  if (!code) return false;
  const pending: unknown = JSON.parse(sessionStorage.getItem(PENDING) ?? "null");
  sessionStorage.removeItem(PENDING);
  history.replaceState(null, "", location.pathname + location.hash);
  // A code without the state this browser sent is someone else's sign-in, forced on this page: refuse it.
  if (
    !isObj(pending) ||
    pending["state"] !== q.get("state") ||
    typeof pending["verifier"] !== "string"
  )
    throw new Error("sign-in didn't match the one this page started; try again");
  const body = await tokenRequest(config, {
    grant_type: "authorization_code",
    code,
    redirect_uri: back(),
    code_verifier: pending["verifier"],
  });
  keep(body, "");
  return true;
}

/** A current access token, refreshed if it is about to expire; null when signed out or the refresh is refused. */
export async function accessToken(config: Config): Promise<string | null> {
  const s = readSession();
  if (!s) return null;
  if (s.expires - Date.now() > 60_000) return s.access;
  try {
    keep(
      await tokenRequest(config, { grant_type: "refresh_token", refresh_token: s.refresh }),
      s.refresh,
    );
    return readSession()?.access ?? null;
  } catch (e) {
    // Offline (fetch throws a TypeError) keeps the session for later; a refused refresh ends it.
    if (!(e instanceof TypeError)) localStorage.removeItem(KEY);
    return null;
  }
}

export function signOut(config: Config): void {
  localStorage.removeItem(KEY);
  location.assign(
    `${config.loginDomain}/logout?${new URLSearchParams({ client_id: config.clientId, logout_uri: back() })}`,
  );
}
