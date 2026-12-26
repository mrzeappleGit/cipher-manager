import { format, startOfMonth, subDays } from "date-fns";

export type MonitorPeriod = "today" | "week" | "month" | "90days";
export interface MonitorModel { model: string; total: number; cost: number | null }
export interface MonitorWindow { label: string; percent: number; resets_at: string | null }
export interface MonitorProvider {
  id: string;
  name: string;
  subtitle: string;
  installed: boolean;
  total: number;
  cost: number | null;
  tokens_complete: boolean;
  models: MonitorModel[];
  history: { day: string; total: number; cost: number | null; tokens_complete: boolean; models: MonitorModel[] }[];
  source: string;
  source_updated_at: string | null;
  limits: { session: MonitorWindow | null; weekly: MonitorWindow | null; scoped: MonitorWindow[]; fetched_at: string } | null;
  limits_message: string | null;
  messages: string[];
  updated_at: string;
}
export interface MonitorSnapshot { providers: MonitorProvider[]; updated_at: string; message: string | null }

export function currentLimits(provider: MonitorProvider, now: Date): MonitorWindow[] {
  const limits = provider.limits;
  if (!limits) return [];
  const age = now.getTime() - Date.parse(limits.fetched_at);
  if (!Number.isFinite(age) || age < 0 || age >= 15 * 60_000) return [];
  return [limits.session, limits.weekly, ...limits.scoped].filter(
    (w): w is MonitorWindow => !!w && (w.resets_at === null || Date.parse(w.resets_at) > now.getTime())
  );
}

export function monitorUsage(provider: MonitorProvider, period: MonitorPeriod, now: Date) {
  const end = format(now, "yyyy-MM-dd");
  if (period === "today" && format(new Date(provider.updated_at), "yyyy-MM-dd") === end) return provider;
  const start = period === "today" ? end : format(period === "month" ? startOfMonth(now) : subDays(now, period === "week" ? 6 : 89), "yyyy-MM-dd");
  const days = provider.history.filter((d) => d.day >= start && d.day <= end);
  const models = new Map<string, MonitorModel>();
  for (const day of days) for (const model of day.models) {
    const previous = models.get(model.model);
    models.set(model.model, {
      model: model.model,
      total: (previous?.total ?? 0) + model.total,
      cost: previous?.cost === null || model.cost === null ? null : (previous?.cost ?? 0) + model.cost,
    });
  }
  return {
    total: days.reduce((n, d) => n + d.total, 0),
    cost: !days.length || days.some((d) => d.cost === null) ? null : days.reduce((n, d) => n + (d.cost ?? 0), 0),
    tokens_complete: days.length > 0 && days.every((d) => d.tokens_complete),
    models: [...models.values()].sort((a, b) => b.total - a.total),
  };
}
