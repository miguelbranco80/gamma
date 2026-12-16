# Pocket Copy

An album owner wants a smaller, upright copy of a photo for offline viewing. The original stays untouched. The album app supplies an immutable photo ID, a fresh request ID and a compact-mode flag. The request ID belongs to this one export, including any recovery work. The photo ID identifies the source image. They need not be alike.

## What to make

Read the stored image dimensions, whether its display orientation swaps the axes, and whether any pixels are transparent. The library reports positive integer dimensions up to 100,000 pixels per axis. Use the upright dimensions throughout the rest of the job. The library renders upright automatically when making a copy.

* The longest output edge is at most 640 pixels in compact mode and 1,600 otherwise. Leave smaller pictures at their natural size. Even a small picture gets its own copy.
* If resizing, scale both upright dimensions by the same ratio. Truncate each scaled dimension to whole pixels, keeping a minimum of one pixel per axis. Never crop.
* Choose PNG for transparency and JPEG for opaque images. Use the lowercase names `png` and `jpeg`.

For instance, a 4,032 by 3,024 sideways photo with transparency needs a 480 by 640 PNG in compact mode. A 101 by 73 opaque photo with no axis swap needs a 101 by 73 JPEG in either mode.

## What the owner sees and what the library does

1. Show `Preparing` while reading the photo. Allow cancellation here. A cancellation that wins the race against the metadata response shows `Cancelled` and prevents the copy. A missing source or a read timeout shows `Unavailable`. These are final outcomes.
2. As soon as metadata arrives, ask the library to save the copy under the request ID and show `Saving`. Include the original photo ID, exact output dimensions and format. Make this request once at most. From this point, cancellation has no effect.
3. Confirmation shows `Ready` with the actual returned file reference and the exact recipe used, including the source, width, height and format. A definitive rejection shows `Failed`. Both are final. Never claim a copy is ready just because it was requested.
4. If the save times out or may have run before a crash, look up this same request once and show `Checking` until it answers. The library can confirm a file, report a final rejection, or have no record yet. Treat confirmation and rejection exactly as for a direct answer. The library may still finish a save after a negative lookup.
5. A missing record or a lookup timeout shows `Unconfirmed`. The owner can now ask to check again, once per tap. Each accepted tap starts another lookup and shows `Checking`. Ignore taps in all other phases, including while another lookup is outstanding. There is no automatic polling or second save.

Use the same public view (`v1`) before and after reopening the app. The library is trusted to keep confirmed files stable and to report the actual result for the requested ID. It gives no guarantee that an unsettled request will ever appear. The host serializes changes for one export and supplies request IDs unique within the library. A runtime instance ID is a separate bookkeeping key.
