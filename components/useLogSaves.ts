"use client";

import { useCallback, useRef, useState } from "react";
import { DailyLogResponseSchema, type DailyLog, type DailyLogPatch, type IsoDate } from "@/lib/domain/types";
import { apiJson } from "./apiClient";
import { applyPatch, emptyLog } from "./today/logPatch";

interface PendingPatch {
  id: number;
  date: IsoDate;
  patch: DailyLogPatch;
}

export interface SaveHandlers {
  onSaved: (log: DailyLog) => void;
  onError: (err: unknown) => void;
}

/**
 * Optimistic daily-log saves shared by Today and the Timeline day drawer.
 * A save shows at once as a pending patch overlaid on the last server row
 * (`overlay`), then PUT /api/logs/:date runs in a serialized queue so writes
 * land in tap order. Success hands the server row to `onSaved`; failure drops
 * the pending patch (the control snaps back) and calls `onError`.
 */
export function useLogSaves() {
  const [pending, setPending] = useState<PendingPatch[]>([]);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const seqRef = useRef(0);

  /** Runs `task` after every earlier queued save/task. */
  const enqueue = useCallback((task: () => Promise<void>) => {
    queueRef.current = queueRef.current.then(task, task);
  }, []);

  const save = useCallback(
    (date: IsoDate, patch: DailyLogPatch, handlers: SaveHandlers) => {
      seqRef.current += 1;
      const id = seqRef.current;
      setPending((list) => [...list, { id, date, patch }]);
      enqueue(async () => {
        try {
          const { log } = await apiJson(`/api/logs/${date}`, DailyLogResponseSchema, { method: "PUT", body: patch });
          handlers.onSaved(log);
        } catch (err) {
          handlers.onError(err);
        } finally {
          setPending((list) => list.filter((item) => item.id !== id));
        }
      });
    },
    [enqueue],
  );

  /** The row to display for `date`: last server row (or an empty one) plus pending patches. */
  const overlay = useCallback(
    (date: IsoDate, base: DailyLog | null | undefined): DailyLog =>
      pending
        .filter((item) => item.date === date)
        .reduce((acc, item) => applyPatch(acc, item.patch), base ?? emptyLog(date)),
    [pending],
  );

  return { save, overlay, enqueue };
}
