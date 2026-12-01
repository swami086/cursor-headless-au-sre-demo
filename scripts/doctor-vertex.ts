#!/usr/bin/env node
/**
 * Preflight Vertex + Firestore readiness for the SRE demo (Wave 3).
 * Run: node --experimental-strip-types scripts/doctor-vertex.ts
 */

const PROJECT = process.env.GOOGLE_CLOUD_PROJECT
  ?? process.env.GCLOUD_PROJECT
  ?? process.env.GCP_PROJECT
  ?? 'propane-galaxy-498403-n8';

const MODEL_GARDEN_URL = `https://console.cloud.google.com/vertex-ai/publishers?project=${PROJECT}`;

function modelGardenHint(status: number): void {
  if (status === 403 || status === 404) {
    console.error(`Enable models in Model Garden: ${MODEL_GARDEN_URL}`);
  }
}

async function getAccessToken(): Promise<string | null> {
  try {
    const { GoogleAuth } = await import('google-auth-library');
    const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
    const client = await auth.getClient();
    const token = await client.getAccessToken();
    return token.token ?? null;
  } catch (error) {
    console.error('ADC check failed:', error instanceof Error ? error.message : error);
    return null;
  }
}

async function probeJson(url: string, token: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function checkFirestore(token: string): Promise<boolean> {
  const listUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases`;
  const list = await probeJson(listUrl, token);
  if (!list.ok) {
    console.error(`Firestore API unreachable: ${list.status}`);
    return false;
  }
  const payload = await list.json() as { databases?: Array<{ name?: string }> };
  const names = payload.databases?.map((db) => db.name?.split('/').pop()) ?? [];
  const hasDefault = names.includes('(default)');
  if (!hasDefault) console.error('Firestore database (default) not found — enable firestore.googleapis.com');
  return hasDefault;
}

async function checkMistral(region: string, token: string): Promise<boolean> {
  const toolCallId = 'Ab12Cd34E';
  const url = `https://${region}-aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/${region}/publishers/mistralai/models/mistral-small-2503:rawPredict`;
  const response = await probeJson(url, token, {
    model: 'mistral-small-2503',
    messages: [{ role: 'user', content: 'ping' }],
    tools: [{
      type: 'function',
      function: {
        name: 'noop',
        description: 'noop',
        parameters: { type: 'object', properties: {} },
      },
    }],
    tool_choice: 'auto',
    temperature: 0,
    // Mistral wire uses 9-char ids in the PoC normalizer; include one in a synthetic tool result path.
    // Doctor only checks endpoint reachability and body acceptance, not a full chat turn.
    max_tokens: 8,
    metadata: { doctor_tool_call_id: toolCallId },
  });
  if (!response.ok) {
    const text = await response.text();
    console.error(`mistral-small-2503 @ ${region}: HTTP ${response.status} ${text.slice(0, 240)}`);
    modelGardenHint(response.status);
    return false;
  }
  console.log(`mistral-small-2503 @ ${region}: ok (doctor tool_call_id length ${toolCallId.length})`);
  return true;
}

async function checkGeminiGlobal(token: string): Promise<boolean> {
  const url = `https://aiplatform.googleapis.com/v1/projects/${PROJECT}/locations/global/publishers/google/models/gemini-3.1-pro-preview:generateContent`;
  const response = await probeJson(url, token, {
    contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 8 },
  });
  if (!response.ok) {
    const text = await response.text();
    console.error(`gemini-3.1-pro-preview @ global: HTTP ${response.status} ${text.slice(0, 240)}`);
    modelGardenHint(response.status);
    return false;
  }
  console.log('gemini-3.1-pro-preview @ global: ok');
  return true;
}

async function main(): Promise<void> {
  console.log(`doctor:vertex project=${PROJECT}`);
  const token = await getAccessToken();
  if (!token) {
    console.error('FAIL — Application Default Credentials unavailable');
    process.exit(1);
  }
  console.log('ADC: ok');

  const checks = await Promise.all([
    checkFirestore(token),
    checkGeminiGlobal(token),
    checkMistral('us-central1', token),
    checkMistral('europe-west4', token),
  ]);

  if (checks.every(Boolean)) {
    console.log('PASS — Vertex doctor checks succeeded');
    process.exit(0);
  }
  console.error('FAIL — one or more doctor checks failed');
  process.exit(1);
}

await main();
