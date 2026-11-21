"use client";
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
