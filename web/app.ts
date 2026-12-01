import cytoscape from 'cytoscape';
import dagre from 'cytoscape-dagre';

cytoscape.use(dagre);

type ExecutionMode = 'small' | 'hybrid' | 'frontier';
type PolicyPackId = 'v1-level2-default' | 'v2-level3-reversible';
type PresetId = string;

interface DemoPreset {
  id: PresetId;
  label: string;
  serviceNodeId: string;
  killSwitchAfterMs?: number | null;
}

interface DemoConfig {
  token: string;
  modes: ExecutionMode[];
  policy_packs: PolicyPackId[];
  cluster_mutations: number;
  presets?: DemoPreset[];
  context_generation_id?: string | null;
}

interface IncidentRun {
  run_id: string;
  mode: ExecutionMode;
  phase: string;
}

interface RedButtonState {
  status: 'ARMED' | 'TRIPPED';
  red_button_generation: number;
}

interface TelemetryTick {
  uncached_input_tokens: number;
  cached_input_tokens: number;
  visible_output_tokens: number;
  reasoning_tokens: number;
  cost_usd: number;
  total_llm_ms: number;
  malformed_tool_calls: number;
}

interface StreamEvent {
  event: string;
  run_id?: string;
  seq?: number;
  to_phase?: string;
  specialist_id?: string;
  tick?: TelemetryTick;
  results?: Array<{ gate1_status: string; detail: string; candidate_id: string }>;
  decision?: { decision: string; rule_id: string };
  [key: string]: unknown;
}

const MODE_LABELS: Record<ExecutionMode, string> = {
  small: 'Full Small',
  hybrid: 'Hybrid Tiered',
  frontier: 'Full Frontier',
};

const CONTAINER_KINDS = new Set(['VPC', 'Cluster', 'Namespace', 'placeholderExternalNode']);

interface CanvasNode {
  node_id: string;
  title: string;
  node_kind: string;
}

interface CanvasEdge {
  source_node_id: string;
  target_node_id: string;
  edge_kind: string;
}

interface CanvasGraph {
  root_node_id: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
}

const state = {
  token: '',
  policyPack: 'v1-level2-default' as PolicyPackId,
  fleetPerDay: 2000,
  presets: [] as DemoPreset[],
  canvasHop: 3,
  canvasRoot: 'svc:checkout-service',
  canvasGraph: null as CanvasGraph | null,
  hiddenKinds: new Set<string>(),
  workflowId: null as string | null,
  generationId: null as string | null,
  runs: new Map<ExecutionMode, { runId: string; threadId: string | null }>(),
  telemetry: {
    small: emptyTelemetry(),
    hybrid: emptyTelemetry(),
    frontier: emptyTelemetry(),
  },
  ws: null as WebSocket | null,
  frames: [] as string[],
  proposalHash: '',
  activeThreadId: null as string | null,
  cy: null as cytoscape.Core | null,
};

function emptyTelemetry() {
  return {
    cost_usd: 0,
    total_llm_ms: 0,
    steps: 0,
    uncached: 0,
    cached: 0,
    out: 0,
    think: 0,
    malformed: 0,
  };
}

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

function clearChildren(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function authHeaders(): HeadersInit {
  return {
    Authorization: `Bearer ${state.token}`,
    'Content-Type': 'application/json',
  };
}

function logFrame(raw: string): void {
  state.frames.push(raw);
  const pre = $('ws-frames');
  pre.textContent = state.frames.slice(-80).join('\n');
  pre.scrollTop = pre.scrollHeight;
}

async function loadConfig(): Promise<void> {
  const res = await fetch('/api/demo/config');
  if (!res.ok) throw new Error('config failed');
  const cfg = (await res.json()) as DemoConfig;
  state.token = cfg.token;
  state.presets = cfg.presets ?? [];
  state.generationId = cfg.context_generation_id ?? null;
  $('cluster-mutations').textContent = String(cfg.cluster_mutations);
  renderPresetButtons();
  mountHopStepper();
  void refreshIngestHealth();
}

async function refreshKillSwitch(): Promise<void> {
  const res = await fetch('/api/control-plane/red-button');
  if (!res.ok) return;
  const rb = (await res.json()) as RedButtonState;
  const el = $('ks-state');
  el.textContent = rb.status;
  el.className = `ks-state ${rb.status === 'TRIPPED' ? 'tripped' : 'armed'}`;
  $('ks-gen').textContent = `gen ${String(rb.red_button_generation)}`;
  $('ks-reset').toggleAttribute('disabled', rb.status !== 'TRIPPED');
}

function selectedModes(): ExecutionMode[] {
  const boxes = document.querySelectorAll<HTMLInputElement>('input[name="mode"]:checked');
  return [...boxes].map((b) => b.value as ExecutionMode);
}

function buildCurl(preset: PresetId): string {
  const modes = selectedModes();
  const body = {
    idempotencyKey: `web-${preset}-${Date.now()}`,
    presetId: preset,
    policyPack: state.policyPack,
    modes,
  };
  return `curl -sS -X POST "${window.location.origin}/api/webhooks/incidents" \\
  -H "Authorization: Bearer ${state.token}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(body)}'`;
}

function updateCurlModal(): void {
  $('curl-body').value = buildCurl('preset_a');
}

async function fireWebhook(preset: PresetId): Promise<void> {
  const modes = selectedModes();
  if (modes.length === 0) {
    window.alert('Select at least one execution mode.');
    return;
  }
  const body = {
    idempotencyKey: `ui-${preset}-${Date.now()}`,
    presetId: preset,
    policyPack: state.policyPack,
    modes,
  };
  const res = await fetch('/api/webhooks/incidents', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`webhook ${String(res.status)}`);
  const payload = (await res.json()) as { runs: IncidentRun[] };
  state.runs.clear();
  for (const run of payload.runs) {
    state.runs.set(run.mode, { runId: run.run_id, threadId: null });
  }
  await Promise.all(payload.runs.map((run) => hydrateRun(run)));
  const primary = payload.runs[0];
  if (primary) await connectStream(primary.run_id, primary.mode);
  const presetMeta = state.presets.find((p) => p.id === preset);
  const tripMs = presetMeta?.killSwitchAfterMs ?? (preset === 'preset_c' ? 120 : null);
  if (tripMs != null && tripMs > 0) {
    setTimeout(() => void tripKillSwitch(primary?.run_id ?? null), tripMs);
  }
}

const seenEventKeys = new Set<string>();

async function hydrateRun(run: IncidentRun): Promise<void> {
  const eventsRes = await fetch(`/api/incidents/${run.run_id}/events`, { headers: authHeaders() });
  if (!eventsRes.ok) return;
  const { events } = (await eventsRes.json()) as { events: StreamEvent[] };
  applyEvents(events, run.mode);
  const agentMap: Record<ExecutionMode, string> = {
    small: 'sre_loop_small',
    hybrid: 'sre_loop_hybrid',
    frontier: 'sre_loop_frontier',
  };
  const threadRes = await fetch('/api/runtime/threads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agent_id: agentMap[run.mode],
      run_id: run.run_id,
      execution_mode: run.mode,
      metadata: { preset_run: run.run_id },
    }),
  });
  if (!threadRes.ok) return;
  const thread = (await threadRes.json()) as { id: string };
  const entry = state.runs.get(run.mode);
  if (entry) entry.threadId = thread.id;
  if (!state.activeThreadId) state.activeThreadId = thread.id;
  // Coordinator emits after thread create; re-hydrate Map-backed events.
  const again = await fetch(`/api/incidents/${run.run_id}/events`, { headers: authHeaders() });
  if (again.ok) {
    const body = (await again.json()) as { events: StreamEvent[] };
    applyEvents(body.events, run.mode);
  }
}

function applyEvents(events: StreamEvent[], mode: ExecutionMode): void {
  for (const ev of events) ingestEvent(ev, mode);
}

function ingestEvent(ev: StreamEvent, mode: ExecutionMode): void {
  const key = `${String((ev as { run_id?: string }).run_id ?? '')}:${String((ev as { seq?: number }).seq ?? '')}:${ev.event}`;
  if (seenEventKeys.has(key)) return;
  seenEventKeys.add(key);
  if (ev.event === 'telemetry_llm_call' && ev.tick) {
    const t = state.telemetry[mode];
    const tick = ev.tick;
    t.cost_usd += tick.cost_usd;
    t.total_llm_ms = Math.max(t.total_llm_ms, tick.total_llm_ms);
    t.steps += 1;
    t.uncached += tick.uncached_input_tokens;
    t.cached += tick.cached_input_tokens;
    t.out += tick.visible_output_tokens;
    t.think += tick.reasoning_tokens;
    t.malformed += tick.malformed_tool_calls;
    renderModeCards();
  }
  if (ev.event === 'stage_changed' && ev.to_phase) {
    const stage = phaseToStage(ev.to_phase);
    if (stage) $(`stage-${String(stage)}`).textContent = ev.to_phase;
    if (stage === 1) {
      const host = $('stage-1');
      const chain = document.createElement('p');
      chain.textContent = `CAUSAL_CANDIDATE chain · hop ${String(state.canvasHop)} · ${state.canvasRoot}`;
      host.appendChild(chain);
    }
  }
  if (ev.event === 'specialist_handoff' && ev.specialist_id) {
    const host = $('stage-2');
    const card = document.createElement('div');
    card.className = 'specialist-card pulse';
    const summary = ev.finding && typeof ev.finding === 'object' && 'summary' in ev.finding
      ? String((ev.finding as { summary?: string }).summary ?? '')
      : '';
    card.textContent = summary
      ? `${ev.specialist_id}: ${String(ev.status ?? 'submitted')} — ${summary}`
      : `${ev.specialist_id}: ${String(ev.status ?? 'submitted')}`;
    host.appendChild(card);
    window.setTimeout(() => card.classList.remove('pulse'), 800);
    pulseCanvasNodes(handoffNodeIds(ev.finding));
  }
  if (ev.event === 'decision_ranked' && ev.result) {
    const host = $('stage-3');
    clearChildren(host);
    const ranked = (ev.result as { ranked_candidates?: Array<{ rank: number; candidate: { candidate_id: string; summary?: string } }> })
      .ranked_candidates ?? [];
    for (const row of ranked) {
      const line = document.createElement('p');
      line.textContent = `#${String(row.rank)} ${row.candidate.candidate_id}${row.candidate.summary ? ` — ${row.candidate.summary}` : ''}`;
      host.appendChild(line);
    }
  }
  if (ev.event === 'gate1_validated' && ev.results) {
    const host = $('stage-4');
    clearChildren(host);
    for (const r of ev.results) {
      const card = document.createElement('article');
      card.className = 'guard-card';
      const title = document.createElement('p');
      title.innerHTML = r.gate1_status === 'GATE_FAILED'
        ? `<span class="badge-failed">QUALIFICATION FAILED</span> ${r.candidate_id}`
        : `<span class="badge-qualified">QUALIFIED</span> ${r.candidate_id}`;
      const detail = document.createElement('p');
      detail.textContent = r.detail;
      const table = document.createElement('table');
      const row = document.createElement('tr');
      row.innerHTML = `<td>invariant</td><td>${r.detail}</td>`;
      table.appendChild(row);
      card.append(title, detail, table);
      host.appendChild(card);
    }
  }
  if (ev.event === 'stage_changed' && ev.to_phase) {
    $('saga-phase').textContent = String(ev.to_phase);
    $('saga-phase').className = `saga-phase phase-active`;
  }
  if (ev.event === 'policy_evaluated' && ev.decision) {
    const d = ev.decision;
    $('stage-5').textContent = `${d.decision} · ${d.rule_id}`;
    $('policy-receipt').textContent = `Policy: ${d.decision} (${d.rule_id}) · cluster_mutations: 0`;
    $('approval-bar').hidden = d.decision !== 'require_human';
  }
}

function phaseToStage(phase: string): number | null {
  if (phase.includes('STAGE_1') || phase === 'DETECTED') return 1;
  if (phase.includes('STAGE_2') || phase === 'INVESTIGATING') return 2;
  if (phase.includes('STAGE_3')) return 3;
  if (phase.includes('STAGE_4') || phase === 'VALIDATING') return 4;
  if (phase.includes('STAGE_5') || phase.includes('AWAITING') || phase.includes('POLICY')) return 5;
  return null;
}

async function connectStream(runId: string, mode: ExecutionMode): Promise<void> {
  const entry = state.runs.get(mode);
  const threadId = entry?.threadId ?? state.activeThreadId;
  if (!threadId) return;
  state.ws?.close();
  const ticketRes = await fetch('/api/runtime/auth/websocket-ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threadId }),
  });
  if (!ticketRes.ok) return;
  const { ticket } = (await ticketRes.json()) as { ticket: string };
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${window.location.host}/api/runtime/threads/${threadId}/stream?ticket=${ticket}&depth=2&includeSilent=true`;
  const ws = new WebSocket(url);
  state.ws = ws;
  ws.onmessage = (msg) => {
    logFrame(String(msg.data));
    try {
      const frame = JSON.parse(String(msg.data)) as { type: string; event?: StreamEvent };
      if (frame.type === 'event' && frame.event) ingestEvent(frame.event, mode);
    } catch {
      /* ignore */
    }
  };
}

async function tripKillSwitch(runId: string | null): Promise<void> {
  await fetch('/api/control-plane/red-button', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ action: 'trip', actor: 'cto-console', reason: 'demo trip', run_id: runId }),
  });
  await refreshKillSwitch();
}

async function resetKillSwitch(): Promise<void> {
  await fetch('/api/control-plane/red-button', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ action: 'reset', actor: 'cto-console', reason: 'demo reset', run_id: null }),
  });
  await refreshKillSwitch();
}

async function sendDecision(decision: 'approve' | 'deny'): Promise<void> {
  const threadId = state.activeThreadId;
  if (!threadId) return;
  await fetch(`/api/runtime/threads/${threadId}/messages`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      decision,
      actor: 'cto-demo',
      proposalHash: state.proposalHash || 'b'.repeat(64),
    }),
  });
}

function annualizedUsd(perIncident: number): number {
  return perIncident * state.fleetPerDay * 365;
}

function appendMetric(parent: HTMLElement, label: string, value: string): void {
  const row = document.createElement('div');
  row.className = 'metric';
  const l = document.createElement('span');
  l.textContent = label;
  const v = document.createElement('span');
  v.textContent = value;
  row.append(l, v);
  parent.appendChild(row);
}

function appendTokenBar(parent: HTMLElement, t: ReturnType<typeof emptyTelemetry>): void {
  const total = t.uncached + t.cached + t.out + t.think || 1;
  const bar = document.createElement('div');
  bar.className = 'token-bar';
  bar.setAttribute('aria-hidden', 'true');
  const parts: Array<[string, number]> = [
    ['token-uncached', t.uncached],
    ['token-cached', t.cached],
    ['token-out', t.out],
    ['token-think', t.think],
  ];
  for (const [cls, amount] of parts) {
    const span = document.createElement('span');
    span.className = cls;
    span.style.width = `${String((amount / total) * 100)}%`;
    bar.appendChild(span);
  }
  parent.appendChild(bar);
}

function renderModeCards(): void {
  const host = $('mode-cards');
  clearChildren(host);
  for (const mode of ['small', 'hybrid', 'frontier'] as ExecutionMode[]) {
    const t = state.telemetry[mode];
    const card = document.createElement('article');
    card.className = 'mode-card';
    const h3 = document.createElement('h3');
    h3.textContent = MODE_LABELS[mode];
    card.appendChild(h3);
    appendMetric(card, 'Incident USD', `$${t.cost_usd.toFixed(4)}`);
    appendMetric(
      card,
      'Annualized @ fleet',
      `$${annualizedUsd(t.cost_usd).toLocaleString(undefined, { maximumFractionDigits: 0 })}`,
    );
    appendMetric(card, 'Latency', `${String(Math.round(t.total_llm_ms))} ms`);
    appendMetric(card, 'LLM steps', String(t.steps));
    appendMetric(card, 'Malformed tools', String(t.malformed));
    appendTokenBar(card, t);
    host.appendChild(card);
  }
}

function renderPresetButtons(): void {
  const host = $('preset-row');
  clearChildren(host);
  const presets = state.presets.length > 0
    ? state.presets
    : [
        { id: 'preset_a', label: 'Preset A', serviceNodeId: 'svc:checkout-service' },
        { id: 'preset_b', label: 'Preset B', serviceNodeId: 'svc:checkout-service' },
        { id: 'preset_c', label: 'Preset C', serviceNodeId: 'svc:checkout-service' },
      ];
  for (const preset of presets) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn preset';
    btn.dataset.preset = preset.id;
    btn.textContent = preset.label;
    btn.addEventListener('click', () => {
      state.canvasRoot = preset.serviceNodeId;
      void fireWebhook(preset.id).catch((err: unknown) => {
        window.alert(err instanceof Error ? err.message : 'webhook failed');
      });
    });
    host.appendChild(btn);
  }
}

function mountHopStepper(reload = true): void {
  const host = $('hop-stepper');
  clearChildren(host);
  for (let hop = 1; hop <= 8; hop += 1) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn${hop === state.canvasHop ? ' active' : ''}`;
    btn.textContent = String(hop);
    btn.addEventListener('click', () => {
      state.canvasHop = hop;
      mountHopStepper(false);
      renderCanvas();
    });
    host.appendChild(btn);
  }
  if (reload) {
    void ensureCytoscape();
    void loadCanvasSlice();
  }
}

function ensureCytoscape(): void {
  if (state.cy) return;
  state.cy = cytoscape({
    container: $('cy-root'),
    style: [
      {
        selector: 'node',
        style: {
          label: 'data(label)',
          'font-size': 9,
          color: '#e8edf2',
          'background-color': '#2a6f8a',
          width: 28,
          height: 28,
        },
      },
      {
        selector: 'node.dim',
        style: { opacity: 0.25 },
      },
      {
        selector: 'node.highlight',
        style: { 'background-color': '#3d9ec4', width: 36, height: 36 },
      },
      {
        selector: 'node.handoff',
        style: { 'border-width': 4, 'border-color': '#e7c36a' },
      },
      {
        selector: 'node.filtered, edge.filtered, node.collapsed-child',
        style: { display: 'none' },
      },
      {
        selector: ':parent',
        style: {
          'background-opacity': 0.12,
          'text-valign': 'top',
          shape: 'round-rectangle',
          'min-width': 64,
          'min-height': 36,
        },
      },
      { selector: 'edge', style: { width: 1.5, 'line-color': '#3d4f63', 'target-arrow-shape': 'triangle' } },
    ],
    layout: { name: 'dagre', rankDir: 'LR', nodeSep: 30, edgeSep: 20 },
  });
  state.cy.on('tap', 'node', (event) => {
    const node = event.target;
    const kind = String(node.data('kind') ?? '');
    if (!CONTAINER_KINDS.has(kind)) return;
    const children = node.children();
    if (children.length === 0) return;
    const collapsed = children.every((child) => child.hasClass('collapsed-child'));
    if (collapsed) children.removeClass('collapsed-child');
    else children.addClass('collapsed-child');
    state.cy?.layout({ name: 'dagre', rankDir: 'LR' }).run();
  });
}

async function postGraph<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/api/context-graph/query/${method}`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${String(res.status)}`);
  const envelope = (await res.json()) as { data: T };
  return envelope.data;
}

function hopDistance(graph: CanvasGraph): Map<string, number> {
  const distance = new Map<string, number>([[graph.root_node_id, 0]]);
  const queue = [graph.root_node_id];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) break;
    const next = (distance.get(current) ?? 0) + 1;
    for (const edge of graph.edges) {
      const neighbor = edge.source_node_id === current
        ? edge.target_node_id
        : edge.target_node_id === current
          ? edge.source_node_id
          : null;
      if (!neighbor || distance.has(neighbor)) continue;
      distance.set(neighbor, next);
      queue.push(neighbor);
    }
  }
  return distance;
}

function containerParent(nodeId: string, graph: CanvasGraph): string | undefined {
  const kind = graph.nodes.find((node) => node.node_id === nodeId)?.node_kind;
  if (kind && CONTAINER_KINDS.has(kind)) return undefined;
  for (const edge of graph.edges) {
    const other = edge.source_node_id === nodeId
      ? edge.target_node_id
      : edge.target_node_id === nodeId
        ? edge.source_node_id
        : null;
    if (!other) continue;
    const otherKind = graph.nodes.find((node) => node.node_id === other)?.node_kind;
    if (otherKind && CONTAINER_KINDS.has(otherKind)) return other;
  }
  return undefined;
}

function renderCanvas(): void {
  ensureCytoscape();
  const graph = state.canvasGraph;
  if (!state.cy || !graph) return;
  const distance = hopDistance(graph);
  const elements: cytoscape.ElementDefinition[] = [];
  for (const node of graph.nodes) {
    const hops = distance.get(node.node_id);
    const dim = hops == null || hops > state.canvasHop;
    const parent = containerParent(node.node_id, graph);
    elements.push({
      data: {
        id: node.node_id,
        label: node.title || node.node_id,
        kind: node.node_kind,
        ...(parent ? { parent } : {}),
      },
      classes: [
        dim ? 'dim' : '',
        state.hiddenKinds.has(node.node_kind) ? 'filtered' : '',
        parent ? 'collapsed-child' : '',
      ].filter((name) => name.length > 0).join(' '),
    });
  }
  for (const edge of graph.edges) {
    elements.push({
      data: {
        id: `${edge.source_node_id}->${edge.target_node_id}:${edge.edge_kind}`,
        source: edge.source_node_id,
        target: edge.target_node_id,
        label: edge.edge_kind,
        kind: edge.edge_kind,
      },
      classes: state.hiddenKinds.has(edge.edge_kind) ? 'filtered' : '',
    });
  }
  elements.sort((left, right) => {
    const rank = (item: cytoscape.ElementDefinition): number => {
      if (item.data.source) return 2;
      if (item.data.parent) return 1;
      return 0;
    };
    return rank(left) - rank(right);
  });
  state.cy.elements().remove();
  state.cy.add(elements);
  state.cy.layout({ name: 'dagre', rankDir: 'LR' }).run();
  renderHopList(graph, distance);
  renderFilters(graph);
}

function renderHopList(graph: CanvasGraph, distance: Map<string, number>): void {
  const list = $('hop-list');
  clearChildren(list);
  const ordered = graph.nodes
    .map((node) => ({ node, hops: distance.get(node.node_id) ?? Number.POSITIVE_INFINITY }))
    .filter((item) => item.hops <= state.canvasHop)
    .sort((left, right) => left.hops - right.hops || left.node.node_id.localeCompare(right.node.node_id));
  for (const item of ordered) {
    const row = document.createElement('li');
    row.textContent = `${String(item.hops)} · ${item.node.title || item.node.node_id}`;
    list.appendChild(row);
  }
}

function renderFilters(graph: CanvasGraph): void {
  const host = $('canvas-filters');
  clearChildren(host);
  const kinds = [
    ...new Set([
      ...graph.nodes.map((node) => node.node_kind),
      ...graph.edges.map((edge) => edge.edge_kind),
    ]),
  ].sort();
  for (const kind of kinds) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn${state.hiddenKinds.has(kind) ? '' : ' active'}`;
    btn.textContent = kind;
    btn.addEventListener('click', () => {
      if (state.hiddenKinds.has(kind)) state.hiddenKinds.delete(kind);
      else state.hiddenKinds.add(kind);
      renderCanvas();
    });
    host.appendChild(btn);
  }
}

async function loadCanvasSlice(): Promise<void> {
  ensureCytoscape();
  if (!state.cy) return;
  try {
    const topology = await postGraph<CanvasGraph>('expand_node_neighborhood', {
      intent: 'canvas-hop-slice',
      root_node_id: state.canvasRoot,
      hop: 8,
    });
    state.canvasGraph = {
      root_node_id: state.canvasRoot,
      nodes: topology.nodes ?? [],
      edges: topology.edges ?? [],
    };
    renderCanvas();
  } catch {
    state.canvasGraph = null;
    state.cy.elements().remove();
    clearChildren($('hop-list'));
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function handoffNodeIds(finding: unknown): string[] {
  if (!finding || typeof finding !== 'object') return [];
  const record = finding as { cited_node_ids?: unknown; proposed_candidates?: unknown };
  const ids = stringList(record.cited_node_ids);
  if (!Array.isArray(record.proposed_candidates)) return ids;
  for (const candidate of record.proposed_candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const target = (candidate as { target_node_id?: unknown }).target_node_id;
    if (typeof target === 'string') ids.push(target);
  }
  return ids;
}

function pulseCanvasNodes(nodeIds: readonly string[]): void {
  if (!state.cy || nodeIds.length === 0) return;
  state.cy.nodes().removeClass('handoff');
  const match = state.cy.nodes().filter((node) => nodeIds.includes(node.id()));
  if (match.length === 0) return;
  match.addClass('handoff');
  window.setTimeout(() => match.removeClass('handoff'), 800);
}

async function refreshIngestHealth(): Promise<void> {
  try {
    const res = await fetch('/api/ingest/health');
    if (!res.ok) return;
    const body = (await res.json()) as {
      quarantine: Array<{ source: string; reason_code: string; detail: string }>;
      context_generation_id?: string | null;
    };
    $('ingest-generation').textContent = `generation: ${body.context_generation_id ?? state.generationId ?? '—'}`;
    const list = $('quarantine-list');
    clearChildren(list);
    for (const row of body.quarantine ?? []) {
      const li = document.createElement('li');
      li.textContent = `${row.source} · ${row.reason_code}: ${row.detail}`;
      list.appendChild(li);
    }
  } catch {
    /* offline demo */
  }
}

async function previewTerraformPatch(pre: number, post: number, file = 'infra/checkout.tf', address = 'maxmemory_mb'): Promise<void> {
  const res = await fetch('/api/context-graph/terraform/preview-patch', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      file_path: file,
      address,
      pre_image_scalar: pre,
      post_image_scalar: post,
      expected_snapshot_hash: 'a'.repeat(64),
    }),
  });
  const banner = $('change-set-banner');
  if (!res.ok) {
    banner.innerHTML = '<span class="badge-failed">QUALIFICATION FAILED</span> preview error';
    return;
  }
  const body = (await res.json()) as { gate1_status: string; detail: string; unified_diff: string };
  banner.innerHTML = body.gate1_status === 'GATE_PASSED'
    ? `<span class="badge-qualified">QUALIFIED</span> ${body.detail}`
  : `<span class="badge-failed">QUALIFICATION FAILED</span> ${body.detail}`;
}

async function signalSaga(signal: 'approve' | 'reject'): Promise<void> {
  const run = state.runs.get('small');
  if (!run?.runId) return;
  const workflow_id = state.workflowId ?? `remediation-${run.runId}`;
  const payload = signal === 'approve'
    ? { signal: 'approve' as const, actor: 'cto-console', approved_at: new Date().toISOString() }
    : { signal: 'reject' as const, actor: 'cto-console', reason: 'operator rejected' };
  await fetch('/api/control-plane/remediation-saga/signal', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ workflow_id, signal: payload }),
  });
}

function seedPlaceholderPipeline(): void {
  clearChildren($('stage-1'));
  clearChildren($('stage-2'));
  clearChildren($('stage-3'));
  clearChildren($('stage-4'));
}

function bindUi(): void {
  document.querySelectorAll<HTMLButtonElement>('.pack').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pack').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.policyPack = btn.dataset.pack as PolicyPackId;
      updateCurlModal();
    });
  });
  $('fleet-volume').addEventListener('input', (ev) => {
    const val = Number((ev.target as HTMLInputElement).value);
    state.fleetPerDay = val;
    $('fleet-label').textContent = `${val.toLocaleString()} alerts/day`;
    renderModeCards();
  });
  $('curl-inspector').addEventListener('click', () => {
    updateCurlModal();
    ($('curl-modal') as HTMLDialogElement).showModal();
  });
  $('copy-curl').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('curl-body').value);
  });
  $('ks-trip').addEventListener('click', () => {
    const run = state.runs.get('small');
    void tripKillSwitch(run?.runId ?? null);
  });
  $('ks-reset').addEventListener('click', () => void resetKillSwitch());
  $('approve-btn').addEventListener('click', () => void sendDecision('approve'));
  $('deny-btn').addEventListener('click', () => void sendDecision('deny'));
  $('saga-approve').addEventListener('click', () => void signalSaga('approve'));
  $('saga-reject').addEventListener('click', () => void signalSaga('reject'));
  $('change-set-banner').addEventListener('dblclick', () => void previewTerraformPatch(4096, 8192));
}

async function bootstrap(): Promise<void> {
  bindUi();
  seedPlaceholderPipeline();
  renderModeCards();
  try {
    await loadConfig();
    updateCurlModal();
    await refreshKillSwitch();
  } catch (err) {
    $('stage-1').textContent = err instanceof Error ? err.message : 'bootstrap failed';
  }
}

void bootstrap();
