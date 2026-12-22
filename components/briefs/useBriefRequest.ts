"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BriefResponseSchema, type BriefResponse } from "@/lib/domain/types";
import { apiJson, isUnauthorized, useLoginRedirect } from "../apiClient";

export type BriefRequestStatus = "idle" | "loading" | "error";

/** SPEC §5.2: briefs built from the deterministic template are stored with this model_used. */
export const FALLBACK_MODEL_USED = "fallback-template";

export interface BriefResult<B> {
  response: BriefResponse;
  /** The request that produced this brief (Regenerate repeats it with forceRegenerate). */
  body: B;
}

/**
 * One brief card's POST flow. Nothing runs until `request` is called from a
 * button press. The last good result stays on screen while a new one loads.
 * An unmount aborts the in-flight request; a 401 goes to /login.
 */
export function useBriefRequest<B extends object>(url: "/api/briefs/weekly" | "/api/briefs/clinic") {
  const redirectToLogin = useLoginRedirect();
  const [status, setStatus] = useState<BriefRequestStatus>("idle");
  const [result, setResult] = useState<BriefResult<B> | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const request = useCallback(
    async (body: B): Promise<boolean> => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setStatus("loading");
      try {
        const response = await apiJson(url, BriefResponseSchema, { method: "POST", body, signal: controller.signal });
        setResult({ response, body });
        setStatus("idle");
        return true;
      } catch (err) {
        if (controller.signal.aborted) return false;
        if (isUnauthorized(err)) {
          redirectToLogin();
          return false;
        }
        setStatus("error");
        return false;
      }
    },
    [url, redirectToLogin],
  );

  return { status, result, request };
}
