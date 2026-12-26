import { MISSION_STATE, type Mission } from "../lib/missions";
import { Status } from "./ui";

/** A mission's state as a word, with a mark when it wants you. */
export function MissionState({ status }: { status: Mission["status"] }) {
  const s = MISSION_STATE[status];
  return s.tone ? <Status tone={s.tone}>{s.text}</Status> : <span className="text-muted">{s.text}</span>;
}
