// Original top-view vehicle silhouettes, nose up, filled with currentColor and
// a light outline. Shared by the map markers and the lists/cards.
import type { VehicleType } from "@/lib/fleet";

const outline = {
  stroke: "#fff",
  strokeOpacity: 0.85,
  strokeWidth: 1,
  strokeLinejoin: "round",
} as const;

export function VehicleGlyph({
  type,
  size = 19,
}: {
  type: VehicleType | string;
  size?: number;
}) {
  let body: React.ReactNode;
  if (type === "UGV")
    body = (
      <>
        {[
          [3, 4],
          [18, 4],
          [3, 15],
          [18, 15],
        ].map(([x, y]) => (
          <rect
            key={`${x}${y}`}
            x={x}
            y={y}
            width="3"
            height="5"
            rx="1"
            fill="#222"
            {...outline}
            strokeWidth={0.6}
          />
        ))}
        <path
          d="M8 3h8l2 4v11l-2 3H8l-2-3V7z"
          fill="currentColor"
          {...outline}
        />
        <path d="M9 7h6l1 3H8z" fill="#fff" fillOpacity="0.6" />
      </>
    );
  else if (type === "USV")
    body = (
      <path
        d="M12 1.5c3.5 3.5 5.5 8 5.5 12.5V21a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7c0-4.5 2-9 5.5-12.5z"
        fill="currentColor"
        {...outline}
      />
    );
  else if (type === "UAV")
    body = (
      <>
        <path
          d="M6 6l12 12M18 6L6 18"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        {[
          [5, 5],
          [19, 5],
          [5, 19],
          [19, 19],
        ].map(([x, y]) => (
          <circle
            key={`${x}${y}`}
            cx={x}
            cy={y}
            r="3.5"
            fill="currentColor"
            fillOpacity="0.55"
            {...outline}
          />
        ))}
        <path d="M12 7.5l3 5.5v3h-6v-3z" fill="currentColor" {...outline} />
      </>
    );
  else if (type === "QUADRUPED")
    body = (
      <>
        <path
          d="M7 7L3.5 5M17 7l3.5-2M7 17l-3.5 2M17 17l3.5 2"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
        <rect
          x="7"
          y="5"
          width="10"
          height="14"
          rx="3"
          fill="currentColor"
          {...outline}
        />
        <circle cx="12" cy="4.5" r="2" fill="currentColor" {...outline} />
      </>
    );
  else body = <path d="M12 2l7 18-7-4-7 4z" fill="currentColor" {...outline} />;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-glyph={type}
    >
      {body}
    </svg>
  );
}
