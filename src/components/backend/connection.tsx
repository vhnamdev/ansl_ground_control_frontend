"use client";
// Sign-in dialog: Keycloak or dev auth, advanced connection settings and
// the "forgot password" request.
import { useEffect, useState } from "react";
import { Plug, LogIn, LogOut, Server } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import {
  useBackend,
  connectBackend,
  disconnectBackend,
  defaultApiUrl,
} from "@/lib/backend/store";
import { oidc, oidcAccessToken } from "@/lib/backend/auth";
import { createApi, apiError } from "@/lib/backend/api";
import { Modal, Badge } from "../ui";
export function BackendConnection() {
  const tr = useI18n();
  const mode = useBackend((s) => s.mode);
  const principal = useBackend((s) => s.principal);
  const connected = useBackend((s) => s.connected.telemetry);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState(defaultApiUrl);
  // Keycloak is the default: it is what `make up` runs. Dev auth needs
  // `make run-backend-devauth`.
  const [auth, setAuth] = useState<"dev" | "oidc">("oidc");
  const [user, setUser] = useState("member1");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // "Forgot password?": a request for an admin.
  const [forgot, setForgot] = useState(false);
  const [forgotUser, setForgotUser] = useState("");
  const [forgotState, setForgotState] = useState<
    "" | "sending" | "sent" | "error"
  >("");
  useEffect(() => {
    const saved = sessionStorage.getItem("ansl-backend-session");
    if (!saved) {
      // First visit: offer the real backend instead of silently showing
      // mock data. "Return to mock" remembers the choice for this tab.
      if (!sessionStorage.getItem("ansl-mock-chosen")) {
        const t = setTimeout(() => setOpen(true), 0);
        return () => clearTimeout(t);
      }
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const config = JSON.parse(saved) as {
          url: string;
          auth: "dev" | "oidc";
          user: string;
        };
        await connectBackend(
          config.url,
          config.auth,
          async () =>
            config.auth === "dev"
              ? `dev:${config.user}`
              : await oidcAccessToken(),
          controller.signal,
        );
      } catch (e) {
        if (!controller.signal.aborted)
          useBackend.setState({ mode: "backend", error: apiError(e) });
      }
    })();
    return () => {
      controller.abort();
    };
  }, []);
  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      const config = { url, auth, user };
      if (auth === "oidc") {
        sessionStorage.setItem("ansl-pending-api-url", url);
        sessionStorage.removeItem("ansl-mock-chosen");
        await oidc().signinRedirect();
        return;
      }
      sessionStorage.removeItem("ansl-mock-chosen");
      await connectBackend(url, auth, async () => `dev:${user}`);
      sessionStorage.setItem("ansl-backend-session", JSON.stringify(config));
      setOpen(false);
    } catch (e) {
      setError(apiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        className={`backend-entry ${mode === "backend" ? "connected" : ""}`}
        aria-label={tr(
          mode === "backend" ? "Account and connection" : "Sign in",
        )}
        title={
          principal
            ? `${principal.username} · ${principal.roles.join(", ")}`
            : tr("Connect backend")
        }
        onClick={() => setOpen(true)}
      >
        <span
          className={`dot ${mode === "backend" ? (connected ? "green" : "amber") : "gray"}`}
        />
        {mode === "backend"
          ? (principal?.username ?? tr("Connected"))
          : tr("Demo · Sign in")}
        <Plug size={12} />
      </button>
      {open && (
        <Modal
          title={tr(mode === "backend" ? "Account" : "Sign in")}
          onClose={() => setOpen(false)}
        >
          <div className="modal-notice">
            <Server />
            <div>
              <strong>{tr("ANSL Ground Control")}</strong>
              <p>
                {tr(
                  "Sign in with your lab account to see and control your robots. No account? Ask your administrator.",
                )}
              </p>
            </div>
          </div>
          {principal && (
            <div className="detail-row">
              <span>{principal.username}</span>
              <Badge>{principal.roles.join(", ")}</Badge>
            </div>
          )}
          <details
            className="advanced-settings"
            open={auth === "dev" || url !== defaultApiUrl}
          >
            <summary>{tr("Advanced connection settings")}</summary>
            <div className="robot-form">
              <label className="field-label">
                {tr("API URL")}
                <input
                  type="url"
                  aria-label={tr("API URL")}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <div className="form-grid">
                <label className="field-label">
                  {tr("Authentication")}
                  <select
                    aria-label={tr("Authentication")}
                    value={auth}
                    onChange={(e) => setAuth(e.target.value as "dev" | "oidc")}
                  >
                    <option value="dev">{tr("Development auth")}</option>
                    <option value="oidc">Keycloak · OIDC PKCE</option>
                  </select>
                </label>
                {auth === "dev" && (
                  <label className="field-label">
                    {tr("Development user")}
                    <select
                      aria-label={tr("Development user")}
                      value={user}
                      onChange={(e) => setUser(e.target.value)}
                    >
                      {["member1", "member2", "viewer1", "admin"].map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <p className="small muted">
                {auth === "dev"
                  ? tr(
                      "Requires make run-backend-devauth. Uses Bearer dev:<user>; no Keycloak password is sent.",
                    )
                  : tr(
                      "Sign in on Keycloak with your account. Development password: dev-password.",
                    )}
              </p>
              <p className="small muted">
                {tr(
                  "Allowed browser origin: http://localhost:3000. For LAN access, add the exact origin to ORGCS_CORS_ALLOWED_ORIGINS.",
                )}
              </p>
            </div>
          </details>
          <div className="robot-form">
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            {mode === "mock" && (
              <div className="forgot-password">
                {!forgot ? (
                  <button
                    className="link-button"
                    onClick={() => {
                      setForgot(true);
                      setForgotState("");
                    }}
                  >
                    {tr("Forgot password?")}
                  </button>
                ) : forgotState === "sent" ? (
                  <p className="small" role="status">
                    {tr(
                      "Request sent. An administrator will review your request; once approved you get an email with a link to set a new password.",
                    )}
                  </p>
                ) : (
                  <form
                    className="forgot-form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setForgotState("sending");
                      try {
                        // No token: the user cannot sign in.
                        await createApi(
                          url,
                          async () => undefined,
                        ).users.requestPasswordReset({
                          username: forgotUser.trim().toLowerCase(),
                        });
                        setForgotState("sent");
                      } catch {
                        setForgotState("error");
                      }
                    }}
                  >
                    <label className="field-label">
                      {tr("Your username")}
                      <input
                        autoFocus
                        value={forgotUser}
                        aria-label={tr("Your username")}
                        autoComplete="username"
                        onChange={(e) => setForgotUser(e.target.value)}
                      />
                    </label>
                    <p className="small muted">
                      {tr(
                        "An administrator approves every password reset. You keep your current password until then.",
                      )}
                    </p>
                    {forgotState === "error" && (
                      <p className="form-error" role="alert">
                        {tr(
                          "Could not reach the server. Check the API URL and try again.",
                        )}
                      </p>
                    )}
                    <button
                      className="button"
                      type="submit"
                      disabled={
                        forgotState === "sending" ||
                        forgotUser.trim().length < 3
                      }
                    >
                      {tr("Ask an administrator")}
                    </button>
                  </form>
                )}
              </div>
            )}
            <div className="robot-form-actions">
              {mode === "backend" && (
                <button
                  className="button"
                  onClick={() => {
                    const wasOidc = useBackend.getState().auth === "oidc";
                    sessionStorage.removeItem("ansl-backend-session");
                    disconnectBackend();
                    setOpen(false);
                    // End the Keycloak session too, or the next sign-in
                    // silently reuses it.
                    if (wasOidc)
                      void oidc()
                        .signoutRedirect()
                        .catch(() => {});
                  }}
                >
                  <LogOut size={14} />
                  {tr("Sign out")}
                </button>
              )}
              {mode === "mock" && (
                <button
                  className="button"
                  onClick={() => {
                    sessionStorage.setItem("ansl-mock-chosen", "1");
                    setOpen(false);
                  }}
                >
                  {tr("Explore demo data")}
                </button>
              )}
              <button
                className="button primary"
                disabled={busy}
                onClick={() => void connect()}
              >
                <LogIn size={14} />
                {busy
                  ? tr("Connecting…")
                  : auth === "oidc"
                    ? tr("Sign in")
                    : tr("Connect backend")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
