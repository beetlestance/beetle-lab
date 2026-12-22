import {
  DescribeTasksCommand,
  ECSClient,
  ListTasksCommand,
  RunTaskCommand,
  StopTaskCommand,
} from '@aws-sdk/client-ecs';
import type {
  DescribeTasksCommandInput,
  DescribeTasksCommandOutput,
  ListTasksCommandInput,
  ListTasksCommandOutput,
  RunTaskCommandInput,
  RunTaskCommandOutput,
  StopTaskCommandInput,
  StopTaskCommandOutput,
} from '@aws-sdk/client-ecs';
import type { EcsSettings } from '../../engine-provider/ecs-settings.js';

/** The four ECS calls the provider is allowed (decision 061): the IAM policy names exactly these. */
export interface EcsApi {
  runTask(input: RunTaskCommandInput, signal: AbortSignal): Promise<RunTaskCommandOutput>;
  describeTasks(input: DescribeTasksCommandInput, signal: AbortSignal): Promise<DescribeTasksCommandOutput>;
  listTasks(input: ListTasksCommandInput, signal: AbortSignal): Promise<ListTasksCommandOutput>;
  stopTask(input: StopTaskCommandInput, signal: AbortSignal): Promise<StopTaskCommandOutput>;
}
/**
 * The AWS SDK client with its own retries off (one operation per call, as the provider port asks).
 * Credentials come from the SDK's default chain. `AWS_ENDPOINT_URL_ECS` redirects it, which is how
 * the qualification doubles stand in for AWS.
 */
export function sdkApi(settings: Pick<EcsSettings, 'region'>): EcsApi {
  const client = new ECSClient({ region: settings.region, maxAttempts: 1 });
  return {
    runTask: (input, abortSignal) => client.send(new RunTaskCommand(input), { abortSignal }),
    describeTasks: (input, abortSignal) => client.send(new DescribeTasksCommand(input), { abortSignal }),
    listTasks: (input, abortSignal) => client.send(new ListTasksCommand(input), { abortSignal }),
    stopTask: (input, abortSignal) => client.send(new StopTaskCommand(input), { abortSignal }),
  };
}
