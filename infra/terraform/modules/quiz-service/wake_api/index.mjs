import { SFNClient, StartSyncExecutionCommand } from "@aws-sdk/client-sfn";
import { handleWake } from "./wake.mjs";

const sfn = new SFNClient({});

export async function handler(event) {
  return handleWake(event, {
    allowedSubs: process.env.ALLOWED_SUBS,
    startSync: () => sfn.send(new StartSyncExecutionCommand({ stateMachineArn: process.env.STATE_MACHINE_ARN })),
  });
}
