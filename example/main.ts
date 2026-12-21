import { readFileSync } from "node:fs";
import { Parser, Store } from "n3";
import { RecordShape } from "./music.shapes.ttl";

const data = readFileSync(new URL("./data.ttl", import.meta.url), "utf8");
const store = new Store(new Parser().parse(data));

try {
  for (const record of RecordShape.all(store)) {
    const year = record.issued.value.slice(0, 4);
    console.log(`${record.title}, by ${record.artist.name} (${year})`);

    for (const track of record.tracks.toSorted((a, b) => a.number - b.number)) {
      const songwriters = track.songwriters.map((person) => person.name).join(", ");
      console.log(`  ${track.number}. ${track.title} (${songwriters})`);
    }
  }
} catch (error) {
  // Every record is mapped in full before the first is returned, so one that
  // does not fit its shape stops them all, with no value of the wrong type.
  console.log(`No records: ${(error as Error).message}`);
}
