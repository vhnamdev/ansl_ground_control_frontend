"use client";
// Keycloak OIDC client (PKCE).
import { UserManager, WebStorageStateStore } from "oidc-client-ts";
let manager: UserManager | undefined;
export function oidc() {
  return (manager ??= new UserManager({
    authority:
      process.env.NEXT_PUBLIC_OIDC_AUTHORITY ??
      "http://localhost:8180/realms/orgcs",
    client_id: "orgcs-web",
    redirect_uri: `${window.location.origin}/auth/callback`,
    post_logout_redirect_uri: window.location.origin,
    response_type: "code",
    scope: "openid profile email",
    automaticSilentRenew: true,
    userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  }));
}

let callback: ReturnType<UserManager["signinRedirectCallback"]> | undefined;
export function completeOidcCallback() {
  return (callback ??= oidc().signinRedirectCallback());
}

// All streams share one silent renewal; commands themselves are never retried here.
let renewal: ReturnType<UserManager["signinSilent"]> | undefined;
export async function oidcAccessToken(): Promise<string | undefined> {
  try {
    const user = await oidc().getUser();
    if (user && !user.expired && (user.expires_in ?? 0) > 30)
      return user.access_token;
    renewal ??= oidc()
      .signinSilent()
      .finally(() => {
        renewal = undefined;
      });
    const renewed = await renewal;
    return renewed && !renewed.expired && (renewed.expires_in ?? 0) > 0
      ? renewed.access_token
      : undefined;
  } catch {
    // Missing auth reaches the backend as unauthenticated and opens the sign-in flow.
    return undefined;
  }
}
