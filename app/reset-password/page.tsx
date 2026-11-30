"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight02Icon, ViewIcon, ViewOffSlashIcon } from "@hugeicons-pro/core-stroke-rounded";
import { AuthShell } from "@/app/components/auth/AuthShell";
import styles from "@/app/components/auth/AuthShell.module.css";
import { Icon } from "@/app/components/Icon";
import { authClient } from "@/lib/auth/client";

export default function ResetPasswordPage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get("token");
    const urlError = params.get("error");
    setToken(urlToken);
    if (urlError) {
      setError("This reset link is invalid or has expired. Please request a new one.");
    }
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!token) {
      setError("Missing password reset token. Please use the link from your email.");
      return;
    }

    if (password !== confirm) {
      setError("Passwords do not match");
      return;
    }

    setLoading(true);

    const { error } = await authClient.resetPassword({
      newPassword: password,
      token,
    });

    if (error) {
      setError(error.message ?? "Could not update password");
      setLoading(false);
      return;
    }

    router.push("/login");
    router.refresh();
  }

  return (
    <AuthShell
      titleLine1="Choose a"
      titleLine2Italic="new password"
      subtitle="Set a strong password of at least 6 characters to secure your studio account."
      visualImage="/gallery/Contemporary.png"
      visualBadge="Update Credentials"
      visualTitle="Pick Up Where"
      visualItalic="You Left Off"
      visualCaption="Once updated, sign straight back in to manage your restyled room scenes and 4K listing exports."
    >
      {error && (
        <div className={styles["alert-error"]} role="alert">
          {error}
        </div>
      )}

      <form className={styles["form"]} onSubmit={handleSubmit}>
        <div className={styles["field"]}>
          <label htmlFor="reset-password" className={styles["label"]}>
            New password
          </label>
          <div className={styles["password-wrap"]}>
            <input
              id="reset-password"
              type={showPassword ? "text" : "password"}
              className={`${styles["input"]} ${styles["password-input"]}`}
              placeholder="At least 6 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              required
              minLength={6}
              autoFocus
            />
            <button
              type="button"
              className={styles["toggle-btn"]}
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
            >
              <Icon icon={ViewIcon} altIcon={ViewOffSlashIcon} showAlt={showPassword} size={17} />
            </button>
          </div>
        </div>

        <div className={styles["field"]}>
          <label htmlFor="reset-confirm" className={styles["label"]}>
            Confirm password
          </label>
          <div className={styles["password-wrap"]}>
            <input
              id="reset-confirm"
              type={showConfirm ? "text" : "password"}
              className={`${styles["input"]} ${styles["password-input"]}`}
              placeholder="Re-enter your new password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              required
              minLength={6}
            />
            <button
              type="button"
              className={styles["toggle-btn"]}
              onClick={() => setShowConfirm((prev) => !prev)}
              aria-label={showConfirm ? "Hide confirm password" : "Show confirm password"}
              aria-pressed={showConfirm}
            >
              <Icon icon={ViewIcon} altIcon={ViewOffSlashIcon} showAlt={showConfirm} size={17} />
            </button>
          </div>
        </div>

        <button type="submit" className={styles["submit-btn"]} disabled={loading}>
          <span>{loading ? "Updating…" : "Update Password"}</span>
          <span className={styles["submit-arrow"]} aria-hidden="true">
            <Icon icon={ArrowRight02Icon} size={16} strokeWidth={1.75} />
          </span>
        </button>
      </form>

      <div className={styles["switch-row"]}>
        <span>Ready to sign in?</span>
        <Link href="/login" className={styles["switch-link"]}>
          Back to sign in
        </Link>
      </div>
    </AuthShell>
  );
}
