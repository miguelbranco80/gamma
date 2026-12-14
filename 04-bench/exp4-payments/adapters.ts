// A local demo with two pre-authorized orders. No network, secrets or real funds.
import { Recipients } from "./providers.ts";

export function createAdapters({ db }: { db: string }) {
  const recipients = new Recipients(db === ":memory:" ? db : db + ".recipients.sqlite");
  recipients.expect('["A","same"]', "Ann", 10001);
  recipients.expect('["B","same"]', "Bob", 10001);
  return {
    externals: recipients.externals,
    verify: recipients.verify,
    close: () => recipients.close(),
  };
}
