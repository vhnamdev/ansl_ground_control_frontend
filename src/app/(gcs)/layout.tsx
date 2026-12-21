// Shared shell: stays mounted across section routes (map, streams, stores).
import { GroundControl } from "@/components/ground-control";
export default function GcsLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <GroundControl />
      {children}
    </>
  );
}
