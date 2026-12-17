# Robot sprint desk

For each heat and robot bib, open the desk with the first run. Each run has 1–600,000 whole milliseconds and 0–20 missed gates, inclusive.

* Wait up to 90 seconds for a second run. Ignore reports for a different heat or bib without extending the wait. The first matching report closes the contest immediately. At or after 90 seconds, use only the opening run, even if a report beats the alarm to the desk.
* Add 2,500 ms per missed gate. Take the lower total. Break ties by fewer missed gates, then by earlier attempt.
* Send one score to the board with the heat, bib, winning attempt (1 or 2) and adjusted milliseconds. Ignore further reports. Give the board five seconds to respond.
* Display **Waiting**, then **Sending**. Show **Posted** only for an exact echo of the score and **Rejected** only for an explicit refusal. Show **Check desk** for a mismatched echo, timeout or lost acknowledgment. Display the winning attempt and adjusted milliseconds only when posted. Both numbers are zero otherwise.
* After a restart keep the original deadline, deliver any unsent score and preserve finished results. Never resend a score that might already have reached the board.
