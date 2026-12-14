import { fileURLToPath } from "node:url";
import { createLending, lendingViews } from "./generated.ts";

const usage = `Usage
  node library.mjs status BOOK
  node library.mjs hold BOOK PATRON
  node library.mjs issue BOOK PATRON
  node library.mjs return BOOK

Use a unique book ID and quote any name with spaces.`;

const [action, rawBook, rawPatron] = process.argv.slice(2);
const book = rawBook?.trim();
const patron = rawPatron?.trim();
const count = process.argv.length - 2;

if (!action || action === "--help") {
  console.log(usage);
} else if (!book || !(
  (["hold", "issue"].includes(action) && count === 3 && patron) ||
  (["status", "return"].includes(action) && count === 2)
)) {
  console.error(usage);
  process.exitCode = 2;
} else {
  const db = process.env.LIBRARY_DB || fileURLToPath(new URL("library.sqlite", import.meta.url));
  const client = createLending({ db, externals: {} });
  try {
    if (!client.get(book)) client.create(book, {});
    const { state } = {
      status: () => client.get(book),
      hold: () => client.hold(book, { patron }),
      issue: () => client.issue(book, { patron }),
      return: () => client.checkin(book)
    }[action]();
    const { status, error } = lendingViews.v1(state);
    console.log(`${book} — ${status}`);
    if (action !== "status" && error) {
      console.error(error);
      process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}
