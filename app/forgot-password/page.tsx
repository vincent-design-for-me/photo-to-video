"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight02Icon } from "@hugeicons-pro/core-stroke-rounded";
import { AuthShell } from "@/app/components/auth/AuthShell";
import styles from "@/app/components/auth/AuthShell.module.css";
import { Icon } from "@/app/components/Icon";
import { authClient } from "@/lib/auth/client";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccess("");
    setLoading(true);

    const { error } = await authClient.requestPasswordReset({
      email,
      redirectTo: `${window.location.origin}/reset-password`,
    });

    if (error) {
      setError(error.message ?? "Could not send password reset email");
      setLoading(false);
      return;
    }

    setSuccess("If an account exists for that email, a password reset link has been sent.");
    setLoading(false);
  }

  return (
    <AuthShell
      titleLine1="Reset your"
      titleLine2Italic="account password"
      subtitle="Enter your email address and we’ll send a secure link to choose a new password."
      visualImage="/gallery/SCANDINAVIAN.png"
      visualBadge="Secure Account Recovery"
      visualTitle="Back to Creating"
      visualItalic="In Moments"
      visualCaption="Your restyled room scenes, saved presets, and listing renders stay safely synced in the cloud."
    >
      {error && (
        <div className={styles["alert-error"]} role="alert">
          {error}
        </div>
      )}
      {success && (
        <div className={styles["alert-success"]} role="status">
          {success}
        </div>
      )}

      <form className={styles["form"]} onSubmit={handleSubmit}>
        <div className={styles["field"]}>
          <label htmlFor="forgot-email" className={styles["label"]}>
            Email address
          </label>
          <input
            id="forgot-email"
            type="email"
            className={styles["input"]}
            placeholder="you@studio.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
            autoFocus
          />
        </div>

        <button type="submit" className={styles["submit-btn"]} disabled={loading}>
          <span>{loading ? "Sending…" : "Send Reset Link"}</span>
          <span className={styles["submit-arrow"]} aria-hidden="true">
            <Icon icon={ArrowRight02Icon} size={16} strokeWidth={1.75} />
          </span>
        </button>
      </form>

      <div className={styles["switch-row"]}>
        <span>Remember your password?</span>
        <Link href="/login" className={styles["switch-link"]}>
          Sign in
        </Link>
      </div>
    </AuthShell>
  );
}
