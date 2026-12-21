"use client";
// GUI review N: hand your control of a robot to a named operator. A transfer moves authority
// only (no robot moves), so the confirm is a single click, not a HoldButton.
import { useEffect, useState } from "react";
import { Code, ConnectError } from "@connectrpc/connect";
import { Modal } from "@/components/ui";
import { apiError } from "@/lib/backend/api";
import { handOverControl } from "@/lib/backend/lease-holders";
import { useBackend } from "@/lib/backend/store";
import { useI18n } from "@/lib/i18n";
import { toast } from "@/lib/toast";

type Operator = { subject: string; displayName: string };

export function HandOverDialog({
  robotId,
  robotName,
  onClose,
}: {
  robotId: string;
  robotName: string;
  onClose: () => void;
}) {
  const tr = useI18n();
  const api = useBackend((s) => s.api);
  const [operators, setOperators] = useState<Operator[] | null>(null);
  const [none, setNone] = useState(false);
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!api) return;
    let live = true;
    api.control.listEligibleOperators({ robotId }).then(
      (r) => {
        if (!live) return;
        setOperators(r.operators);
        setNone(r.operators.length === 0);
      },
      (e) => {
        if (!live) return;
        setOperators([]);
        if (ConnectError.from(e).code === Code.Unavailable) setNone(true);
        else setError(apiError(e));
      },
    );
    return () => {
      live = false;
    };
  }, [api, robotId]);
  const confirm = async () => {
    const to = operators?.find((o) => o.subject === pick);
    if (!to) return;
    setBusy(true);
    setError("");
    try {
      await handOverControl(robotId, to.subject, reason.trim());
      toast.success(
        `${robotName} · ${tr("Control handed to")} ${to.displayName || to.subject}`,
      );
      onClose();
    } catch (e) {
      setError(
        ConnectError.from(e).code === Code.Unavailable
          ? tr("No other operator can take this robot")
          : apiError(e),
      );
      setBusy(false);
    }
  };
  return (
    <Modal title={`${tr("Hand over")} · ${robotName}`} onClose={onClose}>
      {operators === null ? (
        <p className="muted">{tr("Loading…")}</p>
      ) : none ? (
        <p role="status">{tr("No other operator can take this robot")}</p>
      ) : (
        <div className="handover-list" role="radiogroup">
          {operators.map((o) => (
            <label key={o.subject} className="handover-op">
              <input
                type="radio"
                name="handover-operator"
                checked={pick === o.subject}
                onChange={() => setPick(o.subject)}
              />{" "}
              {o.displayName || o.subject}
            </label>
          ))}
          <input
            aria-label={tr("Reason (optional)")}
            placeholder={tr("Reason (optional)")}
            value={reason}
            maxLength={200}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      )}
      {error && (
        <p role="alert" className="danger">
          {error}
        </p>
      )}
      <button
        type="button"
        className="button primary"
        disabled={!pick || busy}
        onClick={() => void confirm()}
      >
        {tr("Hand over")}
      </button>
    </Modal>
  );
}
