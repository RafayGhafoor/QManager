"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  pointFromSnapshot,
  pushPoint,
  type RfPoint,
} from "@/components/cellular/live-metrics/buffer";
import { authFetch } from "@/lib/auth-fetch";
import type {
  RfLiveEnvelope,
  RfLiveSnapshot,
  RfLiveStatus,
} from "@/types/rf-live";

// =============================================================================
// useRfLive: 1 Hz RF readings while the page is open
// =============================================================================
// Renews a 10 s lease every 4 s, polls the snapshot every second and keeps a
// ten-minute ring in memory. Everything is silent: no toasts, a failure is a
// status. A hidden tab stops both loops (the sampler then expires by itself
// 10 s later), Pause stops them on purpose, and unmount drops the lease so the
// sampler stops within a second instead of waiting out the expiry.
//
// Backend endpoint: GET|POST /cgi-bin/quecmanager/cellular/rf_live.sh
// =============================================================================

const ENDPOINT = "/cgi-bin/quecmanager/cellular/rf_live.sh";
const POLL_MS = 1000;
const RENEW_MS = 4000;
/** No new second for this long means the sampler is not producing one. */
const STALE_AFTER_MS = 5000;
/** The first snapshot normally lands within a second; this long means never. */
const UNAVAILABLE_AFTER_MS = 15000;
/**
 * A live session pauses itself after this long. Recurring L1 reads are the
 * pattern docs/features/adaptive-polling.md (Invariant 6) ties to baseband
 * restarts, so continuous reading needs a person to ask for more.
 */
export const RF_LIVE_SESSION_MS = 10 * 60 * 1000;

export interface UseRfLiveReturn {
  status: RfLiveStatus;
  /** The newest snapshot that carried readings (kept while the modem is busy). */
  latest: RfLiveSnapshot | null;
  points: RfPoint[];
  paused: boolean;
  /** True when the session cap (not the user) paused the readings. */
  autoPaused: boolean;
  pause: () => void;
  resume: () => void;
  clear: () => void;
}

export function useRfLive(): UseRfLiveReturn {
  const [status, setStatusState] = useState<RfLiveStatus>("connecting");
  const [latest, setLatest] = useState<RfLiveSnapshot | null>(null);
  const [points, setPoints] = useState<RfPoint[]>([]);
  const [paused, setPaused] = useState(false);
  const [autoPaused, setAutoPaused] = useState(false);
  const statusRef = useRef<RfLiveStatus>("connecting");

  const setStatus = useCallback((next: RfLiveStatus) => {
    if (statusRef.current === next) return;
    statusRef.current = next;
    setStatusState(next);
  }, []);

  useEffect(() => {
    if (paused) return;
    const cap = setTimeout(() => {
      setAutoPaused(true);
      setPaused(true);
    }, RF_LIVE_SESSION_MS);
    return () => clearTimeout(cap);
  }, [paused]);

  useEffect(() => {
    if (paused) return;

    let disposed = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | null = null;
    let startedAt = 0;
    let lastSeq = -1;
    let lastMono = -1;
    let lastNewAt = 0;
    let failures = 0;

    const stopTimers = () => {
      clearTimeout(pollTimer);
      clearTimeout(renewTimer);
      controller?.abort();
      controller = null;
    };

    const renew = async () => {
      try {
        const response = await authFetch(ENDPOINT, { method: "POST" });
        const body = (await response.json()) as { available?: boolean; success?: boolean };
        if (!disposed && body.success === true && body.available === false) {
          setStatus("unavailable");
          return;
        }
      } catch {
        // the poll below reports a dead link; a missed renewal costs nothing
      }
      if (!disposed) renewTimer = setTimeout(renew, RENEW_MS);
    };

    const poll = async () => {
      const began = Date.now();
      controller = new AbortController();
      try {
        const response = await authFetch(ENDPOINT, {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = (await response.json()) as RfLiveEnvelope;
        failures = 0;
        if (disposed) return;
        const now = Date.now();
        if (body.success && body.available) {
          const isNew = body.seq !== lastSeq || body.mono !== lastMono;
          if (isNew) {
            lastSeq = body.seq;
            lastMono = body.mono;
            lastNewAt = now;
          }
          if (body.error) {
            setStatus(body.error === "busy" || body.error === "scan" ? "modem_busy" : "stale");
          } else if (now - lastNewAt > STALE_AFTER_MS) {
            setStatus("stale");
          } else {
            setStatus("live");
            if (isNew) {
              const point = pointFromSnapshot(body, now / 1000);
              setLatest(body);
              if (point) setPoints((previous) => pushPoint(previous, point));
            }
          }
        } else if (body.success && !body.available) {
          // Before the first sample; a sampler that never starts reads as unavailable.
          setStatus(now - startedAt > UNAVAILABLE_AFTER_MS ? "unavailable" : "connecting");
        }
      } catch {
        if (disposed) return;
        failures += 1;
        if (failures >= 3) setStatus("stale");
      }
      if (!disposed) {
        pollTimer = setTimeout(poll, Math.max(100, POLL_MS - (Date.now() - began)));
      }
    };

    const start = () => {
      startedAt = Date.now();
      lastNewAt = startedAt;
      if (statusRef.current === "hidden" || statusRef.current === "paused") {
        setStatus("connecting");
      }
      void renew();
      void poll();
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (!disposed) start();
      } else {
        stopTimers();
        setStatus("hidden");
      }
    };

    // Opened in a background tab: nothing to read until it is shown.
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      disposed = true;
      stopTimers();
      document.removeEventListener("visibilitychange", onVisibility);
      // Drop the lease so the sampler stops now. keepalive lets it survive the
      // page being torn down; the 10 s expiry stays as the backstop.
      void authFetch(`${ENDPOINT}?stop=1`, { method: "POST", keepalive: true }).catch(() => {});
    };
  }, [paused, setStatus]);

  const pause = useCallback(() => {
    setAutoPaused(false);
    setPaused(true);
  }, []);
  const resume = useCallback(() => {
    setAutoPaused(false);
    setPaused(false);
  }, []);
  const clear = useCallback(() => {
    setPoints([]);
  }, []);

  // Paused is the viewer's own state, not something the loops report.
  return {
    status: paused ? "paused" : status,
    latest,
    points,
    paused,
    autoPaused,
    pause,
    resume,
    clear,
  };
}
