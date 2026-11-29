import type { EnvRecord } from "../config/env";

export type LLMConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
};

const DEFAULT_LLM_MODEL = "gpt-5.4";

export function getLLMConfig(env: EnvRecord = process.env): LLMConfig | null {
  const baseUrl = env.LLM_BASE_URL?.trim();
  const apiKey = env.LLM_API_KEY?.trim();
  const model = env.LLM_MODEL?.trim() || DEFAULT_LLM_MODEL;
  if (!baseUrl || !apiKey) return null;
  return { baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model };
}

/**
 * Config for the structural-consistency judge. Lets the judge use a stronger
 * vision model than the prompt-gen LLM: set JUDGE_MODEL (and optionally
 * JUDGE_LLM_BASE_URL / JUDGE_LLM_API_KEY if it lives at a different endpoint).
 * Anything unset falls back to the corresponding LLM_* value.
 */
export function getJudgeLLMConfig(env: EnvRecord = process.env): LLMConfig | null {
  const baseUrl = (env.JUDGE_LLM_BASE_URL ?? env.LLM_BASE_URL)?.trim();
  const apiKey = (env.JUDGE_LLM_API_KEY ?? env.LLM_API_KEY)?.trim();
  const model = (env.JUDGE_MODEL ?? env.LLM_MODEL)?.trim() || DEFAULT_LLM_MODEL;
  if (!baseUrl || !apiKey) return null;
  return { baseUrl: baseUrl.replace(/\/$/, ""), apiKey, model };
}
