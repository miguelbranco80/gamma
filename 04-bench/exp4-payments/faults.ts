// Test-only adapter module. Faults change delivery, never the authoritative rows.
import { Recipients } from "./providers.ts";

export function createAdapters({ db, fault = process.env.GAMMA_TEST_FAULT }: { db: string; fault?: string }) {
  const bank = new Recipients(db + ".recipients.sqlite");
  const A = '["A","same"]', B = '["B","same"]';
  bank.expect(A, "Ann", 10001);
  bank.expect(B, "Bob", 10001);
  if (fault === "lose-A" || fault === "lose-B") {
    const drop = fault === "lose-A" ? A : B;
    const post = bank.externals.Bank.post;
    bank.externals.Bank.post = async (args, ctx) => {
      const actual = await post(args, ctx);
      if (args.order.operation === drop) return new Promise<never>(() => {});
      return actual;
    };
  }
  if (fault === "cross-bank") bank.deliverPosting = () => "bank/" + B;
  if (fault === "corrupt") {
    let delivery = 0;
    bank.deliver = receipt => {
      const other = receipt.operation === A ? B : A;
      const entry = "entry/" + other;
      if (delivery++ === 0) return { operation: other, posting: "bank/" + other, entry };
      return { ...receipt, entry };
    };
  }
  return { externals: bank.externals, verify: bank.verify, close: () => bank.close() };
}
