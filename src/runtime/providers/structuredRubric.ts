import type {
  DecisionAnswers,
  DecisionQuestions,
  DecisionRequest,
  DecisionResult,
  ProviderUsage,
} from '@standardagents/spec';

export const PROBABILITY_SOURCE = 'structured_rubric' as const;
export const LOGPROBS_AVAILABLE = false as const;

export function rubricMetadata(): {
  probability_source: typeof PROBABILITY_SOURCE;
  logprobs_available: typeof LOGPROBS_AVAILABLE;
} {
  return {
    probability_source: PROBABILITY_SOURCE,
    logprobs_available: LOGPROBS_AVAILABLE,
  };
}

export function buildDecisionRubricPrompt(request: DecisionRequest): string {
  return JSON.stringify({
    temperature: 0,
    instructions: 'Return JSON only. Probabilities are numbers in [0, 1]. Do not use logprobs.',
    context: request.context,
    questions: request.questions,
    shape: {
      answers: {
        '<question>': {
          probabilities: { '<option-or-level-index>': 0 },
          probability: 0,
        },
      },
    },
  });
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced?.[1] ?? trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return asRecord(JSON.parse(candidate.slice(start, end + 1)) as unknown);
  } catch {
    return null;
  }
}

function numberMap(value: unknown): Record<string, number> {
  const record = asRecord(value);
  if (!record) return {};
  const out: Record<string, number> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === 'number') out[key] = entry;
  }
  return out;
}

function normalizeProbabilities(keys: readonly string[], raw: Record<string, number>): Record<string, number> {
  const clamped: Record<string, number> = {};
  let sum = 0;
  for (const key of keys) {
    const value = clamp01(raw[key] ?? 0);
    clamped[key] = value;
    sum += value;
  }
  if (sum <= 0) {
    const share = keys.length === 0 ? 0 : 1 / keys.length;
    for (const key of keys) clamped[key] = share;
    return clamped;
  }
  for (const key of keys) clamped[key] = (clamped[key] ?? 0) / sum;
  return clamped;
}

function argmax(probabilities: Record<string, number>, fallback: string): string {
  let best = fallback;
  let bestValue = -1;
  for (const [key, value] of Object.entries(probabilities)) {
    if (value > bestValue) {
      best = key;
      bestValue = value;
    }
  }
  return best;
}

export function parseDecisionRubric<const Q extends DecisionQuestions>(
  raw: string,
  request: DecisionRequest<Q>,
  model: string,
  usage: ProviderUsage,
): DecisionResult<Q> {
  const parsed = extractJsonObject(raw);
  const answerRoot = asRecord(parsed?.['answers']) ?? parsed ?? {};
  const answers: Record<string, unknown> = {};

  for (const [name, question] of Object.entries(request.questions)) {
    const given = asRecord(answerRoot[name]);
    if (question.type === 'choice') {
      const keys = Object.keys(question.options);
      const probabilities = normalizeProbabilities(keys, numberMap(given?.['probabilities']));
      const fallback = keys[0] ?? '';
      const choice = typeof given?.['choice'] === 'string' && keys.includes(given['choice'])
        ? given['choice']
        : argmax(probabilities, fallback);
      answers[name] = {
        type: 'choice',
        choice,
        probabilities,
        confidence: clamp01(probabilities[choice] ?? 0),
      };
      continue;
    }
    if (question.type === 'score') {
      const keys = question.levels.map((_, index) => String(index));
      const probabilities = normalizeProbabilities(keys, numberMap(given?.['probabilities']));
      const span = Math.max(question.levels.length - 1, 1);
      let weighted = 0;
      for (const [key, probability] of Object.entries(probabilities)) {
        weighted += Number(key) * probability;
      }
      const legend: Record<string, (typeof question.levels)[number]> = {};
      question.levels.forEach((level, index) => {
        legend[String(index)] = level;
      });
      answers[name] = {
        type: 'score',
        score: clamp01(weighted / span),
        probabilities,
        legend,
        confidence: clamp01(Math.max(...Object.values(probabilities), 0)),
      };
      continue;
    }
    const fromTrue = numberMap(given?.['probabilities'])['true'];
    const direct = typeof given?.['probability'] === 'number' ? given['probability'] : fromTrue;
    answers[name] = {
      type: 'boolean',
      probability: clamp01(direct ?? 0.5),
    };
  }

  return {
    model,
    answers: answers as DecisionAnswers<Q>,
    usage,
    metadata: rubricMetadata(),
  };
}
