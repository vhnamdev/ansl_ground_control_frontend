// Home: the default section lives at /single-robot.
import { redirect } from "next/navigation";
export default function Page() {
  redirect("/single-robot");
}
