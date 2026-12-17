# Oral history gallery

An editor wants to exhibit a short excerpt of a recorded interview. The speaker decides exactly which seconds may go online and whether their name appears.

Start one request per tape with its length in whole seconds and its speaker’s display name. A trusted host supplies the identity of the person giving consent. Tape identifiers and names are nonempty. Only the speaker can withdraw. The host checks that permission before sending Withdraw.

- Start at **Choose excerpt**. A suggestion specifies a start second, an exclusive stop second and a choice of named or anonymous credit. Times are nonnegative whole seconds. The excerpt must contain 1 to 90 seconds inclusive and fit entirely on the tape.
- Every suggestion replaces the previous choice. A valid choice shows **Awaiting consent**. An invalid choice clears the draft and returns to **Choose excerpt**.
- Accept consent only from the speaker for the exact current choice, including the credit. Discard all other consent, including consent that arrives before a matching suggestion. Before acceptance, withdrawal ends the request as **Withdrawn**.
- Acceptance immediately locks the request and shows **Publishing**. Ignore further edits, consent and withdrawal. Ask the gallery once to publish the tape identifier, start second, duration in seconds and byline. Use the speaker’s exact name for named credit and the text “Anonymous” otherwise.
- A successful posting shows **Live** with the gallery’s link. An explicit refusal shows **Declined**. If five seconds pass without an answer, or delivery is uncertain after a crash, finish at **Check gallery**. Never issue a second publication request. The public link stays empty except when live.

The public listing shows only status and link. All decisions must survive closing and reopening the service. Removing published audio, checking identities, editing media files and resolving uncertain deliveries are separate staff responsibilities.
