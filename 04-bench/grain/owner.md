# Grain intake at North Yard

Each truck brings a lot ID, an assigned bin, 1–44,000 whole kg and a seed flag. The dispatcher sees every outgoing request and a screen with a status and ticket. These are the rules for the current season.

- Request a lab test for this lot. Repeat it once only if the first test times out. A second timeout, missing result or result for a different lot ends in Hold.
- The lab reports tenths of a percent. The maximum is 120 for seed and 140 for other grain, inclusive. A wetter lot ends in Dry.
- For a matching, acceptable result, reserve space once for the original lot and assigned bin. Each space holds 100 kg. Request the fewest whole spaces that fit the load.
- A booking ends in Ready with the yard's ticket. A full bin ends in Divert. A booking timeout or uncertain crash ends in Hold. Never rebook.
- Withdrawal while awaiting either test ends in Withdrawn. Ignore withdrawal once the reservation is queued.
- Show Pending until a final decision. Only Ready displays a ticket. All other tickets are blank.
