"use client";
// Team chat: every command, what the AI understood (NLU acts/slots), what it did, and robot asks.
import { useEffect, useRef } from "react";
import { useTeam, type ChatMsg } from "@/lib/team-store";
import { useI18n } from "@/lib/i18n";

const OUTCOME: Record<string, string> = {
  call: "Tasks assigned",
  clarify: "Asks back",
  refuse: "Refused",
  answer: "Answer",
  info: "Noted",
  stop: "Stopped",
  error: "Error",
};

// Which engine answered: the owner wants to see NLU vs Qwen at a glance.
const ENGINE: Record<string, string> = {
  llm: "Qwen",
  nlu: "NLU",
  parser: "Parser",
  stop_rule: "Stop rule",
};

function Line({ m }: { m: ChatMsg }) {
  const tr = useI18n();
  const time = new Date(m.at).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  return (
    <li className={`chat-line chat-${m.role}`} data-outcome={m.outcome}>
      <div className="chat-head small muted">
        {m.role === "user"
          ? tr("You")
          : m.role === "robot"
            ? tr("Robot")
            : "AI"}
        {m.outcome && (
          <span className={`chat-badge chat-${m.outcome}`}>
            {tr(OUTCOME[m.outcome] ?? m.outcome)}
          </span>
        )}
        {m.role !== "user" && m.source && ENGINE[m.source] && (
          <span
            className={`chat-engine chat-engine-${m.source}`}
            title={tr("Answered by")}
          >
            {ENGINE[m.source]}
          </span>
        )}
        <span>{time}</span>
      </div>
      {m.text && <p>{m.text}</p>}
      {(m.source || m.understood) && (
        <p className="small muted">
          {tr("Understood by")} {ENGINE[m.source ?? ""] ?? m.source ?? "?"}
          {m.understood ? `: ${m.understood}` : ""}
        </p>
      )}
      {m.tasks && m.tasks.length > 0 && (
        <ul className="small chat-tasks">
          {m.tasks.map((t, i) => (
            <li key={i}>→ {t}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function TeamChat() {
  const tr = useI18n();
  const chat = useTeam((s) => s.chat);
  const end = useRef<HTMLLIElement>(null);
  // Block body: an effect must return nothing or a cleanup function, never a value.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [chat.length]);
  return (
    <section className="team-chat" aria-label={tr("Team chat")}>
      {chat.length === 0 ? (
        <p className="small muted">
          {tr(
            "Type a command below. The AI's understanding and answer appear here.",
          )}
        </p>
      ) : (
        <ol>
          {chat.map((m) => (
            <Line key={m.id} m={m} />
          ))}
          <li ref={end} aria-hidden />
        </ol>
      )}
      {chat.length > 0 && (
        <button
          type="button"
          className="button small"
          onClick={() => useTeam.getState().patch({ chat: [] })}
        >
          {tr("Clear chat")}
        </button>
      )}
    </section>
  );
}
