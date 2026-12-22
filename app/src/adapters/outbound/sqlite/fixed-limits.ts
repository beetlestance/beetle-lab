import type { Operation } from './protocol.js';
import { ACCESS_MESSAGE_BYTES, ACCESS_REPLY_BYTES } from './access/limits.js';
import { ORGANIZATION_OVERVIEW_BYTES } from '../../../application/organization-overview/index.js';
import { CHART_JOB_REPLY_BYTES, CHART_JOB_REQUEST_BYTES } from './chart-jobs/index.js';
import { LIVE_HISTORY_FRAME_MESSAGE_BYTES, LIVE_HISTORY_LIST_BYTES } from './live-history/index.js';
import { LIVE_HISTORY_BYTES } from '@beetle/contracts/api';

export const fixedMessageLimits: Partial<Record<Operation['kind'], number>> = {
  loadLocalSession: 2048,
  saveLocalSession: 2048,
  access: ACCESS_MESSAGE_BYTES,
  settleBackendOutput: 2304,
  readBackendSettlement: 2304,
  runPin: 4096,
  clearRunSetAside: 2048,
  getNamespaceBlockers: 2048,
  getWorkspaceRetirementPreview: 1024,
  claimChartJob: 1024,
  recoverChartJobs: 1024,
  finishChartJob: CHART_JOB_REQUEST_BYTES,
  listLiveAttempts: 1024,
  sweepLiveHistory: 1024,
  readLiveHistory: 1024,
  recordLiveFrame: LIVE_HISTORY_FRAME_MESSAGE_BYTES,
};
export const fixedReplyLimits: Partial<Record<Operation['kind'], number>> = {
  access: ACCESS_REPLY_BYTES,
  getOrganizationOverview: ORGANIZATION_OVERVIEW_BYTES,
  deleteNamespace: 2048,
  getNamespaceBlockers: 16384,
  getWorkspaceRetirementPreview: 1024,
  historySummary: 16384,
  getWorkspaceOverview: 32768,
  getPoolUsage: 4096,
  getUnfinishedWork: 1024,
  getMetadataUpgradePath: 64,
  getRunQueue: 16384,
  settleBackendOutput: 1536,
  readBackendSettlement: 1536,
  runPin: 2048,
  clearRunSetAside: 2048,
  claimChartJob: CHART_JOB_REPLY_BYTES,
  finishChartJob: 1024,
  recoverChartJobs: 1024,
  listLiveAttempts: LIVE_HISTORY_LIST_BYTES,
  sweepLiveHistory: 1024,
  recordLiveFrame: 1024,
  readLiveHistory: LIVE_HISTORY_BYTES + 4096,
};
