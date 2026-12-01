/**
 * Server-side summaries over many Lever records.
 *
 * Questions like "how many candidates are at each stage" or "how long do people sit in phone
 * screen" need hundreds of records. Sending them all to the model is slow, uses a lot of context,
 * and leaves the counting to the model. These pure functions do the counting in code and return
 * small, exact summaries. The tools in `tools.ts` fetch the data and call them.
 *
 * @module insights
 */

/** The parts of a Lever opportunity these summaries read. */
export interface OpportunityLike {
  id: string;
  name?: string;
  stage?: string | { id: string } | null;
  archived?: unknown;
  owner?: string | null;
  createdAt?: number;
  stageChanges?: { toStageId: string; updatedAt: number }[];
  applications?: ({ posting?: string | null } | string)[];
}

/** The parts of a Lever interview these summaries read. */
export interface InterviewLike {
  id: string;
  subject?: string;
  date?: number;
  duration?: number;
  timezone?: string;
  location?: string;
  canceledAt?: number | null;
  interviewers?: { id?: string; name?: string; email?: string }[];
  postings?: string[];
  stage?: string;
}

const DAY = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Stage id of an opportunity, whether or not `stage` was expanded. */
export function stageIdOf(o: OpportunityLike): string | undefined {
  if (!o.stage) return undefined;
  return typeof o.stage === "string" ? o.stage : o.stage.id;
}

/** Posting ids an opportunity applied to (needs `expand=applications`). */
export function postingIdsOf(o: OpportunityLike): string[] {
  const ids = (o.applications ?? [])
    .map((a) => (typeof a === "object" && a ? a.posting : undefined))
    .filter((p): p is string => typeof p === "string" && p.length > 0);
  return [...new Set(ids)];
}

/** Result of {@link summarizePipeline}. */
export interface PipelineSummary {
  opportunities: number;
  byStage: { stageId: string; stage: string; count: number }[];
  byPosting: { postingId: string | null; title: string; total: number; byStage: Record<string, number> }[];
}

/**
 * Count opportunities by stage overall and per posting.
 *
 * Stages are listed in pipeline order (the order of `stageNames`), then any unknown stages.
 * An opportunity on two postings counts once overall and once under each posting.
 */
export function summarizePipeline(
  opps: OpportunityLike[],
  stageNames: Map<string, string>,
  postingTitles: Map<string, string>,
): PipelineSummary {
  const name = (id: string | undefined) => (id ? (stageNames.get(id) ?? `Unknown stage ${id}`) : "No stage");
  const order = [...stageNames.keys()];
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i === -1 ? order.length : i;
  };

  const overall = new Map<string, number>();
  const perPosting = new Map<string | null, Map<string, number>>();
  for (const o of opps) {
    const sid = stageIdOf(o) ?? "";
    overall.set(sid, (overall.get(sid) ?? 0) + 1);
    const postings = postingIdsOf(o);
    for (const p of postings.length ? postings : [null]) {
      const m = perPosting.get(p) ?? new Map<string, number>();
      m.set(sid, (m.get(sid) ?? 0) + 1);
      perPosting.set(p, m);
    }
  }

  const byStage = [...overall.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([stageId, count]) => ({ stageId, stage: name(stageId || undefined), count }));

  const byPosting = [...perPosting.entries()]
    .map(([postingId, m]) => ({
      postingId,
      title: postingId ? (postingTitles.get(postingId) ?? `Posting ${postingId}`) : "No posting",
      total: [...m.values()].reduce((a, b) => a + b, 0),
      byStage: Object.fromEntries(
        [...m.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([sid, c]) => [name(sid || undefined), c]),
      ),
    }))
    .sort((a, b) => b.total - a.total);

  return { opportunities: opps.length, byStage, byPosting };
}

/** Result row of {@link summarizeStageDurations}. */
export interface StageDuration {
  stageId: string;
  stage: string;
  /** Completed stays: the candidate moved on from this stage. */
  completed: number;
  avgDays: number | null;
  medianDays: number | null;
  maxDays: number | null;
  /** Candidates in this stage right now, and how long they have been there so far. */
  current: number;
  currentAvgDays: number | null;
  currentMaxDays: number | null;
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const maxOf = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
const days = (x: number | null) => (x === null ? null : round1(x / DAY));

/**
 * Time spent in each stage, from each opportunity's `stageChanges` history.
 *
 * A stay ends when the next stage change happens. The last stay of an active opportunity is still
 * running and is reported under `current` (time so far, measured to `now`). The last stay of an
 * archived opportunity has no end and is left out.
 */
export function summarizeStageDurations(
  opps: OpportunityLike[],
  stageNames: Map<string, string>,
  now: number,
): StageDuration[] {
  const done = new Map<string, number[]>();
  const open = new Map<string, number[]>();
  for (const o of opps) {
    const changes = [...(o.stageChanges ?? [])].sort((a, b) => a.updatedAt - b.updatedAt);
    changes.forEach((c, i) => {
      const next = changes[i + 1];
      if (next) {
        const list = done.get(c.toStageId) ?? [];
        list.push(Math.max(0, next.updatedAt - c.updatedAt));
        done.set(c.toStageId, list);
      } else if (!o.archived) {
        const list = open.get(c.toStageId) ?? [];
        list.push(Math.max(0, now - c.updatedAt));
        open.set(c.toStageId, list);
      }
    });
  }
  const order = [...stageNames.keys()];
  const ids = [...new Set([...order.filter((id) => done.has(id) || open.has(id)), ...done.keys(), ...open.keys()])];
  return ids.map((stageId) => {
    const d = done.get(stageId) ?? [];
    const c = open.get(stageId) ?? [];
    return {
      stageId,
      stage: stageNames.get(stageId) ?? `Unknown stage ${stageId}`,
      completed: d.length,
      avgDays: days(avg(d)),
      medianDays: days(median(d)),
      maxDays: days(maxOf(d)),
      current: c.length,
      currentAvgDays: days(avg(c)),
      currentMaxDays: days(maxOf(c)),
    };
  });
}

/** Options for {@link filterInterviews}. */
export interface InterviewFilter {
  start: number;
  end: number;
  interviewerEmail?: string;
  includeCanceled?: boolean;
}

/** Keep interviews in `[start, end]` (by start time), optionally for one interviewer, sorted by date. */
export function filterInterviews<T extends InterviewLike>(interviews: T[], f: InterviewFilter): T[] {
  const email = f.interviewerEmail?.toLowerCase();
  return interviews
    .filter((iv) => typeof iv.date === "number" && iv.date >= f.start && iv.date <= f.end)
    .filter((iv) => f.includeCanceled || !iv.canceledAt)
    .filter((iv) => !email || (iv.interviewers ?? []).some((p) => p.email?.toLowerCase() === email))
    .sort((a, b) => (a.date ?? 0) - (b.date ?? 0));
}
