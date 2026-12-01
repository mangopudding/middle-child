/**
 * MCP prompts: ready-made workflows that appear in the client's prompt menu (for example as
 * slash commands), so recruiters and hiring managers can run the playbook's best questions without
 * typing them.
 *
 * Prompts only produce instructions for the model. They fetch nothing themselves and cannot change
 * Lever.
 *
 * @module prompts
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** A prompt definition: name, title, description, optional arguments and the text it produces. */
interface PromptDef {
  name: string;
  title: string;
  description: string;
  args: z.ZodRawShape;
  text: (a: Record<string, string | undefined>) => string;
}

/** All prompts the server offers. Exported for tests and documentation. */
export const PROMPTS: PromptDef[] = [
  {
    name: "monday_briefing",
    title: "Monday hiring briefing",
    description: "Your jobs, pipeline changes, this week's interviews and decisions due.",
    args: {},
    text: () =>
      "Give me my Monday hiring briefing from Lever. First call lever_whoami to find out who I am. Then cover: " +
      "(1) my open postings with candidate counts per stage (use lever_pipeline_summary), " +
      "(2) candidates who advanced, were added or were archived in the last 7 days, " +
      "(3) my interviews in the next 7 days (use lever_list_interviews), and " +
      "(4) candidates waiting on a decision from me. Keep it to one screen, use tables where helpful, and finish with the three things I should do first.",
  },
  {
    name: "interview_prep",
    title: "Prepare for an interview",
    description: "Resume summary, earlier feedback and suggested questions for one candidate.",
    args: { candidate: z.string().describe("Candidate email address (most reliable) or full name") },
    text: (a) =>
      `Prepare me for my interview with ${a.candidate}. Find them in Lever, then give me: a five-line summary of their resume ` +
      "(lever_read_document), the job and stage they are at, a summary of feedback from earlier interviews, anything the notes flag, " +
      "and six questions that probe what the resume and feedback leave unclear. Don't include contact details.",
  },
  {
    name: "candidate_debrief",
    title: "Debrief a candidate",
    description: "Summarize all feedback on a candidate with evidence for and against.",
    args: { candidate: z.string().describe("Candidate email address (most reliable) or full name") },
    text: (a) =>
      `Prepare a hiring debrief for ${a.candidate} from Lever. Summarize every submitted feedback form: each interviewer's overall rating, ` +
      "strengths and concerns with short quotes, where interviewers disagree, what is still unknown, and which interviewers have not submitted feedback. " +
      "End with the case for and against hiring. Do not make the decision for me.",
  },
  {
    name: "job_health_check",
    title: "Job health check",
    description: "Is one job on track? Funnel, stage times, stalls and a red/amber/green rating.",
    args: { job: z.string().describe("Job posting title as it appears in Lever") },
    text: (a) =>
      `Check the health of the "${a.job}" job in Lever. Find the posting (lever_list_postings with text), then show: candidates per stage ` +
      "(lever_pipeline_summary), average time in each stage (lever_stage_durations), candidates stuck more than 14 days, days the job has been open, " +
      "and the last week's activity. Give a red/amber/green rating with reasons and two suggested actions.",
  },
  {
    name: "pipeline_report",
    title: "Pipeline report",
    description: "Candidates per stage for every open job, or for one job.",
    args: { job: z.string().optional().describe("Optional job posting title; leave empty for all jobs") },
    text: (a) =>
      (a.job
        ? `Show the pipeline for the "${a.job}" job in Lever: `
        : "Show the pipeline for all published jobs in Lever: ") +
      "use lever_pipeline_summary and present a table of jobs with candidate counts per stage, sorted by total, followed by three observations.",
  },
];

/** Register every prompt on the server. */
export function registerPrompts(server: McpServer): void {
  for (const p of PROMPTS) {
    server.registerPrompt(p.name, { title: p.title, description: p.description, argsSchema: p.args }, ((
      args: Record<string, string | undefined>,
    ) => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: p.text(args ?? {}) } }],
    })) as never);
  }
}
