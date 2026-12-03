"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { authFetch } from "@/lib/auth-fetch";
import { resolveErrorMessage } from "@/lib/i18n/resolve-error";
import type {
  DpiEngine,
  ForceTcpState,
  VideoOptimizerResponse,
  VideoOptimizerSettings,
  VerifyResult,
  InstallResult,
} from "@/types/video-optimizer";
import type { MutationResult } from "@/types/mutation-result";

const API_URL = "/cgi-bin/quecmanager/network/video_optimizer.sh";

const SUCCEEDED: MutationResult = { ok: true, code: null, error: null };

const FORCE_TCP_ABSENT: ForceTcpState = {
  available: false,
  enabled: false,
  active: false,
  rejected_packets: 0,
  rejected_bytes: 0,
};

export function useVideoOptimizer() {
  const { t } = useTranslation("errors");
  const [settings, setSettings] = useState<VideoOptimizerSettings | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyResult>({
    success: true,
    status: "idle",
  });
  const [installResult, setInstallResult] = useState<InstallResult>({
    success: true,
    status: "idle",
  });
  const mountedRef = useRef(true);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const installPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
      }
      if (installPollRef.current) {
        clearInterval(installPollRef.current);
      }
    };
  }, []);

  const fetchSettings = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    setError(null);

    try {
      const response = await authFetch(API_URL);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const data: VideoOptimizerResponse = await response.json();
      if (!mountedRef.current) return;

      if (!data.success) {
        setError(t("video_optimizer.errors.load_failed", { ns: "local-network" }));
        return;
      }

      setSettings({
        enabled: data.enabled,
        other_enabled: data.other_enabled,
        engine: data.engine === "tpws" ? "tpws" : "nfqws",
        status: data.status,
        uptime: data.uptime,
        packets_processed: data.packets_processed,
        domains_loaded: data.domains_loaded,
        desync_repeats: data.desync_repeats,
        binary_installed: data.binary_installed,
        nfqws_installed: data.nfqws_installed,
        tpws_installed: data.tpws_installed,
        kernel_module_loaded: data.kernel_module_loaded,
        force_tcp: data.force_tcp ?? FORCE_TCP_ABSENT,
      });
    } catch {
      if (!mountedRef.current) return;
      setError(t("video_optimizer.errors.load_failed", { ns: "local-network" }));
    } finally {
      if (mountedRef.current && !silent) setIsLoading(false);
    }
  }, [t]);

  const saveSettings = useCallback(
    async (
      input: { enabled: boolean; desync_repeats?: number; engine?: DpiEngine },
    ): Promise<MutationResult> => {
      setIsSaving(true);
      setError(null);

      try {
        const body: {
          action: "save";
          enabled: boolean;
          desync_repeats?: number;
          engine?: DpiEngine;
        } = {
          action: "save",
          enabled: input.enabled,
        };
        if (typeof input.desync_repeats === "number") {
          body.desync_repeats = input.desync_repeats;
        }
        if (input.engine) {
          body.engine = input.engine;
        }

        const response = await authFetch(API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

        if (!response.ok) throw new Error(`HTTP ${response.status}`);

        const data = await response.json();
        if (!data.success) {
          setError(resolveErrorMessage(t, data.error, data.detail, t("video_optimizer.errors.save_failed", { ns: "local-network" })));
          return { ok: false, code: data.error ?? null, error: data.detail ?? null };
        }

        // Silent re-fetch to get updated status
        await fetchSettings(true);
        return SUCCEEDED;
      } catch {
        if (mountedRef.current) {
          setError(
            t("video_optimizer.errors.save_failed", { ns: "local-network" })
          );
        }
        return { ok: false, code: null, error: null };
      } finally {
        if (mountedRef.current) setIsSaving(false);
      }
    },
    [fetchSettings, t]
  );

  const [isSavingForceTcp, setIsSavingForceTcp] = useState(false);

  const setForceTcp = useCallback(
    async (enabled: boolean): Promise<MutationResult> => {
      setIsSavingForceTcp(true);
      try {
        const response = await authFetch(API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "force_tcp", enabled }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!data.success) {
          return { ok: false, code: data.error ?? null, error: data.detail ?? null };
        }
        await fetchSettings(true);
        return SUCCEEDED;
      } catch {
        return { ok: false, code: null, error: null };
      } finally {
        if (mountedRef.current) setIsSavingForceTcp(false);
      }
    },
    [fetchSettings],
  );

  const stopVerifyPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const pollVerifyStatus = useCallback(async () => {
    try {
      const response = await authFetch(
        `${API_URL}?action=verify_status`
      );
      if (!response.ok) return;

      const data: VerifyResult = await response.json();
      if (!mountedRef.current) return;

      setVerifyResult(data);

      if (data.status === "complete" || data.status === "error") {
        stopVerifyPolling();
        // Refresh settings to get updated status/stats
        await fetchSettings(true);
      }
    } catch {
      // Silently retry on next poll interval
    }
  }, [stopVerifyPolling, fetchSettings]);

  const runVerification = useCallback(async () => {
    setVerifyResult({ success: true, status: "running" });

    try {
      const response = await authFetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify" }),
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      // Start polling for results every 2 seconds
      pollTimerRef.current = setInterval(pollVerifyStatus, 2000);
    } catch {
      if (mountedRef.current) {
        setVerifyResult({
          success: false,
          status: "error",
          error:
            t("video_optimizer.errors.verify_start_failed", { ns: "local-network" }),
        });
      }
    }
  }, [pollVerifyStatus, t]);

  const stopInstallPolling = useCallback(() => {
    if (installPollRef.current) {
      clearInterval(installPollRef.current);
      installPollRef.current = null;
    }
  }, []);

  const pollInstallStatus = useCallback(async () => {
    try {
      const response = await authFetch(`${API_URL}?action=install_status`);
      if (!response.ok) return;

      const data: InstallResult = await response.json();
      if (!mountedRef.current) return;

      setInstallResult(data);

      if (data.status === "complete" || data.status === "error") {
        stopInstallPolling();
        // Refresh settings to pick up binary_installed change
        await fetchSettings(true);
      }
    } catch {
      // Silently retry on next poll interval
    }
  }, [stopInstallPolling, fetchSettings]);

  const runInstall = useCallback(async () => {
    setInstallResult({ success: true, status: "running", message: t("video_optimizer.errors.install_starting", { ns: "local-network" }) });

    try {
      const response = await authFetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "install" }),
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      // Start polling for results every 2 seconds
      installPollRef.current = setInterval(pollInstallStatus, 2000);
    } catch {
      if (mountedRef.current) {
        setInstallResult({
          success: false,
          status: "error",
          message: t("video_optimizer.errors.install_start_failed", { ns: "local-network" }),
        });
      }
    }
  }, [pollInstallStatus, t]);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  // Poll for live stats while service is running
  const statsPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (statsPollRef.current) {
      clearInterval(statsPollRef.current);
      statsPollRef.current = null;
    }

    if (settings?.status === "running") {
      statsPollRef.current = setInterval(() => fetchSettings(true), 1000);
    }

    return () => {
      if (statsPollRef.current) {
        clearInterval(statsPollRef.current);
      }
    };
  }, [settings?.status, fetchSettings]);

  const [isUninstalling, setIsUninstalling] = useState(false);

  const runUninstall = useCallback(async (): Promise<MutationResult> => {
    setIsUninstalling(true);
    try {
      const response = await authFetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "uninstall" }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data.success) {
        setError(resolveErrorMessage(t, data.error, data.detail, t("video_optimizer.errors.uninstall_failed", { ns: "local-network" })));
        return { ok: false, code: data.error ?? null, error: data.detail ?? null };
      }
      await fetchSettings(true);
      return SUCCEEDED;
    } catch {
      if (mountedRef.current) {
        setError(t("video_optimizer.errors.uninstall_failed", { ns: "local-network" }));
      }
      return { ok: false, code: null, error: null };
    } finally {
      if (mountedRef.current) setIsUninstalling(false);
    }
  }, [fetchSettings, t]);

  return {
    settings,
    isLoading,
    isSaving,
    isUninstalling,
    error,
    saveSettings,
    isSavingForceTcp,
    setForceTcp,
    verifyResult,
    runVerification,
    installResult,
    runInstall,
    runUninstall,
    refresh: fetchSettings,
  };
}
