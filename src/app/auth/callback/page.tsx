"use client";
// OIDC redirect target: finishes the Keycloak sign-in and returns to the app.
import Link from "next/link";
import { useEffect, useState } from "react";
import { completeOidcCallback } from "@/lib/backend/auth";
export default function AuthCallback() {
  const [error, setError] = useState("");
  useEffect(() => {
    void completeOidcCallback()
      .then(() => {
        sessionStorage.setItem(
          "ansl-backend-session",
          JSON.stringify({
            url:
              sessionStorage.getItem("ansl-pending-api-url") ??
              process.env.NEXT_PUBLIC_API_URL ??
              "http://localhost:8080",
            auth: "oidc",
          }),
        );
        window.location.replace("/");
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  return (
    <main className="auth-callback">
      <h1>ANSL Ground Control</h1>
      <p>{error || "Completing secure sign-in…"}</p>
      {error && (
        <Link className="button" href="/">
          Return to workspace
        </Link>
      )}
    </main>
  );
}
