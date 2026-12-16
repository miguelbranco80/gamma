# Twelve ordered, two reserved

16 December 2026

A store requested twelve items. Its answer included both an allocation and an ID. The handler saved the complete reply and later passed the ID to shipping. That was enough for the earlier whole-answer inspection to find nothing unusual. The [new check](../compiler/src/verify/forward/reply_data.rs) follows which fields are mentioned. In separate SQLite runs the warehouse reserved two items and seven. Both runs still ordered shipment of twelve. Reading the held quantity changed the outgoing shipment each time.

The [second example](../04-bench/automatic/reply-fields.test.mjs) copied the document ID and supplied the original requester as recipient. It took a different field to make delivery vary with the returned recipient. A host edit after construction could still change the queued record.

In the existing programs the interesting result went the other way. [The publishing task](../04-bench/exp5-publish/publish.gamma) leaves two fields out of its decision. Both appear in separate executable owner rules. Review now names rules attached to that reply, so a reader can open them. The presence of a rule alone says nothing about its strength.

This analysis concerns source references, even on branches that never run. Passing the whole record through an opaque helper suppresses the finding. A stored field can also matter to a reader outside Gamma.
