// GUI review U: where a team mission stands, derived only from what the team store and the
// robots' own mission state say. No stage is kept separately, so it cannot drift.
import { MissionRunState } from "@/gen/orgcs/urp/v1/mission_pb";
import type { ChatMsg, Feedback, Proposal } from "./team-store";

export const STAGES = [
  "Understand",
  "Decide",
  "Command",
  "Execute",
  "Feedback",
] as const;
export type Stage = (typeof STAGES)[number];

export type StageInput = {
  interpreting: boolean;
  chat: ChatMsg[];
  proposals: Proposal[];
  planAt: number;
  feedback: Feedback[];
  /** A team robot reports an ACTIVE mission. */
  executing: boolean;
};

export const isExecuting = (states: (MissionRunState | undefined)[]) =>
  states.some((s) => s === MissionRunState.ACTIVE);

export function deriveStage(i: StageInput) {
  const last = i.chat.at(-1);
  const clarify = last?.role === "ai" && last.outcome === "clarify";
  const sendable = i.proposals.filter((p) => p.sendable);
  const sending = sendable.some((p) => p.state === "sending");
  const pending = sendable.some((p) => p.state === "pending");
  const sent = sendable.some((p) => p.state === "done");
  const since = i.feedback.filter((f) => f.at >= i.planAt);
  // The step the mission is in now; null while nothing is going on.
  const current: number | null =
    i.interpreting || clarify
      ? 0
      : sending
        ? 2
        : pending
          ? 1
          : i.executing
            ? 3
            : since.length
              ? 4
              : null;
  // Steps already passed stay lit.
  const lit = [
    i.chat.some((m) => m.role === "user"),
    sendable.length > 0,
    sending || sent,
    i.executing || (sent && since.length > 0),
    since.length > 0,
  ];
  return { current, lit, feedback: since };
}
