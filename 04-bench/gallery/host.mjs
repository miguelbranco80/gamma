export function connect(gallery) {
  return {
    Gallery: {
      async publish({ tape, start, seconds, byline }) {
        const link = await gallery.post(tape, start, seconds, byline);
        if (link === null) return { tag: "Refused" };
        return { tag: "Posted", value: link };
      },
    },
  };
}
