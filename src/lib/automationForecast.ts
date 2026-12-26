import { automationDue, type Automation } from "./automations";

/** Display eligibility only; AutomationRunner and Windows own dispatch. */
export function nextAutomationRun(automation: Automation, now = new Date()): Date | null {
  if (!automation.enabled || !Number.isFinite(now.getTime()) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(automation.time)) return null;
  if (automation.days && (!automation.days.length || automation.days.some((day) => !Number.isInteger(day) || day < 0 || day > 6))) return null;
  if (!automation.system && automationDue(automation, now)) return new Date(now);

  const [hour, minute] = automation.time.split(":").map(Number);
  const today = now.toDateString();
  const failure = automation.fail?.day === today ? automation.fail : undefined;
  for (let offset = 0; offset <= 7; offset++) {
    const candidate = new Date(now);
    candidate.setDate(now.getDate() + offset);
    candidate.setHours(hour, minute, 0, 0);
    if (automation.days && !automation.days.includes(candidate.getDay())) continue;
    if (!offset) {
      if (automation.system) {
        // The local app cannot catch up a Windows task or verify its live state.
        if (candidate < now) continue;
      } else {
        if (automation.lastRun === today || (failure && failure.count >= 3)) continue;
        candidate.setTime(Math.max(candidate.getTime(), now.getTime(), failure?.next ?? 0));
        if (!Number.isFinite(candidate.getTime()) || candidate.toDateString() !== today) continue;
      }
    }
    return candidate;
  }
  return null;
}
