import { readFileSync } from "node:fs";
import { Parser, Store } from "n3";
import { RecordShape } from "./music.shapes.ttl";

const data = readFileSync(new URL("./data.ttl", import.meta.url), "utf8");
const store = new Store(new Parser().parse(data));

for (const record of RecordShape.all(store)) {
  try {
    const year = record.issued.value.slice(0, 4);
    console.log(`${record.title}, by ${record.artist.name} (${year})`);

    for (const track of record.tracks.toSorted((a, b) => a.number - b.number)) {
      const songwriters = track.songwriters.map((person) => person.name).join(", ");
      console.log(`  ${track.number}. ${track.title} (${songwriters})`);
    }
  } catch (error) {
    // Reading a property checks it against the shape, so data that does not
    // conform surfaces here instead of as a value of the wrong type.
    console.log(`Skipped <${record.$node.value}>: ${(error as Error).message}`);
  }
}
