import * as NodeClusterSocket from '@effect/platform-node/NodeClusterSocket';
import { Option } from 'effect';
import { RunnerAddress } from 'effect/cluster';

export const clusterRunner = (port: number, groups = ['default']) =>
  NodeClusterSocket.layer({
    storage: 'sql',
    shardingConfig: {
      runnerAddress: Option.some(RunnerAddress.make('127.0.0.1', port)),
      shardsPerGroup: 1,
      availableShardGroups: groups,
      assignedShardGroups: groups,
      shardLockRefreshInterval: '200 millis',
      shardLockExpiration: '800 millis',
      entityMessagePollInterval: '100 millis',
      refreshAssignmentsInterval: '100 millis',
      runnerHealthCheckInterval: '100 millis'
    }
  });
