import { proxyActivities } from '@temporalio/workflow';

export interface CartographySyncActivities {
  runCartographyOnce(input: { generation_tag: string }): Promise<void>;
  exportApocJsonl(input: { generation_tag: string }): Promise<{ jsonl_path: string | null }>;
  publishParquetGeneration(input: { generation_tag: string }): Promise<{ generation_id: string }>;
}

const activities = proxyActivities<CartographySyncActivities>({
  startToCloseTimeout: '30m',
  scheduleToCloseTimeout: '45m',
  retry: {
    maximumAttempts: 2,
  },
});

export interface CartographySyncInput {
  readonly generation_tag: string;
}

/** One-shot Cartography → APOC export → parquet stitcher publish (`cartography-sync` queue only). */
export async function cartographySyncWorkflow(input: CartographySyncInput): Promise<void> {
  await activities.runCartographyOnce(input);
  await activities.exportApocJsonl(input);
  await activities.publishParquetGeneration(input);
}
